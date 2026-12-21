import {
  BotConflictError,
  BotId,
  BotRuntimeError,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BotItemSummary,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateSummary,
  type BotWorkerSummary,
} from "@t3tools/contracts";
import {
  applyBotSnapshotUpdate,
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  filterTemplatesByCategoryAndQuery,
  partitionWorkersByState,
  sortBotsForHeader,
  type BotShellState,
} from "@t3tools/client-runtime/bots";
import { describe, expect, it } from "vite-plus/test";

import {
  botCreateInputFromDraft,
  botErrorMessage,
  botItemSummaryFromView,
  botSoulSeed,
  botSummaryFromRecord,
  botVersionConflict,
  buildBotCreateRequest,
  isBotsDisabledError,
  isBotVersionConflict,
  mobileBotQueryKeys,
  normalizeBotCreateRouteParams,
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  toBotRpcFailure,
} from "./botLogic";

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment:other");
const BOT_ID = BotId.make("bot-1");
const THREAD_ID = ThreadId.make("thread-1");

function botSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_ID,
    name: "Alpha",
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

function worker(overrides: Partial<BotWorkerSummary> = {}): BotWorkerSummary {
  return {
    botId: BOT_ID,
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    controlState: "bot_managed",
    controlVersion: 1,
    status: "running",
    ...overrides,
  };
}

function template(overrides: Partial<BotTemplateSummary> = {}): BotTemplateSummary {
  return {
    id: "dependency-updates",
    category: "coding",
    name: "Dependency updates",
    line: "Keeps dependencies current",
    mascot: "fox",
    skills: ["dependency-upgrade"],
    connectors: ["github"],
    scheduleCount: 1,
    ...overrides,
  };
}

function need(overrides: Partial<BotNeedSummary> = {}): BotNeedSummary {
  return {
    id: "need-1",
    botId: BOT_ID,
    kind: "decision",
    title: "Choose a rollout",
    createdAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

describe("bot state helpers", () => {
  it("sorts pinned bots, explicit positions, then stream order", () => {
    const stream = [
      botSummary({ id: BotId.make("stream-1") }),
      botSummary({ id: BotId.make("position-2"), position: 2 }),
      botSummary({ id: BotId.make("pinned"), pinned: true, position: 5 }),
      botSummary({ id: BotId.make("position-1"), position: 1 }),
    ];
    expect(sortBotsForHeader(stream, null).map((bot) => String(bot.id))).toEqual([
      "pinned",
      "position-1",
      "position-2",
      "stream-1",
    ]);
  });

  it("counts needs once and skips passive waits", () => {
    const needs: BotNeedSummary[] = [
      need(),
      need({ id: "need-passive", passive: true }),
      need({ id: "need-signin-a", kind: "connector_sign_in", rootLoginKey: "telegram" }),
      need({ id: "need-signin-b", kind: "connector_sign_in", rootLoginKey: "telegram" }),
    ];
    expect(computeGlobalNeedsYouBadge(needs)).toBe(2);
  });

  it("applies bot upserts, item closures, and stale worker control events", () => {
    const base: BotShellState = {
      bots: [botSummary({ needsYou: 1 })],
      chats: [],
      items: [],
      workers: [worker()],
      needs: [need()],
      automations: [],
    };
    const renamed = applyBotSnapshotUpdate(base, {
      type: "bot.upsert",
      bot: botSummary({ name: "Renamed" }),
    });
    expect(renamed.bots[0]?.name).toBe("Renamed");
    expect(renamed).not.toBe(base);

    const item: BotItemSummary = {
      id: "item-1",
      botId: BOT_ID,
      number: 1 as BotItemSummary["number"],
      chatId: null,
      title: "Ship fix",
      status: "done",
      version: 2 as BotItemSummary["version"],
      lastActivityAt: "2026-12-22T00:00:00.000Z",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
      closedAt: "2026-12-22T00:00:00.000Z",
    };
    const closed = applyBotSnapshotUpdate(renamed, { type: "item.update", item });
    expect(closed.items).toHaveLength(1);
    expect(closed.bots[0]?.needsYou).toBe(0);

    const controlled = applyBotSnapshotUpdate(base, {
      type: "worker.control",
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      controlState: "user_taken_over",
      controlVersion: 2,
    });
    expect(controlled.workers[0]?.controlState).toBe("user_taken_over");
    expect(
      applyBotSnapshotUpdate(controlled, {
        type: "worker.control",
        botId: BOT_ID,
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        controlState: "bot_managed",
        controlVersion: 1,
      }),
    ).toBe(controlled);
  });

  it("filters templates by category and search words", () => {
    const templates = [
      template(),
      template({
        id: "release-notes",
        category: "releases",
        name: "Release notes",
        line: "Drafts notes",
        skills: [],
        connectors: [],
      }),
    ];
    expect(filterTemplatesByCategoryAndQuery(templates, "releases", "notes")).toHaveLength(1);
    expect(filterTemplatesByCategoryAndQuery(templates, "all", "github dependency")).toHaveLength(
      1,
    );
    expect(filterTemplatesByCategoryAndQuery(templates, "ops", "")).toEqual([]);
  });

  it("partitions workers into running, needs-you, taken-over, and completed", () => {
    const partition = partitionWorkersByState([
      worker({ threadId: ThreadId.make("running") }),
      worker({ threadId: ThreadId.make("needs"), status: "needs_you" }),
      worker({ threadId: ThreadId.make("taken"), controlState: "user_taken_over" }),
      worker({ threadId: ThreadId.make("done"), status: "completed" }),
    ]);
    expect(partition.running.map((row) => String(row.threadId))).toEqual(["running"]);
    expect(partition.needsYou.map((row) => String(row.threadId))).toEqual(["needs"]);
    expect(partition.takenOver.map((row) => String(row.threadId))).toEqual(["taken"]);
    expect(partition.completed.map((row) => String(row.threadId))).toEqual(["done"]);
  });

  it("maps wire records to client-runtime shell models and query keys", () => {
    expect(
      botSummaryFromRecord({
        botId: String(BOT_ID),
        name: "Wire bot",
        status: "active",
        templateId: "dependency-updates",
        mascot: "fox",
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toMatchObject({
      id: BOT_ID,
      name: "Wire bot",
      needsYou: 0,
      templateId: "dependency-updates",
    });
    expect(
      botItemSummaryFromView({
        itemId: "item-1",
        botId: String(BOT_ID),
        chatId: null,
        number: 3,
        title: "Fix",
        status: "working",
        version: 2,
        lastActivityAt: "2026-12-22T00:00:00.000Z",
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
        closedAt: null,
      }).status,
    ).toBe("open");
    expect(
      botItemSummaryFromView({
        itemId: "item-2",
        botId: String(BOT_ID),
        chatId: null,
        number: 4,
        title: "Drop",
        status: "canceled",
        version: 2,
        lastActivityAt: "2026-12-22T00:00:00.000Z",
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
        closedAt: null,
      }).status,
    ).toBe("cancelled");
    expect(mobileBotQueryKeys.list()).toEqual(["bots", "list"]);
    expect(mobileBotQueryKeys.threadControl(String(ENVIRONMENT_ID), String(THREAD_ID))).toEqual([
      "bots",
      "threadControl",
      ENVIRONMENT_ID,
      THREAD_ID,
    ]);
  });
});

describe("bot disabled fallback", () => {
  it("treats BotRuntimeError as a disabled server and leaves other errors actionable", () => {
    const disabled = new BotRuntimeError({ message: "Bot persistence is disabled." });
    expect(isBotsDisabledError(disabled)).toBe(true);
    expect(toBotRpcFailure(disabled)).toMatchObject({
      disabled: true,
      message: "Bot persistence is disabled.",
      conflict: null,
    });
    expect(isBotsDisabledError(new Error("network down"))).toBe(false);
    expect(toBotRpcFailure(new Error("network down"))).toMatchObject({
      disabled: false,
      message: "network down",
    });
    expect(botErrorMessage("plain failure")).toBe("plain failure");
    expect(botErrorMessage({})).toBe("The bot request failed.");
  });
});

describe("bot version conflict handling", () => {
  it("extracts expected and actual versions from BotConflictError", () => {
    const conflict = new BotConflictError({
      message: "stale memory revision",
      code: "version_conflict",
      expectedVersion: 3,
      actualVersion: 5,
    });
    expect(isBotVersionConflict(conflict)).toBe(true);
    expect(botVersionConflict(conflict)).toEqual({
      code: "version_conflict",
      expectedVersion: 3,
      actualVersion: 5,
      message: "stale memory revision",
    });
    expect(toBotRpcFailure(conflict)).toMatchObject({
      disabled: false,
      conflict: { expectedVersion: 3, actualVersion: 5 },
    });
    expect(isBotVersionConflict(new BotConflictError({ message: "thread control" }))).toBe(false);
  });
});

describe("bot create draft building", () => {
  it("normalizes drafts, derives a stable request id, and strips nulls for the wire", () => {
    const input = {
      name: "  Release helper ",
      templateId: " dependency-updates ",
      projectIds: [String(ProjectId.make("project-1")), "project-1", "  "],
    };
    const draft = buildBotCreateRequest(input);
    expect(draft).toEqual(buildBotCreateDraft(input));
    expect(draft.name).toBe("Release helper");
    expect(draft.templateId).toBe("dependency-updates");
    expect(draft.projectIds).toEqual([ProjectId.make("project-1")]);
    expect(draft.clientRequestId).toMatch(/^bot-create-/);
    expect(buildBotCreateRequest(input).clientRequestId).toBe(draft.clientRequestId);

    const wire = botCreateInputFromDraft({
      name: null,
      templateId: null,
      projectIds: [],
      defaultMachine: null,
      mascot: null,
      clientRequestId: draft.clientRequestId,
    });
    expect(wire).toEqual({
      clientRequestId: draft.clientRequestId,
      projectIds: [],
    });
    expect("name" in wire).toBe(false);
    expect("templateId" in wire).toBe(false);
    expect("mascot" in wire).toBe(false);
    expect("defaultMachine" in wire).toBe(false);
  });

  it("seeds SOUL.md only when goal or time zone is provided", () => {
    expect(botSoulSeed({ existing: null, goal: " ", timeZone: "" })).toBeNull();
    expect(
      botSoulSeed({
        existing: "# Soul\n\nBe kind.",
        goal: "Watch releases",
        timeZone: "Asia/Shanghai",
      }),
    ).toBe("# Soul\n\nBe kind.\n\n## Goal\nWatch releases\n\n## Time zone\nAsia/Shanghai");
  });
});

describe("bot navigation param normalization", () => {
  it("normalizes route params from strings, arrays, and blanks", () => {
    const home = normalizeBotHomeRouteParams({
      botId: [" bot-1 ", "ignored"],
      environmentId: "environment:test",
      threadId: ["thread-1"],
    });
    expect(home).toEqual({
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(normalizeBotHomeRouteParams({ botId: "  ", environmentId: "" })).toEqual({
      botId: null,
      environmentId: null,
      threadId: null,
    });
    expect(normalizeBotHomeRouteParams(undefined)).toEqual({
      botId: null,
      environmentId: null,
      threadId: null,
    });
    expect(normalizeBotCreateRouteParams({ environmentId: [" environment:test "] })).toEqual({
      environmentId: ENVIRONMENT_ID,
    });
    expect(normalizeBotCreateRouteParams({})).toEqual({ environmentId: null });
  });

  it("resolves the selected environment, falling back to a connected enabled one", () => {
    const environments = [
      { environmentId: OTHER_ENVIRONMENT_ID, connectionState: "disconnected", isEnabled: true },
      { environmentId: ENVIRONMENT_ID, connectionState: "connected", isEnabled: true },
      { environmentId: EnvironmentId.make("environment:disabled"), isEnabled: false },
    ];
    expect(
      resolveBotEnvironmentId({
        selectedEnvironmentId: OTHER_ENVIRONMENT_ID,
        environments,
      }),
    ).toBe(OTHER_ENVIRONMENT_ID);
    expect(resolveBotEnvironmentId({ selectedEnvironmentId: null, environments })).toBe(
      ENVIRONMENT_ID,
    );
    expect(
      resolveBotEnvironmentId({
        selectedEnvironmentId: null,
        environments: [environments[2]!],
      }),
    ).toBeNull();
  });
});
