import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BotAutomationSummary,
  BotChatRecord,
  BotItemSummary,
  BotNeedSummary,
  BotShellEvent,
  BotSummary,
  BotTemplateSummary,
  BotWorkerSummary,
} from "@t3tools/contracts/bots";
import { describe, expect, it } from "vite-plus/test";

import {
  AUTOMATION_SIDEBAR_CAP,
  aggregateBotsAcrossEnvironments,
  applyBotSnapshotUpdate,
  botCreateDraftIdempotencyKey,
  botSwitchMoveMode,
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  filterBotsByQuery,
  filterTemplatesByCategoryAndQuery,
  normalizeBotCreateDraft,
  partitionWorkersByState,
  rankSidebarBotAutomations,
  sortBotsForHeader,
  type AggregatedBotEntry,
  type BotShellState,
} from "./botState.ts";

const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T01:00:00.000Z";
const T2 = "2026-12-22T02:00:00.000Z";

function botSummary(id: string, overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id,
    name: id,
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function worker(threadId: string, overrides: Partial<BotWorkerSummary> = {}): BotWorkerSummary {
  return {
    botId: "bot-1",
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make(threadId),
    controlState: "bot_managed",
    controlVersion: 1,
    status: "running",
    ...overrides,
  };
}

function chat(id: string, overrides: Partial<BotChatRecord> = {}): BotChatRecord {
  return {
    id,
    botId: "bot-1",
    kind: "home",
    title: id,
    status: "open",
    parentChatId: null,
    createdEpoch: 1,
    unreadCount: 0,
    lastReadAt: null,
    archivedAt: null,
    closedAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function item(id: string, overrides: Partial<BotItemSummary> = {}): BotItemSummary {
  return {
    id,
    botId: "bot-1",
    number: 1,
    chatId: null,
    title: id,
    status: "open",
    version: 1,
    lastActivityAt: T0,
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    ...overrides,
  };
}

function need(id: string, overrides: Partial<BotNeedSummary> = {}): BotNeedSummary {
  return {
    id,
    botId: "bot-1",
    kind: "decision",
    title: id,
    createdAt: T0,
    ...overrides,
  };
}

function automation(
  id: string,
  overrides: Partial<BotAutomationSummary> = {},
): BotAutomationSummary {
  return {
    id,
    botId: "bot-1",
    name: id,
    schedule: "FREQ=DAILY",
    timeZone: "UTC",
    enabled: true,
    lastStatus: "never",
    nextRunAt: null,
    lastRunAt: null,
    ...overrides,
  };
}

function template(id: string, overrides: Partial<BotTemplateSummary> = {}): BotTemplateSummary {
  return {
    id,
    category: "coding",
    name: id,
    line: "",
    mascot: "B1",
    skills: [],
    connectors: [],
    scheduleCount: 0,
    ...overrides,
  };
}

function shellState(overrides: Partial<BotShellState> = {}): BotShellState {
  return {
    bots: [],
    chats: [],
    items: [],
    workers: [],
    needs: [],
    automations: [],
    ...overrides,
  };
}

describe("sortBotsForHeader", () => {
  it("keeps pins and explicit positions even when another bot is active or needs you", () => {
    const bots = [
      botSummary("c", { position: 2, needsYou: 4 }),
      botSummary("a", { position: 0 }),
      botSummary("b", { position: 1, needsYou: 2 }),
      botSummary("unpinned-late"),
      botSummary("pinned", { pinned: true }),
      botSummary("pinned-pos", { pinned: true, position: 5 }),
      botSummary("unpinned-early"),
    ];
    const expected = ["pinned-pos", "pinned", "a", "b", "c", "unpinned-late", "unpinned-early"];
    expect(sortBotsForHeader(bots, "c").map((bot) => bot.id)).toEqual(expected);
    expect(sortBotsForHeader(bots, "a").map((bot) => bot.id)).toEqual(expected);
    expect(sortBotsForHeader(bots, null).map((bot) => bot.id)).toEqual(expected);
    expect(bots.map((bot) => bot.id)).toEqual([
      "c",
      "a",
      "b",
      "unpinned-late",
      "pinned",
      "pinned-pos",
      "unpinned-early",
    ]);
  });
});

describe("computeGlobalNeedsYouBadge", () => {
  it("excludes passive external waits and dedupes shared login root causes", () => {
    const needs = [
      need("decision-1", { kind: "decision" }),
      need("approval-1", { botId: "bot-2", kind: "approval" }),
      need("external-wait", { kind: "waiting_chat", passive: true, title: "Waiting on CI" }),
      need("waiting-chat", { kind: "waiting_chat" }),
      need("slack-a", { botId: "bot-1", kind: "connector_sign_in", rootLoginKey: "slack-oauth" }),
      need("slack-b", { botId: "bot-2", kind: "connector_sign_in", rootLoginKey: "slack-oauth" }),
      need("lark-a", { botId: "bot-1", kind: "connector_sign_in", rootLoginKey: "lark-app" }),
      need("connector-no-root", { botId: "bot-2", kind: "connector_sign_in" }),
      need("decision-1", { kind: "decision" }),
    ];
    expect(computeGlobalNeedsYouBadge(needs)).toBe(6);
    expect(computeGlobalNeedsYouBadge([])).toBe(0);
    expect(
      computeGlobalNeedsYouBadge([need("passive", { kind: "waiting_chat", passive: true })]),
    ).toBe(0);
  });
});

describe("filterBotsByQuery", () => {
  it("matches trimmed case-insensitive words across name, line and template id", () => {
    const bots = [
      botSummary("release", {
        name: "Release Bot",
        line: "Ships notes",
        templateId: "release-manager",
      }),
      botSummary("coding", {
        name: "Coding Bot",
        line: "Fixes bugs",
        templateId: "bug-investigation",
      }),
    ];
    expect(filterBotsByQuery(bots, "  release  ").map((bot) => bot.id)).toEqual(["release"]);
    expect(filterBotsByQuery(bots, "notes").map((bot) => bot.id)).toEqual(["release"]);
    expect(filterBotsByQuery(bots, "coding fixes").map((bot) => bot.id)).toEqual(["coding"]);
    expect(filterBotsByQuery(bots, "bug-investigation").map((bot) => bot.id)).toEqual(["coding"]);
    expect(filterBotsByQuery(bots, "  ").map((bot) => bot.id)).toEqual(["release", "coding"]);
    expect(filterBotsByQuery(bots, "missing")).toEqual([]);
  });
});

describe("filterTemplatesByCategoryAndQuery", () => {
  it("filters by category and matches query words in text, skills and connectors", () => {
    const templates = [
      template("pr-review", {
        category: "coding",
        name: "Pull request review",
        line: "Reviews pull requests",
        connectors: ["github"],
        skills: ["pr-review-checklist"],
      }),
      template("dependency-updates", {
        category: "coding",
        name: "Dependency updates",
        line: "Checks packages",
        connectors: ["github", "linear"],
        skills: ["dependency-upgrade"],
        scheduleCount: 1,
      }),
      template("incident", {
        category: "ops",
        name: "Incident helper",
        line: "Keeps a timeline",
        connectors: ["slack"],
        skills: ["incident-timeline"],
        scheduleCount: 2,
      }),
    ];
    expect(filterTemplatesByCategoryAndQuery(templates, "coding", "").map((row) => row.id)).toEqual(
      ["pr-review", "dependency-updates"],
    );
    expect(
      filterTemplatesByCategoryAndQuery(templates, "all", "GITHUB").map((row) => row.id),
    ).toEqual(["pr-review", "dependency-updates"]);
    expect(
      filterTemplatesByCategoryAndQuery(templates, null, "pull checklist").map((row) => row.id),
    ).toEqual(["pr-review"]);
    expect(
      filterTemplatesByCategoryAndQuery(templates, "ops", "slack timeline").map((row) => row.id),
    ).toEqual(["incident"]);
    expect(filterTemplatesByCategoryAndQuery(templates, "coding", "incident")).toEqual([]);
    expect(filterTemplatesByCategoryAndQuery(templates, "all", "   ").map((row) => row.id)).toEqual(
      ["pr-review", "dependency-updates", "incident"],
    );
  });
});

describe("partitionWorkersByState", () => {
  it("partitions by control state first, then status, preserving input order", () => {
    const partitioned = partitionWorkersByState([
      worker("failed", { status: "failed" }),
      worker("running", { status: "running" }),
      worker("taken-running", { controlState: "user_taken_over", status: "running" }),
      worker("needs", { status: "needs_you" }),
      worker("done", { status: "completed" }),
      worker("waiting", { status: "waiting" }),
      worker("taken-completed", { controlState: "user_taken_over", status: "completed" }),
      worker("cancelled", { status: "cancelled" }),
      worker("owned", { controlState: "user_owned", status: "running" }),
    ]);
    expect(partitioned.running.map((row) => row.threadId)).toEqual(["running", "waiting", "owned"]);
    expect(partitioned.needsYou.map((row) => row.threadId)).toEqual(["needs"]);
    expect(partitioned.takenOver.map((row) => row.threadId)).toEqual([
      "taken-running",
      "taken-completed",
    ]);
    expect(partitioned.completed.map((row) => row.threadId)).toEqual([
      "failed",
      "done",
      "cancelled",
    ]);
  });
});

describe("rankSidebarBotAutomations", () => {
  it("ranks failures first, paused last and caps only regular automations", () => {
    const rows = [
      automation("extra-1", { nextRunAt: "2026-12-30T00:00:00.000Z" }),
      {
        ...automation("builtin", { nextRunAt: "2026-12-27T00:00:00.000Z" }),
        kind: "builtin" as const,
      },
      automation("enabled-null"),
      { ...automation("wait"), kind: "wait" as const },
      automation("paused-clean", { enabled: false, nextRunAt: "2026-12-23T00:00:00.000Z" }),
      automation("enabled-friday", { nextRunAt: "2026-12-25T00:00:00.000Z" }),
      automation("failed-late", {
        lastStatus: "failed",
        nextRunAt: "2026-12-31T00:00:00.000Z",
      }),
      automation("running", { lastStatus: "running" }),
      automation("enabled-tomorrow", { nextRunAt: "2026-12-23T00:00:00.000Z" }),
      automation("enabled-later", { nextRunAt: "2026-12-26T00:00:00.000Z" }),
      automation("extra-2", { nextRunAt: "2026-12-29T00:00:00.000Z" }),
    ];
    const before = rows.map((row) => row.id);
    expect(AUTOMATION_SIDEBAR_CAP).toBe(5);
    expect(rankSidebarBotAutomations(rows).map((row) => row.id)).toEqual([
      "failed-late",
      "running",
      "enabled-tomorrow",
      "enabled-friday",
      "enabled-later",
      "builtin",
      "wait",
    ]);
    expect(rows.map((row) => row.id)).toEqual(before);
  });
});

describe("bot create draft", () => {
  it("normalizes fields and deduplicates project ids", () => {
    const draft = normalizeBotCreateDraft({
      name: "  Release Bot  ",
      templateId: "  ",
      projectIds: [" project-a ", "project-b", "project-a", "  "],
      defaultMachine: "  mac-mini ",
      mascot: " B1 ",
      clientRequestId: "  req-1 ",
    });
    expect(draft).toEqual({
      name: "Release Bot",
      templateId: null,
      projectIds: [ProjectId.make("project-a"), ProjectId.make("project-b")],
      defaultMachine: "mac-mini",
      mascot: "B1",
      clientRequestId: "req-1",
    });
  });

  it("builds a deterministic idempotency key when absent and preserves an explicit one", () => {
    const input = {
      name: "  Release ",
      templateId: "release",
      defaultMachine: " mac ",
      projectIds: ["p1", "p1"],
    };
    const first = buildBotCreateDraft(input);
    const second = buildBotCreateDraft({
      name: "Release",
      templateId: " release ",
      defaultMachine: "mac",
      projectIds: ["p1"],
    });
    expect(first.clientRequestId).toMatch(/^bot-create-[0-9a-f]{16}$/);
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(botCreateDraftIdempotencyKey(input)).toBe(first.clientRequestId);
    expect(first.name).toBe("Release");
    expect(first.templateId).toBe("release");
    expect(first.defaultMachine).toBe("mac");
    expect(first.projectIds).toEqual(["p1"]);
    expect(buildBotCreateDraft({ ...input, name: "Other" }).clientRequestId).not.toBe(
      first.clientRequestId,
    );
    expect(
      buildBotCreateDraft({ ...input, clientRequestId: "  client-key-1  " }).clientRequestId,
    ).toBe("client-key-1");
  });
});

function baseShellState(): BotShellState {
  return shellState({
    bots: [
      botSummary("bot-1", { name: "Bot One", needsYou: 3 }),
      botSummary("bot-2", { name: "Bot Two", needsYou: 2 }),
    ],
    chats: [
      chat("chat-home", { unreadCount: 1 }),
      chat("chat-side", { botId: "bot-2", kind: "side" }),
    ],
    items: [item("item-1", { status: "needs_you" }), item("item-2", { botId: "bot-2", number: 1 })],
    workers: [
      worker("thread-1", {
        botId: "bot-1",
        controlState: "bot_managed",
        controlVersion: 2,
        status: "running",
      }),
      worker("thread-2", {
        botId: "bot-2",
        environmentId: EnvironmentId.make("env-2"),
        controlState: "bot_managed",
        controlVersion: 1,
        status: "needs_you",
      }),
    ],
    needs: [
      need("need-decision", { botId: "bot-1", kind: "decision", itemId: "item-1" }),
      need("need-approval", { botId: "bot-1", kind: "approval" }),
      need("need-signin-a", {
        botId: "bot-1",
        kind: "connector_sign_in",
        rootLoginKey: "slack-oauth",
      }),
      need("need-signin-b", {
        botId: "bot-2",
        kind: "connector_sign_in",
        rootLoginKey: "slack-oauth",
      }),
      need("need-bot2-item", { botId: "bot-2", kind: "owner_action", itemId: "item-2" }),
    ],
    automations: [
      automation("auto-1", { botId: "bot-1" }),
      automation("auto-2", { botId: "bot-2" }),
    ],
  });
}

describe("applyBotSnapshotUpdate", () => {
  it("upserts and removes bots, cascading their shell records", () => {
    const base = baseShellState();
    expect(computeGlobalNeedsYouBadge(base.needs)).toBe(4);

    const created = botSummary("bot-3", { name: "Bot Three" });
    const withNew = applyBotSnapshotUpdate(base, { type: "bot.upsert", bot: created });
    expect(withNew.bots.map((bot) => bot.id)).toEqual(["bot-1", "bot-2", "bot-3"]);

    const updated = applyBotSnapshotUpdate(withNew, {
      type: "bot.upsert",
      bot: { ...base.bots[0]!, name: "Renamed" },
    });
    expect(updated.bots[0]!.name).toBe("Renamed");

    const removed = applyBotSnapshotUpdate(updated, { type: "bot.remove", botId: "bot-2" });
    expect(removed.bots.map((bot) => bot.id)).toEqual(["bot-1", "bot-3"]);
    expect(removed.needs.every((entry) => entry.botId === "bot-1")).toBe(true);
    expect(removed.chats.every((entry) => entry.botId === "bot-1")).toBe(true);
    expect(removed.items.every((entry) => entry.botId === "bot-1")).toBe(true);
    expect(removed.workers.every((entry) => entry.botId === "bot-1")).toBe(true);
    expect(removed.automations.every((entry) => entry.botId === "bot-1")).toBe(true);
    expect(computeGlobalNeedsYouBadge(removed.needs)).toBe(3);
    expect(applyBotSnapshotUpdate(removed, { type: "bot.remove", botId: "missing" })).toBe(removed);
  });

  it("updates items and clears item-linked needs when the item closes", () => {
    const base = baseShellState();
    const closed = item("item-1", {
      status: "done",
      version: 2,
      updatedAt: T1,
      closedAt: T1,
    });
    const afterClose = applyBotSnapshotUpdate(base, { type: "item.update", item: closed });
    expect(afterClose.items.find((entry) => entry.id === "item-1")).toEqual(closed);
    expect(afterClose.needs.some((entry) => entry.id === "need-decision")).toBe(false);
    expect(afterClose.needs).toHaveLength(base.needs.length - 1);
    expect(afterClose.bots.find((bot) => bot.id === "bot-1")!.needsYou).toBe(2);

    const stillOpen = item("item-1", { status: "open", version: 2 });
    const afterOpen = applyBotSnapshotUpdate(base, { type: "item.update", item: stillOpen });
    expect(afterOpen.needs.some((entry) => entry.id === "need-decision")).toBe(true);

    const newItem = item("item-new", { botId: "bot-1", number: 2 });
    const afterInsert = applyBotSnapshotUpdate(base, { type: "item.update", item: newItem });
    expect(afterInsert.items.map((entry) => entry.id)).toEqual(["item-1", "item-2", "item-new"]);
  });

  it("updates worker control state and ignores stale versions", () => {
    const base = baseShellState();
    const controlEvent: BotShellEvent = {
      type: "worker.control",
      botId: "bot-1",
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      controlState: "user_taken_over",
      controlVersion: 3,
      status: "waiting",
    };
    const controlled = applyBotSnapshotUpdate(base, controlEvent);
    const updatedWorker = controlled.workers.find(
      (entry) => entry.threadId === ThreadId.make("thread-1"),
    )!;
    expect(updatedWorker.controlState).toBe("user_taken_over");
    expect(updatedWorker.controlVersion).toBe(3);
    expect(updatedWorker.status).toBe("waiting");
    expect(base.workers[0]!.controlState).toBe("bot_managed");

    const staleEvent: BotShellEvent = {
      ...controlEvent,
      controlState: "bot_managed",
      controlVersion: 2,
    };
    expect(applyBotSnapshotUpdate(controlled, staleEvent)).toBe(controlled);

    const sameEvent: BotShellEvent = {
      ...controlEvent,
      controlState: "bot_managed",
      controlVersion: 2,
      status: "running",
    };
    expect(applyBotSnapshotUpdate(base, sameEvent)).toBe(base);

    const unknownThread: BotShellEvent = {
      ...controlEvent,
      threadId: ThreadId.make("thread-missing"),
    };
    expect(applyBotSnapshotUpdate(base, unknownThread)).toBe(base);
  });

  it("records chat unread and seen without mutating prior state", () => {
    const base = baseShellState();
    const unread = applyBotSnapshotUpdate(base, {
      type: "chat.unread",
      chatId: "chat-side",
      at: T1,
    });
    const side = unread.chats.find((entry) => entry.id === "chat-side")!;
    expect(side.unreadCount).toBe(1);
    expect(side.lastMessageAt).toBe(T1);
    expect(side.updatedAt).toBe(T1);
    expect(base.chats.find((entry) => entry.id === "chat-side")!.unreadCount).toBe(0);

    const explicit = applyBotSnapshotUpdate(unread, {
      type: "chat.unread",
      chatId: "chat-side",
      unreadCount: 5,
    });
    expect(explicit.chats.find((entry) => entry.id === "chat-side")!.unreadCount).toBe(5);

    const seen = applyBotSnapshotUpdate(explicit, {
      type: "chat.seen",
      chatId: "chat-side",
      at: T2,
    });
    const seenSide = seen.chats.find((entry) => entry.id === "chat-side")!;
    expect(seenSide.unreadCount).toBe(0);
    expect(seenSide.lastReadAt).toBe(T2);

    const seenWithoutAt = applyBotSnapshotUpdate(explicit, {
      type: "chat.seen",
      chatId: "chat-side",
    });
    expect(seenWithoutAt.chats.find((entry) => entry.id === "chat-side")!.unreadCount).toBe(0);
    expect(seenWithoutAt.chats.find((entry) => entry.id === "chat-side")!.lastReadAt).toBeNull();
    expect(applyBotSnapshotUpdate(base, { type: "chat.seen", chatId: "missing" })).toBe(base);
  });

  it("clears answered needs, dedupes shared logins and stays idempotent under concurrent answers", () => {
    const base = baseShellState();

    const added = applyBotSnapshotUpdate(base, {
      type: "need.upsert",
      need: need("need-extra", { botId: "bot-2", kind: "waiting_chat" }),
    });
    expect(added.needs).toHaveLength(base.needs.length + 1);
    expect(added.bots.find((bot) => bot.id === "bot-2")!.needsYou).toBe(3);

    const answered = applyBotSnapshotUpdate(base, {
      type: "need.answered",
      needId: "need-decision",
    });
    expect(answered.needs.map((entry) => entry.id)).toEqual([
      "need-approval",
      "need-signin-a",
      "need-signin-b",
      "need-bot2-item",
    ]);
    expect(answered.bots.find((bot) => bot.id === "bot-1")!.needsYou).toBe(2);
    expect(computeGlobalNeedsYouBadge(answered.needs)).toBe(3);

    const signedIn = applyBotSnapshotUpdate(base, {
      type: "need.answered",
      needId: "need-signin-a",
    });
    expect(signedIn.needs.map((entry) => entry.id)).toEqual([
      "need-decision",
      "need-approval",
      "need-bot2-item",
    ]);
    expect(signedIn.bots.find((bot) => bot.id === "bot-1")!.needsYou).toBe(2);
    expect(signedIn.bots.find((bot) => bot.id === "bot-2")!.needsYou).toBe(1);
    expect(computeGlobalNeedsYouBadge(signedIn.needs)).toBe(3);
    expect(
      applyBotSnapshotUpdate(signedIn, { type: "need.answered", needId: "need-signin-b" }),
    ).toBe(signedIn);

    const firstOrder = applyBotSnapshotUpdate(
      applyBotSnapshotUpdate(base, { type: "need.answered", needId: "need-decision" }),
      { type: "need.answered", needId: "need-bot2-item" },
    );
    const secondOrder = applyBotSnapshotUpdate(
      applyBotSnapshotUpdate(base, { type: "need.answered", needId: "need-bot2-item" }),
      { type: "need.answered", needId: "need-decision" },
    );
    expect(firstOrder).toEqual(secondOrder);

    const sharedFirst = applyBotSnapshotUpdate(
      applyBotSnapshotUpdate(base, { type: "need.answered", needId: "need-signin-a" }),
      { type: "need.answered", needId: "need-signin-b" },
    );
    const sharedSecond = applyBotSnapshotUpdate(
      applyBotSnapshotUpdate(base, { type: "need.answered", needId: "need-signin-b" }),
      { type: "need.answered", needId: "need-signin-a" },
    );
    expect(sharedFirst).toEqual(sharedSecond);
    expect(sharedFirst.needs).toHaveLength(3);
    expect(computeGlobalNeedsYouBadge(sharedFirst.needs)).toBe(3);
  });
});

describe("aggregateBotsAcrossEnvironments", () => {
  it("deduplicates across environments preferring connected, non-archived, owner, higher epoch, and preserves header order", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const entries: ReadonlyArray<AggregatedBotEntry> = [
      {
        environmentId: envA,
        machineLabel: "Mac",
        connected: false,
        bot: botSummary("bot-shared", { name: "Shared Offline", updatedAt: T2 }),
      },
      {
        environmentId: envB,
        machineLabel: "tx-dev",
        connected: true,
        bot: botSummary("bot-shared", { name: "Shared Live", updatedAt: T0 }),
      },
      {
        environmentId: envA,
        machineLabel: "Mac",
        connected: true,
        bot: botSummary("bot-archived-pref", { status: "archived", updatedAt: T2 }),
      },
      {
        environmentId: envB,
        machineLabel: "tx-dev",
        connected: true,
        bot: botSummary("bot-archived-pref", { status: "active", updatedAt: T0 }),
      },
      {
        environmentId: envA,
        machineLabel: "Mac",
        connected: true,
        defaultMachine: "env-b",
        activeEpoch: 5,
        bot: botSummary("bot-moved", { name: "Mirror", updatedAt: T2 }),
      },
      {
        environmentId: envB,
        machineLabel: "tx-dev",
        connected: true,
        defaultMachine: "env-b",
        activeEpoch: 2,
        bot: botSummary("bot-moved", { name: "Owner", updatedAt: T0 }),
      },
      {
        environmentId: envA,
        machineLabel: "Mac",
        connected: true,
        defaultMachine: "env-a",
        activeEpoch: 2,
        bot: botSummary("bot-epoch", { name: "Epoch 2", pinned: true }),
      },
      {
        environmentId: envB,
        machineLabel: "tx-dev",
        connected: true,
        defaultMachine: "env-b",
        activeEpoch: 4,
        bot: botSummary("bot-epoch", { name: "Epoch 4", pinned: true }),
      },
    ];
    const aggregated = aggregateBotsAcrossEnvironments(entries);
    expect(aggregated.map((entry) => entry.bot.id)).toEqual([
      "bot-epoch",
      "bot-shared",
      "bot-archived-pref",
      "bot-moved",
    ]);
    expect(aggregated.find((entry) => entry.bot.id === "bot-shared")?.bot.name).toBe("Shared Live");
    expect(aggregated.find((entry) => entry.bot.id === "bot-archived-pref")?.bot.status).toBe(
      "active",
    );
    expect(aggregated.find((entry) => entry.bot.id === "bot-moved")?.bot.name).toBe("Owner");
    expect(aggregated.find((entry) => entry.bot.id === "bot-epoch")?.bot.name).toBe("Epoch 4");
  });
});

describe("botSwitchMoveMode", () => {
  it("offers offline takeover only after a successful preflight with Home answering", () => {
    expect(
      botSwitchMoveMode({
        ok: true,
        sourceReachability: "unreachable",
        homeReachable: true,
      }),
    ).toBe("offline_takeover");
    expect(
      botSwitchMoveMode({
        ok: true,
        sourceReachability: "reachable",
        homeReachable: true,
      }),
    ).toBe("online");
    expect(
      botSwitchMoveMode({
        ok: true,
        sourceReachability: "unknown",
        homeReachable: true,
      }),
    ).toBe("online");
  });

  it("keeps auth/model/tool/conflict failures on the normal online error path", () => {
    expect(
      botSwitchMoveMode({
        ok: false,
        sourceReachability: "unreachable",
        homeReachable: true,
      }),
    ).toBe("online");
  });

  it("refuses switching when Home itself is unreachable", () => {
    expect(
      botSwitchMoveMode({
        ok: false,
        sourceReachability: "unreachable",
        homeReachable: false,
      }),
    ).toBe("home_offline");
    expect(
      botSwitchMoveMode({
        ok: true,
        sourceReachability: "reachable",
        homeReachable: false,
      }),
    ).toBe("home_offline");
  });
});
