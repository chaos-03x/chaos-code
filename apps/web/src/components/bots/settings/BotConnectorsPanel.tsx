import type { BotConnectorCredentials } from "@t3tools/contracts/rpc";
import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { botConnectorStatusLabel } from "@t3tools/client-runtime/bots";
import { msg, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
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
import {
  useBotsStore,
  type BotConnectorAccountView,
  type BotsControllerState,
} from "../useBotsController";

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

function connectorStatusVariant(
  status: BotConnectorAccountView["status"],
): "success" | "secondary" | "error" {
  switch (status) {
    case "paired":
      return "success";
    case "configured":
    case "disconnected":
    case "revoked":
      return "secondary";
    case "error":
      return "error";
  }
}

/** App-first catalog; batch 3 can extend this list without changing the add-flow shell. */
export const BOT_CONNECTOR_APPS = [
  {
    platform: "telegram",
    label: msg("Telegram"),
    description: msg("Chat with your Bot from Telegram."),
    setupHint: msg("Create a bot with @BotFather and paste its token here."),
  },
  {
    platform: "lark",
    label: msg("Lark"),
    description: msg("Connect a Lark app and receive events by webhook."),
    setupHint: msg("Paste the Lark app credentials and verification token."),
  },
] as const;

export interface BotConnectorCredentialFields {
  readonly botToken: string;
  readonly apiBaseUrl: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly verificationToken: string;
  readonly signingSecret: string;
}

export const EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS: BotConnectorCredentialFields = {
  botToken: "",
  apiBaseUrl: "",
  appId: "",
  appSecret: "",
  verificationToken: "",
  signingSecret: "",
};

/** Maps the form's secret fields to the write-only credentials payload; blank fields are omitted. */
export function buildBotConnectorCredentials(
  platform: BotConnectorPlatform,
  fields: BotConnectorCredentialFields,
): BotConnectorCredentials | undefined {
  const trim = (value: string) => value.trim();
  if (platform === "telegram") {
    const botToken = trim(fields.botToken);
    const apiBaseUrl = trim(fields.apiBaseUrl);
    if (botToken.length === 0 && apiBaseUrl.length === 0) return undefined;
    return {
      ...(botToken.length === 0 ? {} : { botToken }),
      ...(apiBaseUrl.length === 0 ? {} : { apiBaseUrl }),
    };
  }
  const appId = trim(fields.appId);
  const appSecret = trim(fields.appSecret);
  const verificationToken = trim(fields.verificationToken);
  const signingSecret = trim(fields.signingSecret);
  if (
    appId.length === 0 &&
    appSecret.length === 0 &&
    verificationToken.length === 0 &&
    signingSecret.length === 0
  ) {
    return undefined;
  }
  return {
    ...(appId.length === 0 ? {} : { appId }),
    ...(appSecret.length === 0 ? {} : { appSecret }),
    ...(verificationToken.length === 0 ? {} : { verificationToken }),
    ...(signingSecret.length === 0 ? {} : { signingSecret }),
  };
}

/** Keeps non-secret form fields (appId, base URL) but wipes every write-only secret. */
export function clearBotConnectorSecretFields(
  fields: BotConnectorCredentialFields,
): BotConnectorCredentialFields {
  return {
    ...fields,
    botToken: "",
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
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  const connectorScopeKey = `${botId}:${draftEnvironmentId ?? ""}`;
  const [syncedConnectorScopeKey, setSyncedConnectorScopeKey] = useState(connectorScopeKey);
  const resetForm = () => {
    setAccountId("");
    setDisplayName("");
    setPairingCode("");
    setAllowedSenderIds("");
    setCredentials(EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS);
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
      credentials.appId.trim().length > 0 ||
      credentials.appSecret.trim().length > 0 ||
      credentials.verificationToken.trim().length > 0 ||
      credentials.signingSecret.trim().length > 0 ||
      credentials.apiBaseUrl.trim().length > 0);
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
    if (platform === "lark") {
      const missingAppId = credentials.appId.trim().length === 0;
      const missingAppSecret = credentials.appSecret.trim().length === 0;
      const missingVerification = credentials.verificationToken.trim().length === 0;
      if (missingAppId || missingAppSecret || missingVerification) {
        setAppIdMissing(missingAppId);
        setAppSecretMissing(missingAppSecret);
        setVerificationMissing(missingVerification);
        setError(gt`App ID, App secret and verification token are required for Lark.`);
        return;
      }
    }
    setAppIdMissing(false);
    setAppSecretMissing(false);
    setVerificationMissing(false);
    const senderIds = allowedSenderIds
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const nextCredentials = buildBotConnectorCredentials(platform, credentials);
    setBusy("connect");
    setError(null);
    await useBotsStore
      .getState()
      .connectConnector(botId, {
        platform,
        accountId: nextAccountId,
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
        resetForm();
        setAddPlatform(null);
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const webhookOrigin = typeof window === "undefined" ? "" : window.location.origin;
  const larkWebhook = addPlatform === "lark" ? larkWebhookUrl(accountId, webhookOrigin) : "";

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
        <ul className="flex flex-col gap-2" data-testid="bot-connector-apps">
          {BOT_CONNECTOR_APPS.map((app) => {
            const accounts = controller.connectors.filter(
              (account) => account.platform === app.platform,
            );
            const connectedCount = accounts.filter(
              (account) => account.status === "paired" || account.status === "configured",
            ).length;
            return (
              <li
                key={app.platform}
                data-testid={`bot-connector-app-${app.platform}`}
                className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
              >
                <div className="flex items-start gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <PlugIcon aria-hidden className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-sm">{m(app.label)}</span>
                      {connectedCount > 0 ? (
                        <Badge size="sm" variant="success">
                          {gt`${{ count: connectedCount }} connected`}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="text-muted-foreground text-2xs">{m(app.description)}</span>
                  </div>
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    disabled={busy !== null}
                    data-testid={`bot-connector-add-${app.platform}`}
                    onClick={() => void openAddFlow(app.platform)}
                  >
                    {accounts.length === 0 ? gt`Connect` : gt`Add account`}
                    <ChevronRightIcon />
                  </Button>
                </div>
                {accounts.length > 0 ? (
                  <ul className="flex flex-col gap-1 border-border/60 border-t pt-2">
                    {accounts.map((account) => (
                      <li
                        key={account.accountId}
                        data-testid={`bot-connector-${account.accountId}`}
                        className="flex flex-wrap items-center gap-2 rounded-md px-1 py-1"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block truncate font-medium">
                            {account.displayName || account.externalAccountId}
                          </span>
                          <span className="block truncate text-muted-foreground text-2xs">
                            {account.accountId}
                          </span>
                        </div>
                        <Badge size="sm" variant={connectorStatusVariant(account.status)}>
                          {botConnectorStatusLabel(account.status)}
                        </Badge>
                        {account.status === "paired" || account.status === "configured" ? (
                          <Button
                            type="button"
                            size="micro"
                            variant="outline"
                            disabled={busy !== null}
                            onClick={() => void disconnect(account)}
                          >
                            {gt`Disconnect`}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-muted-foreground text-2xs">
                    {gt`No ${{ app: m(app.label) }} account connected yet.`}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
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
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-connector-account-id">{gt`Account ID`}</Label>
            <Input
              id="bot-connector-account-id"
              size="compact"
              value={accountId}
              disabled={busy !== null}
              onChange={(event) => setAccountId(event.currentTarget.value)}
              placeholder={activeApp.platform === "lark" ? "my-lark-bot" : "my-telegram-bot"}
              aria-label={gt`Connector account ID`}
              data-testid="bot-connector-account-id"
            />
            <p className="text-muted-foreground text-2xs">
              {gt`Short label used in the webhook URL path.`}
            </p>
          </div>

          {activeApp.platform === "telegram" ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-connector-token">{gt`Bot token`}</Label>
              <Input
                id="bot-connector-token"
                size="compact"
                type="password"
                autoComplete="off"
                value={credentials.botToken}
                disabled={busy !== null}
                onChange={(event) => updateCredential("botToken", event.currentTarget.value)}
                placeholder={gt`Paste bot token`}
                data-testid="bot-connector-token"
              />
              <p className="text-muted-foreground text-2xs">
                {gt`Create a bot with @BotFather and paste its token here.`}
              </p>
            </div>
          ) : (
            <>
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
            </>
          )}

          {activeApp.platform === "lark" && larkWebhook.length > 0 ? (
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
                <Label htmlFor="bot-connector-allowed-senders">{gt`Allowed sender IDs`}</Label>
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
              {activeApp.platform === "telegram" ? (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="bot-connector-api-base">{gt`API base URL`}</Label>
                  <Input
                    id="bot-connector-api-base"
                    size="compact"
                    value={credentials.apiBaseUrl}
                    disabled={busy !== null}
                    onChange={(event) => updateCredential("apiBaseUrl", event.currentTarget.value)}
                    placeholder={gt`Optional API base URL`}
                    data-testid="bot-connector-api-base"
                  />
                </div>
              ) : (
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
              )}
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
          </div>
        </div>
      )}
    </section>
  );
}

export const BotConnectorsPanel = ConnectorsPanel;
