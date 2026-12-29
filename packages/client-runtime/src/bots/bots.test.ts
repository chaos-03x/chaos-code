import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botMcp";
import type { BotChangesListView, BotResourceChangeView } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_CHANGES_DEFAULT_LIMIT,
  BOT_MUTATING_WS_METHODS,
  BOT_READ_ONLY_WS_METHODS,
  BOT_WORKSPACE_WS_METHODS,
  BOT_WS_METHODS,
  botChangesPageHasMore,
  botSoulSeed,
  configureKnownBotThreadStorage,
  createBotEnvironmentController,
  createBotGroupDrafts,
  detectBotGroupMentionTrigger,
  filterKnownBotThreads,
  forgetKnownBotThreads,
  getKnownBotThreadsSnapshot,
  humanizeBotScheduleLocalized,
  humanizeBotSchedule,
  isKnownBotThread,
  localizedBotTimeZoneLabel,
  nextBotChangesCursor,
  observeKnownBotChats,
  observeKnownBotGroupChats,
  reconcileKnownBotIds,
  rememberKnownBotChat,
  resetKnownBotThreadsForTest,
  shouldResetBotChangesCursor,
  subscribeKnownBotThreads,
} from "./index.ts";

const environmentId = EnvironmentId.make("environment:bots-guard-test");
const otherEnvironmentId = EnvironmentId.make("environment:bots-guard-other");
const T0 = "2026-12-22T00:00:00.000Z";

const change = (input: {
  readonly seq: number;
  readonly resourceKind?: string;
  readonly resourceId: string;
  readonly botId?: string | null;
  readonly version?: number;
  readonly deleted?: boolean;
}): BotResourceChangeView => ({
  seq: input.seq,
  resourceKind: input.resourceKind ?? "bot",
  resourceId: input.resourceId,
  botId:
    input.botId === undefined
      ? BotId.make(input.resourceId)
      : input.botId === null
        ? null
        : BotId.make(input.botId),
  version: input.version ?? 1,
  deleted: input.deleted ?? false,
  createdAt: T0,
});

describe("BotEnvironmentController observeSnapshotSeq", () => {
  it("seeds a monotonic baseline so a snapshot's already-applied changes are skipped", () => {
    const controller = createBotEnvironmentController();
    controller.selectEnvironment(environmentId);
    controller.observeSnapshotSeq(10);
    expect(controller.latestSeq()).toBe(10);

    const stale = controller.applyBotChanges([
      change({ seq: 9, resourceId: "bot-1" }),
      change({ seq: 10, resourceId: "bot-1" }),
    ]);
    expect(stale.applied).toEqual([]);
    expect(stale.skipped).toHaveLength(2);
    expect(stale.latestSeq).toBe(10);

    const fresh = controller.applyBotChanges([change({ seq: 11, resourceId: "bot-1" })]);
    expect(fresh.applied).toHaveLength(1);
    expect(fresh.latestSeq).toBe(11);

    // Observing an older snapshot never moves the baseline backwards.
    controller.observeSnapshotSeq(5);
    expect(controller.latestSeq()).toBe(11);

    // Environment switches reset the environment-scoped baseline and tombstones.
    controller.selectEnvironment(otherEnvironmentId);
    expect(controller.latestSeq()).toBe(0);
    controller.observeSnapshotSeq(3);
    const first = controller.applyBotChanges([change({ seq: 3, resourceId: "bot-1" })]);
    expect(first.applied).toEqual([]);
    const next = controller.applyBotChanges([change({ seq: 4, resourceId: "bot-1" })]);
    expect(next.applied).toHaveLength(1);
  });

  it("keeps deletion tombstones seeded from an observed snapshot baseline", () => {
    const controller = createBotEnvironmentController();
    controller.selectEnvironment(environmentId);
    controller.observeSnapshotSeq(7);
    controller.markResourceDeleted("bot", "bot-deleted");
    expect(controller.isDeleted("bot", "bot-deleted")).toBe(true);
    expect(controller.pruneSnapshot({ bot: { botId: "bot-deleted" }, chats: [], items: [] })).toBe(
      null,
    );
    const replay = controller.applyBotChanges([
      change({ seq: 7, resourceId: "bot-deleted", deleted: true }),
    ]);
    expect(replay.applied).toEqual([]);
    expect(replay.skipped).toHaveLength(1);
  });
});

describe("bot changes cursor helpers", () => {
  it("detects a cursor ahead of the database and truncated pages", () => {
    const page: BotChangesListView = {
      latestSeq: 5,
      changes: [change({ seq: 4, resourceId: "bot-4" }), change({ seq: 5, resourceId: "bot-5" })],
      resetRequired: false,
      hasMore: false,
    };
    expect(shouldResetBotChangesCursor(page)).toBe(false);
    expect(shouldResetBotChangesCursor(page, 4)).toBe(false);
    expect(shouldResetBotChangesCursor(page, 6)).toBe(true);
    expect(shouldResetBotChangesCursor({ ...page, resetRequired: true }, 1)).toBe(true);
    expect(nextBotChangesCursor(page)).toBe(5);
    expect(botChangesPageHasMore(page, 3, BOT_CHANGES_DEFAULT_LIMIT)).toBe(false);

    const explicit = { ...page, hasMore: true };
    expect(botChangesPageHasMore(explicit, 3, BOT_CHANGES_DEFAULT_LIMIT)).toBe(true);

    const fullPage: BotChangesListView = {
      latestSeq: 10,
      changes: Array.from({ length: BOT_CHANGES_DEFAULT_LIMIT }, (_, index) =>
        change({ seq: index + 1, resourceId: `bot-${index + 1}` }),
      ),
      resetRequired: false,
    };
    expect(botChangesPageHasMore(fullPage, 0, BOT_CHANGES_DEFAULT_LIMIT)).toBe(true);

    const partialWithMore: BotChangesListView = {
      latestSeq: 10,
      changes: [change({ seq: 2, resourceId: "bot-2" })],
      resetRequired: false,
    };
    expect(botChangesPageHasMore(partialWithMore, 1, BOT_CHANGES_DEFAULT_LIMIT)).toBe(true);
  });

  it("exposes the new read-only bot RPC method names", () => {
    expect(BOT_WORKSPACE_WS_METHODS.summariesList).toBe("bots.summaries.list");
    expect(BOT_WS_METHODS.summariesList).toBe("bots.summaries.list");
    expect(BOT_WS_METHODS.groupsThreadsList).toBe("bots.groups.threads.list");
    expect(BOT_WS_METHODS.groupsMessagesList).toBe("bots.groups.messages.list");
  });

  it("classifies switch preflight and the A5-1 RPCs as mutating or read-only", () => {
    const mutating = [
      BOT_WS_METHODS.switchPreflight,
      BOT_WS_METHODS.templatesSave,
      BOT_WS_METHODS.templatesDelete,
      BOT_WS_METHODS.automationsDelete,
      BOT_WS_METHODS.automationsCancelRun,
      BOT_WS_METHODS.groupsMembersAdd,
      BOT_WS_METHODS.groupsMembersRemove,
    ];
    const readOnly = [
      BOT_WS_METHODS.templatesListCustom,
      BOT_WS_METHODS.chatsHistory,
      BOT_WS_METHODS.automationsListRuns,
      BOT_WS_METHODS.groupsMembersList,
    ];
    for (const method of mutating) {
      expect(BOT_MUTATING_WS_METHODS.has(method)).toBe(true);
      expect(BOT_READ_ONLY_WS_METHODS.has(method)).toBe(false);
    }
    for (const method of readOnly) {
      expect(BOT_READ_ONLY_WS_METHODS.has(method)).toBe(true);
      expect(BOT_MUTATING_WS_METHODS.has(method)).toBe(false);
    }
  });
});

describe("bot group drafts", () => {
  const room = (groupId: string, threadId: string, environment = "env-1") => ({
    environmentId: environment,
    groupId,
    threadId,
  });

  it("keeps a typed draft in its own room", () => {
    const drafts = createBotGroupDrafts();
    const roomA = room("group-a", "thread-1");
    drafts.setText(roomA, "draft for A");
    expect(drafts.getDraft(roomA).text).toBe("draft for A");
    expect(drafts.getDraft(room("group-b", "thread-2")).text).toBe("");
    // The same thread id under another room or environment is a different draft.
    expect(drafts.getDraft(room("group-b", "thread-1")).text).toBe("");
    expect(drafts.getDraft(room("group-a", "thread-1", "env-2")).text).toBe("");
    expect(drafts.getDraft(null).text).toBe("");
  });

  it("clears only the room a message was sent from", () => {
    const drafts = createBotGroupDrafts();
    const roomA = room("group-a", "thread-1");
    const roomB = room("group-b", "thread-2");
    drafts.setText(roomA, "sent from A");
    drafts.setText(roomB, "still typing in B");
    let notified = 0;
    drafts.subscribe(() => {
      notified += 1;
    });
    drafts.clear(roomA);
    expect(drafts.getDraft(roomA).text).toBe("");
    expect(drafts.getDraft(roomB).text).toBe("still typing in B");
    expect(notified).toBe(1);
    // An empty write or a second clear is not a change.
    drafts.setText(roomB, "");
    drafts.clear(roomA);
    expect(drafts.getDraft(roomB).text).toBe("");
    expect(notified).toBe(2);
  });

  it("keeps scoped text and committed ranges together, tracks edits, and clears metadata with text", () => {
    const store = createBotGroupDrafts();
    const scope = room("group-a", "thread-1");
    const otherScope = room("group-a", "thread-2");
    const empty = store.getDraft(null);
    expect(store.getDraft(null)).toBe(empty);
    expect(store.getDraft(scope)).toBe(empty);

    store.setText(scope, "Please @Be");
    const trigger = detectBotGroupMentionTrigger(
      store.getDraft(scope).text,
      store.getDraft(scope).text.length,
      store.getDraft(scope).commits,
    );
    expect(trigger).not.toBeNull();
    const selected = store.selectMention(scope, trigger!, "@Beta");
    expect(selected).not.toBeNull();
    expect(store.getDraft(scope).text).toBe("Please @Beta ");
    expect(store.getDraft(scope)).toBe(selected!.draft);
    expect(store.getDraft(scope).commits).toEqual([{ start: 7, end: 12 }]);

    store.setText(otherScope, "Other @Gamma");
    expect(store.getDraft(otherScope)).toEqual({ text: "Other @Gamma", commits: [] });

    store.setText(scope, "Hi Please @Beta ");
    expect(store.getDraft(scope)).toEqual({
      text: "Hi Please @Beta ",
      commits: [{ start: 10, end: 15 }],
    });
    store.setText(scope, "Hi Please @Bet ");
    expect(store.getDraft(scope)).toEqual({ text: "Hi Please @Bet ", commits: [] });

    expect(
      store.selectMention(scope, { query: "x", rangeStart: 0, rangeEnd: 1 }, "@Beta"),
    ).toBeNull();
    expect(store.getDraft(scope)).toEqual({ text: "Hi Please @Bet ", commits: [] });

    store.setText(scope, "");
    expect(store.getDraft(scope)).toBe(empty);
    store.setText(scope, "Hi Please @Beta bot-2");
    expect(store.getDraft(scope).commits).toEqual([]);
    expect(
      detectBotGroupMentionTrigger(
        store.getDraft(scope).text,
        store.getDraft(scope).text.length,
        store.getDraft(scope).commits,
      ),
    ).toEqual({
      query: "Beta bot-2",
      rangeStart: 10,
      rangeEnd: store.getDraft(scope).text.length,
    });
    expect(store.getDraft(otherScope)).toEqual({ text: "Other @Gamma", commits: [] });
  });

  it("treats an edit that returns to the same text as a new draft revision", () => {
    const drafts = createBotGroupDrafts();
    const scope = room("group-a", "thread-1");
    const original = drafts.setText(scope, "Check @Beta ");
    drafts.setText(scope, "Check @Bet ");
    const retyped = drafts.setText(scope, "Check @Beta ");
    expect(retyped).toEqual(original);
    expect(retyped).not.toBe(original);
    expect(drafts.getDraft(scope)).toBe(retyped);
    expect(drafts.setText(scope, "Check @Beta ")).toBe(retyped);
  });
});

describe("bot soul seed", () => {
  it("seeds only the goal and leaves a blank soul empty", () => {
    expect(botSoulSeed({ existing: null, goal: " " })).toBeNull();
    expect(botSoulSeed({ existing: null, goal: "Watch releases" })).toBe("## Goal\nWatch releases");
    expect(botSoulSeed({ existing: "# Soul\n", goal: "Watch releases" })).toBe(
      "# Soul\n\n## Goal\nWatch releases",
    );
  });
});

describe("known bot threads cache", () => {
  const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
  };
  const home = "environment:home";
  const other = "environment:other";
  const homeChat = {
    chatId: "chat-home",
    kind: "home",
    environmentId: home,
    threadId: "thread-home",
  };
  const sideChat = {
    chatId: "chat-side",
    kind: "side",
    environmentId: home,
    threadId: "thread-side",
  };

  it("hides home, side and group chats per environment and persists the cache synchronously", () => {
    const storage = memoryStorage();
    configureKnownBotThreadStorage(storage);
    resetKnownBotThreadsForTest();
    let notified = 0;
    const unsubscribe = subscribeKnownBotThreads(() => {
      notified += 1;
    });
    observeKnownBotChats({
      homeEnvironmentId: home,
      botId: "bot-1",
      chats: [
        homeChat,
        sideChat,
        { ...sideChat, chatId: "group", kind: "group", threadId: "thread-group" },
      ],
    });
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-home")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-group")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), other, "thread-home")).toBe(false);
    const threads = [
      { environmentId: home, id: "thread-home" },
      { environmentId: other, id: "thread-home" },
      { environmentId: home, id: "thread-group" },
      { environmentId: home, id: "thread-normal" },
    ];
    expect(
      filterKnownBotThreads(threads).map((thread) => `${thread.environmentId}:${thread.id}`),
    ).toEqual([`${other}:thread-home`, `${home}:thread-normal`]);
    expect(notified).toBe(1);

    // A new client reads the same cache before its first render.
    const reloaded = memoryStorage();
    reloaded.values.set(
      "t3code.known-bot-threads.v1",
      storage.values.get("t3code.known-bot-threads.v1")!,
    );
    configureKnownBotThreadStorage(reloaded);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);
    unsubscribe();
    resetKnownBotThreadsForTest();
  });

  it("reconciles chat replacements, deletions and removed bots", () => {
    configureKnownBotThreadStorage(memoryStorage());
    resetKnownBotThreadsForTest();
    observeKnownBotChats({
      homeEnvironmentId: home,
      botId: "bot-1",
      chats: [homeChat, sideChat],
    });
    observeKnownBotChats({
      homeEnvironmentId: home,
      botId: "bot-2",
      chats: [{ ...homeChat, chatId: "chat-2", threadId: "thread-2" }],
    });
    // A reset home chat rebinds the same chat id to a new thread.
    rememberKnownBotChat({
      homeEnvironmentId: home,
      botId: "bot-1",
      chat: { ...homeChat, threadId: "thread-home-2" },
    });
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-home")).toBe(false);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-home-2")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);

    reconcileKnownBotIds(home, ["bot-1"]);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-2")).toBe(false);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);

    forgetKnownBotThreads(home, "bot-1");
    expect(getKnownBotThreadsSnapshot()).toEqual({});
    resetKnownBotThreadsForTest();
  });

  it("refreshes only group chats from a kind-filtered list without dropping home or side entries", () => {
    configureKnownBotThreadStorage(memoryStorage());
    resetKnownBotThreadsForTest();
    observeKnownBotChats({
      homeEnvironmentId: home,
      botId: "bot-1",
      chats: [homeChat, sideChat],
    });
    observeKnownBotGroupChats({
      homeEnvironmentId: home,
      botId: "bot-1",
      chats: [{ ...sideChat, chatId: "group-new", kind: "group", threadId: "thread-group-new" }],
    });
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-home")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-group-new")).toBe(true);

    observeKnownBotGroupChats({
      homeEnvironmentId: home,
      botId: "bot-1",
      chats: [],
    });
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-group-new")).toBe(false);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-home")).toBe(true);
    expect(isKnownBotThread(getKnownBotThreadsSnapshot(), home, "thread-side")).toBe(true);
    resetKnownBotThreadsForTest();
  });
});

describe("localized Bot schedule labels", () => {
  it("matches the English schedule labels while formatting by locale", () => {
    expect(humanizeBotScheduleLocalized("0 9 * * *", "UTC", { locale: "en" })).toBe(
      humanizeBotSchedule("0 9 * * *", "UTC"),
    );
    expect(humanizeBotScheduleLocalized("0 18 * * 1,3,5", "UTC", { locale: "en" })).toBe(
      "Mon, Wed, Fri at 6:00 PM UTC",
    );
    expect(humanizeBotScheduleLocalized("0 18 * * 1,3,5", "UTC", { locale: "de" })).toBe(
      "Mo, Mi, Fr at 18:00 UTC",
    );
    expect(humanizeBotScheduleLocalized("0 9 * * *", "UTC", { locale: "zh" })).toBe(
      "Every day at 9:00 UTC",
    );
    expect(
      humanizeBotScheduleLocalized("once:2027-01-01T09:00:00.000Z", "America/Los_Angeles", {
        locale: "de",
      }),
    ).toBe("Once on 1. Jan. 2027 at 1:00 GMT-8");
    expect(
      humanizeBotScheduleLocalized("0 9 * * *", "America/Los_Angeles", {
        includeTimeZone: false,
        locale: "zh",
      }),
    ).toBe("Every day at 9:00");
    expect(humanizeBotScheduleLocalized("event:pr.changed", undefined, { locale: "zh" })).toBe(
      "When PR changes",
    );
    expect(humanizeBotScheduleLocalized("*/15 * * * *", undefined, { locale: "zh" })).toBe(
      "Every 15 minutes",
    );
    expect(humanizeBotScheduleLocalized("", undefined, { locale: "zh" })).toBe("Not scheduled");
  });

  it("localizes time zone labels and keeps explicit zones readable", () => {
    expect(localizedBotTimeZoneLabel("America/Los_Angeles", "en")).toBe("PT");
    expect(localizedBotTimeZoneLabel("America/Los_Angeles", "zh")).toBe("洛杉矶时间");
    expect(localizedBotTimeZoneLabel("Not/AZone", "zh")).toBe("AZone");
    expect(localizedBotTimeZoneLabel(undefined, "zh")).toBe("");
  });
});
