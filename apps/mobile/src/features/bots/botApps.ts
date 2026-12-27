import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import { msg, mSource, type M } from "gt-react-native";

/**
 * App-led connector setup. Local chat connectors live here; remote MCP apps come from the shared
 * catalog. GitHub PR watch is an automation and lives under Automations instead.
 */
export type BotAppSetupKind = "connector";

export const BOT_CONNECTORS_CATEGORY = "chat-connectors" as const;
export const BOT_CONNECTORS_CATEGORY_LABEL = msg("Chat connectors");

export const BOT_APPS = [
  {
    id: "telegram",
    name: "Telegram",
    description: msg("Chat with your Bot from Telegram."),
    setup: "connector",
    connectorPlatform: "telegram",
    keywords: ["telegram", "botfather", "chat", "messaging"],
  },
  {
    id: "lark",
    name: "Lark",
    description: msg("Connect a Feishu or Lark app over a long connection or webhook."),
    setup: "connector",
    connectorPlatform: "lark",
    keywords: ["lark", "feishu", "chat", "webhook", "long connection"],
  },
  {
    id: "slack",
    name: "Slack Socket Mode",
    description: msg(
      "Run a local Slack bot over Socket Mode, separate from the remote Slack MCP app.",
    ),
    setup: "connector",
    connectorPlatform: "slack",
    keywords: ["slack", "socket", "socket mode", "bot", "chat", "messaging", "xapp", "xoxb"],
  },
  {
    id: "discord",
    name: "Discord Gateway",
    description: msg("Run a local Discord bot over the Gateway, separate from remote MCP apps."),
    setup: "connector",
    connectorPlatform: "discord",
    keywords: ["discord", "gateway", "bot", "chat", "messaging", "intents", "guild"],
  },
] as const;

export type BotAppDefinition = (typeof BOT_APPS)[number];
export type BotAppId = BotConnectorPlatform;

export function findBotApp(appId: BotAppId): BotAppDefinition {
  const app = BOT_APPS.find((candidate) => candidate.id === appId);
  if (app === undefined) throw new Error(`Unknown bot app: ${appId}`);
  return app;
}

export function filterBotApps(
  query: string,
  resolve: M = mSource,
): ReadonlyArray<BotAppDefinition> {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return BOT_APPS;
  return BOT_APPS.filter((app) =>
    [app.id, app.name, resolve(app.description), ...app.keywords]
      .join(" ")
      .toLowerCase()
      .includes(needle),
  );
}
