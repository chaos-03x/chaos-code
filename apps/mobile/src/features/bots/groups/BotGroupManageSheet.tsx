import {
  botGroupMemberDisplay,
  botGroupMemberMachineId,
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
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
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
  const [topicDeletingId, setTopicDeletingId] = useState<string | null>(null);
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
  const candidateBots = props.accessibleBots.filter((bot) => {
    const memberMachineId = botGroupMemberMachineId({
      hostEnvironmentId: workspace.environmentKey,
      botEnvironmentId: bot.environmentId,
    });
    return !activeMembers.some(
      (member) =>
        member.botId === bot.botId &&
        (member.machineId === memberMachineId ||
          (memberMachineId === "local" && member.machineId === workspace.environmentKey)),
    );
  });
  const selectedCandidate =
    selectedAddKey === null
      ? null
      : (candidateBots.find((candidate) => candidate.key === selectedAddKey) ?? null);

  const addNamedMember = async () => {
    if (busy !== null || selectedCandidate === null) return;
    const bot = selectedCandidate;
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

  const deleteTopic = async (thread: BotGroupWorkspaceReturn["threads"][number]) => {
    if (topicDeletingId !== null || topicBusy || busy !== null) return;
    setTopicDeletingId(thread.id);
    setTopicError(null);
    const result = await workspace.deleteBotGroupTopic(thread.id);
    setTopicDeletingId(null);
    if (result === null) return;
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
  };

  const confirmDeleteTopic = (thread: BotGroupWorkspaceReturn["threads"][number]) => {
    if (topicDeletingId !== null || topicBusy || busy !== null) return;
    Dialog.alert(
      gt`Delete topic?`,
      gt`${{ title: thread.title }} and its messages will be deleted. Active replies in this topic will stop.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            void deleteTopic(thread);
          },
        },
      ],
    );
  };

  return (
    <Sheet
      title={gt`Manage room`}
      onClose={props.onClose}
      dismissDisabled={busy !== null || topicBusy || topicDeletingId !== null}
    >
      <SheetScrollView
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          gap: 16,
          paddingBottom: Math.max(insets.bottom, 24) + 40,
        }}
      >
        <ListSection title={gt`Room settings`} separated>
          <ListRowLayout
            icon="person.2"
            label={workspace.room?.name ?? gt`Group chat`}
            description={gt`${{ count: String(activeMembers.length) }} active members`}
          />
          <ListActionRow
            icon="arrow.clockwise"
            label={gt`Refresh`}
            loading={workspace.membersLoading}
            disabled={workspace.membersLoading || busy !== null}
            onPress={workspace.refresh}
          />
        </ListSection>

        <ListSection
          title={gt`Members`}
          trailing={
            <Text textRole="footnote" className="text-foreground-muted">
              {String(activeMembers.length)}
            </Text>
          }
          separated
        >
          {workspace.membersLoading && workspace.members.length === 0 ? (
            <View className="items-center py-3">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : workspace.members.length === 0 ? (
            <ListRowLayout label={gt`No members yet.`} />
          ) : (
            workspace.members.map((member) => {
              const { display, mascot } = displayForMember(member);
              return (
                <ListRowLayout
                  key={`${member.groupId}:${member.botId}:${member.machineId}`}
                  leading={
                    <BotMascot
                      botId={String(member.botId)}
                      mascot={mascot}
                      state={member.active ? "idle" : "paused"}
                      size={24}
                      badge={false}
                    />
                  }
                  label={display.displayName}
                  description={`${display.machineLabel} · ${botGroupMemberMentionKey(member)}`}
                  accessory={
                    member.active ? (
                      <Button
                        label={gt`Remove`}
                        tone="secondary"
                        size="compact"
                        loading={busy === `member-remove:${member.botId}:${member.machineId}`}
                        disabled={busy !== null}
                        onPress={() => void removeMember(member)}
                      />
                    ) : (
                      <Text textRole="footnote" className="text-foreground-muted">
                        {gt`Left`}
                      </Text>
                    )
                  }
                />
              );
            })
          )}
        </ListSection>
        {workspace.membersError !== null ? (
          <Notice tone="danger" message={workspace.membersError} />
        ) : null}
        {error !== null ? <Notice tone="danger" message={error} /> : null}

        <ListSection title={gt`Add bot`} separated>
          <BotGroupBotPicker
            bots={candidateBots}
            selectedKeys={selectedCandidate === null ? [] : [selectedCandidate.key]}
            onToggle={(bot) =>
              setSelectedAddKey((current) => (current === bot.key ? null : bot.key))
            }
            disabled={busy !== null}
            emptyMessage={gt`No Bots are available to invite yet.`}
          />
          <ListActionRow
            icon="plus"
            label={gt`Add member`}
            loading={busy === "member-add"}
            disabled={busy !== null || selectedCandidate === null}
            onPress={() => void addNamedMember()}
          />
        </ListSection>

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

        <ListSection title={gt`Topics`} separated>
          {workspace.threads.length === 0 ? (
            <ListRowLayout label={gt`No topics yet.`} />
          ) : (
            workspace.threads.map((thread) => {
              const current = thread.id === workspace.activeThreadId;
              const deleting = topicDeletingId === thread.id;
              return (
                <View
                  key={thread.id}
                  className="min-h-14 flex-row items-center gap-2 bg-grouped-card px-4 py-2"
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={thread.title}
                    disabled={deleting}
                    onPress={() => props.onTopicCreated?.(thread.id)}
                    className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
                  >
                    <SymbolView
                      name="bubble.left"
                      size={18}
                      tintColorClassName={current ? "accent-icon" : "accent-icon-muted"}
                      type="monochrome"
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text textRole="body" numberOfLines={1} className="text-foreground">
                        {thread.title}
                      </Text>
                      {current ? (
                        <Text textRole="footnote" className="text-foreground-muted">
                          {gt`Current topic`}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Delete ${{ title: thread.title }}`}
                    testID={`bot-group-topic-delete-${thread.id}`}
                    hitSlop={8}
                    disabled={topicDeletingId !== null || topicBusy || busy !== null}
                    onPress={() => confirmDeleteTopic(thread)}
                    className="min-h-11 min-w-11 items-center justify-center rounded-full active:opacity-70"
                  >
                    {deleting ? (
                      <AppActivityIndicator colorClassName="accent-danger-foreground" />
                    ) : (
                      <SymbolView
                        name="trash"
                        size={16}
                        tintColorClassName="accent-danger-foreground"
                        type="monochrome"
                      />
                    )}
                  </Pressable>
                </View>
              );
            })
          )}
          <ListInputRow
            label={gt`New topic`}
            accessibilityLabel={gt`New topic title`}
            placeholder={gt`New topic title`}
            value={topicTitle}
            disabled={topicBusy || busy !== null}
            onChangeText={setTopicTitle}
          />
          <ListActionRow
            icon="plus"
            label={topicBusy ? gt`Creating…` : gt`Create topic`}
            loading={topicBusy}
            disabled={topicBusy || busy !== null}
            onPress={() => void createTopic()}
          />
        </ListSection>
        {topicError !== null ? <Notice tone="danger" message={topicError} /> : null}
      </SheetScrollView>
    </Sheet>
  );
}
