import {
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateSummary,
  type BotWorkerSummary,
  type BotWorkspaceSnapshotView,
} from "@t3tools/contracts";
import {
  buildBotCreateDraft,
  botGroupMessageIntentKey,
  botGroupMessageSendPayload,
  computeGlobalNeedsYouBadge,
  filterBotsByQuery,
  filterTemplatesByCategoryAndQuery,
  partitionWorkersByState,
  sortBotsForHeader,
} from "@t3tools/client-runtime/bots";
// oxlint-disable effecttsgo/node-builtin-import -- reads Bot UI source files to assert placeholder copy is gone.
import * as NodeFS from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { BotTopBar } from "./BotTopBar";
import {
  MachinePanel,
  NativeChatThread,
  resolveReconfirmTargetMachineId,
} from "./BotWorkspaceView";
import { BotWorkerList } from "./BotWorkerList";
import { HandToBotDialog } from "./HandToBotDialog";
import {
  type BotActionTraceView,
  type BotAutomationRunView,
  type BotAutomationView,
  type BotCommentView,
  type BotItemView,
  type BotBackupManifestView,
  type BotBackupRestoreView,
  type BotBackupVerificationView,
  type BotConnectorAccountView,
  type BotCoordinatorStateView,
  type BotCoordinatorSwitchView,
  type BotPreflightReportView,
  type BotSwitchMoveResultView,
  type BotGroupRouteView,
  type BotGroupRunStopView,
  type BotGroupThreadView,
  type BotGroupView,
  type BotImportApplyResultView,
  type BotImportPlanView,
  type BotRpcInvoker,
  type BotWaitView,
  type BotWorkerView,
  botItemSummaryFromView,
  botSoulSeed,
  classifyBotRpcFailure,
  createBotRpcClientPool,
  defaultAutomationTimeZone,
  makeDefaultBotRpcInvoker,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  setWorkerScanThreadsForTest,
  useBotsStore,
  createInitialBotsControllerState,
  createMemoryEditorState,
  disabledBotsMessage,
  needsFromBotNow,
  reduceBotsControllerState,
  reduceMemoryEditorState,
  switchPreflightSatisfied,
  switchSidebarView,
  threadControlToWorker,
  type BotsControllerState,
  type BotRecord,
  type BotRpcResult,
  type BotsUiState,
  type BotThreadControlView,
  botChatThreadRef,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const TARGET_ENVIRONMENT_ID = EnvironmentId.make("environment:target");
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

/** The contract view, so a fixture can stand in for a real `bots.workspace.get` answer. */
function chatFixture(
  overrides: Partial<BotWorkspaceSnapshotView["homeChat"]> = {},
): BotWorkspaceSnapshotView["homeChat"] {
  return {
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
    ...overrides,
  };
}

function commentFixture(overrides: Partial<BotCommentView> = {}): BotCommentView {
  return {
    commentId: "comment-1",
    itemId: "item-1",
    authorKind: "bot",
    authorId: null,
    body: "Persisted update",
    createdAt: T1,
    ...overrides,
  };
}

function waitFixture(overrides: Partial<BotWaitView> = {}): BotWaitView {
  return {
    waitId: "wait-1",
    botId: BOT_ID,
    chatId: "chat-home",
    itemId: null,
    kind: "decision",
    reason: "Ship release?",
    status: "active",
    dueAt: null,
    resolution: null,
    createdAt: T0,
    updatedAt: T0,
    resolvedAt: null,
    ...overrides,
  };
}

function automationFixture(overrides: Partial<BotAutomationView> = {}): BotAutomationView {
  return {
    automationId: "auto-1",
    botId: BOT_ID,
    chatId: null,
    kind: "scheduled",
    name: "Daily triage",
    description: null,
    schedule: "FREQ=DAILY;BYHOUR=9",
    timeZone: "America/New_York",
    enabled: true,
    status: "active",
    eventSource: null,
    eventName: null,
    config: { prompt: "Triage new issues" },
    nextRunAt: T1,
    lastRunAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function automationRunFixture(overrides: Partial<BotAutomationRunView> = {}): BotAutomationRunView {
  return {
    runId: "run-1",
    automationId: "auto-1",
    botId: BOT_ID,
    trigger: "manual",
    dedupeKey: "manual:auto-1",
    status: "dispatched",
    scheduledFor: null,
    executionChatId: null,
    deliveryChatId: null,
    targetDestination: null,
    wakeBot: false,
    modelWoken: false,
    deliveryStatus: "not_applicable",
    itemId: null,
    context: {},
    eventSource: null,
    eventId: null,
    prKey: null,
    headSha: null,
    eventKind: null,
    errorCode: null,
    errorMessage: null,
    resultNote: null,
    epoch: 1,
    createdAt: T0,
    updatedAt: T1,
    startedAt: null,
    dispatchedAt: T1,
    finishedAt: null,
    ...overrides,
  };
}

function connectorFixture(
  overrides: Partial<BotConnectorAccountView> = {},
): BotConnectorAccountView {
  return {
    accountId: "acct-1",
    botId: BOT_ID,
    platform: "telegram",
    externalAccountId: "acct-1",
    displayName: "Telegram Bot",
    status: "paired",
    config: {},
    createdAt: T0,
    updatedAt: T0,
    revokedAt: null,
    ...overrides,
  };
}

function groupFixture(overrides: Partial<BotGroupView> = {}): BotGroupView {
  return {
    id: "group-1",
    name: "Release Room",
    replyMode: { kind: "mentions" },
    scope: "group_room",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function groupThreadFixture(overrides: Partial<BotGroupThreadView> = {}): BotGroupThreadView {
  return {
    groupId: "group-1",
    id: "group-thread-1",
    title: "Ship it",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function groupRouteFixture(overrides: Partial<BotGroupRouteView> = {}): BotGroupRouteView {
  return {
    message: {
      id: "group-message-1",
      groupId: "group-1",
      threadId: "group-thread-1",
      sequence: 1,
      senderKind: "user",
      senderBotId: null,
      text: "Check the build",
      scope: "group_room",
      mentions: [],
      mentionedAll: false,
      targets: [BOT_ID],
      loopStopped: false,
      hopDepth: 0,
      nextHopDepth: 1,
      turnGeneration: 1,
      clientRequestId: "group-msg-1",
      createdAt: T1,
    },
    replayed: false,
    targets: [BOT_ID],
    hopDepth: 0,
    nextHopDepth: 1,
    loopStopped: false,
    turnGeneration: 1,
    ...overrides,
  };
}

function groupRunStopFixture(overrides: Partial<BotGroupRunStopView> = {}): BotGroupRunStopView {
  return {
    groupId: "group-1",
    threadId: "group-thread-1",
    turnGeneration: 1,
    cancelledTurns: 2,
    ...overrides,
  };
}

function coordinatorStateFixture(
  overrides: Partial<BotCoordinatorStateView> = {},
): BotCoordinatorStateView {
  return {
    botId: BOT_ID,
    activeMachineId: "machine-a",
    activeEpoch: 1,
    status: "active",
    pendingSwitchId: null,
    updatedAt: T0,
    ...overrides,
  };
}

function switchFixture(
  overrides: Partial<BotCoordinatorSwitchView> = {},
): BotCoordinatorSwitchView {
  return {
    switchId: "switch-1",
    botId: BOT_ID,
    fromMachineId: "machine-a",
    toMachineId: "environment:target",
    expectedEpoch: 1,
    newEpoch: null,
    sourceOffline: false,
    status: "initiated",
    inFlightActions: [],
    snapshotDigest: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function preflightReportFixture(
  overrides: Partial<BotPreflightReportView> = {},
): BotPreflightReportView {
  return {
    ok: true,
    botId: BOT_ID,
    targetMachineId: String(TARGET_ENVIRONMENT_ID),
    requiredTools: [],
    checkedAt: T0,
    ...overrides,
  };
}

function switchMoveResultFixture(
  overrides: Partial<BotSwitchMoveResultView> = {},
): BotSwitchMoveResultView {
  return {
    replayed: false,
    botId: BOT_ID,
    switchId: "switch-move-1",
    fromMachineId: "machine-a",
    toMachineId: String(TARGET_ENVIRONMENT_ID),
    expectedEpoch: 1,
    newEpoch: 2,
    snapshotDigest: "digest-1",
    materializedDir: "/tmp/bots/bot-1",
    verifiedFiles: 3,
    revokedSource: true,
    state: coordinatorStateFixture({
      activeMachineId: String(TARGET_ENVIRONMENT_ID),
      activeEpoch: 2,
      status: "active",
      pendingSwitchId: null,
      updatedAt: T1,
    }),
    ...overrides,
  };
}

function workerViewFixture(overrides: Partial<BotWorkerView> = {}): BotWorkerView {
  return {
    workerId: "worker-1",
    idempotencyKey: "worker-key-1",
    botId: BOT_ID,
    itemId: "item-1",
    chatId: "chat-home",
    workerEnvironmentId: ENVIRONMENT_ID,
    workerThreadId: THREAD_ID,
    commandId: "command-1",
    commandType: "handoff",
    bindingId: "binding-1",
    outboxActionId: "outbox-1",
    botEpoch: 1,
    controlVersion: 2,
    payload: {},
    createdAt: T0,
    updatedAt: T1,
    control: threadControl(),
    ...overrides,
  };
}

function itemFixture(overrides: Partial<BotItemView> = {}): BotItemView {
  return {
    itemId: "item-1",
    botId: BOT_ID,
    chatId: "chat-home",
    number: 1,
    title: "Ship fix",
    description: null,
    doneMeans: null,
    status: "planned",
    version: 1,
    snoozedUntil: null,
    closeNote: null,
    lastActivityAt: T1,
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    ...overrides,
  };
}

function actionTraceFixture(overrides: Partial<BotActionTraceView> = {}): BotActionTraceView {
  return {
    actionId: "action-1",
    operationId: "operation-1",
    stepKey: null,
    commandType: "thread.handoff",
    commandId: "command-1",
    runId: "run-1",
    targetEnvironmentId: "environment:target",
    targetThreadId: "thread-target",
    status: "frozen_unknown",
    attemptNumber: 1,
    lastError: "target did not acknowledge the command",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function workspaceSnapshotFixture(
  overrides: Partial<BotWorkspaceSnapshotView> = {},
): BotWorkspaceSnapshotView {
  return {
    bot: botRecord(),
    homeChat: chatFixture({
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      generation: 1,
      locationState: "ready",
    }),
    chats: [
      chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
    ],
    items: [],
    itemCommentsByItemId: {},
    waits: [],
    workers: [],
    now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    automations: [],
    connectors: [],
    groups: [],
    switchStatus: null,
    changeSeq: 0,
    ...overrides,
  };
}

/** Lets pending promise continuations run without timers. */
const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
};

const SOURCE_ENVIRONMENT_ID = EnvironmentId.make("environment:source");
const SOURCE_THREAD_ID = ThreadId.make("thread-source");

function seedBotsTestEnvironment() {
  resetBotsStoreForTest();
  useBotsStore.setState({
    environmentId: ENVIRONMENT_ID,
    controller: reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "environment-selected",
      environmentId: ENVIRONMENT_ID,
    }),
  });
}

function seedSelectedBot(botId: BotId = BOT_ID) {
  seedBotsTestEnvironment();
  useBotsStore.setState((state) => ({
    controller: reduceBotsControllerState(state.controller, {
      type: "select-bot",
      botId,
    }),
  }));
}

function mockInvoker(overrides: Partial<BotRpcInvoker>): BotRpcInvoker {
  return { ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID), ...overrides };
}

afterEach(() => {
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
});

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

  it("offers the native-thread retry only while the chat is open", () => {
    const renderThread = (chat: ReturnType<typeof chatFixture>): string =>
      renderToStaticMarkup(
        createElement(NativeChatThread, {
          chat,
          disabled: false,
          onOpen: noop,
          onRetry: noop,
        }),
      );

    for (const locationState of ["preparing", "failed"] as const) {
      expect(renderThread(chatFixture({ status: "open", locationState }))).toContain(
        'data-testid="bot-chat-thread-retry"',
      );
    }

    const closed = renderThread(
      chatFixture({ status: "closed", locationState: "closed", closedAt: T1 }),
    );
    expect(closed).toContain("native thread is closed.");
    expect(closed).not.toContain('data-testid="bot-chat-thread-retry"');
    // bots.chats.ensureReady rejects a non-open chat, so a stale state must not resurrect the button.
    expect(renderThread(chatFixture({ status: "closed", locationState: "failed" }))).not.toContain(
      'data-testid="bot-chat-thread-retry"',
    );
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

describe("bots live Stage 2-5 controller actions", () => {
  it("loads a Bot workspace with one bots.workspace.get and no per-resource fan-out", async () => {
    const workspaceInputs: unknown[] = [];
    const fanOut: string[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async (input) => {
          workspaceInputs.push(input);
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              chats: [
                chatFixture(),
                chatFixture({ chatId: "chat-side", kind: "side", title: "Side chat" }),
              ],
              items: [itemFixture()],
              itemCommentsByItemId: { "item-1": [commentFixture()] },
              waits: [waitFixture()],
              automations: [automationFixture()],
              connectors: [connectorFixture()],
            }),
          };
        },
        get: async () => {
          fanOut.push("bots.get");
          return { ok: true, value: { bot: botRecord(), homeChat: chatFixture() } };
        },
        itemsList: async () => {
          fanOut.push("bots.items.list");
          return { ok: true, value: { items: [] } };
        },
        chatsList: async () => {
          fanOut.push("bots.chats.list");
          return { ok: true, value: { chats: [] } };
        },
        itemCommentsList: async () => {
          fanOut.push("bots.items.comments.list");
          return { ok: true, value: { comments: [] } };
        },
        waitsList: async () => {
          fanOut.push("bots.waits.list");
          return { ok: true, value: { waits: [] } };
        },
        automationsList: async () => {
          fanOut.push("bots.automations.list");
          return { ok: true, value: { automations: [] } };
        },
        connectorsList: async () => {
          fanOut.push("bots.connectors.list");
          return { ok: true, value: { accounts: [] } };
        },
      }),
    );
    seedBotsTestEnvironment();
    await useBotsStore.getState().selectBot(BOT_ID);

    // One batched read replaced the whole fan-out, comments included.
    expect(workspaceInputs).toEqual([{ botId: BOT_ID }]);
    expect(fanOut).toEqual([]);
    const controller = useBotsStore.getState().controller;
    expect(controller.selectedHomeChat?.chatId).toBe("chat-home");
    expect(controller.sideChats.map((chat) => chat.chatId)).toEqual(["chat-side"]);
    expect(controller.comments.map((comment) => comment.commentId)).toEqual(["comment-1"]);
    expect(controller.waits.map((wait) => wait.waitId)).toEqual(["wait-1"]);
    expect(controller.automations.map((automation) => automation.automationId)).toEqual(["auto-1"]);
    expect(controller.connectors.map((account) => account.accountId)).toEqual(["acct-1"]);
    expect(controller.shell.items.map((item) => item.id)).toEqual(["item-1"]);
  });

  it("hands off threads through bots.handoff.thread and refreshes control, items and chats", async () => {
    let handoffInput: unknown;
    let controlArgs: unknown;
    let workspaceInput: unknown;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        handoffThread: async (input) => {
          handoffInput = input;
          return {
            ok: true,
            value: {
              handoffId: "handoff-1",
              botId: BOT_ID,
              chatId: "chat-handoff",
              itemId: "item-1",
              bindingId: "binding-9",
              replayed: false,
            },
          };
        },
        threadControlGet: async (environmentId, threadId) => {
          controlArgs = { environmentId, threadId };
          return {
            ok: true,
            value: threadControl({
              environmentId: SOURCE_ENVIRONMENT_ID,
              threadId: SOURCE_THREAD_ID,
              bindingId: "binding-9",
            }),
          };
        },
        workspaceGet: async (input) => {
          workspaceInput = input;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              chats: [chatFixture({ chatId: "chat-handoff", kind: "side", title: "Handoff" })],
            }),
          };
        },
      }),
    );
    seedSelectedBot();
    const result = await useBotsStore.getState().submitHandoff({
      botId: BOT_ID,
      goal: "  Finish the migration  ",
      sourceThread: { environmentId: SOURCE_ENVIRONMENT_ID, threadId: SOURCE_THREAD_ID },
      sourceThreadTitle: "Source thread",
      clientRequestId: "handoff-req-1",
    });
    expect(result.ok).toBe(true);
    expect(handoffInput).toEqual({
      clientRequestId: "handoff-req-1",
      botId: BOT_ID,
      environmentId: SOURCE_ENVIRONMENT_ID,
      threadId: SOURCE_THREAD_ID,
      goal: "Finish the migration",
    });
    expect(controlArgs).toEqual({
      environmentId: SOURCE_ENVIRONMENT_ID,
      threadId: SOURCE_THREAD_ID,
    });
    expect(workspaceInput).toEqual({ botId: BOT_ID });
    const controller = useBotsStore.getState().controller;
    expect(controller.threadControls[0]?.bindingId).toBe("binding-9");
    expect(controller.sideChats.map((chat) => chat.chatId)).toEqual(["chat-handoff"]);
    expect(controller.notice).toContain("handed off");
  });

  it("wires automation list, upsert, pause, resume and run-now actions", async () => {
    let upsertInput: unknown;
    const paused = automationFixture({ enabled: false, status: "paused" });
    const resumed = automationFixture({ enabled: true, status: "active" });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ automations: [automationFixture()] }),
        }),
        automationsUpsert: async (input) => {
          upsertInput = input;
          return { ok: true, value: { automation: automationFixture() } };
        },
        automationsPause: async () => ({ ok: true, value: { automation: paused } }),
        automationsResume: async () => ({ ok: true, value: { automation: resumed } }),
        automationsRunNow: async () => ({
          ok: true,
          value: { run: automationRunFixture() },
        }),
      }),
    );
    seedSelectedBot();
    const store = useBotsStore.getState();
    await store.loadAutomations(BOT_ID);
    expect(useBotsStore.getState().controller.automations).toHaveLength(1);
    expect(defaultAutomationTimeZone().length).toBeGreaterThan(0);
    const upserted = await useBotsStore.getState().upsertAutomation(BOT_ID, {
      title: "Daily triage",
      prompt: "Triage new issues",
      schedule: "FREQ=DAILY;BYHOUR=9",
      timeZone: "America/New_York",
      deliveryTarget: "home",
    });
    expect(upserted.ok).toBe(true);
    expect(upsertInput).toEqual({
      botId: BOT_ID,
      title: "Daily triage",
      prompt: "Triage new issues",
      schedule: "FREQ=DAILY;BYHOUR=9",
      timeZone: "America/New_York",
      deliveryTarget: "home",
    });
    await useBotsStore.getState().pauseAutomation("auto-1");
    expect(useBotsStore.getState().controller.automations[0]?.status).toBe("paused");
    await useBotsStore.getState().resumeAutomation("auto-1");
    expect(useBotsStore.getState().controller.automations[0]?.status).toBe("active");
    await useBotsStore.getState().runAutomationNow("auto-1");
    expect(useBotsStore.getState().controller.automationRuns[0]?.automationId).toBe("auto-1");
  });

  it("wires connector list, connect and disconnect actions", async () => {
    let connectInput: unknown;
    let disconnectInput: unknown;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [connectorFixture()] }),
        }),
        connectorsConnect: async (input) => {
          connectInput = input;
          return { ok: true, value: { account: connectorFixture() } };
        },
        connectorsDisconnect: async (input) => {
          disconnectInput = input;
          return {
            ok: true,
            value: { account: connectorFixture({ status: "revoked", revokedAt: T1 }) },
          };
        },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().loadConnectors(BOT_ID);
    expect(useBotsStore.getState().controller.connectors).toHaveLength(1);
    const connected = await useBotsStore.getState().connectConnector(BOT_ID, {
      platform: "telegram",
      accountId: "acct-1",
      displayName: "Telegram Bot",
      pairingCode: "pair-1",
      allowedSenderIds: ["owner-1"],
    });
    expect(connected.ok).toBe(true);
    expect(connectInput).toEqual({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "acct-1",
      displayName: "Telegram Bot",
      pairingCode: "pair-1",
      allowedSenderIds: ["owner-1"],
    });
    const disconnected = await useBotsStore.getState().disconnectConnector("telegram", "acct-1");
    expect(disconnected.ok).toBe(true);
    expect(disconnectInput).toEqual({ platform: "telegram", accountId: "acct-1" });
    expect(useBotsStore.getState().controller.connectors[0]?.status).toBe("revoked");
  });

  it("wires group list, create, thread.new, message.send and run.stop actions", async () => {
    let createInput: unknown;
    let threadInput: unknown;
    let messageInput: unknown;
    let stopInput: unknown;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [groupFixture()] } }),
        groupsCreate: async (input) => {
          createInput = input;
          return { ok: true, value: { group: groupFixture() } };
        },
        groupsThreadNew: async (input) => {
          threadInput = input;
          return { ok: true, value: { thread: groupThreadFixture() } };
        },
        groupsMessageSend: async (input) => {
          messageInput = input;
          return { ok: true, value: groupRouteFixture() };
        },
        groupsRunStop: async (input) => {
          stopInput = input;
          return { ok: true, value: groupRunStopFixture() };
        },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().loadGroups();
    expect(useBotsStore.getState().controller.groups).toHaveLength(1);
    await useBotsStore.getState().createGroup({
      name: "Release Room",
      memberBotIds: [BOT_ID],
      description: "Coordinator room",
    });
    expect(createInput).toEqual({
      name: "Release Room",
      memberBotIds: [BOT_ID],
      description: "Coordinator room",
    });
    await useBotsStore.getState().createGroupThread({ groupId: "group-1", title: "Ship it" });
    expect(threadInput).toEqual({ groupId: "group-1", title: "Ship it" });
    await useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Check the build",
    });
    expect(messageInput).toMatchObject({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Check the build",
      clientRequestId: expect.any(String),
    });
    const firstRequestId = (messageInput as { readonly clientRequestId: string }).clientRequestId;
    expect(firstRequestId.length).toBeGreaterThan(0);
    // A settled send is a new intent: the next identical text gets a fresh replay key.
    await useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Check the build",
    });
    expect((messageInput as { readonly clientRequestId: string }).clientRequestId).not.toBe(
      firstRequestId,
    );
    await useBotsStore.getState().stopGroupRun({ groupId: "group-1", threadId: "group-thread-1" });
    expect(stopInput).toEqual({ groupId: "group-1", threadId: "group-thread-1" });
    const controller = useBotsStore.getState().controller;
    expect(controller.groupThreads[0]?.id).toBe("group-thread-1");
    expect(controller.groupRoutes[0]?.message.id).toBe("group-message-1");
    expect(controller.groupRunStop?.cancelledTurns).toBe(2);
  });

  it("collapses concurrent duplicate group sends onto one keyed request", async () => {
    let calls = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMessageSend: async () => {
          calls += 1;
          await gate;
          return { ok: true, value: groupRouteFixture() };
        },
      }),
    );
    seedSelectedBot();
    const first = useBotsStore
      .getState()
      .sendGroupMessage({ groupId: "group-1", threadId: "group-thread-1", text: "Race" });
    const second = useBotsStore
      .getState()
      .sendGroupMessage({ groupId: "group-1", threadId: "group-thread-1", text: "Race" });
    release();
    const results = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(results[0]).toBe(results[1]);
    expect(results[0]?.ok).toBe(true);
  });

  it("maps a group message draft onto the owner-authored wire payload with its replay key", () => {
    expect(
      botGroupMessageSendPayload({
        groupId: "group-1",
        threadId: "group-thread-1",
        text: "Check the build",
        clientRequestId: " req-1 ",
      }),
    ).toEqual({
      groupId: "group-1",
      threadId: "group-thread-1",
      senderKind: "user",
      senderId: "user",
      text: "Check the build",
      clientRequestId: "req-1",
    });
    expect(
      botGroupMessageSendPayload({
        groupId: "group-1",
        threadId: "group-thread-1",
        text: "Check the build",
      }),
    ).not.toHaveProperty("clientRequestId");
    expect(botGroupMessageIntentKey({ groupId: "g", threadId: "t", text: "a" })).toBe("g|t|a");
  });

  it("wires coordinator switch status, preflight, move, cancel and reconfirm actions", async () => {
    let preflightInput: unknown;
    let moveInput: Parameters<BotRpcInvoker["switchMove"]>[0] | undefined;
    let cancelInput: unknown;
    let reconfirmInput: unknown;
    const movedState = coordinatorStateFixture({
      activeMachineId: String(TARGET_ENVIRONMENT_ID),
      activeEpoch: 2,
      status: "active",
      pendingSwitchId: null,
      updatedAt: T1,
    });
    const recoveredState = coordinatorStateFixture({
      activeMachineId: String(TARGET_ENVIRONMENT_ID),
      activeEpoch: 3,
      status: "active",
      pendingSwitchId: null,
      updatedAt: T1,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ switchStatus: coordinatorStateFixture() }),
        }),
        switchPreflight: async (input) => {
          preflightInput = input;
          return { ok: true, value: preflightReportFixture() };
        },
        switchMove: async (input) => {
          moveInput = input;
          return { ok: true, value: switchMoveResultFixture({ state: movedState }) };
        },
        switchCancel: async (input) => {
          cancelInput = input;
          return {
            ok: true,
            value: switchFixture({ status: "failed", updatedAt: T1 }),
          };
        },
        switchReconfirm: async (input) => {
          reconfirmInput = input;
          return { ok: true, value: recoveredState };
        },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().loadSwitchStatus(BOT_ID);
    expect(useBotsStore.getState().controller.coordinatorState?.activeEpoch).toBe(1);

    // Move stays off the wire until this Bot has a passing preflight for this target.
    const blockedMove = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    expect(blockedMove.ok).toBe(false);
    expect(moveInput).toBeUndefined();

    const preflight = await useBotsStore.getState().runSwitchPreflight({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
    });
    expect(preflight.ok).toBe(true);
    expect(preflightInput).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
    });

    const move = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
      sourceOffline: true,
    });
    expect(move.ok).toBe(true);
    expect(moveInput).toMatchObject({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
      sourceOffline: true,
      clientRequestId: expect.any(String),
    });
    const controllerAfterMove = useBotsStore.getState().controller;
    expect(controllerAfterMove.coordinatorState?.activeMachineId).toBe(
      String(TARGET_ENVIRONMENT_ID),
    );
    expect(controllerAfterMove.coordinatorState?.activeEpoch).toBe(2);
    expect(controllerAfterMove.switchPreflight).toBeNull();

    const paused = coordinatorStateFixture({
      status: "paused_switching",
      pendingSwitchId: "switch-1",
      activeEpoch: 1,
    });
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "coordinator-state-loaded",
        botId: BOT_ID,
        state: paused,
      }),
    }));
    const cancelled = await useBotsStore.getState().cancelSwitch(BOT_ID, "switch-1");
    expect(cancelled.ok).toBe(true);
    expect(cancelInput).toEqual({ botId: BOT_ID, switchId: "switch-1" });
    expect(useBotsStore.getState().controller.coordinatorState).toMatchObject({
      status: "active",
      pendingSwitchId: null,
      activeMachineId: "machine-a",
      activeEpoch: 1,
    });

    const recovering = coordinatorStateFixture({
      status: "recovering",
      activeMachineId: String(TARGET_ENVIRONMENT_ID),
      activeEpoch: 2,
      pendingSwitchId: "switch-1",
    });
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "coordinator-state-loaded",
        botId: BOT_ID,
        state: recovering,
      }),
    }));
    const reconfirmed = await useBotsStore.getState().reconfirmCoordinator(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 2,
    });
    expect(reconfirmed.ok).toBe(true);
    expect(reconfirmInput).toEqual({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 2,
    });
    expect(useBotsStore.getState().controller.coordinatorState).toMatchObject({
      status: "active",
      activeMachineId: String(TARGET_ENVIRONMENT_ID),
      activeEpoch: 3,
      pendingSwitchId: null,
    });
  });

  it("reuses the move clientRequestId on retry and clears it after the move settles", async () => {
    const moveInputs: Array<Parameters<BotRpcInvoker["switchMove"]>[0]> = [];
    let attempts = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        switchPreflight: async () => ({ ok: true, value: preflightReportFixture() }),
        switchMove: async (input) => {
          moveInputs.push(input);
          attempts += 1;
          if (attempts === 1) {
            return {
              ok: false,
              error: { kind: "unavailable", message: "peer transport failed" },
            };
          }
          return { ok: true, value: switchMoveResultFixture() };
        },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().runSwitchPreflight({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
    });
    const intent = { targetEnvironmentId: TARGET_ENVIRONMENT_ID, expectedEpoch: 1 };

    const failed = await useBotsStore.getState().moveBot(BOT_ID, intent);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toBe("peer transport failed");

    const retried = await useBotsStore.getState().moveBot(BOT_ID, intent);
    expect(retried.ok).toBe(true);
    expect(moveInputs).toHaveLength(2);
    expect(moveInputs[0]?.clientRequestId).toBeTruthy();
    expect(moveInputs[1]?.clientRequestId).toBe(moveInputs[0]?.clientRequestId);
    expect(useBotsStore.getState().controller.switchPreflight).toBeNull();

    // The settled move is acknowledged and its stale preflight is cleared, so the next identical
    // intent must preflight again before it gets a fresh key.
    const unverifiedNext = await useBotsStore.getState().moveBot(BOT_ID, {
      ...intent,
      expectedEpoch: 2,
    });
    expect(unverifiedNext.ok).toBe(false);
    expect(moveInputs).toHaveLength(2);
    await useBotsStore.getState().runSwitchPreflight({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
    });
    const next = await useBotsStore.getState().moveBot(BOT_ID, {
      ...intent,
      expectedEpoch: 2,
    });
    expect(next.ok).toBe(true);
    expect(moveInputs[2]?.clientRequestId).toBeTruthy();
    expect(moveInputs[2]?.clientRequestId).not.toBe(moveInputs[0]?.clientRequestId);
  });

  it("wires backup create/verify and read-only import plan/apply actions", async () => {
    let backupCreateInput: unknown;
    let backupVerifyInput: unknown;
    let planInput: unknown;
    let applyInput: unknown;
    const manifest: BotBackupManifestView = {
      format: "t3-bot-backup",
      manifestVersion: 1,
      createdAt: T0,
      db: { path: "/tmp/bots.db", sha256: "db-sha", bytes: 10, schemaVersion: 1 },
      blobs: [],
      manifestDigest: "manifest-digest",
    };
    const verification: BotBackupVerificationView = {
      backupDir: "/tmp/backup",
      manifest,
      dbPath: "/tmp/backup/bots.db",
    };
    const plan: BotImportPlanView = {
      sourceDir: "/tmp/import",
      scannedAt: T0,
      items: [
        {
          id: "soul-1",
          kind: "soul",
          group: "comes_over",
          sourcePath: "SOUL.md",
          targetPath: "SOUL.md",
          sha256: "sha-1",
          bytes: 6,
          content: "# Soul",
        },
      ],
      excluded: [],
      warnings: [],
    };
    const applied: BotImportApplyResultView = {
      botId: BOT_ID,
      applied: [{ id: "soul-1", kind: "soul", status: "imported", targetPath: "SOUL.md" }],
      skipped: [],
      warnings: [],
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        backupCreate: async (input) => {
          backupCreateInput = input;
          return { ok: true, value: manifest };
        },
        backupVerify: async (input) => {
          backupVerifyInput = input;
          return { ok: true, value: verification };
        },
        importPlan: async (input) => {
          planInput = input;
          return { ok: true, value: plan };
        },
        importApply: async (input) => {
          applyInput = input;
          return { ok: true, value: applied };
        },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().createBackup("/tmp/backup");
    expect(backupCreateInput).toEqual({ outputDir: "/tmp/backup" });
    expect(useBotsStore.getState().controller.backupManifest?.manifestDigest).toBe(
      "manifest-digest",
    );
    await useBotsStore.getState().verifyBackup("/tmp/backup");
    expect(backupVerifyInput).toEqual({ backupDir: "/tmp/backup" });
    expect(useBotsStore.getState().controller.backupVerification?.dbPath).toBe(
      "/tmp/backup/bots.db",
    );
    await useBotsStore.getState().planImport("/tmp/import");
    expect(planInput).toEqual({ sourceDir: "/tmp/import" });
    expect(useBotsStore.getState().controller.importPlan?.items).toHaveLength(1);
    expect(useBotsStore.getState().controller.importApplyResult).toBeNull();
    await useBotsStore
      .getState()
      .applyImport({ sourceDir: "/tmp/import", botId: BOT_ID, dryRun: false });
    expect(applyInput).toEqual({ sourceDir: "/tmp/import", botId: BOT_ID, dryRun: false });
    expect(useBotsStore.getState().controller.importApplyResult?.applied).toHaveLength(1);
  });

  it("restores a backup only with maintenance confirmation and reloads bots and workspace", async () => {
    let restoreInput: unknown;
    let listCalls = 0;
    let workspaceCalls = 0;
    const restored: BotBackupRestoreView = {
      restored: true,
      backupId: "manifest-digest",
      schemaVersion: 3,
      blobCount: 1,
      frozenOutboxCount: 2,
      rollbackBackupDir: "/tmp/bots/.pre-restore-1",
      requiresCoordinatorReconfirm: true,
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        backupRestore: async (input) => {
          restoreInput = input;
          return { ok: true, value: restored };
        },
        list: async () => {
          listCalls += 1;
          return { ok: true, value: { bots: [botRecord({ name: "Restored Bot" })] } };
        },
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        nowGet: async () => ({
          ok: true,
          value: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
        }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({ bot: botRecord({ name: "Restored Bot" }) }),
          };
        },
      }),
    );
    seedSelectedBot();

    const unconfirmed = await useBotsStore.getState().restoreBackup("/tmp/backup", false);
    expect(unconfirmed.ok).toBe(false);
    expect(restoreInput).toBeUndefined();
    expect(useBotsStore.getState().controller.backupRestoreResult).toBeNull();

    const result = await useBotsStore.getState().restoreBackup("/tmp/backup", true);
    expect(result.ok).toBe(true);
    expect(restoreInput).toEqual({ backupDir: "/tmp/backup", confirmMaintenanceRestore: true });
    expect(useBotsStore.getState().controller.backupRestoreResult).toEqual(restored);
    expect(listCalls).toBeGreaterThan(0);
    expect(workspaceCalls).toBeGreaterThan(0);
    expect(useBotsStore.getState().controller.botRecords[0]?.name).toBe("Restored Bot");
  });

  it("loads real workers through bots.workers.list and merges thread control", async () => {
    let workersInput: unknown;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workersList: async (input) => {
          workersInput = input;
          return { ok: true, value: { workers: [workerViewFixture()] } };
        },
      }),
    );
    seedSelectedBot();
    setWorkerScanThreadsForTest([]);
    await useBotsStore.getState().scanWorkers("scan-1");
    expect(workersInput).toEqual({});
    const controller = useBotsStore.getState().controller;
    expect(controller.shell.workers).toHaveLength(1);
    expect(controller.shell.workers[0]?.botId).toBe(BOT_ID);
    expect(controller.shell.workers[0]?.threadId).toBe(THREAD_ID);
    expect(controller.threadControls[0]?.bindingId).toBe("binding-1");
  });

  it("wires the handoff dialog without a not-wired warning", () => {
    // Unit tests have no DOM; Base UI portals mount client-side, so assert the dialog source.
    const source = NodeFS.readFileSync(new URL("./HandToBotDialog.tsx", import.meta.url), "utf8");
    expect(source).toContain('data-testid="hand-to-bot-dialog"');
    expect(source).not.toContain('data-testid="handoff-rpc-warning"');
    expect(source).not.toContain("not connected yet");
    expect(HandToBotDialog).toBeTypeOf("function");
  });

  it("removes placeholder WS RPC copy from Bot UI sources", () => {
    const files = [
      "BotWorkspaceView.tsx",
      "HandToBotDialog.tsx",
      "BotWorkerList.tsx",
      "BotCreateDialog.tsx",
      "useBotsController.ts",
    ];
    const phrases = [
      "Not yet connected on WS RPC",
      "Thread control handoff is not connected",
      "not connected yet",
      "no list-workers RPC yet",
      "not connected on the current WS RPC surface",
      "Automation scheduling RPCs are not connected yet",
      "tracked for this browser session",
      "in this session",
      "not a full wait history read",
      "not a comment list read",
    ];
    for (const file of files) {
      const source = NodeFS.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      for (const phrase of phrases) {
        expect(source).not.toContain(phrase);
      }
    }
  });
});

describe("desktop Machine controls unified switch flow", () => {
  const readSource = (file: string): string =>
    NodeFS.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
  const controllerFixture = (
    overrides: Partial<BotsControllerState> = {},
  ): BotsControllerState => ({
    ...createInitialBotsControllerState(),
    environmentId: ENVIRONMENT_ID,
    selectedBotId: BOT_ID,
    selectedBot: botRecord(),
    ...overrides,
  });
  const machines = [
    {
      environmentId: TARGET_ENVIRONMENT_ID,
      label: "Target machine",
      connected: true,
      machine: "server" as const,
    },
  ];
  const renderMachine = (controller: BotsControllerState): string =>
    renderToStaticMarkup(createElement(MachinePanel, { controller, botId: BOT_ID, machines }));
  const buttonTag = (html: string, testId: string): string => {
    const match = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html);
    expect(match).not.toBeNull();
    return match?.[0] ?? "";
  };
  const buttonDisabled = (html: string, testId: string): boolean =>
    /\sdisabled(?:=""|="true"|(?=[\s>]))/.test(buttonTag(html, testId));

  it("uses move, cancel and reconfirm RPCs and never renders legacy initiate/commit bypasses", () => {
    const controllerSource = readSource("useBotsController.ts");
    expect(controllerSource).toContain("client[BOT_WS_METHODS.switchMove]");
    expect(controllerSource).toContain("client[BOT_WS_METHODS.switchCancel]");
    expect(controllerSource).toContain("client[BOT_WS_METHODS.switchReconfirm]");
    expect(controllerSource).toMatch(
      /idempotency\.clientRequestIdFor\(\s*BOT_WS_METHODS\.switchMove/,
    );
    expect(controllerSource).toMatch(/idempotency\.acknowledge\(BOT_WS_METHODS\.switchMove/);
    expect(controllerSource).not.toContain("switchInitiate");
    expect(controllerSource).not.toContain("switchCommit");

    const viewSource = readSource("BotWorkspaceView.tsx");
    expect(viewSource).toContain("useBotsStore.getState().moveBot(");
    expect(viewSource).toContain("useBotsStore.getState().cancelSwitch(");
    expect(viewSource).toContain("useBotsStore.getState().reconfirmCoordinator(");
    expect(viewSource).toContain("gt`Move Bot`");
    expect(viewSource).toContain("gt`Cancel switch`");
    expect(viewSource).toContain("gt`Reconfirm coordinator`");
    expect(viewSource).not.toContain("Initiate switch");
    expect(viewSource).not.toContain("Commit switch");
    expect(viewSource).not.toContain("initiateSwitch");
    expect(viewSource).not.toContain("commitSwitch");

    const preflight = preflightReportFixture();
    expect(switchPreflightSatisfied(preflight, String(TARGET_ENVIRONMENT_ID), BOT_ID)).toBe(true);
    expect(switchPreflightSatisfied(preflight, String(ENVIRONMENT_ID), BOT_ID)).toBe(false);
    expect(switchPreflightSatisfied(preflight, String(TARGET_ENVIRONMENT_ID), OTHER_BOT_ID)).toBe(
      false,
    );
    expect(
      switchPreflightSatisfied(
        preflightReportFixture({ ok: false }),
        String(TARGET_ENVIRONMENT_ID),
        BOT_ID,
      ),
    ).toBe(false);
    expect(switchPreflightSatisfied(null, String(TARGET_ENVIRONMENT_ID), BOT_ID)).toBe(false);

    const activeHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          activeMachineId: "machine-a",
          status: "active",
          activeEpoch: 1,
        }),
        switchPreflight: preflight,
      }),
    );
    expect(activeHtml).toContain('data-testid="bot-machine-panel"');
    expect(activeHtml).toContain("Move Bot");
    expect(buttonDisabled(activeHtml, "bot-switch-move")).toBe(false);
    expect(activeHtml).not.toContain("Cancel switch");
    expect(activeHtml).not.toContain("Reconfirm coordinator");
    expect(activeHtml).not.toContain("Initiate switch");
    expect(activeHtml).not.toContain("Commit switch");

    const sameTargetHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          activeMachineId: String(TARGET_ENVIRONMENT_ID),
          status: "active",
          activeEpoch: 1,
        }),
        switchPreflight: preflight,
      }),
    );
    expect(buttonDisabled(sameTargetHtml, "bot-switch-move")).toBe(true);

    const pausedWithPreflightHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "paused_switching",
          activeMachineId: "machine-a",
          pendingSwitchId: "switch-1",
        }),
        switchPreflight: preflight,
      }),
    );
    expect(buttonDisabled(pausedWithPreflightHtml, "bot-switch-move")).toBe(true);

    const restoringUnverifiedHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "recovering",
          activeMachineId: "restore-pending",
          pendingSwitchId: null,
        }),
      }),
    );
    expect(restoringUnverifiedHtml).toContain("Reconfirm coordinator");
    expect(buttonDisabled(restoringUnverifiedHtml, "bot-switch-reconfirm")).toBe(true);

    const restoringVerifiedHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "recovering",
          activeMachineId: "revoked-superseded",
          pendingSwitchId: null,
        }),
        switchPreflight: preflight,
      }),
    );
    expect(buttonDisabled(restoringVerifiedHtml, "bot-switch-reconfirm")).toBe(false);

    const waitingHtml = renderMachine(controllerFixture());
    expect(waitingHtml).toContain('data-testid="bot-switch-move"');
    expect(waitingHtml).toContain('data-testid="bot-switch-move-gate"');

    const pausedHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "paused_switching",
          pendingSwitchId: "switch-1",
        }),
      }),
    );
    expect(pausedHtml).toContain("Cancel switch");
    expect(pausedHtml).not.toContain("Reconfirm coordinator");

    const pausedWithoutPendingHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "paused_switching",
          pendingSwitchId: null,
        }),
      }),
    );
    expect(pausedWithoutPendingHtml).not.toContain("Cancel switch");

    const recoveringHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "recovering",
          activeMachineId: String(TARGET_ENVIRONMENT_ID),
          pendingSwitchId: "switch-1",
        }),
      }),
    );
    expect(recoveringHtml).toContain("Reconfirm coordinator");
    expect(recoveringHtml).not.toContain("Cancel switch");
  });

  it("surfaces revokedSource false as a non-blocking Machine panel notice", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        switchPreflight: async () => ({ ok: true, value: preflightReportFixture() }),
        switchMove: async () => ({
          ok: true,
          value: switchMoveResultFixture({ revokedSource: false }),
        }),
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().runSwitchPreflight({
      botId: BOT_ID,
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
    });
    const moved = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    expect(moved.ok).toBe(true);
    const controller = useBotsStore.getState().controller;
    expect(controller.notice).toContain("former host did not confirm local revocation");
    expect(controller.coordinatorState?.activeMachineId).toBe(String(TARGET_ENVIRONMENT_ID));
    const html = renderMachine(controller);
    expect(html).toContain('data-testid="bot-machine-notice"');
    expect(html).toContain("old writes are fenced by H");
  });

  it("resolves sentinel reconfirm targets to the selected real machine or local environment", () => {
    for (const activeMachineId of ["restore-pending", "revoked-superseded"]) {
      expect(
        resolveReconfirmTargetMachineId({
          activeMachineId,
          localEnvironmentId: ENVIRONMENT_ID,
          selectedTargetEnvironmentId: String(TARGET_ENVIRONMENT_ID),
        }),
      ).toBe(TARGET_ENVIRONMENT_ID);
      expect(
        resolveReconfirmTargetMachineId({
          activeMachineId,
          localEnvironmentId: ENVIRONMENT_ID,
          selectedTargetEnvironmentId: "",
        }),
      ).toBe(ENVIRONMENT_ID);
      expect(
        resolveReconfirmTargetMachineId({
          activeMachineId,
          localEnvironmentId: ENVIRONMENT_ID,
          selectedTargetEnvironmentId: "revoked-superseded",
        }),
      ).toBe(ENVIRONMENT_ID);
    }
    expect(
      resolveReconfirmTargetMachineId({
        activeMachineId: "revoked-superseded",
        localEnvironmentId: null,
        selectedTargetEnvironmentId: String(TARGET_ENVIRONMENT_ID),
      }),
    ).toBe(TARGET_ENVIRONMENT_ID);
    expect(
      resolveReconfirmTargetMachineId({
        activeMachineId: "machine-real",
        localEnvironmentId: ENVIRONMENT_ID,
        selectedTargetEnvironmentId: String(TARGET_ENVIRONMENT_ID),
      }),
    ).toBe("machine-real");
  });
});

describe("bots Stage 1 Wave 1-B shared client runtime", () => {
  const readBotSource = (file: string): string =>
    NodeFS.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

  it("never offers a send-as-Bot control in the Groups panel", () => {
    const view = readBotSource("BotWorkspaceView.tsx");
    expect(view).not.toContain('senderKind: "bot"');
    expect(view).not.toContain("As bot");
    expect(view).not.toContain("Group sender kind");
    expect(view).not.toContain('<SelectItem value="bot">');

    const controller = readBotSource("useBotsController.ts");
    expect(controller).not.toContain("senderKind: input.senderKind");
    // The owner author is pinned by the shared payload builder, so no surface can pick it.
    expect(controller).toContain("botGroupMessageSendPayload(input)");
    const payload = NodeFS.readFileSync(
      new URL("../../../../../packages/client-runtime/src/bots/botGroups.ts", import.meta.url),
      "utf8",
    );
    expect(payload).toContain('senderKind: "user"');
  });

  it("reads a selected Bot in exactly one bots.workspace.get, comments included", async () => {
    const calls: string[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => {
          calls.push("bots.workspace.get");
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              items: [itemFixture(), itemFixture({ itemId: "item-2", number: 2, title: "Second" })],
              itemCommentsByItemId: {
                "item-1": [commentFixture()],
                "item-2": [commentFixture({ commentId: "comment-2", itemId: "item-2" })],
              },
            }),
          };
        },
        itemCommentsList: async () => {
          calls.push("bots.items.comments.list");
          return { ok: true, value: { comments: [] } };
        },
        itemsList: async () => {
          calls.push("bots.items.list");
          return { ok: true, value: { items: [] } };
        },
      }),
    );
    seedBotsTestEnvironment();
    await useBotsStore.getState().selectBot(BOT_ID);

    expect(calls).toEqual(["bots.workspace.get"]);
    expect(useBotsStore.getState().controller.comments.map((row) => row.commentId)).toEqual([
      "comment-1",
      "comment-2",
    ]);
  });

  it("creates a Bot with the device zone and SOUL content in one request and reuses the key on retry", async () => {
    const createInputs: Array<Parameters<BotRpcInvoker["create"]>[0]> = [];
    const memoryCalls: string[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        create: async (input) => {
          createInputs.push(input);
          if (createInputs.length === 1) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return {
            ok: true,
            value: {
              bot: botRecord(),
              homeChat: chatFixture({
                environmentId: ENVIRONMENT_ID,
                threadId: THREAD_ID,
                generation: 1,
                locationState: "ready",
              }),
              skills: [],
            },
          };
        },
        homeFileRead: async () => {
          memoryCalls.push("bots.homeFile.read");
          return { ok: false, error: { kind: "unknown", message: "no SOUL.md" } };
        },
        homeFileWrite: async () => {
          memoryCalls.push("bots.homeFile.write");
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              path: "SOUL.md",
              revision: 1,
              content: "",
              createdAt: T0,
              replayed: false,
            },
          };
        },
      }),
    );
    seedBotsTestEnvironment();
    const form = {
      name: "Alpha",
      templateId: null,
      goal: "Watch releases",
      timeZone: "Asia/Shanghai",
      clientRequestId: "create-1",
    };

    expect((await useBotsStore.getState().createBot(form)).ok).toBe(false);
    expect((await useBotsStore.getState().createBot(form)).ok).toBe(true);

    // The goal and zone ride inside bots.create; no follow-up memory round trip.
    expect(memoryCalls).toEqual([]);
    expect(createInputs).toHaveLength(2);
    expect(createInputs[0]?.timeZone).toBe("Asia/Shanghai");
    expect(createInputs[0]?.goal).toBe("Watch releases");
    expect(createInputs[0]?.soulContent).toContain("## Goal\nWatch releases");
    expect(createInputs[1]?.soulContent).toContain("## Time zone\nAsia/Shanghai");
    expect(createInputs[1]?.clientRequestId).toBe(createInputs[0]?.clientRequestId);

    await useBotsStore.getState().createBot({ name: "Beta", clientRequestId: "create-2" });
    expect(createInputs[2]?.timeZone).toBe(defaultAutomationTimeZone());
  });

  it("ignores a delayed A -> B -> A answer and a stale failure", async () => {
    const otherEnvironmentId = EnvironmentId.make("environment:other");
    const listCalls: Array<{
      readonly environmentId: string;
      readonly resolve: (value: BotRpcResult<{ bots: ReadonlyArray<BotRecord> }>) => void;
    }> = [];
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        list: () =>
          new Promise((resolve) => {
            listCalls.push({ environmentId, resolve });
          }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        nowGet: async () => ({
          ok: true,
          value: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
        }),
      }),
    );
    resetBotsStoreForTest();
    const store = useBotsStore.getState();
    store.setEnvironment(ENVIRONMENT_ID);
    await drain();
    store.setEnvironment(otherEnvironmentId);
    await drain();
    store.setEnvironment(ENVIRONMENT_ID);
    await drain();
    expect(listCalls.map((call) => call.environmentId)).toEqual([
      ENVIRONMENT_ID,
      otherEnvironmentId,
      ENVIRONMENT_ID,
    ]);

    listCalls[2]!.resolve({ ok: true, value: { bots: [botRecord({ name: "Fresh A" })] } });
    await drain();
    expect(useBotsStore.getState().controller.botRecords.map((bot) => bot.name)).toEqual([
      "Fresh A",
    ]);

    // The first A answer and B's failure both arrive late; neither may touch the current A.
    listCalls[0]!.resolve({ ok: true, value: { bots: [botRecord({ name: "Stale A" })] } });
    await drain();
    expect(useBotsStore.getState().controller.botRecords.map((bot) => bot.name)).toEqual([
      "Fresh A",
    ]);

    listCalls[1]!.resolve({
      ok: false,
      error: { kind: "unavailable", message: "socket closed" },
    });
    await drain();
    const controller = useBotsStore.getState().controller;
    expect(controller.status).toBe("ready");
    expect(controller.error).toBeNull();
  });

  it("opens a chat's native thread only when the server bound one, and retries otherwise", async () => {
    const ready = chatFixture({
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      generation: 1,
      locationState: "ready",
    });
    expect(botChatThreadRef(ready)).toEqual({
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(botChatThreadRef(chatFixture({ locationState: "preparing" }))).toBeNull();
    expect(botChatThreadRef(chatFixture({ locationState: "failed" }))).toBeNull();
    // A thread id from a closed binding is history, not something to open.
    expect(
      botChatThreadRef(
        chatFixture({
          locationState: "closed",
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
        }),
      ),
    ).toBeNull();
    expect(botChatThreadRef(null)).toBeNull();

    const view = readBotSource("BotWorkspaceView.tsx");
    expect(view).toContain('data-testid="bot-chat-open-thread"');
    expect(view).toContain('data-testid="bot-chat-thread-retry"');
    expect(view).toContain('to: "/$environmentId/$threadId"');
    expect(view).toContain("openHomeChat");

    // Retrying goes through bots.homeChat.open and reports whatever binding it produced.
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeChatOpen: async () => ({
          ok: true,
          value: { chat: chatFixture({ locationState: "preparing" }) },
        }),
      }),
    );
    seedSelectedBot();
    const chat = await useBotsStore.getState().openHomeChat(BOT_ID);
    expect(chat?.locationState).toBe("preparing");
    expect(botChatThreadRef(chat)).toBeNull();
    expect(useBotsStore.getState().controller.selectedHomeChat?.chatId).toBe("chat-home");
  });
});

describe("desktop Bot UI Stage 2 Wave 2-C2 recovery actions", () => {
  const noop = () => {};

  it("rechecks a frozen action through bots.actions.recheck and refreshes the trace", async () => {
    const recheckInputs: unknown[] = [];
    let workspaceReads = 0;
    const frozen = actionTraceFixture();
    const settled = actionTraceFixture({
      status: "completed",
      lastError: null,
      attemptNumber: 2,
      updatedAt: T1,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        actionsRecheck: async (input) => {
          recheckInputs.push(input);
          return { ok: true, value: { action: settled, resolved: true } };
        },
        workspaceGet: async () => {
          workspaceReads += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({ actions: [settled] }),
          };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "workspace-loaded",
        snapshot: workspaceSnapshotFixture({ actions: [frozen] }),
      }),
    }));
    expect(useBotsStore.getState().controller.actions[0]?.status).toBe("frozen_unknown");

    const result = await useBotsStore.getState().recheckAction(BOT_ID, frozen.actionId);
    expect(result.ok).toBe(true);
    expect(recheckInputs).toEqual([{ botId: BOT_ID, actionId: frozen.actionId }]);
    expect(workspaceReads).toBe(1);
    const actions = useBotsStore.getState().controller.actions;
    expect(actions).toHaveLength(1);
    expect(actions[0]?.actionId).toBe(frozen.actionId);
    expect(actions[0]?.status).toBe("completed");
    expect(actions[0]?.lastError).toBeNull();
  });

  it("answers a wait once with a stable clientRequestId and surfaces already answered", async () => {
    const answerInputs: Array<Parameters<BotRpcInvoker["waitsAnswer"]>[0]> = [];
    let workspaceReads = 0;
    const answeredWait = {
      waitId: "wait-1",
      botId: BOT_ID,
      kind: "approval",
      status: "resolved" as const,
      version: 4,
      resolution: "approve",
      resolvedAt: T1,
      decision: { kind: "approve" as const },
    };
    const alreadyWait = { ...answeredWait, version: 5 };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        waitsAnswer: async (input) => {
          answerInputs.push(input);
          if (answerInputs.length === 1) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          if (answerInputs.length === 2) {
            return {
              ok: true,
              value: {
                outcome: "applied" as const,
                wait: answeredWait,
                deliveryActionId: null,
                deliveryDeferredReason: null,
              },
            };
          }
          return {
            ok: true,
            value: {
              outcome: "already_resolved" as const,
              wait: alreadyWait,
              deliveryActionId: null,
              deliveryDeferredReason: null,
            },
          };
        },
        workspaceGet: async () => {
          workspaceReads += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              waits: [
                waitFixture({
                  waitId: "wait-1",
                  status: "resolved",
                  resolution: "approve",
                  resolvedAt: T1,
                }),
              ],
            }),
          };
        },
      }),
    );
    seedSelectedBot();
    const decision = { kind: "approve" as const };
    const failed = await useBotsStore.getState().answerWait(BOT_ID, "wait-1", decision, 3);
    expect(failed.ok).toBe(false);
    expect(workspaceReads).toBe(0);

    const applied = await useBotsStore.getState().answerWait(BOT_ID, "wait-1", decision, 3);
    expect(applied.ok).toBe(true);
    expect(answerInputs).toHaveLength(2);
    expect(answerInputs[0]?.clientRequestId).toBeTruthy();
    expect(answerInputs[1]?.clientRequestId).toBe(answerInputs[0]?.clientRequestId);
    expect(answerInputs[0]?.expectedVersion).toBe(3);
    expect(answerInputs[1]?.expectedVersion).toBe(3);
    expect(answerInputs[0]?.decision).toEqual({ kind: "approve" });
    expect(workspaceReads).toBe(1);
    const afterApplied = useBotsStore.getState().controller;
    expect(afterApplied.waits[0]?.status).toBe("resolved");
    expect(afterApplied.waitVersions["wait-1"]).toBe(4);

    const already = await useBotsStore.getState().answerWait(BOT_ID, "wait-1", decision, 5);
    expect(already.ok).toBe(true);
    if (already.ok) expect(already.value.outcome).toBe("already_resolved");
    expect(answerInputs[2]?.expectedVersion).toBe(5);
    expect(workspaceReads).toBe(2);
    expect(useBotsStore.getState().controller.notice).toContain("Already answered");
  });

  it("ensures a failed side chat ready through bots.chats.ensureReady", async () => {
    const ensureInputs: unknown[] = [];
    const failedChat = chatFixture({
      chatId: "chat-side",
      kind: "side",
      title: "Side chat",
      locationState: "failed",
    });
    const readyChat = chatFixture({
      chatId: "chat-side",
      kind: "side",
      title: "Side chat",
      locationState: "ready",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      generation: 2,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        chatsEnsureReady: async (input) => {
          ensureInputs.push(input);
          return { ok: true, value: { chat: readyChat } };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "workspace-loaded",
        snapshot: workspaceSnapshotFixture({ chats: [failedChat] }),
      }),
    }));
    const sideChat = useBotsStore
      .getState()
      .controller.sideChats.find((chat) => chat.chatId === "chat-side");
    expect(sideChat?.locationState).toBe("failed");
    expect(botChatThreadRef(sideChat ?? null)).toBeNull();

    const ready = await useBotsStore.getState().ensureChatReady(BOT_ID, "chat-side");
    expect(ensureInputs).toEqual([{ botId: BOT_ID, chatId: "chat-side" }]);
    expect(ready?.threadId).toBe(THREAD_ID);
    expect(botChatThreadRef(ready)).toEqual({
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    const updated = useBotsStore
      .getState()
      .controller.sideChats.find((chat) => chat.chatId === "chat-side");
    expect(updated?.locationState).toBe("ready");
    expect(updated?.threadId).toBe(THREAD_ID);
  });

  it("keeps native worker runStatus separate from thread controlState", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workersList: async () => ({
          ok: true,
          value: {
            workers: [
              workerViewFixture({
                runStatus: "idle",
                latestRunId: "run-latest-1",
                control: threadControl({ state: "user_taken_over" }),
              }),
            ],
          },
        }),
      }),
    );
    seedSelectedBot();
    setWorkerScanThreadsForTest([]);
    await useBotsStore.getState().scanWorkers("scan-run-status");

    const controller = useBotsStore.getState().controller;
    expect(controller.shell.workers[0]?.controlState).toBe("user_taken_over");
    expect(controller.workerRuns[`${ENVIRONMENT_ID}:${THREAD_ID}`]).toEqual({
      runStatus: "idle",
      latestRunId: "run-latest-1",
    });
    const html = renderToStaticMarkup(
      createElement(BotWorkerList, {
        workers: controller.shell.workers,
        controls: controller.threadControls,
        runs: controller.workerRuns,
        bots: [botSummary()],
        query: "",
        status: "ready",
        disabled: false,
        error: null,
        scanning: false,
        workerError: null,
        busy: false,
        onQueryChange: noop,
        onRetry: noop,
        onScan: noop,
        onTakeOver: noop,
        onHandBack: noop,
      }),
    );
    expect(html).toContain('data-testid="worker-run-status-thread-1"');
    expect(html).toContain("Run: Idle");
    expect(html).toContain('data-testid="worker-control-state-thread-1"');
    expect(html).toContain("Control: Taken over");
    expect(html).toContain('data-testid="worker-latest-run-thread-1"');
    expect(html).toContain("Latest run: run-latest-1");
  });
});

describe("pooled bot RPC client transport", () => {
  it("shares one connection across concurrent and sequential calls for the same environment and URL", async () => {
    let opened = 0;
    const closed: Array<number> = [];
    const pool = createBotRpcClientPool<
      { readonly url: string },
      { readonly connection: number },
      string,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { url: "wss://environment.test/ws" },
        wsUrl: "wss://environment.test/ws",
        authKey: "bearer-a",
      }),
      openClient: async () => {
        opened += 1;
        const connection = opened;
        return {
          rpcClient: { connection },
          scope: `scope-${connection}`,
          close: async () => {
            closed.push(connection);
          },
        };
      },
      classifyFailure: (error) => (error instanceof Error ? error.message : String(error)),
      isTransportFailure: (error) => error instanceof Error && error.message === "socket closed",
    });

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        pool.run(ENVIRONMENT_ID, async (client) => client.connection),
      ),
    );
    const sequential = await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    expect(concurrent).toEqual([
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
    ]);
    expect(sequential).toEqual({ ok: true, value: 1 });
    expect(opened).toBe(1);
    expect(closed).toEqual([]);
    await pool.dispose();
    expect(closed).toEqual([1]);
  });

  it("evicts a broken client after a transport failure and keeps application failures pooled", async () => {
    let opened = 0;
    const closed: Array<number> = [];
    const pool = createBotRpcClientPool<
      { readonly url: string },
      { readonly connection: number },
      string,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { url: "wss://environment.test/ws" },
        wsUrl: "wss://environment.test/ws",
        authKey: "bearer-a",
      }),
      openClient: async () => {
        opened += 1;
        const connection = opened;
        return {
          rpcClient: { connection },
          scope: `scope-${connection}`,
          close: async () => {
            closed.push(connection);
          },
        };
      },
      classifyFailure: (error) => (error instanceof Error ? error.message : String(error)),
      isTransportFailure: (error) => error instanceof Error && error.message === "socket closed",
    });

    const failed = await pool.run(ENVIRONMENT_ID, async () => {
      throw new Error("socket closed");
    });
    expect(failed).toEqual({ ok: false, error: "socket closed" });
    expect(closed).toEqual([1]);

    const recovered = await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    expect(recovered).toEqual({ ok: true, value: 2 });
    expect(opened).toBe(2);

    const applicationFailure = await pool.run(ENVIRONMENT_ID, async () => {
      throw new Error("bot disabled");
    });
    expect(applicationFailure).toEqual({ ok: false, error: "bot disabled" });
    expect(closed).toEqual([1]);

    const reused = await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    expect(reused).toEqual({ ok: true, value: 2 });
    expect(opened).toBe(2);
    await pool.dispose();
    expect(closed).toEqual([1, 2]);
  });

  it("drains in-flight callers before closing an evicted client", async () => {
    let opened = 0;
    const closed: Array<number> = [];
    let releaseB!: () => void;
    const bGate = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let startedB!: () => void;
    const bStarted = new Promise<void>((resolve) => {
      startedB = resolve;
    });
    const pool = createBotRpcClientPool<
      { readonly url: string },
      { readonly connection: number },
      string,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { url: "wss://environment.test/ws" },
        wsUrl: "wss://environment.test/ws",
        authKey: "bearer-a",
      }),
      openClient: async () => {
        opened += 1;
        const connection = opened;
        return {
          rpcClient: { connection },
          scope: `scope-${connection}`,
          close: async () => {
            closed.push(connection);
          },
        };
      },
      classifyFailure: (error) => (error instanceof Error ? error.message : String(error)),
      isTransportFailure: (error) => error instanceof Error && error.message === "socket closed",
    });

    const callerA = pool.run(ENVIRONMENT_ID, async () => {
      await bStarted;
      throw new Error("socket closed");
    });
    const callerB = pool.run(ENVIRONMENT_ID, async (client) => {
      startedB();
      await bGate;
      return client.connection;
    });
    await bStarted;

    expect(await callerA).toEqual({ ok: false, error: "socket closed" });
    expect(opened).toBe(1);
    expect(closed).toEqual([]);

    const callerC = await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    expect(callerC).toEqual({ ok: true, value: 2 });
    expect(opened).toBe(2);
    expect(closed).toEqual([]);

    releaseB();
    expect(await callerB).toEqual({ ok: true, value: 1 });
    expect(closed).toEqual([1]);

    await pool.dispose();
    expect(closed).toEqual([1, 2]);
  });

  it("closes all pooled scopes on disposal and evicts replaced URLs and credentials", async () => {
    let opened = 0;
    let current = { url: "wss://environment.test/ws", authKey: "bearer-a" };
    const closed: Array<number> = [];
    const pool = createBotRpcClientPool<
      { readonly url: string },
      { readonly connection: number },
      string,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { url: current.url },
        wsUrl: current.url,
        authKey: current.authKey,
      }),
      openClient: async (_environmentId, connection) => {
        opened += 1;
        const id = opened;
        expect(connection.url).toBe(current.url);
        return {
          rpcClient: { connection: id },
          scope: `scope-${id}`,
          close: async () => {
            closed.push(id);
          },
        };
      },
      classifyFailure: (error) => (error instanceof Error ? error.message : String(error)),
      isTransportFailure: (error) => error instanceof Error && error.message === "socket closed",
    });

    await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    current = { url: "wss://environment.test/ws-v2", authKey: "bearer-a" };
    await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    current = { url: "wss://environment.test/ws-v2", authKey: "bearer-b" };
    await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    await pool.run(EnvironmentId.make("environment:other"), async (client) => client.connection);
    expect(closed).toEqual([1, 2]);
    expect(opened).toBe(4);

    await pool.dispose();
    expect(closed.sort()).toEqual([1, 2, 3, 4]);
  });
});
