import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { BotConnectorAccountView } from "../useBotsController";
import {
  filterMcpCatalog,
  MCP_CATALOG_ALL_LABEL,
  MCP_CATALOG_CATEGORIES,
  MCP_CATALOG_CUSTOM_LABEL,
  MCP_CATALOG_CUSTOM_LINE,
  MCP_CATALOG_NO_MATCH,
  MCP_CATALOG_SETUP_GUIDE_LABEL,
  MCP_CATALOG_SHARED_GRANT_NOTE,
  mcpCatalogAuthDetail,
  mcpCatalogAuthLabel,
  mcpCatalogCustomMatches,
  mcpCatalogScopeCopy,
  mcpCatalogUrl,
  type McpCatalogCategory,
  type McpCatalogEntry,
  type McpCatalogScope,
} from "@t3tools/client-runtime/mcp-catalog";
import { ADDED_SIGN_IN_LIMIT_MS } from "@t3tools/client-runtime/tools-matrix";
import { offersMcpSignIn } from "@t3tools/client-runtime/tools-settings";
import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { mSource, msg, useGT, useMessages, type M } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useMcpSignInDialog } from "../../chat/McpSignInDialog";
import { useMcpCatalogServerDialog } from "../../settings/McpServerDialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";

export const BOT_CONNECTOR_APPS = [
  {
    platform: "telegram",
    label: msg("Telegram"),
    description: msg("Chat with your Bot from Telegram."),
    setupHint: msg("Create a bot with @BotFather and paste its token here."),
    keywords: ["telegram", "botfather", "chat", "messaging"],
  },
  {
    platform: "lark",
    label: msg("Lark"),
    description: msg("Connect a Feishu or Lark app over a long connection or webhook."),
    setupHint: msg("Scan a Feishu or Lark QR code or paste app credentials."),
    keywords: ["lark", "feishu", "chat", "webhook", "long connection"],
  },
  {
    platform: "slack",
    label: msg("Slack Socket Mode"),
    description: msg(
      "Run a local Slack bot over Socket Mode, separate from the remote Slack MCP app.",
    ),
    setupHint: msg("Create a Slack app with Socket Mode, then paste its app-level and bot tokens."),
    keywords: ["slack", "socket", "socket mode", "bot", "chat", "messaging", "xapp", "xoxb"],
  },
  {
    platform: "discord",
    label: msg("Discord Gateway"),
    description: msg("Run a local Discord bot over the Gateway, separate from remote MCP apps."),
    setupHint: msg("Create a Discord bot, enable Message Content, then paste its bot token."),
    keywords: ["discord", "gateway", "bot", "chat", "messaging", "intents", "guild"],
  },
] as const;

export type BotConnectorAppDefinition = (typeof BOT_CONNECTOR_APPS)[number];

export type BotConnectorStatusKind =
  | "connected"
  | "configured"
  | "connecting"
  | "reconnecting"
  | "disconnected"
  | "failed"
  | "pending_enable"
  | "pending_admin"
  | "needs_credentials"
  | "needs_permission"
  | "idle"
  | "stopped"
  | "removed"
  | "error"
  | "unavailable";

export interface BotConnectorAccountPresentation {
  readonly kind: BotConnectorStatusKind;
  readonly label: string;
  readonly variant: "success" | "secondary" | "error" | "warning";
  readonly connected: boolean;
  readonly details: ReadonlyArray<string>;
}

function connectorKindLabel(kind: BotConnectorStatusKind, resolve: M): string {
  switch (kind) {
    case "connected":
      return resolve(msg("Connected"));
    case "configured":
      return resolve(msg("Configured"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "reconnecting":
      return resolve(msg("Reconnecting"));
    case "disconnected":
      return resolve(msg("Disconnected"));
    case "failed":
      return resolve(msg("Needs attention"));
    case "pending_enable":
      return resolve(msg("Needs enable"));
    case "pending_admin":
      return resolve(msg("Needs admin approval"));
    case "needs_credentials":
      return resolve(msg("Needs credentials"));
    case "needs_permission":
      return resolve(msg("Needs permission"));
    case "idle":
      return resolve(msg("Idle"));
    case "stopped":
      return resolve(msg("Stopped"));
    case "removed":
      return resolve(msg("Removed"));
    case "error":
      return resolve(msg("Needs attention"));
    case "unavailable":
      return resolve(msg("Status unavailable"));
  }
}

const CONNECTOR_STATUS_VARIANT: Readonly<
  Record<BotConnectorStatusKind, BotConnectorAccountPresentation["variant"]>
> = {
  connected: "success",
  configured: "secondary",
  connecting: "warning",
  reconnecting: "warning",
  disconnected: "secondary",
  failed: "error",
  pending_enable: "warning",
  pending_admin: "warning",
  needs_credentials: "warning",
  needs_permission: "warning",
  idle: "secondary",
  stopped: "secondary",
  removed: "secondary",
  error: "error",
  unavailable: "secondary",
};

const CONNECTOR_CONNECTED_KINDS: ReadonlySet<BotConnectorStatusKind> = new Set(["connected"]);

function makePresentation(
  kind: BotConnectorStatusKind,
  details: ReadonlyArray<string>,
  resolve: M,
): BotConnectorAccountPresentation {
  return {
    kind,
    label: connectorKindLabel(kind, resolve),
    variant: CONNECTOR_STATUS_VARIANT[kind],
    connected: CONNECTOR_CONNECTED_KINDS.has(kind),
    details,
  };
}

const readConfigString = (config: Readonly<Record<string, unknown>>, key: string) => {
  const value = config[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
};

const readConfigStrings = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlyArray<string> => {
  const value = config[key];
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
};

const readConfigBoolean = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): boolean | null => (typeof config[key] === "boolean" ? (config[key] as boolean) : null);

function appendConfigDetails(
  details: string[],
  config: Readonly<Record<string, unknown>>,
  resolve: M,
): void {
  const owner = readConfigString(config, "ownerExternalId");
  if (owner !== null) details.push(resolve(msg`Owner paired: ${{ owner }}`));
  const pairingCode = readConfigString(config, "pairingCode");
  if (pairingCode !== null) details.push(resolve(msg("Pairing code active")));
  const allowedSenders = readConfigStrings(config, "allowedSenderIds");
  if (allowedSenders.length > 0) {
    details.push(resolve(msg`Allowed senders: ${{ senders: allowedSenders.join(", ") }}`));
  }
  const allowedGuilds = readConfigStrings(config, "allowedGuildIds");
  if (allowedGuilds.length > 0) {
    details.push(resolve(msg`Allowed guilds: ${{ guilds: allowedGuilds.join(", ") }}`));
  }
  const allowedChannels = readConfigStrings(config, "allowedChannelIds");
  if (allowedChannels.length > 0) {
    details.push(resolve(msg`Allowed channels: ${{ channels: allowedChannels.join(", ") }}`));
  }
  const allowDirect = readConfigBoolean(config, "allowDirectMessages");
  if (allowDirect !== null) {
    details.push(
      allowDirect
        ? resolve(msg("Direct messages allowed"))
        : resolve(msg("Direct messages disabled")),
    );
  }
}

function lifecyclePresentation(
  state:
    | "disconnected"
    | "idle"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "failed"
    | "stopped",
): Pick<BotConnectorAccountPresentation, "kind" | "connected"> {
  switch (state) {
    case "connected":
      return { kind: "connected", connected: true };
    case "connecting":
      return { kind: "connecting", connected: false };
    case "reconnecting":
      return { kind: "reconnecting", connected: false };
    case "failed":
      return { kind: "failed", connected: false };
    case "idle":
      return { kind: "idle", connected: false };
    case "stopped":
      return { kind: "stopped", connected: false };
    case "disconnected":
      return { kind: "disconnected", connected: false };
  }
}

function lifecycleLabel(
  state:
    | "disconnected"
    | "idle"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "failed"
    | "stopped",
  resolve: M,
): string {
  switch (state) {
    case "connected":
      return resolve(msg("Connected"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "reconnecting":
      return resolve(msg("Reconnecting"));
    case "failed":
      return resolve(msg("Failed"));
    case "idle":
      return resolve(msg("Idle"));
    case "stopped":
      return resolve(msg("Stopped"));
    case "disconnected":
      return resolve(msg("Disconnected"));
  }
}

export function botConnectorAccountPresentation(
  account: BotConnectorAccountView,
  resolve: M = mSource,
): BotConnectorAccountPresentation {
  const details: string[] = [];
  if (account.status === "revoked") {
    return makePresentation("removed", details, resolve);
  }
  if (account.status === "error") {
    return makePresentation("error", details, resolve);
  }
  if (account.platform === "lark") {
    const lark = account.lark;
    if (lark === undefined) {
      if (account.status === "paired") return makePresentation("connected", details, resolve);
      if (account.status === "configured") return makePresentation("configured", details, resolve);
      if (account.status === "disconnected") {
        return makePresentation("disconnected", details, resolve);
      }
      return makePresentation("unavailable", details, resolve);
    }
    const regionLabel = lark.region === "lark" ? resolve(msg("Lark")) : resolve(msg("Feishu"));
    const modeLabel =
      lark.connectionMode === "long_connection"
        ? resolve(msg("Long connection"))
        : resolve(msg("Webhook"));
    details.push(resolve(msg`${{ region: regionLabel }} · ${{ mode: modeLabel }}`));
    if (lark.botName !== undefined && lark.botName.trim().length > 0) {
      details.push(resolve(msg`Bot: ${{ name: lark.botName }}`));
    }
    if (lark.tenantName !== undefined && lark.tenantName.trim().length > 0) {
      details.push(resolve(msg`Organization: ${{ name: lark.tenantName }}`));
    }
    if (lark.ownerName !== undefined && lark.ownerName.trim().length > 0) {
      details.push(resolve(msg`Owner: ${{ name: lark.ownerName }}`));
    }
    if (lark.connectionMode === "long_connection") {
      const wsLabel = lifecycleLabel(lark.wsState, resolve);
      details.push(resolve(msg`Live connection: ${{ state: wsLabel }}`));
      if (lark.wsFailureReason !== undefined) {
        const reason =
          lark.wsFailureReason === "auth_error"
            ? resolve(msg("Sign-in failed"))
            : lark.wsFailureReason === "config_error"
              ? resolve(msg("Configuration error"))
              : resolve(msg("Connection failed"));
        details.push(
          lark.wsFailureDetail !== undefined && lark.wsFailureDetail.trim().length > 0
            ? resolve(msg`${{ reason: reason }}: ${{ detail: lark.wsFailureDetail }}`)
            : reason,
        );
      }
      if (lark.groupMsgStatus === "missing") {
        details.push(resolve(msg("Group messages are not enabled")));
      }
      if (lark.canSendReplies === false) {
        details.push(resolve(msg("The app cannot send replies yet")));
      }
      appendConfigDetails(details, account.config, resolve);
      if (lark.appEnabled === false) return makePresentation("pending_enable", details, resolve);
      if (lark.groupMsgStatus === "pending_admin") {
        return makePresentation("pending_admin", details, resolve);
      }
      if (account.status === "disconnected") {
        return makePresentation("disconnected", details, resolve);
      }
      if (account.status === "configured") {
        return makePresentation("configured", details, resolve);
      }
      if (lark.wsState === "failed") return makePresentation("failed", details, resolve);
      if (lark.wsState === "reconnecting")
        return makePresentation("reconnecting", details, resolve);
      if (lark.wsState === "connecting") return makePresentation("connecting", details, resolve);
      if (lark.wsState === "connected" && account.status === "paired") {
        if (lark.canSendReplies === false) {
          return makePresentation("needs_permission", details, resolve);
        }
        return makePresentation("connected", details, resolve);
      }
      return makePresentation("disconnected", details, resolve);
    }
    if (lark.canSendReplies === false) {
      appendConfigDetails(details, account.config, resolve);
      return makePresentation("needs_permission", details, resolve);
    }
    appendConfigDetails(details, account.config, resolve);
    if (account.status === "paired") return makePresentation("connected", details, resolve);
    if (account.status === "configured") return makePresentation("configured", details, resolve);
    if (account.status === "disconnected") {
      return makePresentation("disconnected", details, resolve);
    }
    return makePresentation("unavailable", details, resolve);
  }
  if (account.platform === "slack") {
    const slack = account.slack;
    if (slack === undefined) {
      return makePresentation("unavailable", details, resolve);
    }
    if (!slack.appTokenConfigured || !slack.botTokenConfigured) {
      details.push(
        slack.appTokenConfigured
          ? resolve(msg("App-level token configured"))
          : resolve(msg("App-level token missing")),
      );
      details.push(
        slack.botTokenConfigured
          ? resolve(msg("Bot token configured"))
          : resolve(msg("Bot token missing")),
      );
      return makePresentation("needs_credentials", details, resolve);
    }
    details.push(
      resolve(msg`Socket Mode state: ${{ state: lifecycleLabel(slack.state, resolve) }}`),
    );
    if (slack.reconnectAttempts > 0) {
      details.push(resolve(msg`Reconnect attempts: ${{ count: String(slack.reconnectAttempts) }}`));
    }
    if (slack.nextRetryDelayMs !== undefined) {
      const seconds = Math.max(1, Math.ceil(slack.nextRetryDelayMs / 1_000));
      details.push(resolve(msg`Next retry in ${{ seconds: String(seconds) }}s`));
    }
    if (slack.lastError !== undefined && slack.lastError.trim().length > 0) {
      details.push(resolve(msg`Last error: ${{ error: slack.lastError }}`));
    }
    if (slack.lastDisconnectReason !== undefined && slack.lastDisconnectReason.trim().length > 0) {
      details.push(resolve(msg`Last disconnect: ${{ reason: slack.lastDisconnectReason }}`));
    }
    if (slack.connection?.appId !== undefined) {
      details.push(resolve(msg`Slack app: ${{ app: slack.connection.appId }}`));
    }
    if (slack.connection?.numConnections !== undefined) {
      details.push(
        resolve(msg`Connections: ${{ count: String(slack.connection.numConnections) }}`),
      );
    }
    appendConfigDetails(details, account.config, resolve);
    if (account.status === "disconnected")
      return makePresentation("disconnected", details, resolve);
    if (account.status === "configured") return makePresentation("configured", details, resolve);
    const lifecycle = lifecyclePresentation(slack.state);
    if (lifecycle.kind === "connected" && account.status !== "paired") {
      return makePresentation("configured", details, resolve);
    }
    return makePresentation(lifecycle.kind, details, resolve);
  }
  if (account.platform === "discord") {
    const discord = account.discord;
    if (discord === undefined) {
      return makePresentation("unavailable", details, resolve);
    }
    if (!discord.botTokenConfigured) {
      details.push(resolve(msg("Bot token missing")));
      return makePresentation("needs_credentials", details, resolve);
    }
    details.push(resolve(msg`Gateway state: ${{ state: lifecycleLabel(discord.state, resolve) }}`));
    if (discord.reconnectAttempts > 0) {
      details.push(
        resolve(msg`Reconnect attempts: ${{ count: String(discord.reconnectAttempts) }}`),
      );
    }
    if (discord.nextRetryDelayMs !== undefined) {
      const seconds = Math.max(1, Math.ceil(discord.nextRetryDelayMs / 1_000));
      details.push(resolve(msg`Next retry in ${{ seconds: String(seconds) }}s`));
    }
    if (discord.lastError !== undefined && discord.lastError.trim().length > 0) {
      details.push(resolve(msg`Last error: ${{ error: discord.lastError }}`));
    }
    if (discord.botUserId !== undefined) {
      details.push(resolve(msg`Bot user: ${{ id: discord.botUserId }}`));
    }
    if (discord.hasSession) {
      details.push(
        discord.resumeAvailable
          ? resolve(msg("Session resumable"))
          : resolve(msg("Session active")),
      );
    }
    appendConfigDetails(details, account.config, resolve);
    if (account.status === "disconnected")
      return makePresentation("disconnected", details, resolve);
    if (account.status === "configured") return makePresentation("configured", details, resolve);
    const lifecycle = lifecyclePresentation(discord.state);
    if (lifecycle.kind === "connected" && account.status !== "paired") {
      return makePresentation("configured", details, resolve);
    }
    return makePresentation(lifecycle.kind, details, resolve);
  }
  if (account.status === "paired") return makePresentation("connected", details, resolve);
  if (account.status === "configured") return makePresentation("configured", details, resolve);
  if (account.status === "disconnected") return makePresentation("disconnected", details, resolve);
  return makePresentation("unavailable", details, resolve);
}

const CHAT_CONNECTORS_CATEGORY = "chat-connectors" as const;
type BotAppCatalogCategory = "all" | typeof CHAT_CONNECTORS_CATEGORY | McpCatalogCategory;

const CHAT_CONNECTORS_LABEL = msg("Chat connectors");

function filterConnectorApps(query: string, resolve: M): ReadonlyArray<BotConnectorAppDefinition> {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return BOT_CONNECTOR_APPS;
  return BOT_CONNECTOR_APPS.filter((app) =>
    [app.platform, resolve(app.label), resolve(app.description), ...app.keywords]
      .join(" ")
      .toLowerCase()
      .includes(needle),
  );
}

export interface BotAppCatalogProps {
  readonly accounts: ReadonlyArray<BotConnectorAccountView>;
  readonly busy: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly scopeLabel?: string | undefined;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
  readonly onDisconnect: (account: BotConnectorAccountView) => void;
}

/**
 * The Bot's single Add app catalog: local chat connectors, the shared remote MCP templates and
 * Custom URL. Remote picks only prefill the environment's server dialog; sign-in starts after save.
 */
export function BotAppCatalog(props: BotAppCatalogProps) {
  if (props.environmentId === null) {
    return (
      <BotAppCatalogView
        accounts={props.accounts}
        busy={props.busy}
        scope={{ kind: "environment" }}
        mcpAvailable={false}
        onOpenConnector={props.onOpenConnector}
        onDisconnect={props.onDisconnect}
        onAddCatalog={() => {}}
        onAddCustomUrl={() => {}}
      />
    );
  }
  return <BotAppCatalogWithEnvironment {...props} environmentId={props.environmentId} />;
}

function BotAppCatalogWithEnvironment({
  environmentId,
  scopeLabel,
  accounts,
  busy,
  onOpenConnector,
  onDisconnect,
}: Omit<BotAppCatalogProps, "environmentId"> & { readonly environmentId: EnvironmentId }) {
  const [signInRequest, setSignInRequest] = useState<{ readonly name: string } | null>(null);
  const [signInHostKey, setSignInHostKey] = useState<number | null>(null);
  const scope: McpCatalogScope =
    scopeLabel === undefined ? { kind: "environment" } : { kind: "environment", label: scopeLabel };
  const handleAdded = (name: string, config: McpServerConfig) => {
    if (config.transport.type !== "http") return;
    setSignInHostKey((current) => (current ?? 0) + 1);
    setSignInRequest({ name });
  };
  const servers = useMcpCatalogServerDialog({
    environmentId,
    scope,
    onAdded: handleAdded,
  });
  const handleSignInHandled = () => setSignInRequest(null);
  return (
    <>
      <BotAppCatalogView
        accounts={accounts}
        busy={busy}
        scope={scope}
        mcpAvailable
        onOpenConnector={onOpenConnector}
        onDisconnect={onDisconnect}
        onAddCatalog={servers.addCatalog}
        onAddCustomUrl={servers.addCustomUrl}
      />
      {servers.dialog}
      {signInHostKey === null ? null : (
        <BotMcpPostSaveSignIn
          key={signInHostKey}
          environmentId={environmentId}
          serverName={signInRequest?.name ?? null}
          onHandled={handleSignInHandled}
        />
      )}
    </>
  );
}

function BotMcpPostSaveSignIn({
  environmentId,
  serverName,
  onHandled,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverName: string | null;
  readonly onHandled: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
    m,
  );
  const canManage = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, {
    reportFailure: false,
  });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const { begin, dialog } = useMcpSignInDialog({
    server: serverName ?? "",
    start: async () => {
      if (serverName === null) {
        return { ok: false, message: gt`This server is no longer waiting for sign-in.` };
      }
      const result = await start({
        environmentId,
        input: { server: serverName },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      if (serverName === null) {
        return { ok: false, message: gt`This server is no longer waiting for sign-in.` };
      }
      const result = await complete({
        environmentId,
        input: { server: serverName, callbackUrl },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });
  const started = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the gateway sign-in once the newly added server is reported by the environment
  useEffect(() => {
    if (serverName === null || started.current || query.data === null) return;
    if (!canManage) {
      started.current = true;
      onHandled();
      return;
    }
    const server = query.data.servers.find((entry) => entry.name === serverName);
    if (server === undefined) return;
    started.current = true;
    onHandled();
    if (offersMcpSignIn(server)) void begin();
  }, [serverName, canManage, query.data, begin, onHandled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives up waiting for the environment to report a saved server
  useEffect(() => {
    if (serverName === null) return;
    const timer = setTimeout(onHandled, ADDED_SIGN_IN_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [serverName, onHandled]);
  return <>{dialog}</>;
}

export interface BotAppCatalogViewProps {
  readonly accounts: ReadonlyArray<BotConnectorAccountView>;
  readonly busy: string | null;
  readonly scope: McpCatalogScope;
  readonly mcpAvailable: boolean;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
  readonly onDisconnect: (account: BotConnectorAccountView) => void;
  readonly onAddCatalog: (
    entry: McpCatalogEntry,
    variables: Readonly<Record<string, string>>,
  ) => void;
  readonly onAddCustomUrl: () => void;
}

export function BotAppCatalogView({
  accounts,
  busy,
  scope,
  mcpAvailable,
  onOpenConnector,
  onDisconnect,
  onAddCatalog,
  onAddCustomUrl,
}: BotAppCatalogViewProps) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<BotAppCatalogCategory>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>({});
  const connectorApps =
    category === "all" || category === CHAT_CONNECTORS_CATEGORY
      ? filterConnectorApps(query, m)
      : [];
  const remoteEntries =
    category === CHAT_CONNECTORS_CATEGORY
      ? []
      : filterMcpCatalog({
          query,
          category: category === "all" ? "all" : category,
          resolve: m,
        });
  const showCustom =
    category === "all" && (query.trim() === "" || mcpCatalogCustomMatches(query, m));
  const showChatConnectors = category === "all" || category === CHAT_CONNECTORS_CATEGORY;
  const noMatch = connectorApps.length === 0 && remoteEntries.length === 0 && !showCustom;
  const setChoice = (id: string, value: string) =>
    setChoices((current) => ({ ...current, [id]: value }));
  const addCatalog = (entry: McpCatalogEntry, variables: Readonly<Record<string, string>>) => {
    setExpandedId(null);
    onAddCatalog(entry, variables);
  };

  return (
    <div className="flex flex-col gap-3" data-testid="bot-app-catalog">
      <div className="flex flex-col gap-1">
        <h3 className="font-medium text-sm">{gt`Add app`}</h3>
        <p className="text-muted-foreground text-xs">{m(mcpCatalogScopeCopy(scope))}</p>
        <p className="text-muted-foreground text-xs">{m(MCP_CATALOG_SHARED_GRANT_NOTE)}</p>
      </div>
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          size="lg"
          value={query}
          aria-label={gt`Search apps`}
          placeholder={gt`Search apps`}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </InputGroup>
      <ToggleGroup
        aria-label={gt`Category`}
        value={[category]}
        className="flex flex-wrap"
        onValueChange={(values) => {
          const next = values[0];
          if (next === "all" || next === CHAT_CONNECTORS_CATEGORY) {
            setCategory(next);
            return;
          }
          const found = MCP_CATALOG_CATEGORIES.find(({ id }) => id === next);
          if (found !== undefined) setCategory(found.id);
        }}
      >
        <ToggleGroupItem value="all">{m(MCP_CATALOG_ALL_LABEL)}</ToggleGroupItem>
        <ToggleGroupItem value={CHAT_CONNECTORS_CATEGORY}>
          {m(CHAT_CONNECTORS_LABEL)}
        </ToggleGroupItem>
        {MCP_CATALOG_CATEGORIES.map((info) => (
          <ToggleGroupItem key={info.id} value={info.id}>
            {m(info.label)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {!mcpAvailable ? (
        <p className="text-muted-foreground text-xs">
          {gt`Connect an environment to add MCP apps.`}
        </p>
      ) : null}
      <div
        className="@container/bot-app-catalog flex flex-col gap-4"
        data-testid="bot-connector-apps"
      >
        {showChatConnectors && connectorApps.length > 0 ? (
          <section className="flex flex-col gap-2" aria-label={m(CHAT_CONNECTORS_LABEL)}>
            <h4 className="px-1 font-medium text-muted-foreground text-xs">
              {m(CHAT_CONNECTORS_LABEL)}
            </h4>
            <div className="grid gap-3 @min-[40rem]/bot-app-catalog:grid-cols-2">
              {connectorApps.map((app) => (
                <LocalConnectorCard
                  key={app.platform}
                  app={app}
                  accounts={accounts.filter((account) => account.platform === app.platform)}
                  busy={busy}
                  onOpenConnector={onOpenConnector}
                  onDisconnect={onDisconnect}
                />
              ))}
            </div>
          </section>
        ) : null}
        {showCustom ? (
          <BotAppCard
            testId="bot-app-custom-url"
            icon={<GlobeIcon aria-hidden className="size-4" />}
            title={m(MCP_CATALOG_CUSTOM_LABEL)}
            description={m(MCP_CATALOG_CUSTOM_LINE)}
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!mcpAvailable || busy !== null}
                onClick={onAddCustomUrl}
              >
                {gt`Set up`}
                <PlusIcon aria-hidden />
              </Button>
            }
          />
        ) : null}
        {MCP_CATALOG_CATEGORIES.map((info) => {
          const inCategory = remoteEntries.filter((entry) => entry.category === info.id);
          if (inCategory.length === 0) return null;
          return (
            <section key={info.id} aria-label={m(info.label)} className="flex flex-col gap-2">
              <h4 className="px-1 font-medium text-muted-foreground text-xs">{m(info.label)}</h4>
              <div className="grid gap-3 @min-[40rem]/bot-app-catalog:grid-cols-2">
                {inCategory.map((entry) => {
                  const variable = entry.variable;
                  const expanded = expandedId === entry.id;
                  const selectedValue =
                    variable === undefined
                      ? ""
                      : (choices[entry.id] ??
                        variable.defaultValue ??
                        variable.choices[0]?.value ??
                        "");
                  const selectedChoice =
                    variable?.choices.find(({ value }) => value === selectedValue) ??
                    variable?.choices[0];
                  return (
                    <BotAppCard
                      key={entry.id}
                      testId={`bot-app-${entry.id}`}
                      icon={<GlobeIcon aria-hidden className="size-4" />}
                      title={entry.name}
                      description={m(entry.line)}
                      badge={
                        <Badge size="sm" variant="secondary">
                          {m(mcpCatalogAuthLabel(entry))}
                        </Badge>
                      }
                      action={
                        variable === undefined ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!mcpAvailable}
                            onClick={() => addCatalog(entry, {})}
                          >
                            {gt`Add`}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-expanded={expanded}
                            disabled={!mcpAvailable}
                            onClick={() =>
                              setExpandedId((current) => (current === entry.id ? null : entry.id))
                            }
                          >
                            {expanded ? <CheckIcon aria-hidden /> : null}
                            {expanded ? gt`Close` : gt`Set up`}
                          </Button>
                        )
                      }
                    >
                      {entry.authNote === undefined ? null : (
                        <p className="text-muted-foreground text-2xs">{m(entry.authNote)}</p>
                      )}
                      {entry.auth === "token" ? (
                        <p className="text-muted-foreground text-2xs">
                          {gt`Enter the token as a secret in the next step; it stays write-only.`}
                        </p>
                      ) : null}
                      <a
                        href={entry.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary text-xs underline-offset-2 hover:underline"
                      >
                        {m(MCP_CATALOG_SETUP_GUIDE_LABEL)}
                        <ExternalLinkIcon aria-hidden className="size-3" />
                      </a>
                      {expanded && variable !== undefined ? (
                        <div className="flex flex-col gap-2.5 border-border/60 border-t pt-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Label render={<span />} className="text-xs">
                              {m(variable.label)}
                            </Label>
                            <Select
                              value={selectedValue}
                              onValueChange={(value) => {
                                if (typeof value === "string") {
                                  setChoice(entry.id, value);
                                }
                              }}
                            >
                              <SelectTrigger
                                size="sm"
                                aria-label={m(variable.label)}
                                className="min-w-44"
                              >
                                <SelectValue>
                                  {selectedChoice === undefined
                                    ? selectedValue
                                    : m(selectedChoice.label)}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                {variable.choices.map((choice) => (
                                  <SelectItem key={choice.value} value={choice.value}>
                                    {m(choice.label)}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                          </div>
                          <p
                            dir="ltr"
                            className="break-all font-mono text-muted-foreground text-xs"
                          >
                            {mcpCatalogUrl(entry, {
                              [variable.key]: selectedValue,
                            })}
                          </p>
                          <p className="text-muted-foreground text-xs">
                            {m(mcpCatalogAuthDetail(entry))}
                          </p>
                          <div className="flex justify-end">
                            <Button
                              type="button"
                              size="sm"
                              disabled={!mcpAvailable}
                              onClick={() =>
                                addCatalog(entry, {
                                  [variable.key]: selectedValue,
                                })
                              }
                            >
                              {gt`Continue`}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </BotAppCard>
                  );
                })}
              </div>
            </section>
          );
        })}
        {noMatch ? (
          <p className="py-6 text-center text-muted-foreground text-sm">
            {m(MCP_CATALOG_NO_MATCH)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function LocalConnectorCard({
  app,
  accounts,
  busy,
  onOpenConnector,
  onDisconnect,
}: {
  readonly app: BotConnectorAppDefinition;
  readonly accounts: ReadonlyArray<BotConnectorAccountView>;
  readonly busy: string | null;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
  readonly onDisconnect: (account: BotConnectorAccountView) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const connectedCount = accounts.filter(
    (account) => botConnectorAccountPresentation(account, m).connected,
  ).length;
  const Icon =
    app.platform === "telegram"
      ? MessageCircleIcon
      : app.platform === "lark"
        ? MessagesSquareIcon
        : app.platform === "slack"
          ? MessagesSquareIcon
          : GlobeIcon;
  return (
    <BotAppCard
      testId={`bot-connector-app-${app.platform}`}
      icon={<Icon aria-hidden className="size-4" />}
      title={m(app.label)}
      description={m(app.description)}
      badge={
        connectedCount > 0 ? (
          <Badge size="sm" variant="success">
            {gt`${{ count: connectedCount }} connected`}
          </Badge>
        ) : undefined
      }
      action={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy !== null}
          data-testid={`bot-connector-add-${app.platform}`}
          onClick={() => onOpenConnector(app.platform)}
        >
          {accounts.length === 0 ? gt`Connect` : gt`Add account`}
          <ChevronRightIcon aria-hidden />
        </Button>
      }
    >
      {accounts.length > 0 ? (
        <ul className="flex flex-col gap-1 border-border/60 border-t pt-2">
          {accounts.map((account) => {
            const presentation = botConnectorAccountPresentation(account, m);
            return (
              <li
                key={account.accountId}
                data-testid={`bot-connector-${account.accountId}`}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md px-1 py-1"
              >
                <div className="min-w-[9rem] flex-1">
                  <span className="block break-words font-medium text-xs">
                    {account.displayName || account.externalAccountId}
                  </span>
                  <span className="block break-all text-muted-foreground text-2xs">
                    {account.accountId}
                  </span>
                  {presentation.details.length === 0 ? null : (
                    <span
                      className="mt-0.5 block break-words text-muted-foreground text-2xs"
                      data-testid={`bot-connector-status-${account.accountId}`}
                    >
                      {presentation.details.join(" · ")}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge
                    size="sm"
                    variant={presentation.variant}
                    data-testid={`bot-connector-status-badge-${account.accountId}`}
                  >
                    {presentation.label}
                  </Badge>
                  {account.status !== "revoked" && account.status !== "disconnected" ? (
                    <Button
                      type="button"
                      size="micro"
                      variant="outline"
                      disabled={busy !== null}
                      data-testid={`bot-connector-disconnect-${account.accountId}`}
                      onClick={() => onDisconnect(account)}
                    >
                      {gt`Disconnect`}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <span className="text-muted-foreground text-2xs">
          {gt`No ${{ app: m(app.label) }} account connected yet.`}
        </span>
      )}
    </BotAppCard>
  );
}

function BotAppCard({
  testId,
  icon,
  title,
  description,
  badge,
  action,
  children,
  className,
}: {
  readonly testId: string;
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly description: string;
  readonly badge?: React.ReactNode | undefined;
  readonly action?: React.ReactNode | undefined;
  readonly children?: React.ReactNode | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-xl border border-border/80 bg-background/50 p-3.5 text-xs",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate font-medium text-foreground text-sm">{title}</span>
            {badge}
          </div>
          <span className="text-muted-foreground text-2xs leading-relaxed">{description}</span>
        </div>
        {action === undefined ? null : <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </div>
  );
}
