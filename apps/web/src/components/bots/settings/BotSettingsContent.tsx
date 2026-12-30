import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  BrainIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  PlugIcon,
  ServerIcon,
  UserRoundIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

import type {
  BotMachineOption,
  BotRecord,
  BotsControllerState,
  BotWorkspaceSection,
} from "../useBotsController";
import { BotPanelList, BotPanelRow, BotPanelSection } from "../botPanelPrimitives";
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

export type BotSettingsGroupId = "bot" | "work" | "maintenance";

export const BOT_SETTINGS_GROUPS: ReadonlyArray<{
  readonly id: BotSettingsGroupId;
  readonly sections: ReadonlyArray<BotWorkspaceSection>;
}> = [
  { id: "bot", sections: ["general", "organization", "machine"] },
  { id: "work", sections: ["memory", "automations", "connectors", "groups"] },
  { id: "maintenance", sections: ["backup"] },
];

export function botSettingsGroupLabel(
  gt: ReturnType<typeof useGT>,
  group: BotSettingsGroupId,
): string {
  switch (group) {
    case "bot":
      return gt`Bot`;
    case "work":
      return gt`Work`;
    case "maintenance":
      return gt`Maintenance`;
  }
}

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
      return gt`Group chats`;
    case "backup":
      return gt`Backup & Templates`;
  }
}

export function botSettingsSectionDescription(
  gt: ReturnType<typeof useGT>,
  section: BotWorkspaceSection,
): string {
  switch (section) {
    case "general":
      return gt`Profile, avatar and purpose`;
    case "organization":
      return gt`Folders and pinning`;
    case "machine":
      return gt`Where this bot runs`;
    case "memory":
      return gt`Memory files, edits and revisions`;
    case "automations":
      return gt`Schedules, check-ins and run history`;
    case "connectors":
      return gt`Manage connected apps`;
    case "groups":
      return gt`Group chats and topics`;
    case "backup":
      return gt`Backups, imports, restore and personal templates`;
  }
}

export function botSettingsSectionIcon(section: BotWorkspaceSection): LucideIcon {
  switch (section) {
    case "general":
      return UserRoundIcon;
    case "organization":
      return FolderIcon;
    case "machine":
      return ServerIcon;
    case "memory":
      return BrainIcon;
    case "automations":
      return ClockIcon;
    case "connectors":
      return PlugIcon;
    case "groups":
      return UsersIcon;
    case "backup":
      return ArchiveIcon;
  }
}

export function BotSettingsDirectory({
  onSelect,
  testIdPrefix = "bot-settings",
}: {
  readonly onSelect: (section: BotWorkspaceSection) => void;
  readonly testIdPrefix?: string;
}) {
  const gt = useGT();
  return (
    <div
      className="mx-auto flex w-full max-w-2xl flex-col gap-2"
      data-testid={`${testIdPrefix}-directory`}
    >
      {BOT_SETTINGS_GROUPS.map((group) => (
        <BotPanelSection
          key={group.id}
          data-testid={`${testIdPrefix}-group-${group.id}`}
          title={botSettingsGroupLabel(gt, group.id)}
        >
          <BotPanelList>
            {group.sections.map((section) => {
              const Icon = botSettingsSectionIcon(section);
              return (
                <BotPanelRow
                  key={section}
                  multiline
                  data-testid={`${testIdPrefix}-row-${section}`}
                  onClick={() => onSelect(section)}
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium text-foreground text-sm leading-tight">
                      {botSettingsSectionLabel(gt, section)}
                    </span>
                    <span className="text-muted-foreground text-xs leading-snug">
                      {botSettingsSectionDescription(gt, section)}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground/60"
                  />
                </BotPanelRow>
              );
            })}
          </BotPanelList>
        </BotPanelSection>
      ))}
    </div>
  );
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
