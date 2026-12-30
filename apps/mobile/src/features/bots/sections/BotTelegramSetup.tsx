import type { BotConnectorsTelegramSetupResult } from "@t3tools/contracts/rpc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

export interface BotTelegramPairingInstructions {
  readonly accountId: string;
  readonly pairingCode: string | null;
  readonly allowedSenderIds: ReadonlyArray<string>;
}

export type BotTelegramValidationResult =
  | { readonly ok: true; readonly value: BotConnectorsTelegramSetupResult }
  | { readonly ok: false; readonly error: { readonly message: string } };

/** App-led Telegram setup: BotFather walkthrough, write-only token connection, then pairing. */
export function BotTelegramSetup(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onValidateToken?:
    | ((input: {
        readonly botToken: string;
        readonly deleteExistingWebhook?: boolean;
      }) => Promise<BotTelegramValidationResult>)
    | undefined;
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [step, setStep] = useState<"walkthrough" | "connect">("walkthrough");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [botToken, setBotToken] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [validationUnavailable, setValidationUnavailable] = useState<{
    readonly token: string;
    readonly message: string;
  } | null>(null);
  const [webhookConflict, setWebhookConflict] = useState<{
    readonly token: string;
    readonly webhookUrl: string;
    readonly botLabel: string | null;
  } | null>(null);
  const [verifiedLabel, setVerifiedLabel] = useState<{
    readonly token: string;
    readonly label: string;
  } | null>(null);
  const [pairing, setPairing] = useState<BotTelegramPairingInstructions | null>(null);
  const dirty =
    pairing === null &&
    [accountId, displayName, botToken, pairingCode, allowedSenderIds].some(
      (value) => value.trim().length > 0,
    );
  const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}`;
  const working = busy !== null || validating;
  const clearValidationState = () => {
    setLocalError(null);
    setValidationUnavailable(null);
    setWebhookConflict(null);
    setVerifiedLabel(null);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or closed screen
  useEffect(() => {
    if (secretScope.length === 0) return;
    return () => {
      setBotToken("");
      setAccountId("");
      setDisplayName("");
      setPairingCode("");
      setAllowedSenderIds("");
      setError(null);
      setLocalError(null);
      setValidationUnavailable(null);
      setWebhookConflict(null);
      setVerifiedLabel(null);
      setValidating(false);
      setAdvancedOpen(false);
      setPairing(null);
    };
  }, [secretScope]);

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const ensureFields = (): boolean => {
    if (props.botId === null) {
      setLocalError(gt`Open a saved bot before connecting an account.`);
      return false;
    }
    if (accountId.trim().length === 0) {
      setLocalError(gt`Enter a connector account ID.`);
      return false;
    }
    if (botToken.trim().length === 0) {
      setLocalError(gt`Enter the Telegram bot token.`);
      return false;
    }
    return true;
  };

  const submitConnect = async () => {
    if (props.botId === null) return;
    setBusy("connect");
    setError(null);
    setLocalError(null);
    const token = botToken.trim();
    const senderIds = allowedSenderIds
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const result = await props.onConnect({
      botId: props.botId,
      platform: "telegram",
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials: { botToken: token },
    });
    if (result !== null) {
      if (result.ok) {
        // Secrets are write-only: only clear after the server accepted them.
        const nextPairing: BotTelegramPairingInstructions = {
          accountId: accountId.trim(),
          pairingCode: pairingCode.trim().length === 0 ? null : pairingCode.trim(),
          allowedSenderIds: senderIds,
        };
        setBotToken("");
        setAccountId("");
        setDisplayName("");
        setPairingCode("");
        setAllowedSenderIds("");
        setAdvancedOpen(false);
        clearValidationState();
        setPairing(nextPairing);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const validateToken = async (deleteExistingWebhook: boolean): Promise<boolean> => {
    if (props.onValidateToken === undefined) return true;
    const token = botToken.trim();
    setValidating(true);
    clearValidationState();
    setError(null);
    const validationInput = deleteExistingWebhook
      ? { botToken: token, deleteExistingWebhook: true }
      : { botToken: token };
    let result: BotTelegramValidationResult;
    try {
      result = await props.onValidateToken(validationInput);
    } catch (caught) {
      result = {
        ok: false,
        error: { message: caught instanceof Error ? caught.message : String(caught) },
      };
    }
    setValidating(false);
    if (!result.ok) {
      setValidationUnavailable({ token, message: result.error.message });
      return false;
    }
    const value = result.value;
    if (value.status === "ready") {
      const botLabel = value.bot.username?.trim().length
        ? `@${value.bot.username.trim()}`
        : value.bot.firstName?.trim().length
          ? value.bot.firstName.trim()
          : value.bot.id;
      setVerifiedLabel({ token, label: botLabel });
      return true;
    }
    if (value.status === "webhook_conflict") {
      const botLabel = value.bot.username?.trim().length
        ? `@${value.bot.username.trim()}`
        : value.bot.firstName?.trim().length
          ? value.bot.firstName.trim()
          : value.bot.id;
      setWebhookConflict({ token, webhookUrl: value.webhookUrl, botLabel });
      return false;
    }
    if (value.status === "auth_error") {
      setLocalError(gt`Telegram rejected this bot token.`);
      return false;
    }
    setLocalError(
      value.message?.trim().length
        ? value.message
        : gt`Telegram could not validate this bot token (${{ error: value.error }}).`,
    );
    return false;
  };

  const requestConnect = async () => {
    if (working) return;
    clearValidationState();
    setError(null);
    if (!ensureFields()) return;
    if (props.onValidateToken === undefined) {
      await submitConnect();
      return;
    }
    if (await validateToken(false)) await submitConnect();
  };

  const connectWithoutValidation = async () => {
    if (working) return;
    clearValidationState();
    if (!ensureFields()) return;
    await submitConnect();
  };

  const deleteWebhookAndConnect = async () => {
    if (working || webhookConflict === null) return;
    if (await validateToken(true)) {
      setWebhookConflict(null);
      await submitConnect();
    }
  };

  if (pairing !== null) {
    const hasPairingCode = pairing.pairingCode !== null && pairing.pairingCode.length > 0;
    const hasAllowedSenders = pairing.allowedSenderIds.length > 0;
    return (
      <View testID="bot-telegram-pairing" className="gap-4">
        <ListSection
          title={gt`Pair your Telegram account`}
          footer={gt`The bot token stays write-only and was cleared from this form after connecting.`}
        >
          <Text className="px-4 py-3 text-xs text-foreground-muted">
            {gt`Connected as ${{ account: pairing.accountId }}`}
          </Text>
          {hasPairingCode ? (
            <>
              <Text className="px-4 pb-2 text-sm text-foreground">
                {gt`Open Telegram and start a private chat with the bot you created with @BotFather. Send this pairing code from the Telegram account that should own this bot:`}
              </Text>
              <Text
                testID="bot-telegram-pairing-code"
                selectable
                className="px-4 pb-3 font-mono text-base text-foreground"
              >
                {pairing.pairingCode}
              </Text>
              <Text className="px-4 pb-3 text-xs text-foreground-muted">
                {gt`The first Telegram account that sends the code becomes the owner; the code is then consumed.`}
              </Text>
            </>
          ) : (
            <Text className="px-4 pb-3 text-sm text-foreground">
              {gt`Open Telegram and find the bot you created with @BotFather, then send it a direct message from the Telegram account you want it to answer.`}
            </Text>
          )}
          {hasAllowedSenders ? (
            <Text className="px-4 pb-3 text-xs text-foreground-muted">
              {gt`Allowed Telegram sender IDs: ${{ senders: pairing.allowedSenderIds.join(", ") }}`}
            </Text>
          ) : null}
        </ListSection>
        {!hasPairingCode && !hasAllowedSenders ? (
          <BotNotice
            tone="warning"
            message={gt`Without a pairing code or allowed sender IDs, anyone who can message this bot can reach your Bot. You can reconnect with a pairing code or allowed sender IDs in Advanced.`}
          />
        ) : null}
        <Button label={gt`Done`} tone="primary" fullWidth onPress={props.onDone} />
      </View>
    );
  }

  if (step === "walkthrough") {
    return (
      <View testID="bot-telegram-walkthrough" className="gap-4">
        <ListSection
          title={gt`Step 1 of 3 · Create your Telegram bot`}
          separated
          footer={gt`The token is write-only and cleared after connecting. A pairing code or allowed sender IDs decide who can use this bot.`}
        >
          <Text className="px-4 py-3 text-sm text-foreground">
            {gt`1. Open Telegram and message @BotFather.`}
          </Text>
          <ListActionRow
            icon="globe"
            label={gt`Open @BotFather`}
            onPress={() => void tryOpenExternalUrl("https://t.me/BotFather", "external-link")}
          />
          <Text className="px-4 py-3 text-sm text-foreground">
            {gt`2. Send /newbot and follow the prompts to choose a name and username.`}
          </Text>
          <Text className="px-4 py-3 text-sm text-foreground">
            {gt`3. Copy the bot token BotFather sends you. Keep it private; Chaos stores it write-only.`}
          </Text>
        </ListSection>
        <Button
          label={gt`I have the token`}
          tone="primary"
          fullWidth
          onPress={() => setStep("connect")}
        />
      </View>
    );
  }

  return (
    <View testID="bot-telegram-connect" className="gap-4">
      <ListSection
        title={gt`Step 2 of 3 · Connection token`}
        separated
        footer={gt`Short label used in the webhook URL path. Paste the token from @BotFather; it is write-only and cleared after connecting.`}
      >
        <ListActionRow
          icon="doc.text"
          label={gt`BotFather steps`}
          disabled={working}
          onPress={() => setStep("walkthrough")}
        />
        <ListInputRow
          label={gt`Account ID`}
          accessibilityLabel={gt`Connector account ID`}
          placeholder={gt`Account ID`}
          keyboard="verbatim"
          value={accountId}
          disabled={working}
          onChangeText={(value) => {
            setLocalError(null);
            setAccountId(value);
          }}
        />
        <ListInputRow
          label={gt`Bot token`}
          accessibilityLabel={gt`Telegram bot token`}
          placeholder={gt`Bot token`}
          secret
          value={botToken}
          disabled={working}
          onChangeText={(value) => {
            clearValidationState();
            setBotToken(value);
          }}
        />
      </ListSection>
      <ListSection
        separated
        footer={gt`Send this code to your bot from Telegram to pair the owner account.`}
      >
        <ListRow
          icon="gearshape"
          label={gt`Advanced`}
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
            disabled={working}
            onChangeText={setDisplayName}
          />
          <ListInputRow
            label={gt`Pairing code`}
            accessibilityLabel={gt`Pairing code`}
            placeholder={gt`Pairing code (optional)`}
            keyboard="verbatim"
            value={pairingCode}
            disabled={working}
            onChangeText={setPairingCode}
          />
          <ListInputRow
            label={gt`Allowed senders`}
            accessibilityLabel={gt`Allowed sender IDs`}
            placeholder={gt`Allowed sender IDs (comma separated)`}
            keyboard="verbatim"
            value={allowedSenderIds}
            disabled={working}
            onChangeText={setAllowedSenderIds}
          />
        </ListSection>
      ) : null}
      {verifiedLabel !== null && verifiedLabel.token === botToken.trim() ? (
        <View testID="bot-telegram-verified">
          <BotNotice
            title={gt`Telegram bot verified`}
            message={gt`Verified ${{ bot: verifiedLabel.label }}.`}
          />
        </View>
      ) : null}
      {validationUnavailable !== null && validationUnavailable.token === botToken.trim() ? (
        <View testID="bot-telegram-validation-unavailable" className="gap-2">
          <BotNotice
            tone="warning"
            title={gt`Token validation unavailable`}
            message={gt`This host cannot validate the token before connecting. You can still use the normal connect path without clearing any webhook.`}
          />
          <ListSection>
            <ListActionRow
              icon="checkmark"
              label={gt`Connect without validating`}
              disabled={working}
              onPress={() => void connectWithoutValidation()}
            />
          </ListSection>
        </View>
      ) : null}
      {webhookConflict !== null && webhookConflict.token === botToken.trim() ? (
        <View testID="bot-telegram-webhook-conflict" className="gap-2">
          <BotNotice
            tone="warning"
            title={gt`Telegram webhook already set`}
            message={
              webhookConflict.botLabel !== null && webhookConflict.botLabel.trim().length > 0
                ? gt`${{ bot: webhookConflict.botLabel }} already points Telegram to ${{ url: webhookConflict.webhookUrl }}. Chaos must delete that webhook before it can receive messages here.`
                : gt`This Telegram bot already points to ${{ url: webhookConflict.webhookUrl }}. Chaos must delete that webhook before it can receive messages here.`
            }
          />
          <ListSection>
            <ListActionRow
              icon="trash"
              label={gt`Delete existing webhook and connect`}
              disabled={working}
              onPress={() => void deleteWebhookAndConnect()}
            />
          </ListSection>
        </View>
      ) : null}
      {localError !== null ? <BotNotice tone="danger" message={localError} /> : null}
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      <Button
        label={gt`Connect`}
        tone="primary"
        fullWidth
        loading={busy === "connect" || validating}
        disabled={working || props.botId === null || accountId.trim().length === 0}
        onPress={() => void requestConnect()}
      />
    </View>
  );
}
