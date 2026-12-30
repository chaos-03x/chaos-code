import type { StaticScreenProps } from "@react-navigation/native";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useWorkspaceEnvironments } from "../../state/workspace";
import {
  normalizeBotSectionRouteParams,
  normalizeBotSettingsRouteParams,
  type BotSectionKey,
} from "./botLogic";
import { BotAdvancedSection } from "./sections/BotAdvancedSection";
import { BotAutomationsPageSection } from "./sections/BotAutomationsPageSection";
import { BotBackupSection } from "./sections/BotBackupPageSection";
import { BotConnectorsPageSection } from "./sections/BotConnectorsPageSection";
import { BotGroupsPageSection } from "./sections/BotGroupsPageSection";
import { BotMachineSection } from "./sections/BotMachineSection";
import { BotMemorySection } from "./sections/BotMemoryPageSection";
import { BotOrganizationSection } from "./sections/BotOrganizationSection";
import { BotProfileSection } from "./sections/BotProfileSection";
import { useBotFocusAndForeground } from "./useBotFocusAndForeground";
import { useResolvedBotEnvironmentId } from "./useMobileBots";

export type BotSettingsScreenParams = {
  readonly botId?: string;
  readonly environmentId?: string;
};

export type BotSectionScreenParams = BotSettingsScreenParams & {
  readonly section?: string;
  readonly groupId?: string;
};

export function BotSettingsScreen({
  route,
}: StaticScreenProps<BotSettingsScreenParams | undefined>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const params = normalizeBotSettingsRouteParams(route.params);
  const openSection = (section: BotSectionKey, groupId?: string) => {
    if (params.botId === null) return;
    navigation.navigate("BotSection", {
      botId: String(params.botId),
      ...(params.environmentId === null ? {} : { environmentId: String(params.environmentId) }),
      section,
      ...(groupId === undefined ? {} : { groupId }),
    });
  };

  return (
    <SettingsScreen title={gt`Bot settings`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}
      >
        {params.botId === null ? (
          <EmptyState
            title={gt`Bot not found`}
            detail={gt`This route is missing a bot ID. Open a bot from the bots list on Home.`}
          />
        ) : (
          <>
            <SettingsSection title={gt`Bot`}>
              <SettingsRow
                icon="person.crop.circle"
                label={gt`General`}
                value={gt`Profile, avatar and purpose`}
                onPress={() => openSection("general")}
              />
              <SettingsRow
                icon="folder"
                label={gt`Organization`}
                value={gt`Pinning and folders`}
                onPress={() => openSection("organization")}
              />
              <SettingsRow
                icon="desktopcomputer"
                label={gt`Machine`}
                value={gt`Where this bot runs`}
                onPress={() => openSection("machine")}
              />
            </SettingsSection>
            <SettingsSection title={gt`Work`}>
              <SettingsRow
                icon="doc.text"
                label={gt`Memory & SOUL`}
                value={gt`SOUL, memory and revisions`}
                onPress={() => openSection("memory")}
              />
              <SettingsRow
                icon="clock"
                label={gt`Automations`}
                value={gt`Schedules, check-ins and watches`}
                onPress={() => openSection("automations")}
              />
              <SettingsRow
                icon="link"
                label={gt`Connectors`}
                value={gt`Chat channels and MCP apps`}
                onPress={() => openSection("connectors")}
              />
              <SettingsRow
                icon="person.2"
                label={gt`Group chats`}
                value={gt`Rooms and topics`}
                onPress={() => {
                  if (params.environmentId === null) {
                    navigation.navigate("BotGroups", {});
                  } else {
                    navigation.navigate("BotGroups", {
                      environmentId: String(params.environmentId),
                    });
                  }
                }}
              />
            </SettingsSection>
            <SettingsSection title={gt`Maintenance`}>
              <SettingsRow
                icon="archivebox"
                label={gt`Backup & Templates`}
                value={gt`Backups, restores and templates`}
                onPress={() => openSection("backup")}
              />
              <SettingsRow
                icon="stethoscope"
                label={gt`Advanced`}
                value={gt`Home authority and diagnostics`}
                onPress={() => openSection("advanced")}
              />
            </SettingsSection>
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export function BotSectionScreen({ route }: StaticScreenProps<BotSectionScreenParams | undefined>) {
  const gt = useGT();
  const params = normalizeBotSectionRouteParams(route.params);
  const environmentId = useResolvedBotEnvironmentId(params.environmentId);
  const active = useBotFocusAndForeground();
  const environments = useWorkspaceEnvironments();
  switch (params.section) {
    case "general":
      return (
        <BotProfileSection environmentId={environmentId} botId={params.botId} active={active} />
      );
    case "organization":
      return (
        <BotOrganizationSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
        />
      );
    case "machine":
      return (
        <BotMachineSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
          environments={environments}
        />
      );
    case "memory":
      return (
        <BotMemorySection environmentId={environmentId} botId={params.botId} active={active} />
      );
    case "automations":
      return (
        <BotAutomationsPageSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
        />
      );
    case "connectors":
      return (
        <BotConnectorsPageSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
        />
      );
    case "groups":
      return (
        <BotGroupsPageSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
          initialGroupId={params.groupId}
        />
      );
    // Legacy deep links open the same directory/room destinations above.
    case "backup":
      return (
        <BotBackupSection environmentId={environmentId} botId={params.botId} active={active} />
      );
    case "advanced":
      return (
        <BotAdvancedSection
          environmentId={environmentId}
          botId={params.botId}
          active={active}
          environments={environments}
        />
      );
    default:
      return (
        <SettingsScreen title={gt`Bot settings`}>
          <EmptyState
            title={gt`Section not found`}
            detail={gt`Go back and choose a Bot settings section.`}
          />
        </SettingsScreen>
      );
  }
}
