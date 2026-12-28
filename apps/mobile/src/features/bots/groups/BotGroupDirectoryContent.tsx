import {
  botGroupNamedBotMembers,
  newBotGroupCreationId,
  resolveBotGroupInitialThread,
  type BotGroupNamedBot,
} from "@t3tools/client-runtime/bots";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { useBotDraftGuard } from "../botDraftGuard";
import { BotGroupBotPicker, type MobileBotGroupBotOption } from "./BotGroupMemberPicker";
import { useBotGroupDirectory } from "../useMobileBots";

export interface BotGroupOpenRoomTarget {
  readonly environmentId: string;
  readonly groupId: string;
  readonly topicId?: string | undefined;
}

function groupReplyModeLabel(
  gt: ReturnType<typeof useGT>,
  group: {
    readonly replyMode:
      | { readonly kind: "mentions" }
      | { readonly kind: "all" }
      | { readonly kind: "bot"; readonly botId: string };
  },
  bots: ReadonlyArray<MobileBotGroupBotOption>,
): string {
  const replyMode = group.replyMode;
  if (replyMode.kind === "mentions") return gt`Mentions only`;
  if (replyMode.kind === "all") return gt`Everyone`;
  const bot = bots.find((candidate) => candidate.botId === replyMode.botId);
  return bot === undefined ? gt`One Bot` : gt`Only ${{ name: bot.name }}`;
}

export function BotGroupDirectoryContent(props: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly active: boolean;
  readonly onOpenRoom: (target: BotGroupOpenRoomTarget) => void;
}) {
  const gt = useGT();
  const directory = useBotGroupDirectory({ active: props.active });
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const [name, setName] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlyArray<string>>([]);
  const [hostChoice, setHostChoice] = useState<string | null>(null);
  const [creationId, setCreationId] = useState(() => newBotGroupCreationId());
  const [createdGroup, setCreatedGroup] = useState<{
    readonly environmentId: string;
    readonly groupId: string;
    readonly name: string;
  } | null>(null);
  const [busy, setBusy] = useState<"group" | "topic" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [topicError, setTopicError] = useState<string | null>(null);

  const machines = directory.machines;
  const defaultHost =
    props.environmentId !== null &&
    props.environmentId !== undefined &&
    machines.some((machine) => String(machine.environmentId) === String(props.environmentId))
      ? String(props.environmentId)
      : (() => {
          const connected = machines.find((machine) => machine.connected);
          const first = connected ?? machines[0];
          return first === undefined ? null : String(first.environmentId);
        })();
  const effectiveHostId =
    hostChoice !== null && machines.some((machine) => String(machine.environmentId) === hostChoice)
      ? hostChoice
      : defaultHost;
  const selectedBots = directory.accessibleBots.filter((bot) => selectedKeys.includes(bot.key));
  const anyLoading = Object.values(directory.loadingByEnvironment).some((value) => value === true);
  const hasErrors = Object.values(directory.errorsByEnvironment).some((value) => value !== null);
  const locked = createdGroup !== null || busy !== null;
  useBotDraftGuard({
    dirty:
      newRoomOpen && (name.trim().length > 0 || selectedKeys.length > 0 || hostChoice !== null),
    message: gt`Your unsaved group chat draft will be lost.`,
  });
  const selectedHostConnected =
    effectiveHostId === null
      ? false
      : (machines.find((machine) => String(machine.environmentId) === effectiveHostId)?.connected ??
        false);

  const resetNewRoomDraft = () => {
    setName("");
    setSelectedKeys([]);
    setHostChoice(null);
    setCreationId(newBotGroupCreationId());
    setCreatedGroup(null);
    setError(null);
    setTopicError(null);
    setBusy(null);
  };

  const closeNewRoom = () => {
    if (busy !== null) return;
    if (createdGroup !== null) directory.refresh();
    resetNewRoomDraft();
    setNewRoomOpen(false);
  };

  const startGeneralTopic = async (created: {
    readonly environmentId: string;
    readonly groupId: string;
  }) => {
    const generalTitle = gt`General`;
    setBusy("topic");
    setTopicError(null);
    setError(null);
    const result = await directory.createGroupThread(
      EnvironmentId.make(created.environmentId),
      created.groupId,
      generalTitle,
    );
    setBusy(null);
    if (result === null) {
      setTopicError(gt`The General topic could not be started.`);
      return;
    }
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
    const environmentId = EnvironmentId.make(created.environmentId);
    resetNewRoomDraft();
    setNewRoomOpen(false);
    directory.refresh();
    props.onOpenRoom({
      environmentId: String(environmentId),
      groupId: created.groupId,
      topicId: result.value.thread.id,
    });
  };

  const submitNewRoom = async () => {
    if (busy !== null) return;
    if (createdGroup !== null) {
      await startGeneralTopic(createdGroup);
      return;
    }
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setError(gt`Enter a group chat name.`);
      return;
    }
    if (effectiveHostId === null) {
      setError(gt`Choose an environment to host this group chat.`);
      return;
    }
    if (!selectedHostConnected) {
      setError(gt`That machine is offline. Choose a connected machine.`);
      return;
    }
    const namedBots: ReadonlyArray<BotGroupNamedBot> = selectedBots.map((bot) => ({
      environmentId: bot.environmentId,
      botId: bot.botId,
      name: bot.name,
    }));
    const members = botGroupNamedBotMembers({
      hostEnvironmentId: effectiveHostId,
      bots: namedBots,
    });
    if (members.length === 0) {
      setError(gt`Choose at least one Bot to invite.`);
      return;
    }
    setBusy("group");
    setError(null);
    setTopicError(null);
    const environmentId = EnvironmentId.make(effectiveHostId);
    const generalTitle = gt`General`;
    const result = await directory.createGroup(environmentId, {
      id: creationId,
      name: trimmedName,
      members,
      initialTopicTitle: generalTitle,
    });
    if (result === null) {
      setBusy(null);
      setError(gt`Could not create the group chat.`);
      return;
    }
    if (!result.ok) {
      setBusy(null);
      setError(result.error.message);
      return;
    }
    const created = {
      environmentId: effectiveHostId,
      groupId: result.value.group.id,
      name: result.value.group.name,
    };
    setCreatedGroup(created);
    setBusy("topic");
    const resolved = await resolveBotGroupInitialThread({
      created: result.value,
      createThread: (groupId) => directory.createGroupThread(environmentId, groupId, generalTitle),
    });
    setBusy(null);
    if (!resolved.ok) {
      setTopicError(
        resolved.error === null
          ? gt`The General topic could not be started.`
          : resolved.error.message,
      );
      return;
    }
    resetNewRoomDraft();
    setNewRoomOpen(false);
    directory.refresh();
    props.onOpenRoom({
      environmentId: String(environmentId),
      groupId: created.groupId,
      topicId: resolved.thread.id,
    });
  };

  const toggleBot = (bot: MobileBotGroupBotOption) => {
    setSelectedKeys((current) =>
      current.includes(bot.key) ? current.filter((key) => key !== bot.key) : [...current, bot.key],
    );
  };

  return (
    <View className="gap-4" testID="bot-groups-directory">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Group chats`}
        </Text>
        <Button
          label={gt`New group chat`}
          icon="plus"
          tone="secondary"
          size="compact"
          onPress={() => {
            setError(null);
            setTopicError(null);
            setNewRoomOpen(true);
          }}
        />
      </View>
      {directory.error !== null ? <Notice tone="danger" message={directory.error} /> : null}
      {directory.loading && directory.rooms.length === 0 ? (
        <View className="items-center py-4">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : null}
      {machines.map((machine) => {
        const environmentKey = String(machine.environmentId);
        const rooms = directory.rooms.filter(
          (room) => String(room.environmentId) === environmentKey,
        );
        const loading = directory.loadingByEnvironment[environmentKey] === true;
        const error = directory.errorsByEnvironment[environmentKey] ?? null;
        if (rooms.length === 0 && error === null && !loading) return null;
        return (
          <View key={environmentKey} className="gap-2">
            {machines.length > 1 ? (
              <View className="flex-row items-center gap-2 px-1">
                <SymbolView
                  name="desktopcomputer"
                  size={12}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <Text className="text-xs font-t3-bold text-foreground-muted">{machine.label}</Text>
                {machine.connected ? null : (
                  <Text className="text-xs text-foreground-muted">{gt`Offline`}</Text>
                )}
              </View>
            ) : null}
            {loading && rooms.length === 0 ? (
              <View className="items-center py-3">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : null}
            {error !== null ? (
              <View className="gap-2">
                <Notice tone="danger" message={error} />
                <Button
                  label={gt`Retry`}
                  tone="secondary"
                  size="compact"
                  onPress={directory.refresh}
                />
              </View>
            ) : null}
            {rooms.map(({ group }) => (
              <Pressable
                key={`${environmentKey}:${group.id}`}
                accessibilityRole="button"
                accessibilityLabel={gt`Open group chat ${{ name: group.name }}`}
                testID={`bot-group-room-${group.id}`}
                onPress={() =>
                  props.onOpenRoom({
                    environmentId: environmentKey,
                    groupId: group.id,
                  })
                }
                className="min-h-14 flex-row items-center gap-3 rounded-[18px] border border-border-subtle bg-card px-4 py-3 active:opacity-70"
              >
                <View className="size-9 items-center justify-center rounded-full bg-subtle">
                  <SymbolView
                    name="person.2"
                    size={17}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                    {group.name}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {groupReplyModeLabel(gt, group, directory.accessibleBots)}
                    {" · "}
                    {gt`${{ count: String(group.members?.length ?? group.memberBotIds?.length ?? 0) }} members`}
                  </Text>
                </View>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
            ))}
          </View>
        );
      })}
      {!directory.loading && directory.rooms.length === 0 && !anyLoading && !hasErrors ? (
        <View className="gap-2 rounded-[18px] border border-dashed border-border-subtle p-4">
          <Text className="text-sm font-t3-medium text-foreground">{gt`No group chats yet.`}</Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Create a group chat with a few Bots, then start a topic to get going.`}
          </Text>
        </View>
      ) : null}
      {!directory.supported ? (
        <Notice message={gt`Bots are disabled or unavailable on this server.`} />
      ) : null}

      {newRoomOpen ? (
        <Sheet title={gt`New group chat`} onClose={closeNewRoom} dismissDisabled={busy !== null}>
          <SheetScrollView
            keyboardShouldPersistTaps="always"
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 12,
              gap: 12,
              paddingBottom: 24,
            }}
          >
            {machines.length > 1 ? (
              <View className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {gt`Room host`}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {machines.map((machine) => {
                    const machineId = String(machine.environmentId);
                    return (
                      <Chip
                        key={machineId}
                        size="small"
                        label={
                          machine.connected
                            ? machine.label
                            : gt`${{ name: machine.label }} (offline)`
                        }
                        selected={effectiveHostId === machineId}
                        disabled={locked || !machine.connected}
                        onPress={() => setHostChoice(machineId)}
                      />
                    );
                  })}
                </View>
              </View>
            ) : null}
            <AppTextInput
              accessibilityLabel={gt`Group chat name`}
              placeholder={gt`Group chat name`}
              value={name}
              editable={!locked}
              onChangeText={setName}
            />
            <View className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground">
                {gt`Choose Bots to invite`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Each Bot shows the machine it runs on.`}
              </Text>
            </View>
            <BotGroupBotPicker
              bots={directory.accessibleBots}
              selectedKeys={selectedKeys}
              onToggle={toggleBot}
              disabled={locked}
              emptyMessage={gt`No Bots are available to invite yet.`}
            />
            {error !== null ? <Notice tone="danger" message={error} /> : null}
            {createdGroup !== null && topicError !== null ? (
              <Notice
                tone="danger"
                title={gt`Group chat created`}
                message={gt`${{ name: createdGroup.name }} was created, but the General topic could not start: ${{ message: topicError }}`}
              />
            ) : null}
            {createdGroup !== null && topicError === null && busy === "topic" ? (
              <Text className="text-xs text-foreground-muted">
                {gt`Starting the General topic…`}
              </Text>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={
                  createdGroup === null
                    ? busy === "group"
                      ? gt`Creating…`
                      : gt`Create group chat`
                    : busy === "topic"
                      ? gt`Starting topic…`
                      : gt`Start topic`
                }
                icon="plus"
                loading={busy !== null}
                disabled={
                  busy !== null ||
                  (createdGroup === null && (name.trim().length === 0 || selectedKeys.length === 0))
                }
                onPress={() => void submitNewRoom()}
              />
              <Button
                label={gt`Cancel`}
                tone="secondary"
                disabled={busy !== null}
                onPress={closeNewRoom}
              />
            </View>
            {createdGroup !== null ? (
              <Text className="text-xs text-foreground-muted">
                {gt`The group chat already exists. Retrying starts only its General topic.`}
              </Text>
            ) : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}
