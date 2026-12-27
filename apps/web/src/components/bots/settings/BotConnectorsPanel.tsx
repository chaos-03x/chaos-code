import type { BotConnectorCredentials } from "@t3tools/contracts/rpc";
import type { BotConnectorPlatform, LarkConnectionMode, LarkRegion } from "@t3tools/contracts/bots";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CopyIcon,
  PlugIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import { Alert, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";
import {
  useBotsSelector,
  useBotsStore,
  type BotConnectorAccountView,
  type BotsControllerState,
} from "../useBotsController";
import { BOT_CONNECTOR_APPS, BotAppCatalog } from "./BotAppCatalog";
import { BotDiscordSetup } from "./BotDiscordSetup";
import { BotLarkQrSetup } from "./BotLarkQrSetup";
import { BotSlackSetup } from "./BotSlackSetup";
import { BotTelegramSetup, type BotTelegramPairingInstructions } from "./BotTelegramSetup";

export { BOT_CONNECTOR_APPS };

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

export interface BotConnectorCredentialFields {
  readonly botToken: string;
  readonly appToken: string;
  readonly apiBaseUrl: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly verificationToken: string;
  readonly signingSecret: string;
  readonly botUserId: string;
  readonly botUsername: string;
}

export const EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS: BotConnectorCredentialFields = {
  botToken: "",
  appToken: "",
  apiBaseUrl: "",
  appId: "",
  appSecret: "",
  verificationToken: "",
  signingSecret: "",
  botUserId: "",
  botUsername: "",
};

/** Maps the form's secret fields to the write-only credentials payload; blank fields are omitted. */
export function buildBotConnectorCredentials(
  platform: BotConnectorPlatform,
  fields: BotConnectorCredentialFields,
  options?: { readonly larkConnectionMode?: LarkConnectionMode },
): BotConnectorCredentials | undefined {
  const trim = (value: string) => value.trim();
  const apiBaseUrl = trim(fields.apiBaseUrl);
  if (platform === "telegram") {
    const botToken = trim(fields.botToken);
    if (botToken.length === 0 && apiBaseUrl.length === 0) return undefined;
    return {
      ...(botToken.length === 0 ? {} : { botToken }),
      ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
    };
  }
  if (platform === "slack") {
    const appToken = trim(fields.appToken);
    const botToken = trim(fields.botToken);
    const botUserId = trim(fields.botUserId);
    const botUsername = trim(fields.botUsername);
    if (
      appToken.length === 0 &&
      botToken.length === 0 &&
      botUserId.length === 0 &&
      botUsername.length === 0 &&
      apiBaseUrl.length === 0
    ) {
      return undefined;
    }
    return {
      ...(appToken.length === 0 ? {} : { appToken }),
      ...(botToken.length === 0 ? {} : { botToken }),
      ...(botUserId.length === 0 ? {} : { botUserId }),
      ...(botUsername.length === 0 ? {} : { botUsername }),
      ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
    };
  }
  if (platform === "discord") {
    const botToken = trim(fields.botToken);
    if (botToken.length === 0 && apiBaseUrl.length === 0) return undefined;
    return {
      ...(botToken.length === 0 ? {} : { botToken }),
      ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
    };
  }
  const appId = trim(fields.appId);
  const appSecret = trim(fields.appSecret);
  const longConnection = options?.larkConnectionMode === "long_connection";
  const verificationToken = longConnection ? "" : trim(fields.verificationToken);
  const signingSecret = longConnection ? "" : trim(fields.signingSecret);
  if (
    appId.length === 0 &&
    appSecret.length === 0 &&
    verificationToken.length === 0 &&
    signingSecret.length === 0 &&
    apiBaseUrl.length === 0
  ) {
    return undefined;
  }
  return {
    ...(appId.length === 0 ? {} : { appId }),
    ...(appSecret.length === 0 ? {} : { appSecret }),
    ...(verificationToken.length === 0 ? {} : { verificationToken }),
    ...(signingSecret.length === 0 ? {} : { signingSecret }),
    ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
  };
}

/** Keeps non-secret form fields (appId, base URL) but wipes every write-only secret. */
export function clearBotConnectorSecretFields(
  fields: BotConnectorCredentialFields,
): BotConnectorCredentialFields {
  return {
    ...fields,
    botToken: "",
    appToken: "",
    appSecret: "",
    verificationToken: "",
    signingSecret: "",
  };
}

export function larkWebhookPath(accountId: string): string {
  const trimmed = accountId.trim();
  if (trimmed.length === 0) return "";
  return `/bot-connectors/lark/webhook/${encodeURIComponent(trimmed)}`;
}

export function larkWebhookUrl(accountId: string, origin: string): string {
  const path = larkWebhookPath(accountId);
  if (path.length === 0) return "";
  const base = origin.trim().replace(/\/+$/, "");
  return base.length === 0 ? path : `${base}${path}`;
}

export function ConnectorsPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard, isCopied: webhookCopied } = useCopyToClipboard({ timeout: 2000 });
  const [addPlatform, setAddPlatform] = useState<BotConnectorPlatform | null>(null);
  const [telegramPairing, setTelegramPairing] = useState<BotTelegramPairingInstructions | null>(
    null,
  );
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [credentials, setCredentials] = useState<BotConnectorCredentialFields>(
    EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [appIdMissing, setAppIdMissing] = useState(false);
  const [appSecretMissing, setAppSecretMissing] = useState(false);
  const [verificationMissing, setVerificationMissing] = useState(false);
  const [larkManualOpen, setLarkManualOpen] = useState(false);
  const [larkRegion, setLarkRegion] = useState<LarkRegion>("feishu");
  const [larkConnectionMode, setLarkConnectionMode] =
    useState<LarkConnectionMode>("long_connection");
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  const scopeLabel = useBotsSelector((state) =>
    draftEnvironmentId === null
      ? undefined
      : state.machines.find((machine) => machine.environmentId === draftEnvironmentId)?.label,
  );
  const connectorScopeKey = `${botId}:${draftEnvironmentId ?? ""}`;
  const [syncedConnectorScopeKey, setSyncedConnectorScopeKey] = useState(connectorScopeKey);
  const resetForm = () => {
    setAccountId("");
    setDisplayName("");
    setPairingCode("");
    setAllowedSenderIds("");
    setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
    setTelegramPairing(null);
    setLarkManualOpen(false);
    setLarkRegion("feishu");
    setLarkConnectionMode("long_connection");
    setError(null);
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
  };
  const draftDirty =
    addPlatform !== null &&
    (accountId.trim().length > 0 ||
      displayName.trim().length > 0 ||
      pairingCode.trim().length > 0 ||
      allowedSenderIds.trim().length > 0 ||
      credentials.botToken.trim().length > 0 ||
      credentials.appToken.trim().length > 0 ||
      credentials.appId.trim().length > 0 ||
      credentials.appSecret.trim().length > 0 ||
      credentials.verificationToken.trim().length > 0 ||
      credentials.signingSecret.trim().length > 0 ||
      credentials.apiBaseUrl.trim().length > 0 ||
      credentials.botUserId.trim().length > 0 ||
      credentials.botUsername.trim().length > 0);
  useBotDraftRegistration({
    environmentId: draftEnvironmentId,
    botId,
    kind: "connector",
    dirty: draftDirty,
  });
  useBotDraftDiscard(draftEnvironmentId, botId, () => {
    resetForm();
    setAddPlatform(null);
  });

  if (connectorScopeKey !== syncedConnectorScopeKey) {
    setSyncedConnectorScopeKey(connectorScopeKey);
    setAddPlatform(null);
    resetForm();
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted connector accounts from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadConnectors(botId);
  }, [botId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears write-only secrets from memory when the connector panel unmounts
  useEffect(() => {
    return () => setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
  }, []);

  const updateCredential = (key: keyof BotConnectorCredentialFields, value: string) => {
    setCredentials((current) => ({ ...current, [key]: value }));
    const filled = value.trim().length > 0;
    if (key === "appId" && filled) setAppIdMissing(false);
    if (key === "appSecret" && filled) setAppSecretMissing(false);
    if (key === "verificationToken" && filled) setVerificationMissing(false);
  };

  const openAddFlow = async (platform: BotConnectorPlatform) => {
    if (busy !== null) return;
    if (draftDirty && !(await confirmAction(gt`Discard unsaved connector setup?`))) return;
    resetForm();
    setAddPlatform(platform);
  };

  const closeAddFlow = async () => {
    if (busy !== null) return;
    if (draftDirty && !(await confirmAction(gt`Discard unsaved connector setup?`))) return;
    resetForm();
    setAddPlatform(null);
  };

  const resetWithConsent = async () => {
    if (busy !== null) return;
    if (draftDirty && !(await confirmAction(gt`Discard unsaved connector setup?`))) return;
    resetForm();
  };

  const connect = async () => {
    const platform = addPlatform;
    if (platform === null) return;
    const nextAccountId = accountId.trim();
    if (busy !== null) return;
    if (nextAccountId.length === 0) {
      setError(gt`Account ID is required.`);
      return;
    }
    if (platform === "telegram") {
      if (credentials.botToken.trim().length === 0) {
        setError(gt`Enter the Telegram bot token.`);
        return;
      }
    }
    if (platform === "lark") {
      const missingAppId = credentials.appId.trim().length === 0;
      const missingAppSecret = credentials.appSecret.trim().length === 0;
      const longConnection = larkConnectionMode === "long_connection";
      const missingVerification =
        !longConnection && credentials.verificationToken.trim().length === 0;
      if (missingAppId || missingAppSecret || missingVerification) {
        setAppIdMissing(missingAppId);
        setAppSecretMissing(missingAppSecret);
        setVerificationMissing(missingVerification);
        setError(
          longConnection
            ? gt`App ID and App secret are required for Lark long connection.`
            : gt`App ID, App secret and verification token are required for Lark webhook mode.`,
        );
        return;
      }
    }
    if (platform === "slack") {
      if (credentials.appToken.trim().length === 0 || credentials.botToken.trim().length === 0) {
        setError(gt`App-level token and bot token are required for Slack Socket Mode.`);
        return;
      }
    }
    if (platform === "discord" && credentials.botToken.trim().length === 0) {
      setError(gt`Bot token is required for Discord Gateway.`);
      return;
    }
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
    const senderIds = allowedSenderIds
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const nextCredentials = buildBotConnectorCredentials(platform, credentials, {
      larkConnectionMode,
    });
    setBusy("connect");
    setError(null);
    await useBotsStore
      .getState()
      .connectConnector(botId, {
        platform,
        accountId: nextAccountId,
        ...(platform === "lark" ? { region: larkRegion, connectionMode: larkConnectionMode } : {}),
        ...(displayName.trim().length === 0 ? {} : { displayName: displayName.trim() }),
        ...(pairingCode.trim().length === 0 ? {} : { pairingCode: pairingCode.trim() }),
        ...(senderIds.length === 0 ? {} : { allowedSenderIds: senderIds }),
        ...(nextCredentials === undefined ? {} : { credentials: nextCredentials }),
      })
      .then((result) => {
        if (!result.ok) {
          // Keep every field so a typo can be fixed without retyping the secrets.
          setError(result.error.message);
          return;
        }
        if (platform === "telegram") {
          const nextPairing: BotTelegramPairingInstructions = {
            accountId: nextAccountId,
            pairingCode: pairingCode.trim().length === 0 ? null : pairingCode.trim(),
            allowedSenderIds: senderIds,
          };
          resetForm();
          setTelegramPairing(nextPairing);
          return;
        }
        resetForm();
        setAddPlatform(null);
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const webhookOrigin = typeof window === "undefined" ? "" : window.location.origin;
  const larkWebhook =
    addPlatform === "lark" && larkConnectionMode === "webhook"
      ? larkWebhookUrl(accountId, webhookOrigin)
      : "";

  const switchLarkToQr = async () => {
    if (busy !== null) return;
    if (draftDirty && !(await confirmAction(gt`Discard unsaved connector setup?`))) return;
    resetForm();
  };

  const disconnect = async (account: BotConnectorAccountView) => {
    if (busy !== null) return;
    const confirmed = await confirmAction(
      gt`Disconnect ${{ account: account.displayName || account.externalAccountId }}? This stops messages from this account.`,
    );
    if (!confirmed) return;
    setBusy(`disconnect:${account.accountId}`);
    setError(null);
    const result = await useBotsStore
      .getState()
      .disconnectConnector(account.platform, account.accountId);
    if (!result.ok) setError(result.error.message);
    setBusy(null);
  };

  const activeApp =
    addPlatform === null
      ? null
      : (BOT_CONNECTOR_APPS.find((app) => app.platform === addPlatform) ?? null);

  return (
    <section
      data-testid="bot-connectors-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PlugIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Connectors`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.connectors.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh connectors`}
          disabled={busy !== null}
          onClick={() => void useBotsStore.getState().loadConnectors(botId)}
        >
          <RefreshCwIcon />
        </Button>
      </div>

      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-connector-error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {activeApp === null ? (
        <BotAppCatalog
          accounts={controller.connectors}
          busy={busy}
          environmentId={draftEnvironmentId}
          scopeLabel={scopeLabel}
          onOpenConnector={(platform) => void openAddFlow(platform)}
          onDisconnect={(account) => void disconnect(account)}
        />
      ) : (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3"
          data-testid="bot-connector-add-flow"
          data-platform={activeApp.platform}
        >
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              data-testid="bot-connector-back"
              disabled={busy !== null}
              onClick={() => void closeAddFlow()}
            >
              <ArrowLeftIcon />
              {gt`All apps`}
            </Button>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium text-xs">
                {gt`Connect ${{ app: m(activeApp.label) }}`}
              </span>
              <span className="truncate text-muted-foreground text-2xs">
                {m(activeApp.setupHint)}
              </span>
            </div>
          </div>
          {activeApp.platform === "telegram" ? (
            <BotTelegramSetup
              credentials={credentials}
              accountId={accountId}
              displayName={displayName}
              pairingCode={pairingCode}
              allowedSenderIds={allowedSenderIds}
              busy={busy}
              pairing={telegramPairing}
              onAccountIdChange={setAccountId}
              onDisplayNameChange={setDisplayName}
              onPairingCodeChange={setPairingCode}
              onAllowedSenderIdsChange={setAllowedSenderIds}
              onCredentialChange={updateCredential}
              onConnect={() => void connect()}
              onReset={() => void resetWithConsent()}
              onDone={() => void closeAddFlow()}
              onValidateToken={async (input) => {
                const result = await useBotsStore.getState().setupTelegramBot(input);
                return result.ok
                  ? { ok: true as const, value: result.value }
                  : { ok: false as const, error: { message: result.error.message } };
              }}
            />
          ) : activeApp.platform === "lark" ? (
            larkManualOpen ? (
              <div className="flex flex-col gap-2" data-testid="bot-lark-legacy-setup">
                <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 p-2.5">
                  <span className="text-muted-foreground text-2xs">
                    {gt`Manual Lark setup. Long connection needs an App ID and App secret. Legacy webhook keeps its verification token and signing secret.`}
                  </span>
                  <ToggleGroup
                    aria-label={gt`Lark region`}
                    value={[larkRegion]}
                    onValueChange={(values) => {
                      const next = values[0];
                      if (next === "feishu" || next === "lark") setLarkRegion(next);
                    }}
                  >
                    <ToggleGroupItem
                      value="feishu"
                      disabled={busy !== null}
                      data-testid="bot-lark-region-feishu"
                    >
                      {gt`Feishu`}
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="lark"
                      disabled={busy !== null}
                      data-testid="bot-lark-region-lark"
                    >
                      {gt`Lark`}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <ToggleGroup
                    aria-label={gt`Lark connection mode`}
                    value={[larkConnectionMode]}
                    onValueChange={(values) => {
                      const next = values[0];
                      if (next === "long_connection" || next === "webhook") {
                        setLarkConnectionMode(next);
                        setVerificationMissing(false);
                      }
                    }}
                  >
                    <ToggleGroupItem
                      value="long_connection"
                      disabled={busy !== null}
                      data-testid="bot-lark-mode-long-connection"
                    >
                      {gt`Long connection`}
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="webhook"
                      disabled={busy !== null}
                      data-testid="bot-lark-mode-webhook"
                    >
                      {gt`Webhook (legacy)`}
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="bot-connector-lark-app-id">
                    {gt`App ID`}
                    <span aria-hidden className="text-destructive">
                      *
                    </span>
                  </Label>
                  <Input
                    id="bot-connector-lark-app-id"
                    size="compact"
                    required
                    aria-required="true"
                    aria-invalid={appIdMissing || undefined}
                    value={credentials.appId}
                    disabled={busy !== null}
                    onChange={(event) => updateCredential("appId", event.currentTarget.value)}
                    placeholder={gt`App ID`}
                    data-testid="bot-connector-lark-app-id"
                  />
                  {appIdMissing ? (
                    <p
                      role="alert"
                      className="text-destructive text-2xs"
                      data-testid="bot-connector-lark-app-id-error"
                    >
                      {gt`App ID is required for Lark.`}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="bot-connector-lark-app-secret">
                    {gt`App secret`}
                    <span aria-hidden className="text-destructive">
                      *
                    </span>
                  </Label>
                  <Input
                    id="bot-connector-lark-app-secret"
                    size="compact"
                    type="password"
                    autoComplete="off"
                    required
                    aria-required="true"
                    aria-invalid={appSecretMissing || undefined}
                    value={credentials.appSecret}
                    disabled={busy !== null}
                    onChange={(event) => updateCredential("appSecret", event.currentTarget.value)}
                    placeholder={gt`App secret`}
                    data-testid="bot-connector-lark-app-secret"
                  />
                  {appSecretMissing ? (
                    <p
                      role="alert"
                      className="text-destructive text-2xs"
                      data-testid="bot-connector-lark-app-secret-error"
                    >
                      {gt`App secret is required for Lark.`}
                    </p>
                  ) : null}
                </div>
                {larkConnectionMode === "webhook" ? (
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="bot-connector-lark-verification">
                      {gt`Verification token`}
                      <span aria-hidden className="text-destructive">
                        *
                      </span>
                    </Label>
                    <Input
                      id="bot-connector-lark-verification"
                      size="compact"
                      type="password"
                      autoComplete="off"
                      required
                      aria-required="true"
                      aria-invalid={verificationMissing || undefined}
                      value={credentials.verificationToken}
                      disabled={busy !== null}
                      onChange={(event) =>
                        updateCredential("verificationToken", event.currentTarget.value)
                      }
                      placeholder={gt`Verification token`}
                      data-testid="bot-connector-lark-verification"
                    />
                    {verificationMissing ? (
                      <p
                        role="alert"
                        className="text-destructive text-2xs"
                        data-testid="bot-connector-lark-verification-error"
                      >
                        {gt`Verification token is required for Lark.`}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex flex-col gap-1">
                  <Label htmlFor="bot-connector-account-id">{gt`Account ID`}</Label>
                  <Input
                    id="bot-connector-account-id"
                    size="compact"
                    value={accountId}
                    disabled={busy !== null}
                    onChange={(event) => setAccountId(event.currentTarget.value)}
                    placeholder="my-lark-bot"
                    aria-label={gt`Connector account ID`}
                    data-testid="bot-connector-account-id"
                  />
                  <p className="text-muted-foreground text-2xs">
                    {larkConnectionMode === "webhook"
                      ? gt`Short label used in the webhook URL path.`
                      : gt`Short label for this Lark connection.`}
                  </p>
                </div>
                {larkWebhook.length > 0 ? (
                  <div className="flex flex-col gap-1" data-testid="bot-connector-lark-webhook">
                    <Label htmlFor="bot-connector-webhook-hint">{gt`Lark webhook URL`}</Label>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Input
                        id="bot-connector-webhook-hint"
                        size="compact"
                        font="mono"
                        readOnly
                        value={larkWebhook}
                        aria-label={gt`Lark webhook URL`}
                        data-testid="bot-connector-webhook-hint"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        data-testid="bot-connector-copy-webhook"
                        onClick={() => copyToClipboard(larkWebhook, undefined)}
                      >
                        {webhookCopied ? <CheckIcon /> : <CopyIcon />}
                        {webhookCopied ? gt`Copied` : gt`Copy`}
                      </Button>
                    </div>
                  </div>
                ) : null}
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
                        disabled={busy !== null}
                        onChange={(event) => setDisplayName(event.currentTarget.value)}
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
                        disabled={busy !== null}
                        onChange={(event) => setPairingCode(event.currentTarget.value)}
                        placeholder={gt`Pairing code (optional)`}
                        aria-label={gt`Connector pairing code`}
                        data-testid="bot-connector-pairing-code"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="bot-connector-allowed-senders">
                        {gt`Allowed sender IDs`}
                      </Label>
                      <Input
                        id="bot-connector-allowed-senders"
                        size="compact"
                        value={allowedSenderIds}
                        disabled={busy !== null}
                        onChange={(event) => setAllowedSenderIds(event.currentTarget.value)}
                        placeholder={gt`Allowed sender IDs (comma separated)`}
                        aria-label={gt`Connector allowed sender IDs`}
                        data-testid="bot-connector-allowed-senders"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="bot-connector-api-base">{gt`API base URL (optional)`}</Label>
                      <Input
                        id="bot-connector-api-base"
                        size="compact"
                        value={credentials.apiBaseUrl}
                        disabled={busy !== null}
                        onChange={(event) =>
                          updateCredential("apiBaseUrl", event.currentTarget.value)
                        }
                        placeholder={gt`Optional API base URL`}
                        data-testid="bot-connector-api-base"
                      />
                    </div>
                    {larkConnectionMode === "webhook" ? (
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="bot-connector-lark-signing">{gt`Signing secret`}</Label>
                        <Input
                          id="bot-connector-lark-signing"
                          size="compact"
                          type="password"
                          autoComplete="off"
                          value={credentials.signingSecret}
                          disabled={busy !== null}
                          onChange={(event) =>
                            updateCredential("signingSecret", event.currentTarget.value)
                          }
                          placeholder={gt`Signing secret (optional)`}
                          data-testid="bot-connector-lark-signing"
                        />
                      </div>
                    ) : null}
                  </div>
                </details>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null || accountId.trim().length === 0}
                    data-testid="bot-connector-submit"
                    onClick={() => void connect()}
                  >
                    {busy === "connect" ? <Spinner size="xs" /> : <PlugIcon />}
                    {gt`Connect`}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    data-testid="bot-connector-reset"
                    onClick={() => void resetWithConsent()}
                  >
                    {gt`Reset`}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    data-testid="bot-lark-use-qr"
                    onClick={() => void switchLarkToQr()}
                  >
                    {gt`Use QR setup`}
                  </Button>
                </div>
              </div>
            ) : (
              <BotLarkQrSetup
                botId={botId}
                environmentId={draftEnvironmentId}
                botName={controller.selectedBot?.name}
                active={addPlatform === "lark" && !larkManualOpen}
                onManualSetup={() => setLarkManualOpen(true)}
                onAccountResolved={() => {
                  setAccountId("");
                  setDisplayName("");
                  setPairingCode("");
                  setAllowedSenderIds("");
                  setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
                  setError(null);
                }}
                startQr={async (input) => {
                  const result = await useBotsStore.getState().startLarkQr(input);
                  if (
                    !result.ok &&
                    /method|unknown|not found|unsupported/i.test(result.error.message)
                  ) {
                    setLarkRegion("feishu");
                    setLarkConnectionMode("webhook");
                  }
                  return result.ok
                    ? { ok: true as const, value: result.value }
                    : { ok: false as const, error: { message: result.error.message } };
                }}
                pollQr={async (input) => {
                  const result = await useBotsStore.getState().pollLarkQr(input);
                  return result.ok
                    ? { ok: true as const, value: result.value }
                    : { ok: false as const, error: { message: result.error.message } };
                }}
                cancelQr={async (input) => {
                  const result = await useBotsStore.getState().cancelLarkQr(input);
                  return result.ok
                    ? { ok: true as const, value: result.value }
                    : { ok: false as const, error: { message: result.error.message } };
                }}
              />
            )
          ) : activeApp.platform === "slack" ? (
            <BotSlackSetup
              credentials={credentials}
              accountId={accountId}
              displayName={displayName}
              pairingCode={pairingCode}
              allowedSenderIds={allowedSenderIds}
              busy={busy}
              onAccountIdChange={setAccountId}
              onDisplayNameChange={setDisplayName}
              onPairingCodeChange={setPairingCode}
              onAllowedSenderIdsChange={setAllowedSenderIds}
              onCredentialChange={updateCredential}
              onConnect={() => void connect()}
              onReset={() => void resetWithConsent()}
            />
          ) : (
            <BotDiscordSetup
              credentials={credentials}
              accountId={accountId}
              displayName={displayName}
              pairingCode={pairingCode}
              allowedSenderIds={allowedSenderIds}
              busy={busy}
              onAccountIdChange={setAccountId}
              onDisplayNameChange={setDisplayName}
              onPairingCodeChange={setPairingCode}
              onAllowedSenderIdsChange={setAllowedSenderIds}
              onCredentialChange={updateCredential}
              onConnect={() => void connect()}
              onReset={() => void resetWithConsent()}
            />
          )}
        </div>
      )}
    </section>
  );
}

export const BotConnectorsPanel = ConnectorsPanel;
