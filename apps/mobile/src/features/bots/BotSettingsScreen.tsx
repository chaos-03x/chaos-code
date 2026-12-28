import type { StaticScreenProps } from "@react-navigation/native";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { SettingsScreen } from "../settings/components/SettingsScreen";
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

function DirectoryRow(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly description: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.description}
      onPress={props.onPress}
      className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
    >
      <View className="size-7 items-center justify-center rounded-lg bg-subtle">
        <SymbolView
          name={props.icon}
          size={16}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-medium text-foreground">{props.label}</Text>
        <Text numberOfLines={2} className="text-xs text-foreground-muted">
          {props.description}
        </Text>
      </View>
      <SymbolView
        name="chevron.right"
        size={13}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

function DirectoryGroup(props: {
  readonly title: string;
  readonly rows: ReadonlyArray<{
    readonly key: string;
    readonly icon: AppSymbolName;
    readonly label: string;
    readonly description: string;
    readonly onPress: () => void;
  }>;
}) {
  return (
    <View className="gap-2">
      <Text className="px-1 text-xs font-t3-bold uppercase text-foreground-muted">
        {props.title}
      </Text>
      <View className="overflow-hidden rounded-[18px] border border-border bg-card">
        {props.rows.map((row, index) => (
          <View key={row.key} className={index > 0 ? "border-t border-border-subtle" : undefined}>
            <DirectoryRow
              icon={row.icon}
              label={row.label}
              description={row.description}
              onPress={row.onPress}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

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
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {params.botId === null ? (
          <EmptyState
            title={gt`Bot not found`}
            detail={gt`This route is missing a bot ID. Open a bot from the bots list on Home.`}
          />
        ) : (
          <>
            <DirectoryGroup
              title={gt`Bot`}
              rows={[
                {
                  key: "general",
                  icon: "person.crop.circle",
                  label: gt`General`,
                  description: gt`Profile, avatar and purpose`,
                  onPress: () => openSection("general"),
                },
                {
                  key: "organization",
                  icon: "folder",
                  label: gt`Folders & pinning`,
                  description: gt`Bot folders and pinning`,
                  onPress: () => openSection("organization"),
                },
                {
                  key: "machine",
                  icon: "desktopcomputer",
                  label: gt`Machine`,
                  description: gt`Where this bot runs`,
                  onPress: () => openSection("machine"),
                },
              ]}
            />
            <DirectoryGroup
              title={gt`Work`}
              rows={[
                {
                  key: "memory",
                  icon: "doc.text",
                  label: gt`Memory & SOUL`,
                  description: gt`Memory files, edits and revisions`,
                  onPress: () => openSection("memory"),
                },
                {
                  key: "automations",
                  icon: "clock",
                  label: gt`Automations`,
                  description: gt`Schedules, check-ins and run history`,
                  onPress: () => openSection("automations"),
                },
                {
                  key: "connectors",
                  icon: "link",
                  label: gt`Connectors`,
                  description: gt`Manage connected apps`,
                  onPress: () => openSection("connectors"),
                },
                {
                  key: "groups",
                  icon: "person.2",
                  label: gt`Group chats`,
                  description: gt`Group chats and topics`,
                  onPress: () => {
                    if (params.environmentId === null) {
                      navigation.navigate("BotGroups", {});
                    } else {
                      navigation.navigate("BotGroups", {
                        environmentId: String(params.environmentId),
                      });
                    }
                  },
                },
              ]}
            />
            <DirectoryGroup
              title={gt`Maintenance`}
              rows={[
                {
                  key: "backup",
                  icon: "archivebox",
                  label: gt`Backup & Templates`,
                  description: gt`Backups, imports, restore and personal templates`,
                  onPress: () => openSection("backup"),
                },
                {
                  key: "advanced",
                  icon: "stethoscope",
                  label: gt`Advanced`,
                  description: gt`Diagnostics, Home authority and recovery`,
                  onPress: () => openSection("advanced"),
                },
              ]}
            />
          </>
        )}
      </ScrollView>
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
          <View className="flex-1 px-4 py-8">
            <EmptyState
              title={gt`Section not found`}
              detail={gt`Go back and choose a Bot settings section.`}
            />
          </View>
        </SettingsScreen>
      );
  }
}
