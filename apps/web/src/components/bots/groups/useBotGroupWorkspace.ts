import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_GROUP_MESSAGE_SEND_OPERATION,
  botGroupEarliestSequence,
  botGroupMergeMessages,
  botGroupMessageIntentKey,
  botGroupNextAfterSequence,
  botGroupThreadHasActiveReplies,
  createBotIdempotencyRegistry,
  isBotGroupTopicNotFoundFailure,
  planBotGroupThreadDelete,
  resolveBotGroupActiveThread,
  sameBotGroupScope,
} from "@t3tools/client-runtime/bots";
import { useEffect, useRef, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveBotRpcInvoker, useBotsStore } from "../useBotsController";
import type {
  BotGroupMemberView,
  BotGroupMessageView,
  BotGroupRouteView,
  BotGroupRunStopView,
  BotGroupThreadsListResultView,
  BotGroupThreadView,
  BotGroupView,
  BotRpcResult,
} from "../useBotsController";

interface GroupRoomSnapshot {
  readonly key: string;
  readonly room: BotGroupView | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface GroupThreadsSnapshot {
  readonly key: string;
  readonly threads: ReadonlyArray<BotGroupThreadView>;
  readonly nextCursor: string | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface GroupMembersSnapshot {
  readonly key: string;
  readonly members: ReadonlyArray<BotGroupMemberView>;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface GroupMessagesSnapshot {
  readonly key: string;
  readonly messages: ReadonlyArray<BotGroupMessageView>;
  readonly hasMoreOlder: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface InFlightGroupSend {
  promise: Promise<BotRpcResult<BotGroupRouteView>>;
  apply: (result: BotRpcResult<BotGroupRouteView>) => void;
}
const groupMessageIntents = createBotIdempotencyRegistry();
const inFlightGroupSends = new Map<string, InFlightGroupSend>();

interface GroupRoomActiveScope {
  readonly environmentId: string | null;
  readonly groupId: string | null;
  readonly threadId: string | null;
}

type SnapshotUpdater<T> = (updater: (current: T | null) => T | null) => void;

const beginThreadsReload = (
  setThreadsSnapshot: SnapshotUpdater<GroupThreadsSnapshot>,
  targetKey: string,
) => {
  setThreadsSnapshot((current) =>
    current?.key === targetKey
      ? { key: targetKey, threads: [], nextCursor: null, loaded: false, error: null }
      : current,
  );
};

const reloadThreadsFirstPage = (
  targetEnvironmentId: EnvironmentId,
  targetGroupId: string,
  targetKey: string,
  setThreadsSnapshot: SnapshotUpdater<GroupThreadsSnapshot>,
  activeScopeRef: { readonly current: GroupRoomActiveScope },
): Promise<BotRpcResult<BotGroupThreadsListResultView>> =>
  resolveBotRpcInvoker(targetEnvironmentId)
    .groupsThreadsList({ groupId: targetGroupId, limit: 30 })
    .then((page) => {
      if (
        sameBotGroupScope(
          activeScopeRef.current,
          { environmentId: String(targetEnvironmentId), groupId: targetGroupId },
          { includeThread: false },
        )
      ) {
        setThreadsSnapshot((current) => {
          if (current?.key !== targetKey) return current;
          if (!page.ok) {
            return {
              key: targetKey,
              threads: [],
              nextCursor: null,
              loaded: true,
              error: page.error.message,
            };
          }
          return {
            key: targetKey,
            threads: page.value.threads,
            nextCursor: page.value.nextCursor,
            loaded: true,
            error: null,
          };
        });
      }
      return page;
    });

const handleTopicNotFound = (input: {
  readonly targetEnvironmentId: EnvironmentId;
  readonly targetGroupId: string;
  readonly targetKey: string;
  readonly messagesKey: string;
  readonly setMessagesSnapshot: SnapshotUpdater<GroupMessagesSnapshot>;
  readonly setThreadsSnapshot: SnapshotUpdater<GroupThreadsSnapshot>;
  readonly afterSequenceRef: { current: { readonly key: string; readonly value: number } };
  readonly activeScopeRef: { readonly current: GroupRoomActiveScope };
}) => {
  // Clear the stale topic page and reload the room's topics; its draft stays in the topic store
  // and is never sent to a fallback topic.
  input.setMessagesSnapshot((current) =>
    current?.key === input.messagesKey
      ? { key: input.messagesKey, messages: [], hasMoreOlder: false, loaded: true, error: null }
      : current,
  );
  input.afterSequenceRef.current = { key: input.messagesKey, value: 0 };
  beginThreadsReload(input.setThreadsSnapshot, input.targetKey);
  void reloadThreadsFirstPage(
    input.targetEnvironmentId,
    input.targetGroupId,
    input.targetKey,
    input.setThreadsSnapshot,
    input.activeScopeRef,
  );
};

/**
 * One room/topic workspace against its explicit environment. Async responses only apply while the
 * exact environment/room/topic scope is still mounted and selected.
 */
export function useBotGroupWorkspace(input: {
  readonly environmentId: string | null;
  readonly groupId: string | null;
  readonly threadId?: string | null | undefined;
  readonly active?: boolean | undefined;
  readonly onActiveTopicDeleted?: ((threadId: string | undefined) => void) | undefined;
}) {
  const environmentId = input.environmentId?.trim() || null;
  const groupId = input.groupId?.trim() || null;
  const requestedThreadId = input.threadId?.trim() || null;
  const active = input.active ?? true;
  const enabled = environmentId !== null && groupId !== null;
  const environmentKey = environmentId ?? "";
  const roomKey = `${environmentKey}\u0000${groupId ?? ""}`;
  const ownerWindow = useOwnerWindow();
  const [refreshKey, setRefreshKey] = useState(0);
  const [roomSnapshot, setRoomSnapshot] = useState<GroupRoomSnapshot | null>(null);
  const [threadsSnapshot, setThreadsSnapshot] = useState<GroupThreadsSnapshot | null>(null);
  const [membersSnapshot, setMembersSnapshot] = useState<GroupMembersSnapshot | null>(null);
  const [messagesSnapshot, setMessagesSnapshot] = useState<GroupMessagesSnapshot | null>(null);
  const [runStop, setRunStop] = useState<BotGroupRunStopView | null>(null);
  const [deletedRequestedThread, setDeletedRequestedThread] = useState<{
    readonly key: string;
    readonly threadId: string;
  } | null>(null);
  const activeScopeRef = useRef<{
    readonly environmentId: string | null;
    readonly groupId: string | null;
    readonly threadId: string | null;
  }>({ environmentId: null, groupId: null, threadId: null });
  const afterSequenceRef = useRef<{ readonly key: string; readonly value: number }>({
    key: "",
    value: 0,
  });
  const scopeGenerationRef = useRef(0);

  const currentRoom = roomSnapshot?.key === roomKey ? roomSnapshot : null;
  const room = currentRoom?.room ?? null;
  const roomLoaded = currentRoom?.loaded === true;
  const roomError = currentRoom?.error ?? null;
  const currentThreads = threadsSnapshot?.key === roomKey ? threadsSnapshot : null;
  const threads = currentThreads?.threads ?? [];
  const threadsLoaded = currentThreads?.loaded === true;
  const threadsError = currentThreads?.error ?? null;
  const threadsNextCursor = currentThreads?.nextCursor ?? null;
  const currentMembers = membersSnapshot?.key === roomKey ? membersSnapshot : null;
  const members = currentMembers?.members ?? [];
  const membersLoaded = currentMembers?.loaded === true;
  const membersError = currentMembers?.error ?? null;
  const effectiveRequestedThreadId =
    deletedRequestedThread !== null &&
    deletedRequestedThread.key === roomKey &&
    deletedRequestedThread.threadId === requestedThreadId
      ? null
      : requestedThreadId;
  const resolution = resolveBotGroupActiveThread(threads, effectiveRequestedThreadId);
  const activeThread = threadsLoaded ? resolution.thread : null;
  const activeThreadId = activeThread?.id ?? null;
  const topicMissing = threadsLoaded && resolution.missingRequested;
  const messagesKey = activeThreadId === null ? null : `${roomKey}\u0000${activeThreadId}`;
  const currentMessages =
    messagesKey !== null && messagesSnapshot?.key === messagesKey ? messagesSnapshot : null;
  const messages = currentMessages?.messages ?? [];
  const messagesLoaded = currentMessages?.loaded === true;
  const messagesError = currentMessages?.error ?? null;
  const messagesHasMoreOlder = currentMessages?.hasMoreOlder === true;
  const scopedRunStop =
    runStop !== null &&
    groupId !== null &&
    activeThreadId !== null &&
    runStop.groupId === groupId &&
    runStop.threadId === activeThreadId
      ? runStop
      : null;
  const repliesActive = botGroupThreadHasActiveReplies({
    messages,
    members,
    runStop: scopedRunStop,
    groupId,
    threadId: activeThreadId,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps async scope checks aligned with the routed room and topic
  useEffect(() => {
    scopeGenerationRef.current += 1;
    activeScopeRef.current = { environmentId: environmentKey, groupId, threadId: activeThreadId };
  }, [environmentKey, groupId, activeThreadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads room metadata, topics and members from the room's environment RPCs
  useEffect(() => {
    if (environmentId === null || groupId === null || !enabled) return;
    let cancelled = false;
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const key = `${String(targetEnvironmentId)}\u0000${targetGroupId}`;
    const invoker = resolveBotRpcInvoker(targetEnvironmentId as EnvironmentId);
    // oxlint-disable-next-line react/set-state-in-effect -- a new room scope starts loading its snapshots
    setRoomSnapshot({ key, room: null, loaded: false, error: null });
    setThreadsSnapshot({ key, threads: [], nextCursor: null, loaded: false, error: null });
    setMembersSnapshot({ key, members: [], loaded: false, error: null });
    void Promise.all([
      invoker.groupsList(),
      invoker.groupsThreadsList({ groupId: targetGroupId, limit: 30 }),
      invoker.groupsMembersList({ groupId: targetGroupId }),
    ]).then(([groupsResult, threadsResult, membersResult]) => {
      if (cancelled) return;
      setRoomSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!groupsResult.ok) {
          return { key, room: null, loaded: true, error: groupsResult.error.message };
        }
        const nextRoom =
          groupsResult.value.groups.find((entry) => entry.id === targetGroupId) ?? null;
        return { key, room: nextRoom, loaded: true, error: null };
      });
      setThreadsSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!threadsResult.ok) {
          return {
            key,
            threads: [],
            nextCursor: null,
            loaded: true,
            error: threadsResult.error.message,
          };
        }
        return {
          key,
          threads: threadsResult.value.threads,
          nextCursor: threadsResult.value.nextCursor,
          loaded: true,
          error: null,
        };
      });
      setMembersSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!membersResult.ok) {
          return { key, members: [], loaded: true, error: membersResult.error.message };
        }
        return { key, members: membersResult.value.members, loaded: true, error: null };
      });
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [enabled, environmentId, groupId, refreshKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the active topic's messages from the room's environment RPC
  useEffect(() => {
    if (environmentId === null || groupId === null || activeThreadId === null || !enabled) {
      // oxlint-disable-next-line react/set-state-in-effect -- no active topic has no message page
      setMessagesSnapshot(null);
      return;
    }
    let cancelled = false;
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const targetThreadId = activeThreadId;
    const key = `${String(targetEnvironmentId)}\u0000${targetGroupId}\u0000${targetThreadId}`;
    const invoker = resolveBotRpcInvoker(targetEnvironmentId as EnvironmentId);
    setMessagesSnapshot({ key, messages: [], hasMoreOlder: false, loaded: false, error: null });
    afterSequenceRef.current = { key, value: 0 };
    void invoker
      .groupsMessagesList({ groupId: targetGroupId, threadId: targetThreadId })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok && isBotGroupTopicNotFoundFailure(result.error)) {
          handleTopicNotFound({
            targetEnvironmentId: targetEnvironmentId as EnvironmentId,
            targetGroupId,
            targetKey: `${String(targetEnvironmentId)}\u0000${targetGroupId}`,
            messagesKey: key,
            setMessagesSnapshot,
            setThreadsSnapshot,
            afterSequenceRef,
            activeScopeRef,
          });
          return;
        }
        setMessagesSnapshot((current) => {
          if (current?.key !== key) return current;
          if (!result.ok) {
            return {
              key,
              messages: [],
              hasMoreOlder: false,
              loaded: true,
              error: result.error.message,
            };
          }
          afterSequenceRef.current = {
            key,
            value: botGroupNextAfterSequence(result.value),
          };
          return {
            key,
            messages: result.value.messages,
            hasMoreOlder: result.value.hasMoreOlder,
            loaded: true,
            error: null,
          };
        });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [enabled, environmentId, groupId, activeThreadId, refreshKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls new messages for the active topic while the room is visible
  useEffect(() => {
    if (
      environmentId === null ||
      groupId === null ||
      activeThreadId === null ||
      !messagesLoaded ||
      !active ||
      !enabled
    ) {
      return;
    }
    let cancelled = false;
    let polling = false;
    const targetEnvironmentId = environmentId;
    const key = `${String(targetEnvironmentId)}\u0000${groupId}\u0000${activeThreadId}`;
    const scope = {
      environmentId: String(targetEnvironmentId),
      groupId,
      threadId: activeThreadId,
    };
    const invoker = resolveBotRpcInvoker(targetEnvironmentId as EnvironmentId);
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      let received = false;
      let cursor = afterSequenceRef.current.key === key ? afterSequenceRef.current.value : 0;
      for (let page = 0; page < 50; page += 1) {
        const result = await invoker.groupsMessagesList({
          groupId: scope.groupId,
          threadId: scope.threadId ?? "",
          afterSequence: cursor,
        });
        if (cancelled || !sameBotGroupScope(activeScopeRef.current, scope)) {
          polling = false;
          return;
        }
        if (!result.ok) {
          if (isBotGroupTopicNotFoundFailure(result.error)) {
            handleTopicNotFound({
              targetEnvironmentId: targetEnvironmentId as EnvironmentId,
              targetGroupId: scope.groupId,
              targetKey: `${String(targetEnvironmentId)}\u0000${scope.groupId}`,
              messagesKey: key,
              setMessagesSnapshot,
              setThreadsSnapshot,
              afterSequenceRef,
              activeScopeRef,
            });
          }
          break;
        }
        const pageValue = result.value;
        if (pageValue.messages.length > 0) {
          received = true;
          setMessagesSnapshot((current) =>
            current?.key === key
              ? {
                  ...current,
                  messages: botGroupMergeMessages(current.messages, pageValue.messages),
                }
              : current,
          );
        }
        const next = botGroupNextAfterSequence(pageValue);
        const advanced = next > cursor;
        cursor = next;
        afterSequenceRef.current = { key, value: next };
        if (!pageValue.hasMoreNewer || !advanced) break;
      }
      polling = false;
      if (received && !cancelled) {
        void useBotsStore.getState().refreshKnownGroupChats();
      }
    };
    const timer = ownerWindow.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      ownerWindow.clearInterval(timer);
    };
  }, [enabled, environmentId, groupId, activeThreadId, messagesLoaded, active, ownerWindow]);

  const refresh = () => setRefreshKey((current) => current + 1);

  const loadMoreThreads = async (): Promise<BotRpcResult<BotGroupThreadsListResultView> | null> => {
    if (environmentId === null || groupId === null || threadsNextCursor === null) return null;
    const targetKey = roomKey;
    const cursor = threadsNextCursor;
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsThreadsList({
      groupId,
      cursor,
    });
    if (result.ok) {
      setThreadsSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const seen = new Set(current.threads.map((thread) => thread.id));
        return {
          ...current,
          threads: [
            ...current.threads,
            ...result.value.threads.filter((thread) => !seen.has(thread.id)),
          ],
          nextCursor: result.value.nextCursor,
        };
      });
    }
    return result;
  };

  const createGroupThread = async (title?: string | null) => {
    if (environmentId === null || groupId === null) return null;
    const trimmedTitle = title?.trim() ?? "";
    const targetKey = roomKey;
    const targetGroupId = groupId;
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsThreadNew({
      groupId: targetGroupId,
      ...(trimmedTitle.length === 0 ? {} : { title: trimmedTitle }),
    });
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId: targetGroupId },
        { includeThread: false },
      )
    ) {
      setThreadsSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const exists = current.threads.some((thread) => thread.id === result.value.thread.id);
        return {
          ...current,
          threads: exists
            ? current.threads.map((thread) =>
                thread.id === result.value.thread.id ? result.value.thread : thread,
              )
            : [...current.threads, result.value.thread],
        };
      });
    }
    return result;
  };

  const deleteTopic = async (threadId: string) => {
    if (environmentId === null || groupId === null) return null;
    const targetThreadId = threadId.trim();
    if (targetThreadId.length === 0) return null;
    const targetEnvironmentId = environmentId as EnvironmentId;
    const targetGroupId = groupId;
    const targetKey = roomKey;
    const result = await resolveBotRpcInvoker(targetEnvironmentId).groupsThreadDelete({
      groupId: targetGroupId,
      threadId: targetThreadId,
    });
    if (!result.ok) return result;
    // The room list only belongs to this exact environment and room. A topic switch inside the
    // same room still updates the list; another room or environment drops the stale answer.
    if (
      !sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId: targetGroupId },
        { includeThread: false },
      )
    ) {
      return result;
    }
    const currentlyActive = sameBotGroupScope(activeScopeRef.current, {
      environmentId: environmentKey,
      groupId: targetGroupId,
      threadId: targetThreadId,
    });
    const plan = planBotGroupThreadDelete({
      threads,
      nextCursor: threadsNextCursor,
      deletedThreadId: targetThreadId,
    });
    if (plan.kind === "refetch") {
      beginThreadsReload(setThreadsSnapshot, targetKey);
      if (currentlyActive) {
        setDeletedRequestedThread({ key: targetKey, threadId: targetThreadId });
      }
      const page = await reloadThreadsFirstPage(
        targetEnvironmentId,
        targetGroupId,
        targetKey,
        setThreadsSnapshot,
        activeScopeRef,
      );
      if (
        page.ok &&
        currentlyActive &&
        sameBotGroupScope(
          activeScopeRef.current,
          { environmentId: environmentKey, groupId: targetGroupId },
          { includeThread: false },
        )
      ) {
        input.onActiveTopicDeleted?.(page.value.threads[0]?.id);
      }
      return result;
    }
    setThreadsSnapshot((current) =>
      current?.key === targetKey
        ? {
            ...current,
            threads: current.threads.filter((thread) => thread.id !== targetThreadId),
          }
        : current,
    );
    // Navigation only happens when the deleted topic is still the active one; a user who switched
    // topics while the delete was in flight keeps their new topic.
    if (currentlyActive) {
      setDeletedRequestedThread({ key: targetKey, threadId: targetThreadId });
      input.onActiveTopicDeleted?.(plan.fallbackThreadId ?? undefined);
    }
    return result;
  };

  const addGroupMember = async (input: {
    readonly botId: string;
    readonly machineId?: string | null | undefined;
    readonly handle?: string | null | undefined;
  }) => {
    if (environmentId === null || groupId === null) return null;
    const targetKey = roomKey;
    const targetGroupId = groupId;
    const payload = {
      groupId: targetGroupId,
      botId: input.botId.trim(),
      ...(input.machineId?.trim() ? { machineId: input.machineId.trim() } : {}),
      ...(input.handle?.trim() ? { handle: input.handle.trim() } : {}),
    };
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsMembersAdd(
      payload,
    );
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId: targetGroupId },
        { includeThread: false },
      )
    ) {
      const member = result.value.member;
      const sameMember = (candidate: { readonly botId: string; readonly machineId: string }) =>
        candidate.botId === member.botId && candidate.machineId === member.machineId;
      setMembersSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const exists = current.members.some(sameMember);
        return {
          ...current,
          members: exists
            ? current.members.map((candidate) => (sameMember(candidate) ? member : candidate))
            : [...current.members, member],
        };
      });
      setRoomSnapshot((current) => {
        if (current?.key !== targetKey || current.room === null) return current;
        const roomMembers = current.room.members ?? [];
        const exists = roomMembers.some(sameMember);
        const nextMembers = exists
          ? roomMembers.map((candidate) => (sameMember(candidate) ? member : candidate))
          : [...roomMembers, member];
        return {
          ...current,
          room: {
            ...current.room,
            members: nextMembers,
            memberBotIds: Array.from(
              new Set(nextMembers.filter((row) => row.active).map((row) => row.botId)),
            ),
          },
        };
      });
    }
    return result;
  };

  const removeGroupMember = async (input: {
    readonly botId: string;
    readonly machineId?: string | null | undefined;
  }) => {
    if (environmentId === null || groupId === null) return null;
    const targetKey = roomKey;
    const targetGroupId = groupId;
    const payload = {
      groupId: targetGroupId,
      botId: input.botId.trim(),
      ...(input.machineId?.trim() ? { machineId: input.machineId.trim() } : {}),
    };
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsMembersRemove(
      payload,
    );
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId: targetGroupId },
        { includeThread: false },
      ) &&
      result.value.removed
    ) {
      const removedBotId = result.value.botId;
      const removedMachineId = result.value.member?.machineId ?? payload.machineId;
      const matchesRemoved = (member: { readonly botId: string; readonly machineId: string }) =>
        member.botId === removedBotId &&
        (removedMachineId === undefined || member.machineId === removedMachineId);
      setMembersSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const returned = result.value.member;
        return {
          ...current,
          members: current.members.map((member) => {
            if (!matchesRemoved(member)) return member;
            return returned === null
              ? { ...member, active: false }
              : { ...returned, active: false };
          }),
        };
      });
      setRoomSnapshot((current) => {
        if (current?.key !== targetKey || current.room === null) return current;
        const nextMembers = (current.room.members ?? []).filter(
          (member) => !matchesRemoved(member),
        );
        return {
          ...current,
          room: {
            ...current.room,
            members: nextMembers,
            memberBotIds: Array.from(
              new Set(nextMembers.filter((row) => row.active).map((row) => row.botId)),
            ),
          },
        };
      });
    }
    return result;
  };

  const sendGroupMessage = async (input: {
    readonly groupId: string;
    readonly threadId: string;
    readonly text: string;
  }): Promise<BotRpcResult<BotGroupRouteView> | null> => {
    if (environmentId === null) return null;
    const targetEnvironmentId = environmentId;
    const trimmedText = input.text.trim();
    if (trimmedText.length === 0) return null;
    const targetScope = {
      environmentId: environmentKey,
      groupId: input.groupId.trim(),
      threadId: input.threadId.trim(),
    };
    const scopeGeneration = scopeGenerationRef.current;
    const intentKey = botGroupMessageIntentKey({
      environmentId: targetScope.environmentId,
      groupId: targetScope.groupId,
      threadId: targetScope.threadId,
      text: trimmedText,
    });
    const clientRequestId = groupMessageIntents.clientRequestIdFor(
      BOT_GROUP_MESSAGE_SEND_OPERATION,
      intentKey,
    );
    const payload = {
      groupId: targetScope.groupId,
      threadId: targetScope.threadId,
      text: trimmedText,
      clientRequestId,
    };
    const inFlightKey = `${environmentKey}:${clientRequestId}`;
    const applyResult = (result: BotRpcResult<BotGroupRouteView>): void => {
      if (!result.ok) return;
      if (
        scopeGenerationRef.current === scopeGeneration &&
        sameBotGroupScope(activeScopeRef.current, targetScope)
      ) {
        const targetMessagesKey = `${roomKey}\u0000${targetScope.threadId}`;
        setMessagesSnapshot((current) =>
          current?.key === targetMessagesKey
            ? {
                ...current,
                messages: botGroupMergeMessages(current.messages, [result.value.message]),
              }
            : current,
        );
        setRunStop(null);
        void useBotsStore.getState().refreshKnownGroupChats();
      }
    };
    const existing = inFlightGroupSends.get(inFlightKey);
    if (existing !== undefined) {
      existing.apply = applyResult;
      return existing.promise;
    }
    const entry: InFlightGroupSend = {
      promise: null as unknown as Promise<BotRpcResult<BotGroupRouteView>>,
      apply: applyResult,
    };
    entry.promise = resolveBotRpcInvoker(targetEnvironmentId as EnvironmentId)
      .groupsMessageSend(payload)
      .then((result) => {
        if (result.ok) {
          groupMessageIntents.acknowledge(BOT_GROUP_MESSAGE_SEND_OPERATION, intentKey);
        }
        entry.apply(result);
        return result;
      });
    inFlightGroupSends.set(inFlightKey, entry);
    void entry.promise.finally(() => {
      if (inFlightGroupSends.get(inFlightKey) === entry) {
        inFlightGroupSends.delete(inFlightKey);
      }
    });
    return entry.promise;
  };

  const stopGroupRun = async (input: { readonly groupId: string; readonly threadId: string }) => {
    if (environmentId === null) return null;
    const targetScope = {
      environmentId: environmentKey,
      groupId: input.groupId.trim(),
      threadId: input.threadId.trim(),
    };
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsRunStop({
      groupId: targetScope.groupId,
      threadId: targetScope.threadId,
    });
    if (result.ok && sameBotGroupScope(activeScopeRef.current, targetScope)) {
      setRunStop(result.value);
    }
    return result;
  };

  const loadEarlierGroupMessages = async () => {
    if (
      environmentId === null ||
      groupId === null ||
      activeThreadId === null ||
      !messagesLoaded ||
      !messagesHasMoreOlder
    ) {
      return null;
    }
    const beforeSequence = botGroupEarliestSequence(messages);
    if (beforeSequence === null) return null;
    const targetMessagesKey = messagesKey;
    const targetScope = {
      environmentId: environmentKey,
      groupId,
      threadId: activeThreadId,
    };
    const result = await resolveBotRpcInvoker(environmentId as EnvironmentId).groupsMessagesList({
      groupId,
      threadId: activeThreadId,
      beforeSequence,
    });
    if (
      result.ok &&
      targetMessagesKey !== null &&
      sameBotGroupScope(activeScopeRef.current, targetScope)
    ) {
      setMessagesSnapshot((current) =>
        current?.key === targetMessagesKey
          ? {
              ...current,
              messages: botGroupMergeMessages(current.messages, result.value.messages),
              hasMoreOlder: result.value.hasMoreOlder,
            }
          : current,
      );
    }
    return result;
  };

  return {
    enabled,
    environmentKey,
    groupId,
    requestedThreadId,
    room,
    roomLoaded,
    roomLoading: enabled && !roomLoaded,
    roomError,
    threads,
    threadsLoaded,
    threadsLoading: enabled && !threadsLoaded,
    threadsError,
    threadsNextCursor,
    members,
    membersLoaded,
    membersLoading: enabled && !membersLoaded,
    membersError,
    activeThread,
    activeThreadId,
    topicMissing,
    messages,
    messagesLoaded,
    messagesLoading: activeThreadId !== null && enabled && !messagesLoaded,
    messagesError,
    messagesHasMoreOlder,
    runStop: scopedRunStop,
    repliesActive,
    refresh,
    loadMoreThreads,
    createGroupThread,
    deleteTopic,
    addGroupMember,
    removeGroupMember,
    sendGroupMessage,
    stopGroupRun,
    loadEarlierGroupMessages,
  };
}

export type BotGroupWorkspace = ReturnType<typeof useBotGroupWorkspace>;
