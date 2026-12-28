import { useGT } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { Notice } from "../../../components/ui/Notice";
import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
} from "@t3tools/client-runtime/bots";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useWorkspaceEnvironments } from "../../../state/workspace";
import { useReportBotDraftDirty } from "../botDraftGuard";
import { BotMascot } from "../BotMascot";
import type {
  BotGroupMemberView,
  BotGroupMessageView,
  BotGroupRunStopView,
  BotGroupThreadView,
  BotGroupView,
  MobileBotHomeReturn,
} from "../useMobileBots";
import { BotCard, errorMessage } from "./botSectionPrimitives";

export function GroupsCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly groups: ReadonlyArray<BotGroupView>;
  readonly selectedGroupId: string | null;
  readonly threads: ReadonlyArray<BotGroupThreadView>;
  readonly threadsCursor: string | null;
  readonly threadsLoading: boolean;
  readonly threadsError: string | null;
  readonly members?: ReadonlyArray<BotGroupMemberView> | undefined;
  readonly membersLoading?: boolean | undefined;
  readonly membersError?: string | null | undefined;
  readonly onLoadMembers?: MobileBotHomeReturn["loadGroupMembers"] | undefined;
  readonly onAddMember?: MobileBotHomeReturn["addGroupMember"] | undefined;
  readonly onRemoveMember?: MobileBotHomeReturn["removeGroupMember"] | undefined;
  readonly messages: ReadonlyArray<BotGroupMessageView>;
  readonly messagesHasMoreOlder: boolean;
  readonly messagesLoading: boolean;
  readonly messagesError: string | null;
  readonly selectedThreadId: string | null;
  readonly runStop: BotGroupRunStopView | null;
  readonly onSelectGroup: MobileBotHomeReturn["selectGroup"];
  readonly onSelectThread: MobileBotHomeReturn["selectGroupThread"];
  readonly onCreate: MobileBotHomeReturn["createGroup"];
  readonly onNewThread: MobileBotHomeReturn["createGroupThread"];
  readonly onSend: MobileBotHomeReturn["sendGroupMessage"];
  readonly onStop: MobileBotHomeReturn["stopGroupRun"];
  readonly onLoadMoreThreads: MobileBotHomeReturn["loadMoreGroupThreads"];
  readonly onLoadEarlier: MobileBotHomeReturn["loadEarlierGroupMessages"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const environments = useWorkspaceEnvironments();
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showNewThread, setShowNewThread] = useState(false);
  const [name, setName] = useState("");
  const [memberIds, setMemberIds] = useState<ReadonlyArray<string>>([]);
  const [memberBotId, setMemberBotId] = useState("");
  const [memberMachineId, setMemberMachineId] = useState("");
  const [memberHandle, setMemberHandle] = useState("");
  const [threadTitle, setThreadTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedGroup = props.groups.find((group) => group.id === props.selectedGroupId) ?? null;
  const currentEnvironmentId = props.environmentId === null ? null : String(props.environmentId);
  const machines = environments.map((environment) => ({
    environmentId: String(environment.environmentId),
    label: environment.environmentLabel,
  }));
  const memberDisplayFor = (member: BotGroupMemberView) =>
    botGroupMemberDisplay({
      member,
      bots: props.bots,
      machines,
      currentEnvironmentId,
      fallbackBotLabel: gt`Bot`,
      fallbackMachineLabel: gt`Unknown machine`,
    });
  const draftScope =
    props.environmentId === null || selectedGroup === null || props.selectedThreadId === null
      ? null
      : {
          environmentId: props.environmentId,
          groupId: selectedGroup.id,
          threadId: props.selectedThreadId,
        };
  const message = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.get(draftScope),
    () => "",
  );
  const draftDirty =
    name.trim().length > 0 ||
    memberIds.length > 0 ||
    memberBotId.trim().length > 0 ||
    memberMachineId.trim().length > 0 ||
    memberHandle.trim().length > 0 ||
    threadTitle.trim().length > 0;

  useReportBotDraftDirty(draftDirty, props.onDraftDirtyChange);

  const toggleMember = (botId: string) => {
    setMemberIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const createGroup = async () => {
    setBusy("group");
    setError(null);
    setNotice(null);
    const result = await props.onCreate({ name, memberBotIds: memberIds });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setName("");
    setMemberIds([]);
    setShowNewGroup(false);
    setNotice(gt`Created group ${{ name: result.value.group.name }}.`);
  };

  const createThread = async () => {
    if (selectedGroup === null) return;
    setBusy("thread");
    setError(null);
    setNotice(null);
    const result = await props.onNewThread({ groupId: selectedGroup.id, title: threadTitle });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setThreadTitle("");
    setShowNewThread(false);
    setNotice(gt`Started thread ${{ title: result.value.thread.title }}.`);
  };

  const send = async () => {
    if (selectedGroup === null || props.selectedThreadId === null || draftScope === null) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const result = await props.onSend({
      groupId: selectedGroup.id,
      threadId: props.selectedThreadId,
      text: message,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    // The room that was sent from, even if another room opened while the send was in flight.
    botGroupDrafts.clear(draftScope);
    setNotice(gt`Message sent.`);
  };

  const stop = async () => {
    if (selectedGroup === null || props.selectedThreadId === null) return;
    setBusy("stop");
    setError(null);
    setNotice(null);
    const result = await props.onStop({
      groupId: selectedGroup.id,
      threadId: props.selectedThreadId,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Stopped the current replies.`);
  };

  const addMember = async () => {
    if (selectedGroup === null || props.onAddMember === undefined) return;
    const botId = memberBotId.trim();
    if (botId.length === 0) {
      setError(gt`Choose a bot to add to the group.`);
      return;
    }
    setBusy("member-add");
    setError(null);
    setNotice(null);
    const result = await props.onAddMember({
      groupId: selectedGroup.id,
      botId,
      machineId: memberMachineId.trim().length === 0 ? null : memberMachineId.trim(),
      handle: memberHandle.trim().length === 0 ? null : memberHandle.trim(),
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setMemberBotId("");
    setMemberMachineId("");
    setMemberHandle("");
    setNotice(gt`Added ${{ name: memberDisplayFor(result.value.member).displayName }}.`);
  };

  const appendMention = (member: BotGroupMemberView) => {
    if (draftScope === null) return;
    const key = botGroupMemberMentionKey(member);
    if (message.includes(key)) return;
    const trimmedMessage = message.trimEnd();
    botGroupDrafts.set(
      draftScope,
      trimmedMessage.length === 0 ? `${key} ` : `${trimmedMessage} ${key} `,
    );
  };

  const removeMember = async (member: BotGroupMemberView) => {
    if (selectedGroup === null || props.onRemoveMember === undefined) return;
    setBusy(`member:${member.botId}:${member.machineId}`);
    setError(null);
    setNotice(null);
    const result = await props.onRemoveMember({
      groupId: selectedGroup.id,
      botId: member.botId,
      machineId: member.machineId,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Removed the group member.`);
  };

  return (
    <BotCard title={gt`Group chats`} subtitle={gt`Talk with several bots in one shared thread`}>
      {props.groups.length === 0 ? (
        <View className="gap-2 rounded-xl border border-dashed border-border-subtle p-3">
          <Text className="text-sm font-t3-medium text-foreground">{gt`Start a group chat`}</Text>
          <Text className="text-xs text-foreground-muted">{gt`No group chats yet.`}</Text>
          {showNewGroup ? null : (
            <Button
              label={gt`New group`}
              icon="plus"
              tone="secondary"
              onPress={() => setShowNewGroup(true)}
            />
          )}
        </View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
        >
          {props.groups.map((group) => (
            <Chip
              key={group.id}
              size="small"
              label={group.name}
              selected={group.id === selectedGroup?.id}
              disabled={busy !== null}
              onPress={() => {
                props.onSelectGroup(group.id);
                setError(null);
                setNotice(null);
              }}
            />
          ))}
        </ScrollView>
      )}

      {selectedGroup === null ? null : (
        <View className="gap-3 rounded-xl border border-border-subtle p-3">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {selectedGroup.name}
          </Text>
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Members`}
              </Text>
              {props.onLoadMembers === undefined ? null : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Refresh group members`}
                  disabled={busy !== null || props.membersLoading === true}
                  onPress={() => void props.onLoadMembers?.(selectedGroup.id)}
                  className="min-h-11 items-center justify-center rounded-full bg-subtle px-3 active:opacity-70"
                >
                  <Text className="text-xs font-t3-medium text-foreground">{gt`Refresh`}</Text>
                </Pressable>
              )}
            </View>
            {props.membersLoading === true && (props.members ?? []).length === 0 ? (
              <View className="items-center py-2">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : (props.members ?? []).length === 0 ? (
              <Text className="text-xs text-foreground-muted">{gt`No members yet.`}</Text>
            ) : (
              <View className="gap-2">
                {(props.members ?? []).map((member) => {
                  const display = memberDisplayFor(member);
                  const bot = display.bot;
                  return (
                    <View
                      key={`${member.groupId}:${member.botId}:${member.machineId}`}
                      className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle p-2"
                    >
                      {bot === null ? null : (
                        <BotMascot
                          botId={String(bot.id)}
                          mascot={bot.mascot ?? null}
                          state={member.active ? "idle" : "paused"}
                          size={28}
                        />
                      )}
                      <View className="min-w-0 flex-1">
                        <Text numberOfLines={1} className="font-t3-medium text-foreground">
                          {display.displayName}
                        </Text>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {display.machineLabel}
                          {member.active ? "" : gt` · left`}
                        </Text>
                      </View>
                      {member.active && props.onRemoveMember !== undefined ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Remove ${{ name: display.displayName }}`}
                          disabled={busy !== null}
                          onPress={() => void removeMember(member)}
                          className="min-h-11 min-w-11 items-center justify-center rounded-full bg-subtle px-3 active:opacity-70"
                        >
                          <Text className="text-xs font-t3-medium text-foreground">
                            {gt`Remove`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
            {props.membersError ? <Notice tone="danger" message={props.membersError} /> : null}
            {props.onAddMember === undefined ? null : (
              <View className="gap-2 rounded-xl bg-subtle p-3">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {gt`Add a member (cross-machine ok)`}
                </Text>
                {props.bots.length === 0 ? null : (
                  <View className="flex-row flex-wrap gap-2">
                    {props.bots.map((bot) => (
                      <Chip
                        key={String(bot.id)}
                        size="small"
                        label={bot.name}
                        selected={memberBotId.trim() === String(bot.id)}
                        disabled={busy !== null}
                        onPress={() => setMemberBotId(String(bot.id))}
                      />
                    ))}
                  </View>
                )}
                <AppTextInput
                  accessibilityLabel={gt`Member bot ID`}
                  placeholder={gt`Bot ID`}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={memberBotId}
                  onChangeText={setMemberBotId}
                />
                <AppTextInput
                  accessibilityLabel={gt`Member machine ID`}
                  placeholder={gt`Machine ID (optional)`}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={memberMachineId}
                  onChangeText={setMemberMachineId}
                />
                <AppTextInput
                  accessibilityLabel={gt`Member handle`}
                  placeholder={gt`Handle (optional)`}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={memberHandle}
                  onChangeText={setMemberHandle}
                />
                <Button
                  label={gt`Add member`}
                  icon="plus"
                  tone="secondary"
                  loading={busy === "member-add"}
                  disabled={busy !== null || memberBotId.trim().length === 0}
                  onPress={() => void addMember()}
                />
              </View>
            )}
          </View>
          {props.threads.length > 0 ? (
            <View className="flex-row flex-wrap items-center gap-2">
              {props.threads.map((thread) => (
                <Chip
                  key={thread.id}
                  size="small"
                  label={thread.title}
                  selected={thread.id === props.selectedThreadId}
                  disabled={busy !== null}
                  onPress={() => {
                    props.onSelectThread(thread.id);
                    setError(null);
                    setNotice(null);
                  }}
                />
              ))}
              {props.threadsCursor === null ? null : (
                <Button
                  label={props.threadsLoading ? gt`Loading…` : gt`More threads`}
                  tone="secondary"
                  loading={props.threadsLoading}
                  disabled={props.threadsLoading || busy !== null}
                  onPress={() => void props.onLoadMoreThreads()}
                />
              )}
            </View>
          ) : props.threadsLoading ? (
            <View className="items-center py-2">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : (
            <View className="gap-2 rounded-xl border border-dashed border-border-subtle p-3">
              <Text className="text-xs text-foreground-muted">
                {gt`No threads yet. Start one below.`}
              </Text>
              {showNewThread ? (
                <View className="gap-2">
                  <AppTextInput
                    accessibilityLabel={gt`New group thread title`}
                    placeholder={gt`New thread title`}
                    value={threadTitle}
                    onChangeText={setThreadTitle}
                  />
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={gt`Create topic`}
                      icon="plus"
                      tone="secondary"
                      loading={busy === "thread"}
                      disabled={busy !== null}
                      onPress={() => void createThread()}
                    />
                    <Button
                      label={gt`Cancel`}
                      tone="secondary"
                      disabled={busy !== null}
                      onPress={() => {
                        setShowNewThread(false);
                        setThreadTitle("");
                      }}
                    />
                  </View>
                </View>
              ) : (
                <Button
                  label={gt`Create topic`}
                  icon="plus"
                  tone="secondary"
                  disabled={busy !== null}
                  onPress={() => setShowNewThread(true)}
                />
              )}
            </View>
          )}
          {props.threadsError !== null ? (
            <Notice tone="danger" message={props.threadsError} />
          ) : null}

          {props.selectedThreadId === null ? null : (
            <View className="gap-2">
              {props.messages.length > 0 ? (
                <View className="gap-2">
                  {props.messagesHasMoreOlder ? (
                    <Button
                      label={props.messagesLoading ? gt`Loading…` : gt`Load earlier`}
                      tone="secondary"
                      loading={props.messagesLoading}
                      disabled={props.messagesLoading}
                      onPress={() => void props.onLoadEarlier()}
                    />
                  ) : null}
                  {props.messages.map((entry) => (
                    <View key={entry.id} className="gap-0.5 rounded-xl bg-subtle px-3 py-2">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {entry.senderKind === "user" ? gt`You` : gt`Bot`}
                      </Text>
                      <Text selectable className="text-sm text-foreground">
                        {entry.text}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : props.messagesLoading ? (
                <View className="items-center py-2">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">{gt`No messages yet.`}</Text>
              )}
              {props.messagesError !== null ? (
                <Notice tone="danger" message={props.messagesError} />
              ) : null}
              {(props.members ?? []).length === 0 ? null : (
                <View className="flex-row flex-wrap gap-2">
                  {(props.members ?? []).map((member) => {
                    const display = memberDisplayFor(member);
                    return (
                      <Chip
                        key={`${member.groupId}:${member.botId}:${member.machineId}:mention`}
                        size="small"
                        label={botGroupMemberMentionLabel(display, member)}
                        disabled={busy !== null}
                        onPress={() => appendMention(member)}
                      />
                    );
                  })}
                </View>
              )}
              <AppTextInput
                accessibilityLabel={gt`Group message`}
                placeholder={gt`Message the group`}
                multiline
                value={message}
                onChangeText={(text) => {
                  if (draftScope !== null) botGroupDrafts.set(draftScope, text);
                }}
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={gt`Send`}
                  loading={busy === "send"}
                  disabled={busy !== null || message.trim().length === 0}
                  onPress={() => void send()}
                />
                <Button
                  label={gt`Stop replies`}
                  tone="secondary"
                  loading={busy === "stop"}
                  disabled={busy !== null}
                  onPress={() => void stop()}
                />
              </View>
              <Text className="text-xs text-foreground-muted">
                {gt`Group messages always come from you. Mention a bot with @ to ask only that bot.`}
              </Text>
            </View>
          )}

          {props.threads.length > 0 || props.selectedThreadId !== null ? (
            <View className="flex-row gap-2">
              <AppTextInput
                accessibilityLabel={gt`New group thread title`}
                placeholder={gt`New thread title`}
                value={threadTitle}
                onChangeText={setThreadTitle}
                className="min-h-11 flex-1 py-2"
              />
              <Button
                label={gt`New thread`}
                icon="plus"
                tone="secondary"
                loading={busy === "thread"}
                disabled={busy !== null}
                onPress={() => void createThread()}
              />
            </View>
          ) : null}
        </View>
      )}

      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {props.runStop === null ? null : (
        <Text className="text-xs text-foreground-muted">{gt`Stopped the current replies.`}</Text>
      )}

      {showNewGroup ? (
        <View className="gap-2 rounded-xl bg-subtle p-3">
          <AppTextInput
            accessibilityLabel={gt`Group room name`}
            placeholder={gt`Room name`}
            value={name}
            onChangeText={setName}
          />
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt`Choose bots to include`}
          </Text>
          {props.bots.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt`No bots are available to add yet.`}
            </Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {props.bots.map((bot) => {
                const botId = String(bot.id);
                return (
                  <Chip
                    key={botId}
                    size="small"
                    label={bot.name}
                    selected={memberIds.includes(botId)}
                    disabled={busy !== null}
                    onPress={() => toggleMember(botId)}
                  />
                );
              })}
            </View>
          )}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Create group`}
              icon="plus"
              loading={busy === "group"}
              disabled={busy !== null}
              onPress={() => void createGroup()}
            />
            <Button
              label={gt`Cancel`}
              tone="secondary"
              disabled={busy !== null}
              onPress={() => setShowNewGroup(false)}
            />
          </View>
        </View>
      ) : props.groups.length === 0 ? null : (
        <Button
          label={gt`New group`}
          icon="plus"
          tone="secondary"
          onPress={() => setShowNewGroup(true)}
        />
      )}
    </BotCard>
  );
}
