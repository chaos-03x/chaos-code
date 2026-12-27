import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import type {
  BotMachineOption,
  BotRecord,
  BotsControllerState,
  BotWorkspaceSection,
} from "../useBotsController";
import { BotAutomationsPanel } from "./BotAutomationsPanel";
import { BotBackupImportPanel } from "./BotBackupImportPanel";
import { BotConnectorsPanel } from "./BotConnectorsPanel";
import { BotGroupChatPanel } from "./BotGroupChatPanel";
import {
  BotGeneralPanel,
  BotMachineSection,
  BotOrganizationPanel,
} from "./BotMachineAuthorityPanel";
import { BotMemoryPanel } from "./BotMemoryPanel";

export const BOT_SETTINGS_SECTIONS: ReadonlyArray<BotWorkspaceSection> = [
  "general",
  "organization",
  "machine",
  "memory",
  "automations",
  "connectors",
  "groups",
  "backup",
];

export function botSettingsSectionLabel(
  gt: ReturnType<typeof useGT>,
  section: BotWorkspaceSection,
): string {
  switch (section) {
    case "general":
      return gt`General`;
    case "organization":
      return gt`Organization`;
    case "machine":
      return gt`Machine`;
    case "memory":
      return gt`Memory & SOUL`;
    case "automations":
      return gt`Automations`;
    case "connectors":
      return gt`Connectors`;
    case "groups":
      return gt`Groups`;
    case "backup":
      return gt`Backup & Templates`;
  }
}

export function BotSettingsContent({
  controller,
  bot,
  environmentId,
  section,
  machines,
  pendingAction = null,
  onReload,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly environmentId: EnvironmentId | null;
  readonly section: BotWorkspaceSection;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly pendingAction?: string | null;
  readonly onReload?: (() => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const scopeKey = `${environmentId ?? ""}:${bot.botId}`;
  switch (section) {
    case "general":
      return (
        <BotGeneralPanel
          key={`general:${scopeKey}`}
          bot={bot}
          environmentId={environmentId}
          pendingAction={pendingAction}
        />
      );
    case "organization":
      return (
        <BotOrganizationPanel
          key={`organization:${scopeKey}`}
          controller={controller}
          bot={bot}
          disabled={pendingAction !== null}
        />
      );
    case "machine":
      return (
        <BotMachineSection
          key={`machine:${scopeKey}`}
          controller={controller}
          bot={bot}
          environmentId={environmentId}
          machines={machines}
          pendingAction={pendingAction}
        />
      );
    case "memory":
      return (
        <BotMemoryPanel
          key={`memory:${scopeKey}`}
          controller={controller}
          botId={bot.botId}
          environmentId={environmentId}
        />
      );
    case "automations":
      return (
        <BotAutomationsPanel
          key={`automations:${scopeKey}`}
          controller={controller}
          botId={bot.botId}
          environmentId={environmentId}
        />
      );
    case "connectors":
      return (
        <BotConnectorsPanel
          key={`connectors:${scopeKey}`}
          controller={controller}
          botId={bot.botId}
          environmentId={environmentId}
        />
      );
    case "groups":
      return <BotGroupChatPanel key={`groups:${scopeKey}`} controller={controller} />;
    case "backup":
      return (
        <BotBackupImportPanel
          key={`backup:${scopeKey}`}
          controller={controller}
          botId={bot.botId}
          {...(onReload === undefined ? {} : { onReload })}
        />
      );
    default: {
      const exhaustive: never = section;
      void exhaustive;
      return <p className="text-muted-foreground text-xs">{gt`Unknown settings section.`}</p>;
    }
  }
}
