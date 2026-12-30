import {
  botGroupNamedBotMembers,
  newBotGroupCreationId,
  resolveBotGroupInitialThread,
  type BotGroupNamedBot,
} from "@t3tools/client-runtime/bots";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { useBotDraftGuard } from "../botDraftGuard";
import { useBotGroupDirectory } from "../useMobileBots";
import { BotGroupBotPicker, type MobileBotGroupBotOption } from "./BotGroupMemberPicker";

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
  readonly newRoomOpen?: boolean | undefined;
  readonly onNewRoomOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const directory = useBotGroupDirectory({ active: props.active });
  const [internalNewRoomOpen, setInternalNewRoomOpen] = useState(false);
  const newRoomOpen = props.newRoomOpen ?? internalNewRoomOpen;
  const setNewRoomOpen = (open: boolean) => {
    setInternalNewRoomOpen(open);
    props.onNewRoomOpenChange?.(open);
  };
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

  const createLabel =
    createdGroup === null
      ? busy === "group"
        ? gt`Creating…`
        : gt`Create group chat`
      : busy === "topic"
        ? gt`Starting topic…`
        : gt`Start topic`;
  const createDisabled =
    busy !== null ||
    (createdGroup === null && (name.trim().length === 0 || selectedKeys.length === 0));

  return (
    <View className="gap-4" testID="bot-groups-directory">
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
          <ListSection
            key={environmentKey}
            title={machine.connected ? machine.label : gt`${{ name: machine.label }} (offline)`}
            titleIcon={
              <SymbolView
                name="desktopcomputer"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            }
            trailing={
              rooms.length > 0 ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {String(rooms.length)}
                </Text>
              ) : undefined
            }
            separated
          >
            {loading && rooms.length === 0 ? (
              <View className="items-center py-3">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : null}
            {error !== null ? (
              <>
                <ListRowLayout label={gt`Could not load group chats`} problem={error} />
                <ListActionRow
                  icon="arrow.clockwise"
                  label={gt`Retry`}
                  disabled={loading}
                  onPress={directory.refresh}
                />
              </>
            ) : null}
            {rooms.map(({ group }) => (
              <View key={`${environmentKey}:${group.id}`} testID={`bot-group-room-${group.id}`}>
                <ListRow
                  icon="person.2"
                  label={group.name}
                  description={`${groupReplyModeLabel(gt, group, directory.accessibleBots)} · ${gt`${{ count: String(group.members?.length ?? group.memberBotIds?.length ?? 0) }} members`}`}
                  onPress={() =>
                    props.onOpenRoom({
                      environmentId: environmentKey,
                      groupId: group.id,
                    })
                  }
                />
              </View>
            ))}
          </ListSection>
        );
      })}
      {!directory.supported ? (
        <Notice message={gt`Bots are disabled or unavailable on this server.`} />
      ) : null}
      {!directory.loading &&
      directory.rooms.length === 0 &&
      !anyLoading &&
      !hasErrors &&
      directory.supported ? (
        <EmptyState
          title={gt`No group chats yet.`}
          detail={gt`Create a group chat with a few Bots, then start a topic to get going.`}
          variant="plain"
        />
      ) : null}
      <ListSection>
        <ListActionRow
          icon="plus"
          label={gt`New group chat`}
          disabled={busy !== null}
          onPress={() => {
            setError(null);
            setTopicError(null);
            setNewRoomOpen(true);
          }}
        />
      </ListSection>

      {newRoomOpen ? (
        <Sheet title={gt`New group chat`} onClose={closeNewRoom} dismissDisabled={busy !== null}>
          <View className="flex-1">
            <SheetScrollView
              className="flex-1"
              keyboardShouldPersistTaps="always"
              contentContainerStyle={{
                paddingHorizontal: 16,
                paddingTop: 12,
                gap: 16,
              }}
            >
              {machines.length > 1 ? (
                <ListSection title={gt`Room host`} separated>
                  {machines.map((machine) => {
                    const machineId = String(machine.environmentId);
                    return (
                      <ListChoiceRow
                        key={machineId}
                        label={
                          machine.connected
                            ? machine.label
                            : gt`${{ name: machine.label }} (offline)`
                        }
                        description={machine.connected ? gt`Online` : gt`Offline`}
                        leading={
                          <SymbolView
                            name="desktopcomputer"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                            type="monochrome"
                          />
                        }
                        selected={effectiveHostId === machineId}
                        disabled={locked || !machine.connected}
                        onPress={() => setHostChoice(machineId)}
                      />
                    );
                  })}
                </ListSection>
              ) : null}
              <ListSection separated>
                <ListInputRow
                  label={gt`Name`}
                  accessibilityLabel={gt`Group chat name`}
                  placeholder={gt`Group chat name`}
                  value={name}
                  disabled={locked}
                  onChangeText={setName}
                />
              </ListSection>
              <ListSection
                title={gt`Invite Bots`}
                footer={gt`Each Bot shows the machine it runs on.`}
                separated
              >
                <BotGroupBotPicker
                  bots={directory.accessibleBots}
                  selectedKeys={selectedKeys}
                  onToggle={toggleBot}
                  disabled={locked}
                  emptyMessage={gt`No Bots are available to invite yet.`}
                />
              </ListSection>
              {error !== null ? <Notice tone="danger" message={error} /> : null}
              {createdGroup !== null && topicError !== null ? (
                <Notice
                  tone="danger"
                  title={gt`Group chat created`}
                  message={gt`${{ name: createdGroup.name }} was created, but the General topic could not start: ${{ message: topicError }}`}
                />
              ) : null}
              {createdGroup !== null && topicError === null && busy === "topic" ? (
                <Text textRole="footnote" className="px-1 text-foreground-muted">
                  {gt`Starting the General topic…`}
                </Text>
              ) : null}
              {createdGroup !== null ? (
                <Text textRole="footnote" className="px-1 text-foreground-muted">
                  {gt`The group chat already exists. Retrying starts only its General topic.`}
                </Text>
              ) : null}
            </SheetScrollView>
            <View
              className="flex-row gap-2 border-t border-border-subtle bg-sheet-solid px-4 pt-2.5"
              style={{ paddingBottom: Math.max(insets.bottom, 24) }}
            >
              <View className="flex-1">
                <Button
                  label={gt`Cancel`}
                  tone="secondary"
                  fullWidth
                  disabled={busy !== null}
                  onPress={closeNewRoom}
                />
              </View>
              <View className="flex-1">
                <Button
                  label={createLabel}
                  tone="primary"
                  fullWidth
                  loading={busy !== null}
                  disabled={createDisabled}
                  onPress={() => void submitNewRoom()}
                />
              </View>
            </View>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}
