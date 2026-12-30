import { BotGroupChatPanel } from "./BotGroupChatPanel";
import { useBotsSelector, type BotWorkspaceSection } from "../useBotsController";

const TABS: ReadonlyArray<BotWorkspaceSection> = [
  "memory",
  "automations",
  "connectors",
  "machine",
  "backup",
];

/** Legacy name kept for imports; ChatRouteLayout mounts BotSettingsModal once instead of a right-dock drawer. */
export function BotSettingsDrawer() {
  return null;
}

export function BotSettingsGroupChat() {
  const controller = useBotsSelector((state) => state.controller);
  return <BotGroupChatPanel controller={controller} />;
}

export const BOT_SETTINGS_DRAWER_TABS = TABS;
