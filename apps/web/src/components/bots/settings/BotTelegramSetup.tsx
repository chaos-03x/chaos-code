import type { BotConnectorsTelegramSetupResult } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  MessageCircleIcon,
  PlugIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import type { BotConnectorCredentialFields } from "./BotConnectorsPanel";

export interface BotTelegramPairingInstructions {
  readonly accountId: string;
  readonly pairingCode: string | null;
  readonly allowedSenderIds: ReadonlyArray<string>;
}

export type BotTelegramValidationResult =
  | { readonly ok: true; readonly value: BotConnectorsTelegramSetupResult }
  | { readonly ok: false; readonly error: { readonly message: string } };

/** App-led Telegram setup: BotFather walkthrough, write-only token connection, then pairing. */
export function BotTelegramSetup({
  credentials,
  accountId,
  displayName,
  pairingCode,
  allowedSenderIds,
  busy,
  pairing,
  onAccountIdChange,
  onDisplayNameChange,
  onPairingCodeChange,
  onAllowedSenderIdsChange,
  onCredentialChange,
  onConnect,
  onReset,
  onDone,
  onValidateToken,
}: {
  readonly credentials: BotConnectorCredentialFields;
  readonly accountId: string;
  readonly displayName: string;
  readonly pairingCode: string;
  readonly allowedSenderIds: string;
  readonly busy: string | null;
  readonly pairing: BotTelegramPairingInstructions | null;
  readonly onAccountIdChange: (value: string) => void;
  readonly onDisplayNameChange: (value: string) => void;
  readonly onPairingCodeChange: (value: string) => void;
  readonly onAllowedSenderIdsChange: (value: string) => void;
  readonly onCredentialChange: (key: keyof BotConnectorCredentialFields, value: string) => void;
  readonly onConnect: () => void;
  readonly onReset: () => void;
  readonly onDone: () => void;
  readonly onValidateToken?:
    | ((input: {
        readonly botToken: string;
        readonly deleteExistingWebhook?: boolean;
      }) => Promise<BotTelegramValidationResult>)
    | undefined;
}) {
  const gt = useGT();
  const [step, setStep] = useState<"walkthrough" | "connect">("walkthrough");
  const [validating, setValidating] = useState(false);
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
  const [webhookOptIn, setWebhookOptIn] = useState(false);
  const [verifiedLabel, setVerifiedLabel] = useState<{
    readonly token: string;
    readonly label: string;
  } | null>(null);
  const token = credentials.botToken.trim();
  const working = busy !== null || validating;
  const clearValidationState = () => {
    setLocalError(null);
    setValidationUnavailable(null);
    setWebhookConflict(null);
    setWebhookOptIn(false);
    setVerifiedLabel(null);
  };
  const ensureFields = (): boolean => {
    if (accountId.trim().length === 0) {
      setLocalError(gt`Enter a connector account ID.`);
      return false;
    }
    if (token.length === 0) {
      setLocalError(gt`Enter the Telegram bot token.`);
      return false;
    }
    return true;
  };
  const runValidation = async (deleteExistingWebhook: boolean): Promise<boolean> => {
    if (onValidateToken === undefined) return true;
    setValidating(true);
    clearValidationState();
    const validationInput = deleteExistingWebhook
      ? { botToken: token, deleteExistingWebhook: true }
      : { botToken: token };
    let result: BotTelegramValidationResult;
    try {
      result = await onValidateToken(validationInput);
    } catch (error) {
      result = {
        ok: false,
        error: { message: error instanceof Error ? error.message : String(error) },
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
    if (!ensureFields()) return;
    if (onValidateToken === undefined) {
      onConnect();
      return;
    }
    if (await runValidation(false)) onConnect();
  };
  const connectWithoutValidation = () => {
    if (working) return;
    clearValidationState();
    if (!ensureFields()) return;
    onConnect();
  };
  const deleteWebhookAndConnect = async () => {
    if (working || webhookConflict === null || !webhookOptIn) return;
    if (await runValidation(true)) {
      setWebhookConflict(null);
      setWebhookOptIn(false);
      onConnect();
    }
  };
  const resetLocal = () => {
    clearValidationState();
    onReset();
  };

  if (pairing !== null) {
    const hasPairingCode = pairing.pairingCode !== null && pairing.pairingCode.length > 0;
    const hasAllowedSenders = pairing.allowedSenderIds.length > 0;
    return (
      <div
        className="flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3"
        data-testid="bot-telegram-pairing"
      >
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <MessageCircleIcon aria-hidden className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium text-sm">{gt`Pair your Telegram account`}</span>
            <span className="text-muted-foreground text-2xs">
              {gt`Connected as ${{ account: pairing.accountId }}`}
            </span>
          </div>
        </div>
        {hasPairingCode ? (
          <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-xs">
            <li>{gt`Open Telegram and start a private chat with the bot you created with @BotFather.`}</li>
            <li>
              {gt`Send this pairing code from the Telegram account that should own this bot:`}
              <code
                className="mt-1 block w-fit rounded-md border border-border/70 bg-muted/50 px-2 py-1 font-mono text-foreground text-sm"
                data-testid="bot-telegram-pairing-code"
              >
                {pairing.pairingCode}
              </code>
            </li>
            <li>
              {gt`The first Telegram account that sends the code becomes the owner; the code is then consumed.`}
            </li>
          </ol>
        ) : (
          <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-xs">
            <li>{gt`Open Telegram and find the bot you created with @BotFather.`}</li>
            <li>
              {gt`Send your bot a direct message from the Telegram account you want it to answer.`}
            </li>
          </ol>
        )}
        {hasAllowedSenders ? (
          <p className="text-muted-foreground text-xs">
            {gt`Allowed Telegram sender IDs: ${{ senders: pairing.allowedSenderIds.join(", ") }}`}
          </p>
        ) : null}
        {!hasPairingCode && !hasAllowedSenders ? (
          <p className="text-2xs text-warning" role="note">
            {gt`Without a pairing code or allowed sender IDs, anyone who can message this bot can reach your Bot. You can reconnect with a pairing code or allowed sender IDs in Advanced.`}
          </p>
        ) : null}
        <p className="text-muted-foreground text-2xs">
          {gt`The bot token stays write-only and was cleared from this form after connecting.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" data-testid="bot-telegram-done" onClick={onDone}>
            {gt`Done`}
          </Button>
        </div>
      </div>
    );
  }

  if (step === "walkthrough") {
    return (
      <div
        className="flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3"
        data-testid="bot-telegram-walkthrough"
      >
        <div className="flex items-start gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <MessageCircleIcon aria-hidden className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium text-sm">{gt`Create your Telegram bot`}</span>
            <span className="text-muted-foreground text-2xs">
              {gt`Step 1 of 3 · Create the bot with @BotFather`}
            </span>
          </div>
        </div>
        <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-xs">
          <li>
            {gt`Open Telegram and message @BotFather.`}
            <a
              href="https://t.me/BotFather"
              target="_blank"
              rel="noreferrer"
              className="ml-2 inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
            >
              {gt`Open @BotFather`}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          </li>
          <li>{gt`Send /newbot and follow the prompts to choose a name and username.`}</li>
          <li>
            {gt`Copy the bot token BotFather sends you. Keep it private; Chaos stores it write-only.`}
          </li>
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            data-testid="bot-telegram-continue"
            onClick={() => setStep("connect")}
          >
            {gt`I have the token`}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3"
      data-testid="bot-telegram-connect"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-2xs">
          {gt`Step 2 of 3 · Connect the token`}
        </span>
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          data-testid="bot-telegram-walkthrough-back"
          disabled={working}
          onClick={() => setStep("walkthrough")}
        >
          {gt`BotFather steps`}
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="bot-connector-account-id">{gt`Account ID`}</Label>
        <Input
          id="bot-connector-account-id"
          size="compact"
          value={accountId}
          disabled={working}
          onChange={(event) => {
            setLocalError(null);
            onAccountIdChange(event.currentTarget.value);
          }}
          placeholder="my-telegram-bot"
          aria-label={gt`Connector account ID`}
          data-testid="bot-connector-account-id"
        />
        <p className="text-muted-foreground text-2xs">
          {gt`Short label used in the webhook URL path.`}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="bot-connector-token">{gt`Bot token`}</Label>
        <Input
          id="bot-connector-token"
          size="compact"
          type="password"
          autoComplete="off"
          value={credentials.botToken}
          disabled={working}
          onChange={(event) => {
            clearValidationState();
            onCredentialChange("botToken", event.currentTarget.value);
          }}
          placeholder={gt`Paste bot token`}
          data-testid="bot-connector-token"
        />
        <p className="text-muted-foreground text-2xs">
          {gt`Paste the token from @BotFather in Telegram. It is write-only and cleared after connecting.`}
        </p>
      </div>
      <details
        className="group rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
        data-testid="bot-connector-advanced"
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">{gt`Advanced`}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-display-name">{gt`Display name`}</Label>
            <Input
              id="bot-connector-display-name"
              size="compact"
              value={displayName}
              disabled={working}
              onChange={(event) => onDisplayNameChange(event.currentTarget.value)}
              placeholder={gt`Display name (optional)`}
              aria-label={gt`Connector display name`}
              data-testid="bot-connector-display-name"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-pairing-code">{gt`Pairing code`}</Label>
            <Input
              id="bot-connector-pairing-code"
              size="compact"
              value={pairingCode}
              disabled={working}
              onChange={(event) => onPairingCodeChange(event.currentTarget.value)}
              placeholder={gt`Pairing code (optional)`}
              aria-label={gt`Connector pairing code`}
              data-testid="bot-connector-pairing-code"
            />
            <p className="text-muted-foreground text-2xs">
              {gt`Send this code to your bot from Telegram to pair the owner account.`}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-allowed-senders">{gt`Allowed sender IDs`}</Label>
            <Input
              id="bot-connector-allowed-senders"
              size="compact"
              value={allowedSenderIds}
              disabled={working}
              onChange={(event) => onAllowedSenderIdsChange(event.currentTarget.value)}
              placeholder={gt`Allowed sender IDs (comma separated)`}
              aria-label={gt`Connector allowed sender IDs`}
              data-testid="bot-connector-allowed-senders"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-api-base">{gt`API base URL`}</Label>
            <Input
              id="bot-connector-api-base"
              size="compact"
              value={credentials.apiBaseUrl}
              disabled={working}
              onChange={(event) => onCredentialChange("apiBaseUrl", event.currentTarget.value)}
              placeholder={gt`Optional API base URL`}
              data-testid="bot-connector-api-base"
            />
          </div>
        </div>
      </details>
      {verifiedLabel !== null && verifiedLabel.token === token ? (
        <Alert variant="success" size="compact" data-testid="bot-telegram-verified">
          <AlertDescription>
            {gt`Verified Telegram bot ${{ bot: verifiedLabel.label }}.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {validationUnavailable !== null && validationUnavailable.token === token ? (
        <Alert variant="warning" size="compact" data-testid="bot-telegram-validation-unavailable">
          <AlertDescription>
            <span>{gt`Token validation is unavailable on this host.`}</span>
            {validationUnavailable.message.trim().length > 0 ? (
              <span className="block break-words text-2xs">{validationUnavailable.message}</span>
            ) : null}
            <span className="block text-2xs">
              {gt`You can still connect using the normal host path without clearing any existing webhook.`}
            </span>
          </AlertDescription>
        </Alert>
      ) : null}
      {webhookConflict !== null && webhookConflict.token === token ? (
        <Alert variant="warning" size="compact" data-testid="bot-telegram-webhook-conflict">
          <CircleAlertIcon />
          <AlertTitle>{gt`Telegram webhook already set`}</AlertTitle>
          <AlertDescription>
            <span>
              {webhookConflict.botLabel !== null && webhookConflict.botLabel.trim().length > 0
                ? gt`${{ bot: webhookConflict.botLabel }} already points Telegram to ${{ url: webhookConflict.webhookUrl }}.`
                : gt`This Telegram bot already points to ${{ url: webhookConflict.webhookUrl }}.`}
            </span>
            <span className="block text-2xs">
              {gt`Chaos must delete that webhook before it can receive messages here.`}
            </span>
            <label className="mt-1 flex cursor-pointer items-start gap-2 text-xs">
              <Checkbox
                checked={webhookOptIn}
                disabled={working}
                data-testid="bot-telegram-webhook-optin"
                onCheckedChange={(checked) => setWebhookOptIn(checked)}
              />
              <span>{gt`I understand: delete the existing Telegram webhook and continue.`}</span>
            </label>
          </AlertDescription>
        </Alert>
      ) : null}
      {localError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-telegram-validation-error">
          <AlertDescription>{localError}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={working || accountId.trim().length === 0}
          data-testid="bot-connector-submit"
          onClick={() => void requestConnect()}
        >
          {busy === "connect" || validating ? <Spinner size="xs" /> : <PlugIcon />}
          {gt`Connect`}
        </Button>
        {validationUnavailable !== null && validationUnavailable.token === token ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={working}
            data-testid="bot-telegram-connect-without-validation"
            onClick={connectWithoutValidation}
          >
            {gt`Connect without validating`}
          </Button>
        ) : null}
        {webhookConflict !== null && webhookConflict.token === token ? (
          <Button
            type="button"
            size="sm"
            variant="destructive-outline"
            disabled={working || !webhookOptIn}
            data-testid="bot-telegram-delete-webhook"
            onClick={() => void deleteWebhookAndConnect()}
          >
            {gt`Delete webhook and continue`}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={working}
          data-testid="bot-connector-reset"
          onClick={resetLocal}
        >
          {gt`Reset`}
        </Button>
      </div>
    </div>
  );
}
