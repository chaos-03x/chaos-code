import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { BotConnectorAccountView } from "../useBotsController";
import {
  MCP_CATALOG_SHARED_GRANT_NOTE,
  mcpCatalogScopeCopy,
  type McpCatalogEntry,
  type McpCatalogScope,
} from "@t3tools/client-runtime/mcp-catalog";
import { ADDED_SIGN_IN_LIMIT_MS } from "@t3tools/client-runtime/tools-matrix";
import { offersMcpSignIn } from "@t3tools/client-runtime/tools-settings";
import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { mSource, msg, T, useGT, useMessages, type M } from "gt-react";
import {
  ChevronRightIcon,
  GlobeIcon,
  InfoIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useMcpSignInDialog } from "../../chat/McpSignInDialog";
import { useMcpCatalogServerDialog } from "../../settings/McpServerDialog";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import {
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
} from "../botPanelPrimitives";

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
      return resolve(msg("Admin must enable"));
    case "pending_admin":
      return resolve(msg("Needs approval"));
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
type BotAppCatalogCategory = "all" | typeof CHAT_CONNECTORS_CATEGORY | "mcp";

const CHAT_CONNECTORS_LABEL = msg("Chat connectors");
const MCP_APPS_LABEL = msg("MCP apps");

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
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly accounts: ReadonlyArray<BotConnectorAccountView>;
  readonly busy: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly scopeLabel?: string | undefined;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
}

/**
 * The Bot's Add app dialog: local chat channels first, then the native MCP catalog for remote apps.
 */
export function BotAppCatalog(props: BotAppCatalogProps) {
  if (props.environmentId === null) {
    return (
      <BotAppCatalogDialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        accounts={props.accounts}
        busy={props.busy}
        scope={{ kind: "environment" }}
        mcpAvailable={false}
        onOpenConnector={(platform) => {
          props.onOpenChange(false);
          props.onOpenConnector(platform);
        }}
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
  open,
  onOpenChange,
  onOpenConnector,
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
      <BotAppCatalogDialog
        open={open}
        onOpenChange={onOpenChange}
        accounts={accounts}
        busy={busy}
        scope={scope}
        mcpAvailable
        onOpenConnector={(platform) => {
          onOpenChange(false);
          onOpenConnector(platform);
        }}
        onOpenMcpCatalog={() => {
          onOpenChange(false);
          servers.openCatalog();
        }}
        onAddCustomUrl={() => {
          onOpenChange(false);
          servers.addCustomUrl();
        }}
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
  readonly scope?: McpCatalogScope | undefined;
  readonly mcpAvailable: boolean;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
  readonly onDisconnect?: ((account: BotConnectorAccountView) => void) | undefined;
  readonly onAddCatalog?: (
    entry: McpCatalogEntry,
    variables: Readonly<Record<string, string>>,
  ) => void;
  readonly onAddCustomUrl?: (() => void) | undefined;
  readonly onOpenMcpCatalog?: (() => void) | undefined;
}

function BotAppCatalogDialog({
  open,
  onOpenChange,
  scope = { kind: "environment" },
  ...viewProps
}: BotAppCatalogViewProps & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const scopeLabel = scope.kind === "project" ? gt`Project only` : gt`Environment only`;
  const grantHelp = `${m(mcpCatalogScopeCopy(scope))} ${m(MCP_CATALOG_SHARED_GRANT_NOTE)}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-h-[85dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Add app</T>
          </DialogTitle>
          <DialogDescription>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>{scopeLabel}</span>
              <span aria-hidden>·</span>
              <span>{gt`Shared sign-in`}</span>
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt`Shared sign-in`}
                  />
                }
                label={grantHelp}
              >
                <InfoIcon />
              </SharedTooltipTrigger>
            </span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BotAppCatalogView {...viewProps} scope={scope} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function connectorIcon(app: BotConnectorAppDefinition) {
  if (app.platform === "telegram") return MessageCircleIcon;
  if (app.platform === "lark" || app.platform === "slack") return MessagesSquareIcon;
  return GlobeIcon;
}

export function BotAppCatalogView(props: BotAppCatalogViewProps) {
  const { accounts, busy, mcpAvailable, onAddCustomUrl, onOpenConnector, onOpenMcpCatalog } = props;
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<BotAppCatalogCategory>("all");
  const showChat = category === "all" || category === CHAT_CONNECTORS_CATEGORY;
  const showMcp = category === "all" || category === "mcp";
  const apps = showChat ? filterConnectorApps(query, m) : [];
  const noMatch = showChat && apps.length === 0 && !showMcp;

  return (
    <div className="flex flex-col gap-4" data-testid="bot-app-catalog">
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
      <div className="max-w-full overflow-x-auto">
        <BotSegmentedChoice<BotAppCatalogCategory>
          ariaLabel={gt`Category`}
          className="w-max flex-nowrap"
          value={category}
          options={[
            { value: "all", label: gt`All` },
            { value: CHAT_CONNECTORS_CATEGORY, label: m(CHAT_CONNECTORS_LABEL) },
            { value: "mcp", label: m(MCP_APPS_LABEL) },
          ]}
          onValueChange={setCategory}
        />
      </div>
      {showChat && apps.length > 0 ? (
        <BotPanelSection title={m(CHAT_CONNECTORS_LABEL)} className="flex flex-col gap-0">
          <BotPanelList data-testid="bot-app-catalog-channels">
            {apps.map((app) => {
              const Icon = connectorIcon(app);
              const connectedCount = accounts.filter(
                (account) =>
                  account.platform === app.platform &&
                  botConnectorAccountPresentation(account, m).connected,
              ).length;
              return (
                <div
                  key={app.platform}
                  data-testid={`bot-connector-app-${app.platform}`}
                  className="flex min-w-0 items-center gap-3 px-2.5 py-2"
                >
                  <span
                    aria-hidden
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                  >
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground text-sm">
                      {m(app.label)}
                    </span>
                    <span className="block truncate text-muted-foreground text-xs">
                      {m(app.setupHint)}
                    </span>
                  </div>
                  {connectedCount > 0 ? (
                    <BotStatusDotText tone="success" dot className="shrink-0">
                      {gt`${{ count: connectedCount }} connected`}
                    </BotStatusDotText>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    data-testid={`bot-connector-add-${app.platform}`}
                    onClick={() => onOpenConnector(app.platform)}
                  >
                    {connectedCount > 0 ? gt`Add account` : gt`Connect`}
                    <ChevronRightIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
          </BotPanelList>
        </BotPanelSection>
      ) : null}
      {showMcp ? (
        <BotPanelSection title={m(MCP_APPS_LABEL)}>
          <BotPanelList>
            <div className="flex min-w-0 items-center gap-3 px-2.5 py-2">
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              >
                <GlobeIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground text-sm">
                  {m(MCP_APPS_LABEL)}
                </span>
                <span className="block truncate text-muted-foreground text-xs">
                  {mcpAvailable ? gt`Shared sign-in` : gt`Environment only`}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={!mcpAvailable || busy !== null || onOpenMcpCatalog === undefined}
                data-testid="bot-app-mcp-catalog"
                onClick={() => onOpenMcpCatalog?.()}
              >
                {mcpAvailable ? gt`Browse` : gt`Environment only`}
                <PlusIcon aria-hidden />
              </Button>
            </div>
            {onAddCustomUrl === undefined ? null : (
              <div className="flex min-w-0 items-center gap-3 px-2.5 py-2">
                <span
                  aria-hidden
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                >
                  <GlobeIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground text-sm">
                    {gt`Custom URL`}
                  </span>
                  <span className="block truncate text-muted-foreground text-xs">{gt`Set up`}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted"
                  disabled={!mcpAvailable || busy !== null}
                  data-testid="bot-app-custom-url"
                  onClick={onAddCustomUrl}
                >
                  {gt`Set up`}
                  <PlusIcon aria-hidden />
                </Button>
              </div>
            )}
          </BotPanelList>
        </BotPanelSection>
      ) : null}
      {noMatch ? (
        <Empty size="compact" className="min-h-0" data-testid="bot-app-catalog-empty">
          <EmptyHeader>
            <EmptyTitle>{gt`No matches`}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}
    </div>
  );
}
