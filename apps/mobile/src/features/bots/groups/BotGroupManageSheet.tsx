import {
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupNamedBotMemberInput,
  type BotGroupNamedBot,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { BotMascot } from "../BotMascot";
import { errorMessage } from "../sections/botSectionPrimitives";
import type { useBotGroupWorkspace } from "../useMobileBots";
import {
  BotGroupAdvancedMemberForm,
  BotGroupBotPicker,
  type MobileBotGroupBotOption,
} from "./BotGroupMemberPicker";

type BotGroupWorkspaceReturn = ReturnType<typeof useBotGroupWorkspace>;

export function BotGroupManageSheet(props: {
  readonly workspace: BotGroupWorkspaceReturn;
  readonly accessibleBots: ReadonlyArray<MobileBotGroupBotOption>;
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
  }>;
  readonly onClose: () => void;
  readonly onTopicCreated?: (threadId: string) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const workspace = props.workspace;
  const [selectedAddKey, setSelectedAddKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [topicTitle, setTopicTitle] = useState("");
  const [topicError, setTopicError] = useState<string | null>(null);
  const [topicBusy, setTopicBusy] = useState(false);
  const activeMembers = workspace.members.filter((member) => member.active);
  const displayForMember = (member: BotGroupWorkspaceReturn["members"][number]) => {
    const display = botGroupMemberDisplay({
      member,
      bots: props.accessibleBots.map((bot) => ({
        id: bot.botId,
        name: bot.name,
      })),
      machines: props.machines.map((machine) => ({
        environmentId: String(machine.environmentId),
        label: machine.label,
      })),
      currentEnvironmentId: workspace.environmentKey,
      fallbackBotLabel: gt`Bot`,
      fallbackMachineLabel: gt`Unknown machine`,
      localMachineLabel: gt`This machine`,
    });
    const memberBot = props.accessibleBots.find((bot) => {
      if (bot.botId !== member.botId) return false;
      if (member.machineId === "local" || member.machineId === workspace.environmentKey) {
        return bot.environmentId === workspace.environmentKey;
      }
      return bot.environmentId === member.machineId;
    });
    return { display, mascot: memberBot?.mascot ?? null };
  };

  const addNamedMember = async () => {
    if (busy !== null || selectedAddKey === null) return;
    const bot = props.accessibleBots.find((candidate) => candidate.key === selectedAddKey);
    if (bot === undefined) return;
    const namedBot: BotGroupNamedBot = {
      environmentId: bot.environmentId,
      botId: bot.botId,
      name: bot.name,
    };
    const memberInput = botGroupNamedBotMemberInput({
      hostEnvironmentId: workspace.environmentKey,
      bot: namedBot,
    });
    if (memberInput === null) return;
    setBusy("member-add");
    setError(null);
    const result = await workspace.addGroupMember(memberInput);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setSelectedAddKey(null);
  };

  const removeMember = async (member: BotGroupWorkspaceReturn["members"][number]) => {
    if (busy !== null) return;
    setBusy(`member-remove:${member.botId}:${member.machineId}`);
    setError(null);
    const result = await workspace.removeGroupMember({
      botId: member.botId,
      machineId: member.machineId,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(result.error.message);
    }
  };

  const createTopic = async () => {
    if (topicBusy) return;
    setTopicBusy(true);
    setTopicError(null);
    const title = topicTitle.trim();
    const result = await workspace.createGroupThread(title.length === 0 ? gt`General` : title);
    setTopicBusy(false);
    if (result === null) {
      setTopicError(gt`Could not create the topic.`);
      return;
    }
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
    setTopicTitle("");
    props.onTopicCreated?.(result.value.thread.id);
  };

  return (
    <Sheet
      title={gt`Manage room`}
      onClose={props.onClose}
      dismissDisabled={busy !== null || topicBusy}
    >
      <SheetScrollView
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          gap: 16,
          paddingBottom: Math.max(insets.bottom, 24),
        }}
      >
        <View className="gap-1">
          <Text className="text-base font-t3-bold text-foreground">
            {workspace.room?.name ?? gt`Group chat`}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Members and topics for this group chat.`}
          </Text>
        </View>

        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {gt`Members (${{ count: String(activeMembers.length) }})`}
            </Text>
            <Button
              label={gt`Refresh`}
              tone="secondary"
              size="compact"
              loading={workspace.membersLoading}
              disabled={workspace.membersLoading || busy !== null}
              onPress={workspace.refresh}
            />
          </View>
          {workspace.membersLoading && workspace.members.length === 0 ? (
            <View className="items-center py-2">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : workspace.members.length === 0 ? (
            <Text className="text-xs text-foreground-muted">{gt`No members yet.`}</Text>
          ) : (
            <View className="gap-2">
              {workspace.members.map((member) => {
                const { display, mascot } = displayForMember(member);
                return (
                  <View
                    key={`${member.groupId}:${member.botId}:${member.machineId}`}
                    className="min-h-12 flex-row items-center gap-2 rounded-2xl border border-border-subtle p-2"
                  >
                    <BotMascot
                      botId={String(member.botId)}
                      mascot={mascot}
                      state={member.active ? "idle" : "paused"}
                      size={28}
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                        {display.displayName}
                      </Text>
                      <Text numberOfLines={1} className="text-xs text-foreground-muted">
                        {display.machineLabel}
                        {" · "}
                        {botGroupMemberMentionKey(member)}
                      </Text>
                    </View>
                    {member.active ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Remove ${{ name: display.displayName }}`}
                        disabled={busy !== null}
                        onPress={() => void removeMember(member)}
                        className="min-h-11 min-w-11 items-center justify-center rounded-full bg-subtle px-3 active:opacity-70"
                      >
                        {busy === `member-remove:${member.botId}:${member.machineId}` ? (
                          <AppActivityIndicator colorClassName="accent-icon-muted" />
                        ) : (
                          <Text className="text-xs font-t3-medium text-foreground">
                            {gt`Remove`}
                          </Text>
                        )}
                      </Pressable>
                    ) : (
                      <Text className="text-xs text-foreground-muted">{gt`Left`}</Text>
                    )}
                  </View>
                );
              })}
            </View>
          )}
          {workspace.membersError !== null ? (
            <Notice tone="danger" message={workspace.membersError} />
          ) : null}
          {error !== null ? <Notice tone="danger" message={error} /> : null}
          <View className="gap-2 rounded-2xl bg-subtle p-3">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              {gt`Add a Bot from your environments`}
            </Text>
            <BotGroupBotPicker
              bots={props.accessibleBots}
              selectedKeys={selectedAddKey === null ? [] : [selectedAddKey]}
              onToggle={(bot) =>
                setSelectedAddKey((current) => (current === bot.key ? null : bot.key))
              }
              disabled={busy !== null}
              emptyMessage={gt`No Bots are available to invite yet.`}
            />
            <Button
              label={gt`Add member`}
              icon="plus"
              tone="secondary"
              loading={busy === "member-add"}
              disabled={busy !== null || selectedAddKey === null}
              onPress={() => void addNamedMember()}
            />
          </View>
          <BotGroupAdvancedMemberForm
            disabled={busy !== null}
            busy={busy === "member-add"}
            onAdd={async (input) => {
              if (workspace.environmentKey.length === 0) {
                return { ok: false, message: gt`No environment is selected.` };
              }
              setBusy("member-add");
              setError(null);
              const result = await workspace.addGroupMember(input);
              setBusy(null);
              if (result === null) return { ok: false, message: gt`Could not add this member.` };
              if (!result.ok) return { ok: false, message: errorMessage(result) };
              return { ok: true };
            }}
          />
        </View>

        <View className="gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`Topics`}</Text>
          {workspace.threads.length === 0 ? (
            <Text className="text-xs text-foreground-muted">{gt`No topics yet.`}</Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {workspace.threads.map((thread) => (
                <Chip
                  key={thread.id}
                  size="small"
                  label={thread.title}
                  selected={thread.id === workspace.activeThreadId}
                  onPress={() => props.onTopicCreated?.(thread.id)}
                />
              ))}
            </View>
          )}
          <AppTextInput
            accessibilityLabel={gt`New topic title`}
            placeholder={gt`New topic title`}
            value={topicTitle}
            onChangeText={setTopicTitle}
          />
          <Button
            label={topicBusy ? gt`Creating…` : gt`Create topic`}
            icon="plus"
            tone="secondary"
            loading={topicBusy}
            disabled={topicBusy || busy !== null}
            onPress={() => void createTopic()}
          />
          {topicError !== null ? <Notice tone="danger" message={topicError} /> : null}
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
