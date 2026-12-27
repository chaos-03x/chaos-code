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

import { cn } from "~/lib/utils";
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

export type BotSettingsGroupId = "bot" | "work" | "maintenance";

const BOT_SETTINGS_GROUPS: ReadonlyArray<{
  readonly id: BotSettingsGroupId;
  readonly sections: ReadonlyArray<BotWorkspaceSection>;
}> = [
  { id: "bot", sections: ["general", "organization", "machine"] },
  { id: "work", sections: ["memory", "automations", "connectors", "groups"] },
  { id: "maintenance", sections: ["backup"] },
];

function botSettingsGroupLabel(gt: ReturnType<typeof useGT>, group: BotSettingsGroupId): string {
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
      return gt`Groups`;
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
      return gt`Group rooms and shared threads`;
    case "backup":
      return gt`Backups, imports, restore and personal templates`;
  }
}

function botSettingsSectionIcon(section: BotWorkspaceSection): LucideIcon {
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
      className="mx-auto flex w-full max-w-2xl flex-col gap-4"
      data-testid={`${testIdPrefix}-directory`}
    >
      {BOT_SETTINGS_GROUPS.map((group) => (
        <section
          key={group.id}
          data-testid={`${testIdPrefix}-group-${group.id}`}
          className="flex min-w-0 flex-col gap-1.5"
        >
          <h2 className="px-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
            {botSettingsGroupLabel(gt, group.id)}
          </h2>
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {group.sections.map((section, index) => {
              const Icon = botSettingsSectionIcon(section);
              return (
                <button
                  key={section}
                  type="button"
                  data-testid={`${testIdPrefix}-row-${section}`}
                  onClick={() => onSelect(section)}
                  className={cn(
                    "flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-12",
                    index > 0 && "border-border/60 border-t",
                  )}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                    <Icon aria-hidden className="size-4" />
                  </span>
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
                </button>
              );
            })}
          </div>
        </section>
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
