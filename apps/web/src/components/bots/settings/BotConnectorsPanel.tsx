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
  GlobeIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import { SettingsItemRow } from "../../settings/SettingsItemRow";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import {
  formatBotIntegrationLabel,
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
  type BotStatusTone,
} from "../botPanelPrimitives";
import {
  useBotsSelector,
  useBotsStore,
  type BotConnectorAccountView,
  type BotsControllerState,
} from "../useBotsController";
import {
  BOT_CONNECTOR_APPS,
  BotAppCatalog,
  botConnectorAccountPresentation,
  type BotConnectorAccountPresentation,
} from "./BotAppCatalog";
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

function connectorStatusTone(variant: BotConnectorAccountPresentation["variant"]): BotStatusTone {
  if (variant === "success") return "success";
  if (variant === "warning") return "warning";
  if (variant === "error") return "destructive";
  return "muted";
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

const WEBHOOK_ORIGIN_PATTERN = /^https?:\/\//i;

export function resolveWebhookOrigin(
  environmentHttpBaseUrl: string | null | undefined,
  windowOrigin: string | null | undefined,
): string {
  for (const candidate of [environmentHttpBaseUrl, windowOrigin]) {
    const trimmed = candidate?.trim() ?? "";
    if (WEBHOOK_ORIGIN_PATTERN.test(trimmed)) return trimmed.replace(/\/+$/, "");
  }
  return "";
}

function connectorDraftSnapshot(input: {
  readonly accountId: string;
  readonly displayName: string;
  readonly pairingCode: string;
  readonly allowedSenderIds: string;
  readonly credentials: BotConnectorCredentialFields;
  readonly larkRegion: LarkRegion;
  readonly larkConnectionMode: LarkConnectionMode;
}): string {
  return JSON.stringify([
    input.accountId,
    input.displayName,
    input.pairingCode,
    input.allowedSenderIds,
    input.credentials,
    input.larkRegion,
    input.larkConnectionMode,
  ]);
}

const EMPTY_CONNECTOR_DRAFT_SNAPSHOT = connectorDraftSnapshot({
  accountId: "",
  displayName: "",
  pairingCode: "",
  allowedSenderIds: "",
  credentials: EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  larkRegion: "feishu",
  larkConnectionMode: "long_connection",
});

function accountConfigString(account: BotConnectorAccountView, key: string): string {
  const value = account.config[key];
  return typeof value === "string" ? value.trim() : "";
}

function accountAllowedSenderIds(account: BotConnectorAccountView): string {
  const value = account.config.allowedSenderIds;
  if (!Array.isArray(value)) return "";
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .join(", ");
}

function accountLarkRegion(account: BotConnectorAccountView): LarkRegion | null {
  const value = account.lark?.region ?? account.config.region;
  return value === "feishu" || value === "lark" ? value : null;
}

function accountLarkConnectionMode(account: BotConnectorAccountView): LarkConnectionMode | null {
  const value = account.lark?.connectionMode ?? account.config.connectionMode;
  return value === "long_connection" || value === "webhook" ? value : null;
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
  const [catalogOpen, setCatalogOpen] = useState(false);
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
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [draftBaseline, setDraftBaseline] = useState<string | null>(null);
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(draftEnvironmentId);
  const scopeLabel = useBotsSelector((state) =>
    draftEnvironmentId === null
      ? undefined
      : state.machines.find((machine) => machine.environmentId === draftEnvironmentId)?.label,
  );
  const connectorScopeKey = `${botId}:${draftEnvironmentId ?? ""}`;
  const [syncedConnectorScopeKey, setSyncedConnectorScopeKey] = useState(connectorScopeKey);
  const resetForm = () => {
    setEditingAccountId(null);
    setDraftBaseline(null);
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
  const draftSnapshot = connectorDraftSnapshot({
    accountId,
    displayName,
    pairingCode,
    allowedSenderIds,
    credentials,
    larkRegion,
    larkConnectionMode,
  });
  const draftDirty =
    addPlatform !== null && draftSnapshot !== (draftBaseline ?? EMPTY_CONNECTOR_DRAFT_SNAPSHOT);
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

  const openEditFlow = async (account: BotConnectorAccountView) => {
    if (busy !== null) return;
    if (draftDirty && !(await confirmAction(gt`Discard unsaved connector setup?`))) return;
    resetForm();
    const nextRegion = accountLarkRegion(account) ?? "feishu";
    const nextMode = accountLarkConnectionMode(account) ?? "long_connection";
    const nextAllowedSenderIds = accountAllowedSenderIds(account);
    const nextDisplayName = account.displayName ?? "";
    const nextCredentials: BotConnectorCredentialFields = {
      ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
      appId: accountConfigString(account, "appId"),
      apiBaseUrl: accountConfigString(account, "apiBaseUrl"),
      botUserId: accountConfigString(account, "botUserId"),
      botUsername: accountConfigString(account, "botUsername"),
    };
    setAddPlatform(account.platform);
    setEditingAccountId(account.accountId);
    setAccountId(account.accountId);
    setDisplayName(nextDisplayName);
    setAllowedSenderIds(nextAllowedSenderIds);
    setCredentials(nextCredentials);
    setLarkRegion(nextRegion);
    setLarkConnectionMode(nextMode);
    if (account.platform === "lark") setLarkManualOpen(true);
    setDraftBaseline(
      connectorDraftSnapshot({
        accountId: account.accountId,
        displayName: nextDisplayName,
        pairingCode: "",
        allowedSenderIds: nextAllowedSenderIds,
        credentials: nextCredentials,
        larkRegion: nextRegion,
        larkConnectionMode: nextMode,
      }),
    );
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
    const nextAccountId = editingAccountId ?? accountId.trim();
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

  const webhookOrigin = resolveWebhookOrigin(
    environmentHttpBaseUrl,
    globalThis.window?.location?.origin,
  );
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
  const visibleAccounts = controller.connectors.filter((account) => account.status !== "revoked");

  return (
    <BotPanelSection
      data-testid="bot-connectors-panel"
      title={gt`Connectors`}
      showHeading={false}
      className="flex flex-col gap-2"
    >
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-connector-error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {activeApp === null ? (
        <>
          <div className="flex min-h-8 items-center justify-end gap-1">
            {visibleAccounts.length > 0 ? (
              <BotStatusDotText tone="muted" className="shrink-0 tabular-nums">
                {visibleAccounts.length}
              </BotStatusDotText>
            ) : null}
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
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="bot-connectors-add"
              disabled={busy !== null}
              onClick={() => setCatalogOpen(true)}
            >
              <PlusIcon aria-hidden />
              {gt`Add app`}
            </Button>
          </div>
          {visibleAccounts.length === 0 ? (
            <Empty size="compact" className="min-h-0" data-testid="bot-connectors-empty">
              <EmptyHeader>
                <EmptyTitle>{gt`No connected apps`}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <BotPanelList data-testid="bot-connector-accounts">
              {visibleAccounts.map((account) => {
                const app = BOT_CONNECTOR_APPS.find((item) => item.platform === account.platform);
                const presentation = botConnectorAccountPresentation(account, m);
                const Icon =
                  account.platform === "telegram"
                    ? MessageCircleIcon
                    : account.platform === "lark" || account.platform === "slack"
                      ? MessagesSquareIcon
                      : GlobeIcon;
                const name = account.displayName || account.externalAccountId;
                const detailText = [
                  app === undefined ? formatBotIntegrationLabel(account.platform) : m(app.label),
                  account.accountId,
                  ...presentation.details,
                ].join(" · ");
                if (draftEnvironmentId === null) {
                  return (
                    <div
                      key={account.accountId}
                      data-slot="settings-row"
                      data-testid={`bot-connector-${account.accountId}`}
                      className="min-w-0 px-2.5 py-2"
                    >
                      <h3 className="truncate font-medium text-sm">{name}</h3>
                      <p className="truncate text-muted-foreground text-xs">
                        <BotStatusDotText
                          tone={connectorStatusTone(presentation.variant)}
                          dot
                          className="me-1.5 align-middle"
                          data-testid={`bot-connector-status-badge-${account.accountId}`}
                        >
                          {presentation.label}
                        </BotStatusDotText>
                        {detailText}
                      </p>
                    </div>
                  );
                }
                return (
                  <div key={account.accountId} data-testid={`bot-connector-${account.accountId}`}>
                    <SettingsItemRow
                      environmentId={draftEnvironmentId}
                      settingPath={`bot.connectors.${account.accountId}`}
                      icon={<Icon />}
                      name={name}
                      detail={
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{detailText}</span>
                          <BotStatusDotText
                            tone={connectorStatusTone(presentation.variant)}
                            dot
                            className="shrink-0"
                            data-testid={`bot-connector-status-badge-${account.accountId}`}
                          >
                            {presentation.label}
                          </BotStatusDotText>
                        </span>
                      }
                      enabled={presentation.connected}
                      readOnly={busy !== null}
                      onEnabledChange={(enabled) => {
                        if (enabled) void openEditFlow(account);
                        else void disconnect(account);
                      }}
                      onEdit={() => void openEditFlow(account)}
                      onRemove={() => void disconnect(account)}
                    />
                  </div>
                );
              })}
            </BotPanelList>
          )}
        </>
      ) : (
        <div
          className="flex flex-col gap-3"
          data-testid="bot-connector-add-flow"
          data-platform={activeApp.platform}
          data-editing-account={editingAccountId ?? undefined}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              data-testid="bot-connector-back"
              disabled={busy !== null}
              onClick={() => void closeAddFlow()}
            >
              <ArrowLeftIcon />
              {gt`Connectors`}
            </Button>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium text-sm">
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
              onAccountIdChange={editingAccountId === null ? setAccountId : () => undefined}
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
                <div className="flex flex-col gap-1.5">
                  <span className="text-muted-foreground text-2xs">{gt`Manual setup`}</span>
                  <BotSegmentedChoice<LarkRegion>
                    ariaLabel={gt`Lark region`}
                    value={larkRegion}
                    disabled={busy !== null}
                    options={[
                      { value: "feishu", label: gt`Feishu`, dataTestId: "bot-lark-region-feishu" },
                      { value: "lark", label: gt`Lark`, dataTestId: "bot-lark-region-lark" },
                    ]}
                    onValueChange={(next) => setLarkRegion(next)}
                  />
                  <BotSegmentedChoice<LarkConnectionMode>
                    ariaLabel={gt`Lark connection mode`}
                    value={larkConnectionMode}
                    disabled={busy !== null}
                    options={[
                      {
                        value: "long_connection",
                        label: gt`Long connection`,
                        dataTestId: "bot-lark-mode-long-connection",
                      },
                      {
                        value: "webhook",
                        label: gt`Webhook (legacy)`,
                        dataTestId: "bot-lark-mode-webhook",
                      },
                    ]}
                    onValueChange={(next) => {
                      setLarkConnectionMode(next);
                      setVerificationMissing(false);
                    }}
                  />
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
                    readOnly={editingAccountId !== null}
                    disabled={busy !== null}
                    onChange={(event) => {
                      if (editingAccountId === null) setAccountId(event.currentTarget.value);
                    }}
                    placeholder="my-lark-bot"
                    aria-label={gt`Connector account ID`}
                    data-testid="bot-connector-account-id"
                  />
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
                        variant="ghost-muted"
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
                <details className="group text-xs" data-testid="bot-connector-advanced">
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
                    variant="ghost-muted"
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
              onAccountIdChange={editingAccountId === null ? setAccountId : () => undefined}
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
              onAccountIdChange={editingAccountId === null ? setAccountId : () => undefined}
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
      <BotAppCatalog
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        accounts={controller.connectors}
        busy={busy}
        environmentId={draftEnvironmentId}
        scopeLabel={scopeLabel}
        onOpenConnector={(platform) => void openAddFlow(platform)}
      />
    </BotPanelSection>
  );
}

export const BotConnectorsPanel = ConnectorsPanel;
