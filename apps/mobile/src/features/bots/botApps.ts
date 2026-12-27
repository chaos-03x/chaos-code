import type { BotConnectorPlatform } from "@t3tools/contracts/bots";

/**
 * App-led connector setup. Batch 3 adds apps here and renders their setup kind in
 * `BotConnectorsSection`; existing apps keep the same card, status and detail layout.
 * GitHub PR watch is an automation and lives under Automations instead.
 */
export type BotAppSetupKind = "connector";

export interface BotAppDefinition {
  readonly id: BotConnectorPlatform;
  readonly name: string;
  readonly setup: BotAppSetupKind;
  readonly connectorPlatform: BotConnectorPlatform;
}

export const BOT_APPS: ReadonlyArray<BotAppDefinition> = [
  {
    id: "telegram",
    name: "Telegram",
    setup: "connector",
    connectorPlatform: "telegram",
  },
  {
    id: "lark",
    name: "Lark",
    setup: "connector",
    connectorPlatform: "lark",
  },
];

export type BotAppId = (typeof BOT_APPS)[number]["id"];

export function findBotApp(appId: BotAppId): BotAppDefinition {
  const app = BOT_APPS.find((candidate) => candidate.id === appId);
  if (app === undefined) throw new Error(`Unknown bot app: ${appId}`);
  return app;
}
