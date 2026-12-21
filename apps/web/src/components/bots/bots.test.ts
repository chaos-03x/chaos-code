import {
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateSummary,
  type BotWorkerSummary,
} from "@t3tools/contracts";
import {
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  filterBotsByQuery,
  filterTemplatesByCategoryAndQuery,
  partitionWorkersByState,
  sortBotsForHeader,
} from "@t3tools/client-runtime/bots";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { BotTopBar } from "./BotTopBar";
import { BotWorkerList } from "./BotWorkerList";
import {
  botItemSummaryFromView,
  botSoulSeed,
  classifyBotRpcFailure,
  createInitialBotsControllerState,
  createMemoryEditorState,
  disabledBotsMessage,
  needsFromBotNow,
  reduceBotsControllerState,
  reduceMemoryEditorState,
  switchSidebarView,
  threadControlToWorker,
  type BotRecord,
  type BotsUiState,
  type BotThreadControlView,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const BOT_ID = BotId.make("bot-1");
const OTHER_BOT_ID = BotId.make("bot-2");
const THREAD_ID = ThreadId.make("thread-1");
const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T01:00:00.000Z";

function botSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_ID,
    name: "Alpha",
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function botRecord(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    botId: BOT_ID,
    name: "Alpha",
    status: "active",
    templateId: null,
    pausedAt: null,
    activeEpoch: 1,
    defaultMachine: null,
    projectBindings: [],
    mascot: null,
    createdAt: T0,
    updatedAt: T0,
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

function threadControl(overrides: Partial<BotThreadControlView> = {}): BotThreadControlView {
  return {
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    state: "bot_managed",
    botId: BOT_ID,
    bindingId: "binding-1",
    controlVersion: 2,
    updatedAt: T1,
    ...overrides,
  };
}

function threadFixture(
  overrides: {
    readonly title?: string;
    readonly status?: string;
    readonly settledOverride?: "settled" | "active" | null;
    readonly hasPendingApprovals?: boolean;
    readonly hasPendingUserInput?: boolean;
    readonly blockedOnThreadWait?: boolean;
  } = {},
) {
  return {
    title: overrides.title ?? "Fix login regression",
    runtime: overrides.status === undefined ? null : { status: overrides.status },
    updatedAt: T1,
    settledOverride: overrides.settledOverride ?? "active",
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    ...(overrides.blockedOnThreadWait === undefined
      ? {}
      : { blockedOnThreadWait: overrides.blockedOnThreadWait }),
  };
}

describe("bots controller state transitions", () => {
  it("loads bots, needs and template data into the shell with a deduped global badge", () => {
    let state = createInitialBotsControllerState();
    state = reduceBotsControllerState(state, {
      type: "environment-selected",
      environmentId: ENVIRONMENT_ID,
    });
    expect(state.status).toBe("loading");
    expect(state.environmentId).toBe(ENVIRONMENT_ID);

    state = reduceBotsControllerState(state, {
      type: "load-succeeded",
      environmentId: ENVIRONMENT_ID,
      botRecords: [
        botRecord(),
        botRecord({
          botId: OTHER_BOT_ID,
          name: "Beta",
          templateId: "triage",
          defaultMachine: "mac-mini",
        }),
      ],
      templates: [
        template(),
        template({ id: "release-notes", category: "releases", name: "Release notes" }),
      ],
      nowByBotId: {
        [BOT_ID]: {
          needsYou: 2,
          working: 1,
          needs: [
            {
              kind: "connector_sign_in",
              key: "slack-oauth",
              title: "Sign in to Slack",
              chatId: "chat-1",
            },
            {
              kind: "decision",
              key: "rollout",
              title: "Choose rollout",
              chatId: null,
            },
          ],
          passiveWaits: [{ key: "ci", label: "Waiting on CI", chatId: "chat-1" }],
        },
        [OTHER_BOT_ID]: {
          needsYou: 2,
          working: 0,
          needs: [
            {
              kind: "connector_sign_in",
              key: "slack-oauth",
              title: "Sign in to Lark",
              chatId: null,
            },
            { kind: "approval", key: "deploy", title: "Approve deploy", chatId: null },
          ],
          passiveWaits: [],
        },
      },
    });

    expect(state.status).toBe("ready");
    expect(state.disabled).toBe(false);
    expect(state.shell.bots.map((bot) => bot.id)).toEqual([BOT_ID, OTHER_BOT_ID]);
    expect(state.shell.bots.find((bot) => bot.id === BOT_ID)?.needsYou).toBe(2);
    expect(state.shell.bots.find((bot) => bot.id === BOT_ID)?.working).toBe(1);
    expect(state.shell.needs).toHaveLength(5);
    // Shared Slack login counts once across bots; the passive CI wait never counts.
    expect(state.globalNeedsYou).toBe(3);
    expect(computeGlobalNeedsYouBadge(state.shell.needs)).toBe(3);
    expect(state.templates).toHaveLength(2);
  });

  it("tracks selected bot detail, item upserts and bot removal through the shell reducer", () => {
    let state = reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "load-started",
      environmentId: ENVIRONMENT_ID,
    });
    state = reduceBotsControllerState(state, {
      type: "load-succeeded",
      environmentId: ENVIRONMENT_ID,
      botRecords: [botRecord()],
      templates: [],
      nowByBotId: {
        [BOT_ID]: { needsYou: 1, working: 0, needs: [], passiveWaits: [] },
      },
    });
    state = reduceBotsControllerState(state, {
      type: "needs-replaced",
      needs: [
        {
          id: "need-1",
          botId: BOT_ID,
          kind: "decision",
          title: "Pick a plan",
          createdAt: T0,
        },
      ],
    });
    expect(state.shell.bots[0]?.needsYou).toBe(1);

    state = reduceBotsControllerState(state, {
      type: "select-bot",
      botId: BOT_ID,
    });
    state = reduceBotsControllerState(state, {
      type: "bot-detail-loaded",
      bot: botRecord({ name: "Alpha Renamed" }),
      homeChat: {
        chatId: "chat-home",
        botId: BOT_ID,
        kind: "home",
        title: "Home",
        status: "open",
        parentChatId: null,
        createdEpoch: 1,
        createdAt: T0,
        updatedAt: T0,
        archivedAt: null,
        closedAt: null,
      },
    });
    expect(state.selectedBot?.name).toBe("Alpha Renamed");
    expect(state.selectedHomeChat?.chatId).toBe("chat-home");

    state = reduceBotsControllerState(state, {
      type: "item-upserted",
      item: {
        itemId: "item-1",
        botId: BOT_ID,
        chatId: "chat-home",
        number: 1,
        title: "Verify fix",
        description: null,
        doneMeans: null,
        status: "done",
        version: 2,
        snoozedUntil: null,
        closeNote: "tests pass",
        lastActivityAt: T1,
        createdAt: T0,
        updatedAt: T1,
        closedAt: T1,
      },
    });
    expect(state.shell.items).toHaveLength(1);
    expect(state.serverItemStatusById["item-1"]).toBe("done");
    state = reduceBotsControllerState(state, { type: "needs-replaced", needs: [] });
    expect(state.shell.bots[0]?.needsYou).toBe(0);
    expect(state.globalNeedsYou).toBe(0);

    state = reduceBotsControllerState(state, {
      type: "thread-control-updated",
      control: threadControl({ state: "user_taken_over", controlVersion: 3 }),
    });
    expect(state.threadControls[0]?.state).toBe("user_taken_over");

    state = reduceBotsControllerState(state, { type: "bot-deleted", botId: BOT_ID });
    expect(state.shell.bots).toEqual([]);
    expect(state.shell.items).toEqual([]);
    expect(state.selectedBot).toBeNull();
    expect(state.selectedHomeChat).toBeNull();
  });

  it("maps disabled BotRuntimeError failures to a graceful unavailable banner instead of throwing", () => {
    const disabledFailure = classifyBotRpcFailure({
      _tag: "BotRuntimeError",
      message: "Bot persistence is disabled on this server.",
    });
    expect(disabledFailure.kind).toBe("disabled");
    expect(disabledBotsMessage(disabledFailure)).toContain("unavailable");

    let state = reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "environment-selected",
      environmentId: ENVIRONMENT_ID,
    });
    state = reduceBotsControllerState(state, {
      type: "load-failed",
      environmentId: ENVIRONMENT_ID,
      failure: disabledFailure,
    });
    expect(state.status).toBe("unavailable");
    expect(state.disabled).toBe(true);
    expect(state.shell.bots).toEqual([]);
    expect(state.error).toContain("unavailable");
    expect(state.busy).toBe(false);

    const conflict = classifyBotRpcFailure({
      _tag: "BotConflictError",
      code: "version_conflict",
      expectedVersion: 2,
      actualVersion: 3,
      message: "newer revision exists",
    });
    expect(conflict).toMatchObject({
      kind: "conflict",
      code: "version_conflict",
      expectedVersion: 2,
      actualVersion: 3,
    });
    expect(classifyBotRpcFailure({ _tag: "BotNotFoundError", message: "gone" }).kind).toBe(
      "not_found",
    );
    expect(
      classifyBotRpcFailure({ _tag: "EnvironmentAuthorizationError", message: "denied" }).kind,
    ).toBe("unauthorized");
  });

  it("keeps the memory draft and base revision when a write hits a version conflict", () => {
    let memory = createMemoryEditorState("MEMORY.md");
    memory = reduceMemoryEditorState(memory, { type: "load-started" });
    memory = reduceMemoryEditorState(memory, {
      type: "load-succeeded",
      content: "v1 memory",
      revision: 1,
      revisions: [],
    });
    expect(memory.baseRevision).toBe(1);
    expect(memory.dirty).toBe(false);

    memory = reduceMemoryEditorState(memory, { type: "edited", content: "v2 draft" });
    expect(memory.dirty).toBe(true);
    memory = reduceMemoryEditorState(memory, {
      type: "save-started",
      clientRequestId: "save-1",
    });
    const conflict = classifyBotRpcFailure({
      _tag: "BotConflictError",
      code: "version_conflict",
      expectedVersion: 1,
      actualVersion: 2,
      message: "memory moved on",
    });
    memory = reduceMemoryEditorState(memory, { type: "save-failed", failure: conflict });

    expect(memory.saving).toBe(false);
    expect(memory.conflict).toMatchObject({
      kind: "conflict",
      expectedVersion: 1,
      actualVersion: 2,
    });
    expect(memory.content).toBe("v2 draft");
    expect(memory.loadedContent).toBe("v1 memory");
    expect(memory.baseRevision).toBe(1);
    expect(memory.dirty).toBe(true);
    expect(memory.pendingClientRequestId).toBe("save-1");

    memory = reduceMemoryEditorState(memory, {
      type: "load-succeeded",
      content: "v3 server memory",
      revision: 3,
    });
    expect(memory.conflict).toBeNull();
    expect(memory.baseRevision).toBe(3);
    expect(memory.content).toBe("v3 server memory");
    expect(memory.dirty).toBe(false);

    memory = reduceMemoryEditorState(memory, { type: "edited", content: "v4" });
    memory = reduceMemoryEditorState(memory, {
      type: "save-started",
      clientRequestId: "save-2",
    });
    memory = reduceMemoryEditorState(memory, {
      type: "save-succeeded",
      revision: 4,
      content: "v4",
    });
    expect(memory.baseRevision).toBe(4);
    expect(memory.dirty).toBe(false);
  });

  it("preserves sidebar state when switching between Projects and Workers", () => {
    const ui: BotsUiState = {
      view: "projects",
      workerQuery: "release",
      createDialogOpen: true,
      handToBotOpen: false,
      handToBotThread: null,
      handToBotThreadTitle: null,
    };
    const switched = switchSidebarView(ui, "workers");
    expect(switched).toEqual({ ...ui, view: "workers" });
    expect(switchSidebarView(switched, "workers")).toBe(switched);
    expect(switchSidebarView(switched, "projects")).toEqual(ui);
  });
});

describe("bot helpers normalized for the desktop UI", () => {
  it("normalizes create drafts and seeds goal/time zone into SOUL.md", () => {
    const draft = buildBotCreateDraft({
      name: "  Release helper  ",
      templateId: "  dependency-updates ",
      projectIds: [" project-1 ", "project-1", "project-2"],
      defaultMachine: " mac-mini ",
      mascot: " fox ",
      clientRequestId: " request-1 ",
    });
    expect(draft).toEqual({
      name: "Release helper",
      templateId: "dependency-updates",
      projectIds: [ProjectId.make("project-1"), ProjectId.make("project-2")],
      defaultMachine: "mac-mini",
      mascot: "fox",
      clientRequestId: "request-1",
    });
    expect(
      buildBotCreateDraft({
        name: "Alpha",
        templateId: null,
        projectIds: [],
        defaultMachine: null,
        mascot: null,
      }).clientRequestId,
    ).toBe(buildBotCreateDraft({ name: " Alpha " }).clientRequestId);

    expect(
      botSoulSeed({
        existing: "# Soul\n",
        goal: "Watch releases",
        timeZone: "Asia/Shanghai",
      }),
    ).toBe("# Soul\n\n## Goal\nWatch releases\n\n## Time zone\nAsia/Shanghai");
    expect(botSoulSeed({ existing: null, goal: " ", timeZone: "" })).toBeNull();
  });

  it("converts server item views, now needs, and thread control into shared shell models", () => {
    const item = botItemSummaryFromView({
      itemId: "item-1",
      botId: BOT_ID,
      chatId: null,
      number: 1,
      title: "Ship fix",
      description: "with tests",
      doneMeans: "CI green",
      status: "working",
      version: 2,
      snoozedUntil: null,
      closeNote: null,
      lastActivityAt: T1,
      createdAt: T0,
      updatedAt: T1,
      closedAt: null,
    });
    expect(item).toMatchObject({
      id: "item-1",
      botId: BOT_ID,
      status: "open",
      description: "with tests",
    });

    const needs: BotNeedSummary[] = needsFromBotNow(
      BOT_ID,
      {
        needsYou: 2,
        working: 0,
        needs: [
          { kind: "approval", key: "deploy", title: "Approve deploy", chatId: null },
          { kind: "connector_sign_in", key: "slack", title: "Sign in", chatId: "chat-1" },
        ],
        passiveWaits: [{ key: "ci", label: "Waiting on CI", chatId: null }],
      },
      T0,
    );
    expect(needs).toHaveLength(3);
    expect(needs.find((need) => need.kind === "connector_sign_in")?.rootLoginKey).toBe("slack");
    expect(computeGlobalNeedsYouBadge(needs)).toBe(2);

    expect(
      threadControlToWorker(threadControl({ state: "user_owned" }), threadFixture()),
    ).toBeNull();
    expect(
      threadControlToWorker(
        threadControl({ state: "bot_managed" }),
        threadFixture({ hasPendingUserInput: true }),
      ),
    ).toMatchObject({ controlState: "bot_managed", status: "needs_you" });
    expect(
      threadControlToWorker(
        threadControl({ state: "user_taken_over" }),
        threadFixture({ status: "waiting" }),
      ),
    ).toMatchObject({ controlState: "user_taken_over", status: "waiting" });
  });

  it("partitions workers by control state and partitions sidebar items", () => {
    const partition = partitionWorkersByState([
      worker({ threadId: ThreadId.make("t-1"), status: "running" }),
      worker({ threadId: ThreadId.make("t-2"), status: "waiting" }),
      worker({ threadId: ThreadId.make("t-3"), status: "needs_you" }),
      worker({
        threadId: ThreadId.make("t-4"),
        controlState: "user_taken_over",
        status: "needs_you",
      }),
      worker({ threadId: ThreadId.make("t-5"), status: "completed" }),
      worker({ threadId: ThreadId.make("t-6"), status: "failed" }),
    ]);
    expect(partition.running.map((row) => row.threadId)).toEqual(["t-1", "t-2"]);
    expect(partition.needsYou.map((row) => row.threadId)).toEqual(["t-3"]);
    expect(partition.takenOver.map((row) => row.threadId)).toEqual(["t-4"]);
    expect(partition.completed.map((row) => row.threadId)).toEqual(["t-5", "t-6"]);

    const bots = [
      botSummary({ id: OTHER_BOT_ID, name: "Release Bot" }),
      botSummary({ id: BOT_ID, name: "Coding Bot" }),
    ];
    expect(sortBotsForHeader(bots, BOT_ID).map((bot) => bot.id)).toEqual([OTHER_BOT_ID, BOT_ID]);
    expect(filterBotsByQuery(bots, "release").map((bot) => bot.id)).toEqual([OTHER_BOT_ID]);
    const templates = [
      template(),
      template({ id: "incident", category: "ops", name: "Incident helper", connectors: ["slack"] }),
    ];
    expect(
      filterTemplatesByCategoryAndQuery(templates, "ops", "slack").map((row) => row.id),
    ).toEqual(["incident"]);
  });
});

describe("desktop Bot UI render invariants", () => {
  const noop = () => {};

  it("renders sorted Bot chips, needs badge, create action, and hand-to-Bot trigger", () => {
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [
          botSummary({ id: OTHER_BOT_ID, name: "Beta", needsYou: 1 }),
          botSummary({ id: BOT_ID, name: "Alpha" }),
        ],
        activeBotId: BOT_ID,
        globalNeedsYou: 2,
        machines: [
          {
            environmentId: ENVIRONMENT_ID,
            label: "Mac Mini",
            connected: true,
            machine: "mac-mini",
          },
        ],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        activeThreadLabel: "Fix login regression",
        onSelectEnvironment: noop,
        onSelectBot: noop,
        onCreateBot: noop,
        onHandToBot: noop,
        onRetry: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-top-bar"');
    expect(html).toContain('data-testid="bots-global-needs-you"');
    expect(html).toContain("2");
    expect(html).toContain('data-testid="bots-create-button"');
    expect(html).toContain('data-testid="hand-to-bot-trigger"');
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).toContain('data-testid="bots-machine-selector"');
  });

  it("renders an unavailable banner without crashing when bots are disabled", () => {
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [],
        activeBotId: null,
        globalNeedsYou: 0,
        machines: [],
        environmentId: ENVIRONMENT_ID,
        status: "unavailable",
        disabled: true,
        error: "Bots are unavailable on this environment.",
        busy: false,
        onSelectEnvironment: noop,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    expect(html).toContain('data-testid="bots-unavailable-banner"');
    expect(html).toContain("Bots unavailable");
    expect(html).not.toContain('data-testid="hand-to-bot-trigger"');
  });

  it("renders partitioned workers with Take over and Hand back controls", () => {
    const html = renderToStaticMarkup(
      createElement(BotWorkerList, {
        workers: [
          worker({ threadId: ThreadId.make("t-running"), title: "Run tests" }),
          worker({
            threadId: ThreadId.make("t-taken"),
            title: "Manual fix",
            controlState: "user_taken_over",
            status: "running",
          }),
          worker({
            threadId: ThreadId.make("t-complete"),
            title: "Old task",
            status: "completed",
          }),
        ],
        controls: [
          threadControl({ threadId: ThreadId.make("t-running") }),
          threadControl({
            threadId: ThreadId.make("t-taken"),
            state: "user_taken_over",
            controlVersion: 3,
          }),
        ],
        bots: [botSummary()],
        query: "",
        status: "ready",
        disabled: false,
        error: null,
        scanning: false,
        workerError: null,
        busy: false,
        environmentLabels: new Map([[ENVIRONMENT_ID, "Mac Mini"]]),
        onQueryChange: noop,
        onRetry: noop,
        onScan: noop,
        onTakeOver: noop,
        onHandBack: noop,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-worker-list"');
    expect(html).toContain('data-testid="worker-section-running"');
    expect(html).toContain('data-testid="worker-section-takenOver"');
    expect(html).toContain('data-testid="worker-section-completed"');
    expect(html).toContain("Take over");
    expect(html).toContain("Hand back");
    expect(html).toContain("Open thread");
  });
});
