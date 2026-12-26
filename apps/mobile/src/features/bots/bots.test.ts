import {
  BotConflictError,
  BotFolderId,
  BotId,
  BotRuntimeError,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WS_METHODS,
  type BotActionTraceView,
  type BotItemSummary,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateSummary,
  type BotWorkerSummary,
  type BotWorkspaceSnapshotView,
} from "@t3tools/contracts";
// Reads the hook source to assert loading is only cleared for a current answer.
import * as NodeFS from "node:fs";
import {
  applyBotSnapshotUpdate,
  botGroupMessageIntentKey,
  botGroupMessageSendPayload,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentConflictReasonBody,
  botIsApprovalWaitKind,
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  createBotChangesSync,
  createBotEnvironmentController,
  filterTemplatesByCategoryAndQuery,
  friendlyTimeZoneLabel,
  humanizeBotSchedule,
  partitionWorkersByState,
  safeSuggestionLink,
  sortBotsForHeader,
  suggestionLinkLabel,
  type BotShellState,
} from "@t3tools/client-runtime/bots";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_PROACTIVE_TIME_ZONE,
  BOT_RECURRING_SCHEDULE_PRESET_KINDS,
  activeBotWorkers,
  botActionTraceChain,
  botAutomationPromptFromView,
  botAutomationSummaryFromView,
  botBackupSummary,
  botBackupVerificationSummary,
  botChangeTouchesBot,
  botChatThreadState,
  botConnectorAccountCanDisconnect,
  botConnectorAccountSummaryFromView,
  botConnectorCredentialsForPlatform,
  botLarkWebhookPath,
  botLarkWebhookUrl,
  botCoordinatorStateFromSwitch,
  botCreateDisabled,
  botCreateInputFromDraft,
  botErrorMessage,
  botGroupEarliestSequence,
  botGroupLatestSequence,
  botGroupScopeMatches,
  botGroupThreadsForGroup,
  botHomeChatFromViews,
  botHomeRouteTarget,
  botImportApplyReady,
  botImportApplySummary,
  botItemSummaryFromView,
  botImportPlanSummary,
  botMachineLabel,
  botNeedFallbackTitle,
  botNeedWaitId,
  botPreflightFailureReasons,
  botRecurringScheduleDraftFromSchedule,
  botScheduleDraftDirty,
  botScheduleDraftFromAutomation,
  botScheduleDraftFromSchedule,
  botScheduleDraftPreview,
  botScheduleDraftToExpression,
  botSideChatsFromViews,
  botSoulSeed,
  botSuggestionAcceptOutcome,
  botSummaryFromRecord,
  botThreadHomeRouteTarget,
  botSwitchCommitReady,
  botSwitchGateAfterPreflight,
  botSwitchGateAfterSwitch,
  botSwitchInitiateBlockedReason,
  botSwitchMovesAllowed,
  botSwitchPreflightSatisfied,
  botTemplatePrefill,
  botTimeZoneOptions,
  botVersionConflict,
  botWaitAnswerIntentKey,
  botWaitAnswerNotice,
  botWaitVersion,
  botWorkerBindingId,
  botWorkerBindingsFromViews,
  botWorkerLatestRunId,
  botWorkerRunStatusFromView,
  botWorkerStage,
  botWorkerSummariesFromViews,
  botWorkerSummaryFromView,
  defaultBotScheduleDraft,
  defaultAutomationTimeZone,
  filterMobileBotsByFolder,
  formatBotScheduleTimeField,
  isBotSentinelMachineId,
  mergeBotGroupMessages,
  mobileBotsForFolderView,
  nextBotGroupAfterSequence,
  openBotSuggestions,
  removeBotSuggestion,
  resolveBotReconfirmTargetEnvironmentId,
  sortBotFolders,
  sortBotNeedsApprovalFirst,
  sortBotWorkersForProgress,
  sortMobileBots,
  tidyRevisionIdFromRun,
  upsertBotFolder,
  BOT_WAIT_ANSWER_OPERATION,
  buildBotActionRecheckRequest,
  buildBotAutomationUpsertPayload,
  buildBotBackupCreatePayload,
  buildBotBackupVerifyPayload,
  buildBotChatEnsureReadyRequest,
  buildBotConnectorConnectPayload,
  buildBotConnectorCredentials,
  buildBotConnectorDisconnectPayload,
  buildBotCreateRequest,
  buildBotFolderDeletePayload,
  buildBotFolderUpsertPayload,
  buildBotGroupCreatePayload,
  buildBotGroupMessagePayload,
  buildBotGroupRunStopPayload,
  buildBotGroupThreadPayload,
  buildBotHandoffThreadPayload,
  buildBotImportApplyPayload,
  buildBotImportPlanPayload,
  buildBotProfileUpdatePayload,
  buildBotProactiveSavePayload,
  buildBotSwitchCancelPayload,
  buildBotSwitchCommitPayload,
  buildBotSwitchInitiatePayload,
  buildBotSwitchMovePayload,
  buildBotSwitchPreflightPayload,
  buildBotSwitchReconfirmPayload,
  buildBotTidyUpUndoPayload,
  buildBotWaitAnswerPayload,
  deviceTimeZone,
  frozenBotActions,
  isBotsDisabledError,
  isBotVersionConflict,
  isValidIanaTimeZone,
  mobileBotQueryKeys,
  normalizeBotCreateRouteParams,
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  toBotRpcFailure,
  upsertBotActionTrace,
  upsertBotAutomationSummary,
  upsertBotAutomationView,
  upsertBotConnectorAccount,
  upsertBotGroupThreadView,
  upsertBotGroupView,
  type BotConnectorAccountViewLike,
  type BotWorkerViewLike,
} from "./botLogic";
import {
  acceptBotHomeResult,
  acceptBotListResult,
  beginBotHomeRequest,
  beginBotListRequest,
  beginBotMoveRequest,
  botCreateWireInput,
  botHomeSnapshotFromView,
  completeBotMoveIfCurrent,
  createBotRpcClientPool,
  createThreadBotProbeCache,
  loadBotHomeSnapshot,
  normalizeBotRpcSocketUrl,
  preferredRecordedHomeMachineId,
  resolveBotHomeThreadTarget,
  resolveBotThreadHomeTarget,
} from "./useMobileBots";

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

describe("bot live list helpers", () => {
  const chat = (overrides: Record<string, unknown> = {}) => ({
    chatId: "chat-1",
    botId: String(BOT_ID),
    kind: "side",
    title: "Side",
    status: "open",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  });

  it("keeps only side chats, newest first, and picks the open home chat", () => {
    const chats = [
      chat({ chatId: "side-old", updatedAt: "2026-12-20T00:00:00.000Z" }),
      chat({ chatId: "home-archived", kind: "home", status: "archived" }),
      chat({ chatId: "side-new", updatedAt: "2026-12-21T00:00:00.000Z" }),
      chat({ chatId: "automation", kind: "automation" }),
      chat({ chatId: "home-open", kind: "home", updatedAt: "2026-12-19T00:00:00.000Z" }),
    ];
    expect(botSideChatsFromViews(chats).map((row) => row.chatId)).toEqual(["side-new", "side-old"]);
    expect(botHomeChatFromViews(chats)?.chatId).toBe("home-open");
    expect(botHomeChatFromViews([chat()])).toBeNull();
  });

  it("maps worker views onto shell summaries and keeps binding ids", () => {
    const view: BotWorkerViewLike = {
      botId: String(BOT_ID),
      workerEnvironmentId: String(ENVIRONMENT_ID),
      workerThreadId: String(THREAD_ID),
      bindingId: "binding-1",
      updatedAt: "2026-12-22T00:00:00.000Z",
      control: { state: "user_taken_over" as const, controlVersion: 4 },
    };
    expect(botWorkerSummaryFromView(view)).toEqual({
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      controlState: "user_taken_over",
      controlVersion: 4,
      status: "unknown",
      latestRunId: null,
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    // A worker whose server-created thread id has not landed yet is not openable.
    const unbound: BotWorkerViewLike = {
      ...view,
      workerThreadId: null,
      outboxActionId: null,
      control: { state: "bot_managed", controlVersion: 1, threadId: null },
    };
    expect(botWorkerSummaryFromView(unbound)).toBeNull();
    expect(botWorkerSummariesFromViews([view, unbound])).toHaveLength(1);
    expect(botWorkerBindingsFromViews([view, unbound])).toEqual({
      [`${ENVIRONMENT_ID}:${THREAD_ID}`]: "binding-1",
    });
    expect(botWorkerRunStatusFromView(view)).toBe("unknown");
    expect(botWorkerRunStatusFromView({ ...view, runStatus: "idle" })).toBe("idle");
    expect(botWorkerRunStatusFromView({ ...view, runStatus: "waiting" })).toBe("waiting");
    expect(botWorkerRunStatusFromView({ ...view, runStatus: "needs_you" })).toBe("unknown");
    expect(botWorkerRunStatusFromView({ ...view, runStatus: "not_a_status" })).toBe("unknown");

    const bindings = botWorkerBindingsFromViews([view]);
    expect(botWorkerBindingId(bindings, String(ENVIRONMENT_ID), String(THREAD_ID))).toBe(
      "binding-1",
    );
    expect(botWorkerBindingId(bindings, String(ENVIRONMENT_ID), "missing")).toBeNull();
  });

  it("reads the native runStatus and latestRunId from the wire without touching control state", () => {
    const base: BotWorkerViewLike = {
      botId: String(BOT_ID),
      workerEnvironmentId: String(ENVIRONMENT_ID),
      workerThreadId: String(THREAD_ID),
      bindingId: "binding-1",
      updatedAt: "2026-12-22T00:00:00.000Z",
      control: { state: "bot_managed", controlVersion: 3 },
      runStatus: "running",
      latestRunId: " run-42 ",
    };
    expect(botWorkerLatestRunId(base)).toBe("run-42");
    expect(botWorkerSummaryFromView(base)).toMatchObject({
      controlState: "bot_managed",
      controlVersion: 3,
      status: "running",
      latestRunId: "run-42",
    });

    // The same control state can carry any execution state: a takeover never implies a run.
    for (const state of ["bot_managed", "user_taken_over", "user_owned"] as const) {
      for (const runStatus of ["running", "waiting", "idle", "completed", "failed"] as const) {
        const summary = botWorkerSummaryFromView({
          ...base,
          control: { state, controlVersion: 9 },
          runStatus,
        });
        expect(summary?.controlState).toBe(state);
        expect(summary?.status).toBe(runStatus);
      }
    }
    expect(
      botWorkerSummaryFromView({ ...base, runStatus: "failed", latestRunId: "" })?.latestRunId,
    ).toBeNull();
    expect(
      botWorkerSummaryFromView({ ...base, runStatus: "failed", latestRunId: null }),
    ).toMatchObject({
      status: "failed",
      latestRunId: null,
    });
  });

  it("never derives a run status from control state", async () => {
    const botLogic: Record<string, unknown> = await import("./botLogic");
    expect("botWorkerStatusFromControlState" in botLogic).toBe(false);

    const controlStates = ["user_taken_over", "bot_managed", "user_owned"] as const;
    for (const state of controlStates) {
      const summary = botWorkerSummaryFromView({
        botId: String(BOT_ID),
        workerEnvironmentId: String(ENVIRONMENT_ID),
        workerThreadId: String(THREAD_ID),
        bindingId: "binding-1",
        updatedAt: "2026-12-22T00:00:00.000Z",
        control: { state, controlVersion: 2 },
      });
      expect(summary?.controlState).toBe(state);
      expect(summary?.status).toBe("unknown");
      expect(summary?.status).not.toBe("running");
      expect(summary?.status).not.toBe("completed");
    }
  });

  it("builds a deterministic handoff payload with trimmed optional fields", () => {
    const payload = buildBotHandoffThreadPayload({
      botId: String(BOT_ID),
      environmentId: ` ${ENVIRONMENT_ID} `,
      threadId: ` ${THREAD_ID} `,
      goal: "  Watch releases ",
      targetChatId: "  ",
    });
    expect(payload).toMatchObject({
      botId: BOT_ID,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      goal: "Watch releases",
    });
    expect("targetChatId" in payload).toBe(false);
    expect(payload.clientRequestId).toMatch(/^bot-handoff-/);
    expect(
      buildBotHandoffThreadPayload({
        botId: String(BOT_ID),
        environmentId: String(ENVIRONMENT_ID),
        threadId: String(THREAD_ID),
        goal: "Watch releases",
      }).clientRequestId,
    ).toBe(payload.clientRequestId);
    expect(
      buildBotHandoffThreadPayload({
        botId: String(BOT_ID),
        environmentId: String(ENVIRONMENT_ID),
        threadId: String(THREAD_ID),
        clientRequestId: "  explicit-id ",
      }).clientRequestId,
    ).toBe("explicit-id");
  });
});

describe("bot automation helpers", () => {
  const automation = {
    automationId: "automation-1",
    botId: String(BOT_ID),
    chatId: null,
    kind: "schedule",
    name: "Morning digest",
    description: null,
    schedule: "0 9 * * *",
    timeZone: "Asia/Shanghai",
    enabled: true,
    status: "active" as const,
    eventSource: null,
    eventName: null,
    config: { prompt: "Summarize yesterday" },
    nextRunAt: "2026-12-23T01:00:00.000Z",
    lastRunAt: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
  };

  it("validates IANA time zones and requires a title, prompt, and schedule", () => {
    expect(isValidIanaTimeZone("Asia/Shanghai")).toBe(true);
    expect(isValidIanaTimeZone("UTC")).toBe(true);
    expect(isValidIanaTimeZone("Not/AZone")).toBe(false);
    expect(isValidIanaTimeZone("  ")).toBe(false);
    expect(deviceTimeZone().length).toBeGreaterThan(0);

    const valid = {
      botId: String(BOT_ID),
      title: "Digest",
      prompt: "Summarize",
      schedule: "0 9 * * *",
      timeZone: "Asia/Shanghai",
    };
    expect(buildBotAutomationUpsertPayload(valid)).toMatchObject({
      ok: true,
      value: { botId: BOT_ID, title: "Digest", timeZone: "Asia/Shanghai" },
    });
    expect(buildBotAutomationUpsertPayload({ ...valid, botId: " " })).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
    expect(buildBotAutomationUpsertPayload({ ...valid, title: "  " })).toMatchObject({ ok: false });
    expect(buildBotAutomationUpsertPayload({ ...valid, prompt: "  " })).toMatchObject({
      ok: false,
    });
    expect(buildBotAutomationUpsertPayload({ ...valid, schedule: " " })).toMatchObject({
      ok: false,
    });
    expect(buildBotAutomationUpsertPayload({ ...valid, timeZone: "Mars/Base" })).toMatchObject({
      ok: false,
    });
  });

  it("maps automation views to shell summaries and upserts by id", () => {
    const summary = botAutomationSummaryFromView(automation);
    expect(summary).toMatchObject({
      id: "automation-1",
      botId: BOT_ID,
      name: "Morning digest",
      schedule: "0 9 * * *",
      enabled: true,
      lastStatus: "scheduled",
      nextRunAt: "2026-12-23T01:00:00.000Z",
    });
    expect(botAutomationSummaryFromView({ ...automation, enabled: false }).lastStatus).toBe(
      "never",
    );
    expect(botAutomationSummaryFromView({ ...automation, nextRunAt: null }).lastStatus).toBe(
      "never",
    );
    expect(botAutomationPromptFromView(automation)).toBe("Summarize yesterday");
    expect(botAutomationPromptFromView({ ...automation, config: {} })).toBe("");

    const rows = [automation];
    expect(upsertBotAutomationView(rows, automation)).toHaveLength(1);
    const renamed = { ...automation, name: "Evening digest" };
    expect(upsertBotAutomationView(rows, renamed)[0]?.name).toBe("Evening digest");
    expect(
      upsertBotAutomationView(rows, { ...automation, automationId: "automation-2" }),
    ).toHaveLength(2);

    const summaries = [summary];
    expect(upsertBotAutomationSummary(summaries, { ...summary, name: "Next" })[0]?.name).toBe(
      "Next",
    );
    expect(upsertBotAutomationSummary(summaries, { ...summary, id: "automation-2" })).toHaveLength(
      2,
    );
  });
});

describe("bot connector helpers", () => {
  const account: BotConnectorAccountViewLike = {
    accountId: "telegram-1",
    botId: String(BOT_ID),
    platform: "telegram",
    externalAccountId: "tg-42",
    displayName: null,
    status: "paired",
    updatedAt: "2026-12-22T00:00:00.000Z",
  };

  it("validates platform and account id, and normalizes optional fields", () => {
    expect(
      buildBotConnectorConnectPayload({
        botId: String(BOT_ID),
        platform: " Telegram ",
        accountId: " tg-42 ",
        displayName: "  ",
        allowedSenderIds: [" 42 ", "42", ""],
      }),
    ).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        platform: "telegram",
        accountId: "tg-42",
        allowedSenderIds: ["42"],
      },
    });
    expect(
      buildBotConnectorConnectPayload({
        botId: String(BOT_ID),
        platform: "discord",
        accountId: "x",
      }),
    ).toEqual({ ok: false, message: "Choose Telegram or Lark." });
    expect(
      buildBotConnectorConnectPayload({
        botId: String(BOT_ID),
        platform: "lark",
        accountId: "  ",
      }),
    ).toEqual({ ok: false, message: "Enter a connector account ID." });
    expect(buildBotConnectorDisconnectPayload({ platform: "lark", accountId: " lark-1 " })).toEqual(
      { ok: true, value: { platform: "lark", accountId: "lark-1" } },
    );
    expect(buildBotConnectorDisconnectPayload({ platform: "x", accountId: "y" })).toMatchObject({
      ok: false,
    });
  });

  it("maps connector views and upserts by platform and account", () => {
    expect(botConnectorAccountSummaryFromView(account)).toMatchObject({
      accountId: "telegram-1",
      botId: BOT_ID,
      platform: "telegram",
      displayName: "tg-42",
      status: "paired",
    });
    expect(
      botConnectorAccountSummaryFromView({ ...account, displayName: " Release bot " }).displayName,
    ).toBe("Release bot");

    const rows = [account];
    expect(
      upsertBotConnectorAccount(rows, { ...account, status: "revoked" as const }),
    ).toHaveLength(1);
    expect(
      upsertBotConnectorAccount(rows, { ...account, status: "revoked" as const })[0]?.status,
    ).toBe("revoked");
    expect(upsertBotConnectorAccount(rows, { ...account, platform: "lark" as const })).toHaveLength(
      2,
    );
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

describe("bot native chat thread binding", () => {
  it("reads the real thread binding, or the state it is stuck in", () => {
    expect(
      botChatThreadState({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        locationState: "ready",
      }),
    ).toEqual({
      target: { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID },
      locationState: "ready",
    });
    expect(botChatThreadState({ locationState: "preparing" })).toEqual({
      target: null,
      locationState: "preparing",
    });
    expect(botChatThreadState({ locationState: "failed" })).toEqual({
      target: null,
      locationState: "failed",
    });
    expect(botChatThreadState(null)).toEqual({ target: null, locationState: "unbound" });
    expect(
      botChatThreadState({ environmentId: ENVIRONMENT_ID, threadId: THREAD_ID }).locationState,
    ).toBe("ready");
  });
});

describe("cross-machine mobile bot chat bindings", () => {
  const PEER_ENV = EnvironmentId.make("environment:peer-b");
  const PEER_HOME_THREAD = ThreadId.make("thread-b-home");
  const PEER_SIDE_THREAD = ThreadId.make("thread-b-side");

  it("resolves a moved Bot's Home and side chats to the coordinator environment, not the Home server", async () => {
    const resolved = await resolveBotHomeThreadTarget(ENVIRONMENT_ID, BOT_ID, {
      invoke: async () => ({
        ok: true,
        value: {
          homeChat: snapshotChat({
            environmentId: PEER_ENV,
            threadId: PEER_HOME_THREAD,
            locationState: "ready",
          }),
        },
      }),
    });
    expect(resolved).toEqual({
      ok: true,
      value: { environmentId: PEER_ENV, threadId: PEER_HOME_THREAD },
    });

    const snapshot = botHomeSnapshotFromView(
      workspaceSnapshot({
        homeChat: snapshotChat({ environmentId: PEER_ENV, threadId: PEER_HOME_THREAD }),
        chats: [
          snapshotChat({ environmentId: PEER_ENV, threadId: PEER_HOME_THREAD }),
          snapshotChat({
            chatId: "chat-side",
            kind: "side",
            title: "Side",
            environmentId: PEER_ENV,
            threadId: PEER_SIDE_THREAD,
          }),
        ],
      }),
    );
    expect(snapshot.homeChat.environmentId).toBe(PEER_ENV);
    expect(botChatThreadState(snapshot.homeChat)).toEqual({
      target: { environmentId: PEER_ENV, threadId: PEER_HOME_THREAD },
      locationState: "ready",
    });
    expect(botChatThreadState(snapshot.sideChats[0]!)).toEqual({
      target: { environmentId: PEER_ENV, threadId: PEER_SIDE_THREAD },
      locationState: "ready",
    });

    const threadTarget = await resolveBotThreadHomeTarget(PEER_ENV, PEER_HOME_THREAD, {
      invoke: async () => ({
        ok: true,
        value: { match: { botId: String(BOT_ID), chatId: "chat-home", kind: "home" } },
      }),
    });
    expect(threadTarget).toEqual({ botId: String(BOT_ID), environmentId: String(PEER_ENV) });
  });

  it("does not clear a newly selected Bot's chats when moveBot settles after a switch", () => {
    const otherBotId = BotId.make("bot-2");
    const otherHome = snapshotChat({
      chatId: "chat-other-home",
      botId: otherBotId,
      environmentId: OTHER_ENVIRONMENT_ID,
      threadId: ThreadId.make("thread-other-home"),
    });
    const otherSide = snapshotChat({
      chatId: "chat-other-side",
      botId: otherBotId,
      kind: "side",
      title: "Other side",
      environmentId: OTHER_ENVIRONMENT_ID,
      threadId: ThreadId.make("thread-other-side"),
    });
    let homeChat: SnapshotChat | null = snapshotChat();
    let sideChats: ReadonlyArray<SnapshotChat> = [
      snapshotChat({ chatId: "chat-side", kind: "side", title: "Side" }),
    ];
    let refreshes = 0;

    beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    const moveToken = beginBotMoveRequest(ENVIRONMENT_ID, BOT_ID);
    // The user selects another Bot before the slow move settles.
    beginBotHomeRequest(ENVIRONMENT_ID, otherBotId);
    homeChat = otherHome;
    sideChats = [otherSide];

    const applied = completeBotMoveIfCurrent(moveToken, () => {
      homeChat = null;
      sideChats = [];
      refreshes += 1;
    });
    expect(applied).toBe(false);
    expect(homeChat).toBe(otherHome);
    expect(sideChats).toEqual([otherSide]);
    expect(refreshes).toBe(0);

    // Switching environments also supersedes the originating move.
    beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    const envMoveToken = beginBotMoveRequest(ENVIRONMENT_ID, BOT_ID);
    beginBotHomeRequest(OTHER_ENVIRONMENT_ID, BOT_ID);
    homeChat = otherHome;
    sideChats = [otherSide];
    expect(
      completeBotMoveIfCurrent(envMoveToken, () => {
        homeChat = null;
        sideChats = [];
        refreshes += 1;
      }),
    ).toBe(false);
    expect(homeChat).toBe(otherHome);
    expect(sideChats).toEqual([otherSide]);
    expect(refreshes).toBe(0);

    // A move that still belongs to the selected Bot clears stale chats and reloads.
    beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    const currentMoveToken = beginBotMoveRequest(ENVIRONMENT_ID, BOT_ID);
    expect(
      completeBotMoveIfCurrent(currentMoveToken, () => {
        homeChat = null;
        sideChats = [];
        refreshes += 1;
      }),
    ).toBe(true);
    expect(homeChat).toBeNull();
    expect(sideChats).toEqual([]);
    expect(refreshes).toBe(1);
  });

  it("does not let a cancelSwitch reply overwrite another Bot's state", () => {
    const otherBotId = BotId.make("bot-2");
    let coordinator: string | null = "bot-1:paused_switching";
    let refreshes = 0;
    beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    const cancelToken = beginBotMoveRequest(ENVIRONMENT_ID, BOT_ID);
    // The user selects another Bot while the cancel request is still in flight.
    beginBotHomeRequest(ENVIRONMENT_ID, otherBotId);
    coordinator = "bot-2:active";
    expect(
      completeBotMoveIfCurrent(cancelToken, () => {
        coordinator = "bot-1:active";
        refreshes += 1;
      }),
    ).toBe(false);
    expect(coordinator).toBe("bot-2:active");
    expect(refreshes).toBe(0);

    // A cancel that still belongs to the selected Bot applies its coordinator update.
    beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    const currentCancelToken = beginBotMoveRequest(ENVIRONMENT_ID, BOT_ID);
    expect(
      completeBotMoveIfCurrent(currentCancelToken, () => {
        coordinator = "bot-1:active";
        refreshes += 1;
      }),
    ).toBe(true);
    expect(coordinator).toBe("bot-1:active");
    expect(refreshes).toBe(1);

    const hookSource = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    const cancelSwitch = hookSource.slice(
      hookSource.indexOf("const cancelSwitch = async"),
      hookSource.indexOf("\n  };\n", hookSource.indexOf("const cancelSwitch = async")),
    );
    expect(cancelSwitch).toContain("const cancelToken =");
    expect(cancelSwitch).toContain("beginBotMoveRequest(environmentId, botId)");
    expect(cancelSwitch).toContain("completeBotMoveIfCurrent(cancelToken, () => {");
    expect(cancelSwitch).toContain("client[BOT_WS_METHODS.switchCancel](payload.value)");
  });

  it("navigates home and side chats through their real coordinator environment and thread", () => {
    const snapshot = botHomeSnapshotFromView(
      workspaceSnapshot({
        homeChat: snapshotChat({ environmentId: PEER_ENV, threadId: PEER_HOME_THREAD }),
        chats: [
          snapshotChat({ environmentId: PEER_ENV, threadId: PEER_HOME_THREAD }),
          snapshotChat({
            chatId: "chat-side",
            kind: "side",
            title: "Side",
            environmentId: PEER_ENV,
            threadId: PEER_SIDE_THREAD,
          }),
        ],
      }),
    );
    const homeTarget = botChatThreadState(snapshot.homeChat).target;
    const sideTarget = botChatThreadState(snapshot.sideChats[0]!).target;
    expect(homeTarget).toEqual({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
    });
    expect(sideTarget).toEqual({
      environmentId: PEER_ENV,
      threadId: PEER_SIDE_THREAD,
    });
    expect(String(homeTarget?.environmentId)).not.toBe(String(ENVIRONMENT_ID));
  });
});

describe("bot thread ownership resolution", () => {
  const match = (botId: string) => ({
    botId,
    chatId: "chat-home",
    kind: "home",
  });

  it("resolves a bot-owned thread to its owning bot's existing BotHome target", async () => {
    const calls: Array<{ readonly threadId: ThreadId }> = [];
    const target = await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
      invoke: async (input) => {
        calls.push(input);
        return { ok: true, value: { match: match(String(BOT_ID)) } };
      },
    });
    expect(calls).toEqual([{ threadId: THREAD_ID }]);
    expect(target).toEqual({ botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) });
    // Same params shape BotStrip builds for the same bot on the same environment.
    expect(target).toEqual(botHomeRouteTarget(BOT_ID, ENVIRONMENT_ID));

    const otherBot = await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
      invoke: async () => ({ ok: true, value: { match: match("bot-2") } }),
    });
    expect(otherBot).toEqual({ botId: "bot-2", environmentId: String(ENVIRONMENT_ID) });
    expect(otherBot).not.toEqual(target);
  });

  it("offers no entry for ordinary threads and fails closed on failed reads or blank bots", async () => {
    expect(
      await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
        invoke: async () => ({ ok: true, value: { match: null } }),
      }),
    ).toBeNull();
    expect(
      await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
        invoke: async () => ({
          ok: false,
          error: { message: "offline", disabled: false, conflict: null },
        }),
      }),
    ).toBeNull();
    expect(
      await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
        invoke: async () => ({ ok: true, value: { match: match("  ") } }),
      }),
    ).toBeNull();
  });

  it("does not call or jump without permission, a thread, or a matching environment", async () => {
    let called = false;
    const invoke = async () => {
      called = true;
      return { ok: true as const, value: { match: match(String(BOT_ID)) } };
    };
    expect(
      await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
        canOperate: false,
        invoke,
      }),
    ).toBeNull();
    expect(await resolveBotThreadHomeTarget(null, THREAD_ID, { invoke })).toBeNull();
    expect(await resolveBotThreadHomeTarget(ENVIRONMENT_ID, null, { invoke })).toBeNull();
    expect(called).toBe(false);

    expect(
      botThreadHomeRouteTarget({
        threadEnvironmentId: ENVIRONMENT_ID,
        resolvedEnvironmentId: OTHER_ENVIRONMENT_ID,
        match: match(String(BOT_ID)),
        canOperate: true,
      }),
    ).toBeNull();
    expect(
      botThreadHomeRouteTarget({
        threadEnvironmentId: ENVIRONMENT_ID,
        resolvedEnvironmentId: ENVIRONMENT_ID,
        match: match(String(BOT_ID)),
        canOperate: false,
      }),
    ).toBeNull();
    expect(
      botThreadHomeRouteTarget({
        threadEnvironmentId: null,
        resolvedEnvironmentId: ENVIRONMENT_ID,
        match: match(String(BOT_ID)),
        canOperate: true,
      }),
    ).toBeNull();
    expect(
      botThreadHomeRouteTarget({
        threadEnvironmentId: ENVIRONMENT_ID,
        resolvedEnvironmentId: ENVIRONMENT_ID,
        match: null,
        canOperate: true,
      }),
    ).toBeNull();
  });

  it("reads the current ready binding through the existing thread.resolve RPC and ignores stale answers", () => {
    const hookSource = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hookSource).toContain(
      "client[BOT_WS_METHODS.threadResolve]({ threadId: input.threadId })",
    );
    expect(hookSource).toContain("botThreadHomeRouteTarget({");
    expect(hookSource).toContain("let cancelled = false;");
    expect(hookSource).toContain("if (cancelled) return;");
    expect(hookSource).toContain("setResolved({ key: requestKey, target });");
    expect(hookSource).toContain(
      "return requestKey !== null && resolved?.key === requestKey ? resolved.target : null;",
    );
  });
});

describe("bot chat header entry", () => {
  const read = (path: string): string =>
    NodeFS.readFileSync(new URL(path, import.meta.url), "utf8");

  it("shows the entry only for a resolved, permitted, same-environment bot thread", () => {
    const headerSource = read("../threads/ThreadHeader.tsx");
    const routeSource = read("../threads/ThreadRouteScreen.tsx");
    expect(routeSource).toContain("useThreadBotHomeTarget(");
    expect(routeSource).toContain("selectedThread?.environmentId ?? null");
    expect(routeSource).toContain("selectedThread?.id ?? null");
    expect(routeSource).toContain("canOperateThread,");
    expect(routeSource).toContain("botHomeTarget={botHomeTarget}");

    const start = headerSource.indexOf("const botHomeTarget = props.botHomeTarget;");
    const end = headerSource.indexOf("if (props.hasThreadCwd)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const entry = headerSource.slice(start, end);
    expect(entry).toContain("botHomeTarget != null");
    expect(entry).toContain("canOperate");
    expect(entry).toContain("botHomeTarget.environmentId === String(environmentId)");
    expect(entry).toContain("actions.push({");
    expect(entry).toContain("accessibilityLabel: gt`Open bot workspace`");
    expect(entry).toContain('icon: "robot"');
    expect(entry).toContain('navigation.navigate("BotHome", botHomeTarget)');
    expect(entry).not.toContain("overflowOnly");
  });

  it("opens the existing BotHome with the same params the bots strip passes", async () => {
    const stripSource = read("./BotStrip.tsx");
    const stripStart = stripSource.indexOf("const openBotHome = (bot: BotSummary) => {");
    const stripEnd = stripSource.indexOf("const openBot = async", stripStart);
    expect(stripStart).toBeGreaterThan(-1);
    expect(stripEnd).toBeGreaterThan(stripStart);
    const stripEntry = stripSource.slice(stripStart, stripEnd);
    expect(stripEntry).toContain("const target = botHomeRouteTarget(bot.id, environmentId);");
    expect(stripEntry).toContain('navigation.navigate("BotHome", target)');

    const threadTarget = await resolveBotThreadHomeTarget(ENVIRONMENT_ID, THREAD_ID, {
      invoke: async () => ({
        ok: true,
        value: {
          match: { botId: String(BOT_ID), chatId: "chat-home", kind: "home" },
        },
      }),
    });
    expect(threadTarget).toEqual({ botId: String(BOT_ID), environmentId: String(ENVIRONMENT_ID) });
    expect(threadTarget).toEqual(botHomeRouteTarget(BOT_ID, ENVIRONMENT_ID));
  });

  it("probes active bots for Hand to Bot without caching failed or empty answers", async () => {
    let calls = 0;
    let mode: "fail" | "empty" | "ready" = "fail";
    const probe = createThreadBotProbeCache(async () => {
      calls += 1;
      if (mode === "fail") throw new Error("offline");
      if (mode === "empty") return [];
      return [botSummary()];
    });
    expect(await probe.probe(ENVIRONMENT_ID)).toEqual([]);
    expect(await probe.probe(ENVIRONMENT_ID)).toEqual([]);
    expect(calls).toBe(2);
    mode = "empty";
    expect(await probe.probe(ENVIRONMENT_ID)).toEqual([]);
    expect(calls).toBe(3);
    mode = "ready";
    expect((await probe.probe(ENVIRONMENT_ID)).map((bot) => String(bot.id))).toEqual([
      String(BOT_ID),
    ]);
    expect(calls).toBe(4);
    // A successful non-empty answer is cached for the next mount.
    expect(await probe.probe(ENVIRONMENT_ID)).toHaveLength(1);
    expect(calls).toBe(4);
    // Listing bots (or creating/updating one) invalidates the cache.
    probe.cacheActiveBots(ENVIRONMENT_ID, []);
    expect(await probe.probe(ENVIRONMENT_ID)).toHaveLength(1);
    expect(calls).toBe(5);
    probe.cacheActiveBots(ENVIRONMENT_ID, [botSummary()]);
    expect(await probe.probe(ENVIRONMENT_ID)).toHaveLength(1);
    expect(calls).toBe(5);
    const payload = buildBotHandoffThreadPayload({
      botId: String(BOT_ID),
      environmentId: String(ENVIRONMENT_ID),
      threadId: String(THREAD_ID),
      goal: "Continue",
    });
    expect(payload.botId).toBe(BOT_ID);
    expect(payload.environmentId).toBe(ENVIRONMENT_ID);
    expect(payload.threadId).toBe(THREAD_ID);
    expect(payload.goal).toBe("Continue");
  });

  it("puts the bot entry in the 44pt native toolbar action slot on both platforms", () => {
    const headerSource = read("../threads/ThreadHeader.tsx");
    const appBarSource = read("../../components/ui/AppBar.tsx");
    const androidHeaderSource = read("../../components/ui/AndroidScreenHeader.android.tsx");
    const iconButtonSource = read("../../components/ui/IconButton.tsx");
    expect(headerSource).toContain("actions={actions}");
    // iOS renders header actions as native toolbar buttons (44pt system hit target).
    expect(appBarSource).toContain("props.actions ?? []");
    expect(appBarSource).toContain("{actions.map(");
    expect(appBarSource).toContain("<ScreenHeaderButton");
    // Android renders the same action through IconButton's 48dp (size-12) hit target.
    expect(androidHeaderSource).toContain("AndroidHeaderIconButton");
    expect(iconButtonSource).toContain("size-12 items-center justify-center");
  });
});

const SNAPSHOT_TIMESTAMP = "2026-12-22T00:00:00.000Z";

type SnapshotChat = BotWorkspaceSnapshotView["chats"][number];

function snapshotChat(overrides: Partial<SnapshotChat> = {}): SnapshotChat {
  return {
    chatId: "chat-home",
    botId: BOT_ID,
    kind: "home",
    title: "Home",
    status: "open",
    parentChatId: null,
    createdEpoch: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    locationState: "ready",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    archivedAt: null,
    closedAt: null,
    ...overrides,
  };
}

function workspaceSnapshot(
  overrides: Partial<BotWorkspaceSnapshotView> = {},
): BotWorkspaceSnapshotView {
  const homeChat = snapshotChat();
  return {
    bot: {
      botId: BOT_ID,
      name: "Alpha",
      templateId: null,
      status: "active",
      pausedAt: null,
      activeEpoch: 1,
      defaultMachine: null,
      projectBindings: [],
      mascot: null,
      createdAt: SNAPSHOT_TIMESTAMP,
      updatedAt: SNAPSHOT_TIMESTAMP,
    },
    homeChat,
    chats: [homeChat],
    items: [],
    itemCommentsByItemId: {},
    waits: [],
    workers: [],
    now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    automations: [],
    connectors: [],
    groups: [],
    switchStatus: null,
    changeSeq: 12,
    ...overrides,
  };
}

function snapshotItem(itemId: string) {
  return {
    itemId,
    botId: BOT_ID,
    chatId: "chat-home",
    number: 1,
    title: `Item ${itemId}`,
    description: null,
    doneMeans: null,
    status: "working" as const,
    version: 1,
    snoozedUntil: null,
    closeNote: null,
    lastActivityAt: SNAPSHOT_TIMESTAMP,
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    closedAt: null,
  };
}

describe("bot workspace loading", () => {
  it("loads the whole bot view with one bots.workspace.get call", async () => {
    const calls: Array<{ readonly method: string; readonly payload: unknown }> = [];
    const items = [snapshotItem("item-1"), snapshotItem("item-2")];
    const snapshot = await loadBotHomeSnapshot(async (method, payload) => {
      calls.push({ method, payload });
      return workspaceSnapshot({
        items,
        itemCommentsByItemId: {
          "item-1": [
            {
              commentId: "comment-1",
              itemId: "item-1",
              authorKind: "owner",
              authorId: null,
              body: "Looks right",
              createdAt: SNAPSHOT_TIMESTAMP,
            },
          ],
          "item-2": [],
        },
      });
    }, BOT_ID);

    expect(calls).toEqual([
      { method: "bots.workspace.get", payload: { botId: BOT_ID, includeAllItems: true } },
    ]);
    expect(calls).toHaveLength(1);
    expect(snapshot.items).toHaveLength(2);
    expect(snapshot.comments["item-1"]).toHaveLength(1);
    expect(snapshot.homeChat.threadId).toBe(THREAD_ID);
    expect(snapshot.homeChat.environmentId).toBe(ENVIRONMENT_ID);
    expect(snapshot.homeChat.locationState).toBe("ready");
    expect(snapshot.coordinator).toBeNull();
  });

  it("maps the snapshot onto the state the bot home renders", () => {
    const sideChat = snapshotChat({ chatId: "chat-side", kind: "side", title: "Side" });
    const mapped = botHomeSnapshotFromView(
      workspaceSnapshot({
        chats: [snapshotChat(), sideChat],
        switchStatus: {
          botId: String(BOT_ID),
          activeMachineId: "machine-1",
          activeEpoch: 2,
          status: "active",
          pendingSwitchId: null,
          updatedAt: SNAPSHOT_TIMESTAMP,
        },
      }),
    );
    expect(mapped.sideChats.map((chat) => chat.chatId)).toEqual(["chat-side"]);
    expect(mapped.coordinator?.activeEpoch).toBe(2);
    expect(mapped.workers).toEqual([]);
    expect(mapped.workerBindings).toEqual({});
  });

  it("carries finished-but-undelivered results through the workspace snapshot", () => {
    const mapped = botHomeSnapshotFromView(
      workspaceSnapshot({
        undeliveredResults: [
          {
            outcomeId: "outcome-1",
            consumerKind: "chat",
            resultState: "success",
            deliveryState: "owed",
            finalText: "Done, but the reply never reached the chat.",
            errorCode: null,
            errorMessage: null,
            settledAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
          },
        ],
      }),
    );
    expect(mapped.undeliveredResults).toMatchObject([
      { outcomeId: "outcome-1", deliveryState: "owed", resultState: "success" },
    ]);
    expect(botHomeSnapshotFromView(workspaceSnapshot()).undeliveredResults).toEqual([]);
  });
});

describe("bot request guards", () => {
  it("drops a bot-home answer from an environment reached again as A -> B -> A", () => {
    const stale = beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    beginBotHomeRequest(OTHER_ENVIRONMENT_ID, BOT_ID);
    const current = beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);

    expect(acceptBotHomeResult(stale)).toBe(false);
    expect(acceptBotHomeResult(current)).toBe(true);
    expect(acceptBotHomeResult(current)).toBe(true);
  });

  it("drops a bot-list answer from a previous environment and a previous bot", () => {
    const staleList = beginBotListRequest(ENVIRONMENT_ID);
    beginBotListRequest(OTHER_ENVIRONMENT_ID);
    expect(acceptBotListResult(staleList)).toBe(false);

    beginBotListRequest(ENVIRONMENT_ID);
    const currentList = beginBotListRequest(ENVIRONMENT_ID);
    expect(acceptBotListResult(currentList)).toBe(true);

    const current = beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    beginBotHomeRequest(ENVIRONMENT_ID, BotId.make("bot-2"));
    expect(acceptBotHomeResult(current)).toBe(false);
  });

  it("rejects a Bot 1 -> Bot 2 -> Bot 1 answer that arrives before the newer one", () => {
    const firstBotOne = beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);
    beginBotHomeRequest(ENVIRONMENT_ID, BotId.make("bot-2"));
    const secondBotOne = beginBotHomeRequest(ENVIRONMENT_ID, BOT_ID);

    // The first read arrives before the second resolves; it must not land on the re-selected bot.
    expect(acceptBotHomeResult(firstBotOne)).toBe(false);
    expect(acceptBotHomeResult(secondBotOne)).toBe(true);
  });
});

describe("mobile bot loading state", () => {
  const hookSource = (): string =>
    NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");

  const effectBody = (source: string, tokenLine: string): string => {
    const start = source.indexOf(tokenLine);
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf("return () => {", start);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
  };

  // The hook needs a React renderer this project only wires for `*.test.tsx`, so the ordering the
  // fix depends on is asserted at the source: a stale answer returns before clearing `loading`.
  it("clears loading only after an answer passes the environment guard", () => {
    const source = hookSource();

    const listEffect = effectBody(source, "const token = beginBotListRequest(environmentId);");
    const listAccepted = listEffect.indexOf("acceptBotListResult(token)");
    const listLoading = listEffect.indexOf("setLoading(false)");
    expect(listAccepted).toBeGreaterThan(-1);
    expect(listLoading).toBeGreaterThan(listAccepted);

    const homeEffect = effectBody(
      source,
      "const token = beginBotHomeRequest(environmentId, botId);",
    );
    const homeAccepted = homeEffect.indexOf("acceptBotHomeResult(token)");
    const homeLoading = homeEffect.indexOf("setLoading(false)");
    expect(homeAccepted).toBeGreaterThan(-1);
    expect(homeLoading).toBeGreaterThan(homeAccepted);
  });
});

describe("single-request bot creation", () => {
  it("sends the device time zone and the SOUL seed inside one bots.create payload", () => {
    const wire = botCreateWireInput({
      name: "Ops",
      templateId: null,
      goal: "Watch releases",
      timeZone: "Asia/Shanghai",
    });
    expect(wire.name).toBe("Ops");
    expect(wire.timeZone).toBe("Asia/Shanghai");
    expect(wire.goal).toBe("Watch releases");
    expect(wire.soulContent).toBe("## Goal\nWatch releases\n\n## Time zone\nAsia/Shanghai");

    const retry = botCreateWireInput({
      name: "Ops",
      templateId: null,
      goal: "Watch releases",
      timeZone: "Asia/Shanghai",
    });
    expect(retry.clientRequestId).toBe(wire.clientRequestId);

    const zoneOnly = botCreateWireInput({ name: "Ops" });
    expect(zoneOnly.timeZone).toBe(deviceTimeZone());
    expect(zoneOnly.soulContent).toBe(`## Time zone\n${deviceTimeZone()}`);
    expect(
      "soulContent" in botCreateWireInput({ name: "Ops", templateId: "dependency-updates" }),
    ).toBe(false);
  });

  it("has no post-create SOUL write workaround left", async () => {
    const hookModule: Record<string, unknown> = await import("./useMobileBots");
    expect("seedBotHome" in hookModule).toBe(false);
  });
});

describe("pooled mobile bot RPC transport", () => {
  it("shares one connection across concurrent and sequential calls and recovers after a transport failure", async () => {
    let opened = 0;
    const closed: Array<number> = [];
    const pool = createBotRpcClientPool<
      { readonly socketUrl: string },
      { readonly connection: number },
      ReturnType<typeof toBotRpcFailure>,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { socketUrl: "wss://remote.example.test/ws" },
        wsUrl: "wss://remote.example.test/ws",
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
      classifyFailure: toBotRpcFailure,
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

    const failed = await pool.run(ENVIRONMENT_ID, async () => {
      throw new Error("socket closed");
    });
    expect(failed).toEqual({
      ok: false,
      error: {
        message: "socket closed",
        disabled: false,
        conflict: null,
        cause: expect.any(Error),
      },
    });
    expect(closed).toEqual([1]);

    const recovered = await pool.run(ENVIRONMENT_ID, async (client) => client.connection);
    expect(recovered).toEqual({ ok: true, value: 2 });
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
      { readonly socketUrl: string },
      { readonly connection: number },
      ReturnType<typeof toBotRpcFailure>,
      string
    >({
      resolveConnection: async () => ({
        ok: true,
        connection: { socketUrl: "wss://remote.example.test/ws" },
        wsUrl: "wss://remote.example.test/ws",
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
      classifyFailure: toBotRpcFailure,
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

    expect(await callerA).toEqual({
      ok: false,
      error: {
        message: "socket closed",
        disabled: false,
        conflict: null,
        cause: expect.any(Error),
      },
    });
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

  it("normalizes ephemeral authorization parameters out of the pooled socket URL", () => {
    expect(
      normalizeBotRpcSocketUrl(
        "wss://remote.example.test/ws?wsTicket=one&dpop=proof-a&connectionMethod=direct",
      ),
    ).toBe(
      normalizeBotRpcSocketUrl(
        "wss://remote.example.test/ws?connectionMethod=direct&wsTicket=two&dpop=proof-b",
      ),
    );
  });
});

function actionTrace(overrides: Partial<BotActionTraceView> = {}): BotActionTraceView {
  return {
    actionId: "action-1",
    operationId: "operation-1",
    stepKey: "deliver",
    commandType: "thread.send",
    commandId: "command-1",
    runId: "run-1",
    targetEnvironmentId: String(ENVIRONMENT_ID),
    targetThreadId: String(THREAD_ID),
    status: "frozen_unknown",
    attemptNumber: 2,
    lastError: "The target did not acknowledge the command.",
    createdAt: SNAPSHOT_TIMESTAMP,
    updatedAt: SNAPSHOT_TIMESTAMP,
    ...overrides,
  };
}

describe("bot action trace & frozen recovery", () => {
  it("renders operation → action → command → run, with absent links marked", () => {
    expect(botActionTraceChain(actionTrace())).toBe("operation-1 → action-1 → command-1 → run-1");
    expect(
      botActionTraceChain(actionTrace({ operationId: null, commandId: null, runId: null })),
    ).toBe("- → action-1 → - → -");
  });

  it("picks frozen_unknown actions for recheck and upserts the rechecked row", () => {
    const frozen = actionTrace();
    const settled = actionTrace({ actionId: "action-2", status: "completed" });
    expect(frozenBotActions([frozen, settled]).map((row) => row.actionId)).toEqual(["action-1"]);

    expect(
      upsertBotActionTrace([frozen, settled], { ...frozen, status: "completed" })[0],
    ).toMatchObject({ actionId: "action-1", status: "completed" });
    expect(
      upsertBotActionTrace([frozen], actionTrace({ actionId: "action-3" })).map(
        (row) => row.actionId,
      ),
    ).toEqual(["action-1", "action-3"]);
  });

  it("builds the exact bots.actions.recheck payload and rejects an empty action", () => {
    expect(buildBotActionRecheckRequest({ botId: ` ${BOT_ID} `, actionId: " action-1 " })).toEqual({
      ok: true,
      value: { botId: BOT_ID, actionId: "action-1" },
    });
    expect(buildBotActionRecheckRequest({ botId: String(BOT_ID), actionId: "  " })).toEqual({
      ok: false,
      message: "Choose an action to recheck.",
    });
    expect(buildBotActionRecheckRequest({ botId: " ", actionId: "action-1" })).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
  });

  it("carries actions and real worker runStatus through the workspace snapshot", () => {
    const mapped = botHomeSnapshotFromView(
      workspaceSnapshot({
        actions: [actionTrace()],
        workers: [
          {
            workerId: "worker-1",
            idempotencyKey: "worker-key-1",
            botId: BOT_ID,
            itemId: "item-1",
            chatId: "chat-home",
            workerEnvironmentId: ENVIRONMENT_ID,
            workerThreadId: THREAD_ID,
            commandId: "command-1",
            commandType: "thread.send",
            bindingId: "binding-1",
            outboxActionId: "action-1",
            botEpoch: 1,
            controlVersion: 4,
            payload: {},
            createdAt: SNAPSHOT_TIMESTAMP,
            updatedAt: SNAPSHOT_TIMESTAMP,
            control: {
              environmentId: ENVIRONMENT_ID,
              threadId: THREAD_ID,
              botId: BOT_ID,
              bindingId: "binding-1",
              state: "user_taken_over",
              controlVersion: 4,
              updatedAt: SNAPSHOT_TIMESTAMP,
            },
            runStatus: "running",
            latestRunId: "run-7",
          },
        ],
      }),
    );
    expect(mapped.actions.map((action) => action.actionId)).toEqual(["action-1"]);
    expect(mapped.workers).toHaveLength(1);
    expect(mapped.workers[0]).toMatchObject({
      controlState: "user_taken_over",
      status: "running",
      latestRunId: "run-7",
    });
    expect(mapped.workerIds[`${ENVIRONMENT_ID}:${THREAD_ID}`]).toBe("worker-1");

    const withoutTrace = botHomeSnapshotFromView(workspaceSnapshot());
    expect(withoutTrace.actions).toEqual([]);
  });
});

describe("single-effective wait answers", () => {
  it("builds the exact bots.waits.answer payload with expectedVersion when known", () => {
    expect(BOT_WAIT_ANSWER_OPERATION).toBe(WS_METHODS.botWaitsAnswer);
    expect(
      buildBotWaitAnswerPayload({
        botId: ` ${BOT_ID} `,
        waitId: " wait-1 ",
        clientRequestId: " request-1 ",
        expectedVersion: 3,
        decision: { kind: "approve" },
      }),
    ).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        waitId: "wait-1",
        clientRequestId: "request-1",
        expectedVersion: 3,
        decision: { kind: "approve" },
      },
    });
    const withoutVersion = buildBotWaitAnswerPayload({
      botId: String(BOT_ID),
      waitId: "wait-1",
      clientRequestId: "request-1",
      expectedVersion: -1,
      decision: { kind: "reject", text: "  " },
    });
    expect(withoutVersion).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        waitId: "wait-1",
        clientRequestId: "request-1",
        decision: { kind: "reject" },
      },
    });
    expect(
      "expectedVersion" in
        (withoutVersion.ok ? withoutVersion.value : { expectedVersion: undefined }),
    ).toBe(false);
  });

  it("derives a stable request id for the same wait intent", () => {
    const draft = {
      botId: String(BOT_ID),
      waitId: "wait-1",
      decision: { kind: "answer" as const, text: "  Approve the rollout " },
    };
    const first = buildBotWaitAnswerPayload(draft);
    const retry = buildBotWaitAnswerPayload(draft);
    expect(first.ok && retry.ok).toBe(true);
    const firstId = first.ok ? first.value.clientRequestId : "";
    expect(firstId).toMatch(/^bot-wait-answer-/);
    expect(retry.ok ? retry.value.clientRequestId : "").toBe(firstId);
    expect(first.ok ? first.value.decision : null).toEqual({
      kind: "answer",
      text: "Approve the rollout",
    });
    expect(
      buildBotWaitAnswerPayload({
        ...draft,
        decision: { kind: "answer", text: "Reject the rollout" },
      }),
    ).toMatchObject({ ok: true });
    expect(
      botWaitAnswerIntentKey({
        botId: String(BOT_ID),
        waitId: " wait-1 ",
        decision: { kind: "answer", text: "  Approve the rollout " },
      }),
    ).toBe(`${BOT_ID}:wait-1:answer:Approve the rollout`);

    expect(
      buildBotWaitAnswerPayload({ ...draft, decision: { kind: "answer", text: "   " } }),
    ).toEqual({ ok: false, message: "Enter an answer for the bot." });
    expect(buildBotWaitAnswerPayload({ ...draft, waitId: " " })).toEqual({
      ok: false,
      message: "Choose a wait to answer.",
    });
    expect(buildBotWaitAnswerPayload({ ...draft, botId: " " })).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
  });

  it("keys an intent by its decision so a retry reuses the id and a changed decision does not", () => {
    const base = {
      botId: ` ${BOT_ID} `,
      waitId: "wait-1",
      decision: { kind: "approve" as const, text: null },
    };
    const approve = botWaitAnswerIntentKey(base);
    expect(botWaitAnswerIntentKey({ ...base, decision: { kind: "approve" } })).toBe(approve);
    expect(botWaitAnswerIntentKey({ ...base, decision: { kind: "approve", text: "   " } })).toBe(
      approve,
    );
    // A changed kind or edited answer after a failed call is a different intent: fresh request id.
    expect(botWaitAnswerIntentKey({ ...base, decision: { kind: "reject" } })).not.toBe(approve);
    expect(
      botWaitAnswerIntentKey({ ...base, decision: { kind: "answer", text: "Ship it" } }),
    ).not.toBe(approve);
    expect(botWaitAnswerIntentKey({ ...base, decision: { kind: "answer", text: "Ship it" } })).toBe(
      botWaitAnswerIntentKey({
        ...base,
        decision: { kind: "answer", text: "  Ship it " },
      }),
    );
    expect(
      botWaitAnswerIntentKey({ ...base, decision: { kind: "answer", text: "Hold it" } }),
    ).not.toBe(botWaitAnswerIntentKey({ ...base, decision: { kind: "answer", text: "Ship it" } }));
  });

  it("surfaces an answer another device already recorded without treating it as an error", () => {
    expect(botWaitAnswerNotice("already_resolved")).toBe("Already answered on another device");
    expect(botWaitAnswerNotice("applied")).toBeNull();
    expect(botWaitAnswerNotice("replayed")).toBeNull();
    expect(botWaitVersion({ version: 3 })).toBe(3);
    expect(botWaitVersion({ version: -1 })).toBeNull();
    expect(botWaitVersion({})).toBeNull();
    expect(botWaitVersion(null)).toBeNull();
  });
});

describe("side chat ensure-ready request", () => {
  it("builds the exact bots.chats.ensureReady payload for a failed side chat", () => {
    expect(buildBotChatEnsureReadyRequest({ botId: ` ${BOT_ID} `, chatId: " chat-side " })).toEqual(
      { ok: true, value: { botId: BOT_ID, chatId: "chat-side" } },
    );
    expect(buildBotChatEnsureReadyRequest({ botId: String(BOT_ID), chatId: "  " })).toEqual({
      ok: false,
      message: "Choose a chat to prepare.",
    });
    expect(buildBotChatEnsureReadyRequest({ botId: "", chatId: "chat-side" })).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
  });
});

describe("bot recovery RPC wiring", () => {
  const source = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");

  const hookFunction = (declaration: string): string => {
    const start = source.indexOf(declaration);
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf("\n  };\n", start);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
  };

  it("answers waits, rechecks actions and ensures chat threads through the exact new RPCs", () => {
    const answer = hookFunction("const answerWait = async");
    expect(source).toContain("const botWaitAnswers = createBotIdempotencyRegistry();");
    expect(answer).toContain("botWaitAnswers.clientRequestIdFor(");
    expect(answer).toContain("BOT_WAIT_ANSWER_OPERATION");
    expect(answer).toContain("expectedVersion: input.expectedVersion ?? null");
    expect(answer).toContain("client[BOT_WS_METHODS.waitsAnswer](payload.value)");
    expect(answer).toContain("botWaitAnswers.acknowledge(BOT_WAIT_ANSWER_OPERATION, intentKey)");

    const recheck = hookFunction("const recheckAction = async");
    expect(recheck).toContain("client[BOT_WS_METHODS.actionsRecheck](request.value)");
    expect(recheck).toContain("upsertBotActionTrace(current, result.value.action)");
    expect(recheck).toContain("refresh();");

    const ensure = hookFunction("const ensureChatReady = async");
    expect(ensure).toContain("client[BOT_WS_METHODS.chatsEnsureReady](request.value)");
    expect(ensure).toContain("setSideChats(");
  });

  it("reads actions from the workspace snapshot into bot home state", () => {
    expect(source).toContain("actions: view.actions ?? []");
    expect(source).toContain("setActions(snapshot.actions)");
  });

  it("restores a backup only after maintenance confirmation and refreshes the bot home", () => {
    const restore = hookFunction("const restoreBackup = async");
    expect(restore).toContain("if (!confirmMaintenanceRestore)");
    expect(restore).toContain("client[BOT_WS_METHODS.backupRestore](");
    expect(restore).toContain("confirmMaintenanceRestore: true");
    expect(restore).toContain("refresh();");

    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("Restore backup (maintenance mode)");
    expect(screen).toContain("Pauses background ticks, saves a rollback copy");
    expect(screen).toContain("Confirm maintenance restore");
    expect(screen).toContain("onRestore={home.restoreBackup}");
  });

  it("sends a group message with a stable replay key from the shared registry", () => {
    expect(source).toContain("const botGroupMessages = createBotIdempotencyRegistry();");
    const send = hookFunction("const sendGroupMessageOnce = async");
    expect(send).toContain("botGroupMessages.clientRequestIdFor(");
    expect(send).toContain("BOT_GROUP_MESSAGE_OPERATION");
    expect(send).toContain("client[BOT_WS_METHODS.groupsMessageSend](");
    expect(send).toContain("buildBotGroupMessagePayload(");
    // Stage 4c's wire contract: the replay key travels with the message, not just in memory.
    expect(send).toContain("clientRequestId: payload.value.clientRequestId");
    expect(send).toContain("botGroupMessages.acknowledge(BOT_GROUP_MESSAGE_OPERATION, intentKey)");
    // One intent, one RPC: the wrapper hands a repeat tap the send already in flight.
    const shared = hookFunction("const sendGroupMessage = async");
    expect(shared).toContain("sendGroupMessageOnce(input, intentKey)");
    expect(shared).toContain("if (inFlight !== undefined) return inFlight;");
  });
});

describe("group message send payload", () => {
  it("pins the owner author and forwards the replay key", () => {
    expect(
      botGroupMessageSendPayload({
        groupId: "group-1",
        threadId: "group-thread-1",
        text: "Check the build",
        clientRequestId: "req-1",
      }),
    ).toEqual({
      groupId: "group-1",
      threadId: "group-thread-1",
      senderKind: "user",
      senderId: "user",
      text: "Check the build",
      clientRequestId: "req-1",
    });
  });
});

describe("multi-bot group chat helpers", () => {
  it("builds the exact bots.groups.create payload and trims duplicate members", () => {
    expect(
      buildBotGroupCreatePayload({
        name: " Release room ",
        memberBotIds: [` ${BOT_ID} `, "bot-2", BOT_ID, "  "],
        description: " Ships together ",
        maxBotHopDepth: 2,
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Release room",
        memberBotIds: [String(BOT_ID), "bot-2"],
        description: "Ships together",
        maxBotHopDepth: 2,
      },
    });
    // A room with no member can never answer, so it is not created.
    expect(buildBotGroupCreatePayload({ name: "Room", memberBotIds: [" ", ""] })).toEqual({
      ok: false,
      message: "Add at least one bot to the group.",
    });
    expect(buildBotGroupCreatePayload({ name: "  ", memberBotIds: ["bot-2"] })).toEqual({
      ok: false,
      message: "Enter a group room name.",
    });
    const defaults = buildBotGroupCreatePayload({ name: "Room", memberBotIds: ["bot-2"] });
    expect(defaults).toEqual({ ok: true, value: { name: "Room", memberBotIds: ["bot-2"] } });
    expect(
      buildBotGroupCreatePayload({ name: "Room", memberBotIds: ["bot-2"], maxBotHopDepth: -1 }),
    ).toEqual({ ok: true, value: { name: "Room", memberBotIds: ["bot-2"] } });
  });

  it("builds the exact bots.groups.thread.new payload", () => {
    expect(buildBotGroupThreadPayload({ groupId: " group-1 ", title: " Ship it " })).toEqual({
      ok: true,
      value: { groupId: "group-1", title: "Ship it" },
    });
    expect(buildBotGroupThreadPayload({ groupId: "group-1" })).toEqual({
      ok: true,
      value: { groupId: "group-1" },
    });
    expect(buildBotGroupThreadPayload({ groupId: " " })).toEqual({
      ok: false,
      message: "Choose a group room.",
    });
  });

  it("sends group messages as the owner with a stable per-intent request id", () => {
    const intent = { groupId: " group-1 ", threadId: " thread-1 ", text: " @alpha build " };
    const first = buildBotGroupMessagePayload(intent);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.senderKind).toBe("user");
    expect(first.value.senderId).toBe("user");
    expect(first.value.text).toBe("@alpha build");
    expect(first.value.groupId).toBe("group-1");
    expect(first.value.threadId).toBe("thread-1");
    // The same text is one intent, so its request id replays instead of reposting.
    const replay = buildBotGroupMessagePayload(intent);
    expect(replay.ok && replay.value.clientRequestId).toBe(first.value.clientRequestId);
    const edited = buildBotGroupMessagePayload({ ...intent, text: "@alpha ship instead" });
    expect(edited.ok && edited.value.clientRequestId).not.toBe(first.value.clientRequestId);
    // The intent key is the shared one, keyed on the trimmed text the payload sends.
    expect(
      botGroupMessageIntentKey({ groupId: "group-1", threadId: "thread-1", text: "@alpha build" }),
    ).toBe("group-1|thread-1|@alpha build");
    const explicit = buildBotGroupMessagePayload({ ...intent, clientRequestId: "request-1" });
    expect(explicit.ok && explicit.value.clientRequestId).toBe("request-1");
    expect(buildBotGroupMessagePayload({ ...intent, text: "  " })).toEqual({
      ok: false,
      message: "Enter a group message.",
    });
    expect(buildBotGroupMessagePayload({ ...intent, threadId: "" })).toEqual({
      ok: false,
      message: "Choose a group thread.",
    });
    expect(buildBotGroupMessagePayload({ ...intent, groupId: "" })).toEqual({
      ok: false,
      message: "Choose a group room.",
    });
  });

  it("builds the exact bots.groups.run.stop payload", () => {
    expect(buildBotGroupRunStopPayload({ groupId: " group-1 ", threadId: " thread-1 " })).toEqual({
      ok: true,
      value: { groupId: "group-1", threadId: "thread-1" },
    });
    expect(buildBotGroupRunStopPayload({ groupId: "group-1", threadId: " " })).toEqual({
      ok: false,
      message: "Choose a group thread.",
    });
    expect(buildBotGroupRunStopPayload({ groupId: "", threadId: "thread-1" })).toEqual({
      ok: false,
      message: "Choose a group room.",
    });
  });

  it("keeps one group and thread row per id, and filters threads by room", () => {
    const group = {
      id: "group-1",
      name: "Room",
      replyMode: { kind: "mentions" as const },
      scope: "group_room" as const,
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    };
    expect(upsertBotGroupView([], group)).toEqual([group]);
    expect(upsertBotGroupView([group], { ...group, name: "Renamed" })[0]?.name).toBe("Renamed");
    expect(upsertBotGroupView([group], group)).toHaveLength(1);

    const thread = {
      id: "group-thread-1",
      groupId: "group-1",
      title: "Ship it",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    };
    const other = { ...thread, id: "group-thread-2", groupId: "group-2" };
    expect(upsertBotGroupThreadView([], thread)).toEqual([thread]);
    expect(upsertBotGroupThreadView([thread], { ...thread, title: "Renamed" })[0]?.title).toBe(
      "Renamed",
    );
    expect(botGroupThreadsForGroup([thread, other], "group-1")).toEqual([thread]);
    expect(botGroupThreadsForGroup([thread, other], " group-1 ")).toEqual([thread]);
    expect(botGroupThreadsForGroup([thread, other], "")).toEqual([]);
  });

  it("never offers a send-as-bot control and calls the real group RPCs", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    for (const source of [hook, screen]) {
      expect(source).not.toContain('senderKind: "bot"');
      expect(source).not.toContain("As bot");
    }
    expect(hook).toContain("const botGroupMessages = createBotIdempotencyRegistry();");
    expect(hook).toContain("botGroupMessages.clientRequestIdFor(");
    expect(hook).toContain("botGroupMessages.acknowledge(BOT_GROUP_MESSAGE_OPERATION, intentKey);");
    expect(hook).toContain('senderKind: "user"');
    expect(hook).toContain("client[BOT_WS_METHODS.groupsCreate](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.groupsThreadNew](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.groupsMessageSend](");
    expect(hook).toContain("client[BOT_WS_METHODS.groupsRunStop](payload.value)");
    expect(screen).toContain("onSend={home.sendGroupMessage}");
    expect(screen).toContain("onStop={home.stopGroupRun}");
    expect(screen).toContain("Group messages always come from you");
  });
});

describe("coordinator switch gate", () => {
  const okReport = {
    ok: true,
    botId: String(BOT_ID),
    targetMachineId: "environment:b",
    requiredTools: ["git"],
    checkedAt: "2026-12-22T00:00:00.000Z",
  };
  const failedReport = { ...okReport, ok: false, requiredTools: [] };
  const init = { preflight: null, switch: null };

  it("names the requirement set when a failed report carries no per-check verdict", () => {
    expect(botPreflightFailureReasons(okReport)).toEqual([]);
    expect(botPreflightFailureReasons(failedReport)).toEqual([
      "connectivity",
      "model",
      "repo_mapping",
      "auth",
    ]);
    expect(botPreflightFailureReasons({ ...failedReport, requiredTools: ["git", "gh"] })).toEqual([
      "tool:git",
      "tool:gh",
    ]);
  });

  it("only unlocks initiate for a passing preflight of the exact target", () => {
    expect(botSwitchPreflightSatisfied(init, "environment:b")).toBe(false);
    const passed = botSwitchGateAfterPreflight(init, " environment:b ", okReport);
    expect(passed.preflight?.targetEnvironmentId).toBe("environment:b");
    expect(botSwitchPreflightSatisfied(passed, "environment:b")).toBe(true);
    expect(botSwitchPreflightSatisfied(passed, " environment:b ")).toBe(true);
    expect(botSwitchPreflightSatisfied(passed, "environment:c")).toBe(false);
    expect(botSwitchPreflightSatisfied(passed, "")).toBe(false);
    const failed = botSwitchGateAfterPreflight(init, "environment:b", failedReport);
    expect(botSwitchPreflightSatisfied(failed, "environment:b")).toBe(false);
  });

  it("keeps a preflight pass scoped to the bot it was run for", () => {
    const passed = botSwitchGateAfterPreflight(init, "environment:b", okReport);
    expect(botSwitchPreflightSatisfied(passed, "environment:b", String(BOT_ID))).toBe(true);
    // A pass for bot-1 never unlocks the same machine for another bot.
    expect(botSwitchPreflightSatisfied(passed, "environment:b", "bot-2")).toBe(false);
    expect(
      botSwitchInitiateBlockedReason(passed, { targetEnvironmentId: "environment:b" }, 3, "bot-2"),
    ).toBe("Run a passing preflight for this target machine first.");
    expect(
      botSwitchInitiateBlockedReason(
        passed,
        { targetEnvironmentId: "environment:b" },
        3,
        String(BOT_ID),
      ),
    ).toBeNull();
  });

  it("drops a pending switch when the target changes, and blocks a stale epoch", () => {
    const switchRecord = {
      switchId: "switch-1",
      botId: String(BOT_ID),
      fromMachineId: "environment:a",
      toMachineId: "environment:b",
      expectedEpoch: 3,
      newEpoch: null,
      sourceOffline: false,
      status: "initiated" as const,
    };
    const passed = botSwitchGateAfterPreflight(init, "environment:b", okReport);
    const withSwitch = botSwitchGateAfterSwitch(passed, switchRecord);
    expect(botSwitchCommitReady(withSwitch)).toBe(true);
    expect(botSwitchCommitReady(passed)).toBe(false);
    expect(
      botSwitchCommitReady(
        botSwitchGateAfterSwitch(withSwitch, { ...switchRecord, status: "committed" }),
      ),
    ).toBe(false);

    const retargeted = botSwitchGateAfterPreflight(withSwitch, "environment:c", okReport);
    expect(retargeted.switch).toBeNull();
    expect(botSwitchPreflightSatisfied(retargeted, "environment:b")).toBe(false);

    expect(botSwitchInitiateBlockedReason(init, { targetEnvironmentId: "" }, 3)).toBe(
      "Enter the machine to switch to.",
    );
    expect(botSwitchInitiateBlockedReason(init, { targetEnvironmentId: "environment:b" }, 3)).toBe(
      "Run a passing preflight for this target machine first.",
    );
    expect(
      botSwitchInitiateBlockedReason(passed, { targetEnvironmentId: "environment:b" }, 3),
    ).toBeNull();
    expect(
      botSwitchInitiateBlockedReason(
        passed,
        { targetEnvironmentId: "environment:b", expectedEpoch: 2 },
        3,
      ),
    ).toBe("The coordinator epoch changed. Run preflight again.");
    expect(
      botSwitchInitiateBlockedReason(
        passed,
        { targetEnvironmentId: "environment:b", expectedEpoch: 3 },
        3,
      ),
    ).toBeNull();
  });

  it("derives the coordinator header fields from a switch record", () => {
    const switchRecord = {
      switchId: "switch-1",
      botId: String(BOT_ID),
      fromMachineId: "environment:a",
      toMachineId: "environment:b",
      expectedEpoch: 3,
      newEpoch: 4,
      sourceOffline: true,
      status: "committed" as const,
    };
    // A commit moves the machine but delivery waits for the target's reconfirmation.
    expect(botCoordinatorStateFromSwitch({ activeEpoch: 3 }, switchRecord)).toEqual({
      activeMachineId: "environment:b",
      activeEpoch: 4,
      status: "recovering",
      pendingSwitchId: "switch-1",
    });
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 3 },
        {
          ...switchRecord,
          status: "ready",
        },
      ),
    ).toEqual({
      activeMachineId: "environment:b",
      activeEpoch: 4,
      status: "active",
      pendingSwitchId: null,
    });
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 3 },
        {
          ...switchRecord,
          status: "initiated",
          newEpoch: null,
        },
      ),
    ).toEqual({
      activeMachineId: "environment:a",
      activeEpoch: 3,
      status: "paused_switching",
      pendingSwitchId: "switch-1",
    });
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 3 },
        {
          ...switchRecord,
          status: "failed",
          newEpoch: null,
        },
      ),
    ).toEqual({
      activeMachineId: "environment:a",
      activeEpoch: 3,
      status: "active",
      pendingSwitchId: null,
    });
    // A failure frees the coordinator it parked, but a stale record must not move the machine back.
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 4, status: "active", pendingSwitchId: null },
        { ...switchRecord, switchId: "switch-0", status: "failed", newEpoch: null },
      ),
    ).toBeNull();
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 3, status: "paused_switching", pendingSwitchId: "switch-9" },
        { ...switchRecord, status: "failed", newEpoch: null },
      ),
    ).toBeNull();
    expect(
      botCoordinatorStateFromSwitch(
        { activeEpoch: 3, status: "paused_switching", pendingSwitchId: "switch-1" },
        { ...switchRecord, status: "failed", newEpoch: null },
      ),
    ).toEqual({
      activeMachineId: "environment:a",
      activeEpoch: 3,
      status: "active",
      pendingSwitchId: null,
    });
  });

  it("builds the exact switch payloads", () => {
    expect(
      buildBotSwitchPreflightPayload({
        botId: String(BOT_ID),
        targetEnvironmentId: " environment:b ",
      }),
    ).toEqual({
      ok: true,
      value: { botId: BOT_ID, targetEnvironmentId: EnvironmentId.make("environment:b") },
    });
    expect(
      buildBotSwitchPreflightPayload({ botId: "", targetEnvironmentId: "environment:b" }),
    ).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
    expect(
      buildBotSwitchPreflightPayload({ botId: String(BOT_ID), targetEnvironmentId: " " }),
    ).toEqual({
      ok: false,
      message: "Enter the machine to switch to.",
    });
    expect(
      buildBotSwitchInitiatePayload({
        botId: String(BOT_ID),
        targetEnvironmentId: "environment:b",
        reason: " laptop offline ",
      }),
    ).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        targetEnvironmentId: EnvironmentId.make("environment:b"),
        reason: "laptop offline",
      },
    });
    expect(buildBotSwitchCommitPayload({ switchId: " switch-1 " })).toEqual({
      ok: true,
      value: { switchId: "switch-1" },
    });
    expect(buildBotSwitchCommitPayload({ switchId: " " })).toEqual({
      ok: false,
      message: "Choose a pending switch to commit.",
    });
  });

  it("builds the exact Stage 4a move, cancel and reconfirm payloads", () => {
    const move = buildBotSwitchMovePayload({
      botId: String(BOT_ID),
      targetEnvironmentId: " environment:b ",
      clientRequestId: "move-1",
      expectedEpoch: 3,
      sourceOffline: true,
    });
    expect(move).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        targetEnvironmentId: EnvironmentId.make("environment:b"),
        clientRequestId: "move-1",
        expectedEpoch: 3,
        sourceOffline: true,
      },
    });
    // An omitted request id is minted from the intent, so a retry replays the stored result.
    const minted = buildBotSwitchMovePayload({
      botId: String(BOT_ID),
      targetEnvironmentId: "environment:b",
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    expect(minted.value.clientRequestId.length).toBeGreaterThan(0);
    expect(minted.value.expectedEpoch).toBeUndefined();
    expect(minted.value.sourceOffline).toBeUndefined();
    expect(
      buildBotSwitchMovePayload({
        botId: String(BOT_ID),
        targetEnvironmentId: "environment:b",
        expectedEpoch: 0,
        sourceOffline: false,
      }),
    ).toEqual({ ok: true, value: minted.value });
    expect(buildBotSwitchMovePayload({ botId: " ", targetEnvironmentId: "environment:b" })).toEqual(
      { ok: false, message: "No bot is selected." },
    );
    expect(buildBotSwitchMovePayload({ botId: String(BOT_ID), targetEnvironmentId: " " })).toEqual({
      ok: false,
      message: "Enter the machine to switch to.",
    });

    expect(buildBotSwitchCancelPayload({ botId: ` ${BOT_ID} `, switchId: " switch-1 " })).toEqual({
      ok: true,
      value: { botId: BOT_ID, switchId: "switch-1" },
    });
    expect(buildBotSwitchCancelPayload({ botId: "", switchId: "switch-1" })).toEqual({
      ok: false,
      message: "No bot is selected.",
    });
    expect(buildBotSwitchCancelPayload({ botId: String(BOT_ID), switchId: " " })).toEqual({
      ok: false,
      message: "Choose a pending switch to commit.",
    });

    expect(
      buildBotSwitchReconfirmPayload({
        botId: String(BOT_ID),
        targetEnvironmentId: " environment:b ",
        expectedEpoch: 4,
      }),
    ).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        targetEnvironmentId: EnvironmentId.make("environment:b"),
        expectedEpoch: 4,
      },
    });
    expect(
      buildBotSwitchReconfirmPayload({
        botId: String(BOT_ID),
        targetEnvironmentId: "environment:b",
        expectedEpoch: -1,
      }),
    ).toEqual({
      ok: true,
      value: { botId: BOT_ID, targetEnvironmentId: EnvironmentId.make("environment:b") },
    });
    expect(
      buildBotSwitchReconfirmPayload({ botId: String(BOT_ID), targetEnvironmentId: "" }),
    ).toEqual({ ok: false, message: "Enter the machine to switch to." });
  });

  it("keeps preflight, initiate and commit controls off the primary bot screen", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("client[BOT_WS_METHODS.switchPreflight](payload.value)");
    expect(hook).toContain(
      "botSwitchGateAfterPreflight(current, targetEnvironmentId, result.value)",
    );
    expect(hook).toContain("client[BOT_WS_METHODS.switchInitiate](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.switchCommit](payload.value)");
    expect(hook).toContain("botCoordinatorStateFromSwitch(current, result.value)");

    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).not.toContain("label={gt`Preflight`}");
    expect(screen).not.toContain("label={gt`Initiate switch`}");
    expect(screen).not.toContain("label={gt`Commit switch`}");
    expect(screen).toContain("Run on");
    expect(screen).toContain("onMove={home.moveBot}");
  });

  it("wires one-step move and recovery reconfirm through the real switch RPCs", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("buildBotSwitchMovePayload(");
    expect(hook).toContain("client[BOT_WS_METHODS.switchMove](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.switchReconfirm](payload.value)");
    // A retried move asks for the stored result instead of moving the bot a second time.
    expect(hook).toContain("botSwitchMoves.clientRequestIdFor(");
    expect(hook).toContain("botSwitchMoves.acknowledge(BOT_WS_METHODS.switchMove, intentKey)");
    const moveBot = hook.slice(
      hook.indexOf("const moveBot = async"),
      hook.indexOf("\n  };\n", hook.indexOf("const moveBot = async")),
    );
    // Moving is one step: no manual preflight gate blocks `bots.switch.move`.
    expect(moveBot).not.toContain("botSwitchInitiateBlockedReason(");
    expect(moveBot).not.toContain("botSwitchPreflightSatisfied(");
    expect(moveBot).toContain("client[BOT_WS_METHODS.switchMove](payload.value)");

    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("Run on");
    expect(screen).toContain("onMove={home.moveBot}");
    expect(screen).toContain("active workers may be interrupted");
    expect(screen).toContain("Confirm on");
    expect(screen).toContain("onReconfirm={home.reconfirmCoordinator}");
    // Reconfirm is offered exactly while a commit or restore left the coordinator recovering.
    expect(screen).toContain('props.coordinator?.status === "recovering"');
    expect(screen).toContain("Cancel switch");
    expect(screen).not.toContain("label={gt`Reconfirm coordinator`}");
    expect(screen).toContain("botSwitchMovesAllowed(");
    expect(screen).toContain("resolveBotReconfirmTargetEnvironmentId(");
    expect(screen).toContain("Pause Bot");
    expect(screen).toContain("Resume Bot");
  });

  it("clears every per-bot scratch state when the bot or environment changes", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    const reset = hook.slice(
      hook.indexOf("setSwitchGate({ preflight: null, switch: null });"),
      hook.indexOf("}, [environmentId, botId]);"),
    );
    for (const setter of [
      "setBot(null)",
      "setHomeChat(null)",
      "setItems([])",
      "setNow(null)",
      "setWaits([])",
      "setWorkers([])",
      "setActions([])",
      "setAutomations([])",
      "setConnectorAccounts([])",
      "setGroups([])",
      "setCoordinatorStatus(null)",
      "setSelectedGroupId(null)",
      "setSelectedGroupThreadId(null)",
      "setGroupThreads([])",
      "setGroupThreadsCursor(null)",
      "setGroupMessages([])",
      "setGroupMessagesHasMoreOlder(false)",
      "setGroupMessagesLoaded(false)",
      "setGroupMessagesAfterSequence(0)",
      "setGroupRunStop(null)",
      "setBackupManifest(null)",
      "setBackupVerification(null)",
      "setImportPlan(null)",
      "setImportApplyResult(null)",
    ]) {
      expect(reset).toContain(setter);
    }
  });

  it("shares one in-flight send per group message intent", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("const botGroupMessageSends = new Map<");
    expect(hook).toContain("const inFlight = botGroupMessageSends.get(inFlightKey);");
    expect(hook).toContain("if (inFlight !== undefined) return inFlight;");
    expect(hook).toContain("botGroupMessageSends.set(inFlightKey, pending);");
    expect(hook).toContain("botGroupMessageSends.delete(inFlightKey);");
  });
});

describe("backup create/verify and import plan/apply", () => {
  const manifest = {
    format: "t3-bot-backup" as const,
    manifestVersion: 1,
    createdAt: "2026-12-22T00:00:00.000Z",
    db: { path: "statev2.sqlite", sha256: "a".repeat(64), bytes: 4096, schemaVersion: 12 },
    blobs: [
      { sha256: "b".repeat(64), bytes: 10 },
      { sha256: "c".repeat(64), bytes: 20 },
    ],
    manifestDigest: "d".repeat(64),
  };

  it("summarizes a backup manifest with its digest, blob count and bytes", () => {
    expect(botBackupSummary(manifest)).toEqual({
      manifestDigest: "d".repeat(64),
      manifestVersion: 1,
      schemaVersion: 12,
      blobCount: 2,
      totalBytes: 4126,
      createdAt: "2026-12-22T00:00:00.000Z",
    });
    expect(
      botBackupVerificationSummary({
        backupDir: "/backups/one",
        manifest,
        dbPath: "/backups/one/statev2.sqlite",
      }),
    ).toEqual({
      manifestDigest: "d".repeat(64),
      manifestVersion: 1,
      schemaVersion: 12,
      blobCount: 2,
      totalBytes: 4126,
      createdAt: "2026-12-22T00:00:00.000Z",
      backupDir: "/backups/one",
      dbPath: "/backups/one/statev2.sqlite",
      verified: true,
    });
  });

  it("builds the exact backup and import payloads", () => {
    expect(buildBotBackupCreatePayload({ outputDir: " /backups/one " })).toEqual({
      ok: true,
      value: { outputDir: "/backups/one" },
    });
    expect(buildBotBackupCreatePayload({ outputDir: "  " })).toEqual({
      ok: false,
      message: "Enter a backup directory.",
    });
    expect(buildBotBackupVerifyPayload({ backupDir: " /backups/one " })).toEqual({
      ok: true,
      value: { backupDir: "/backups/one" },
    });
    expect(buildBotBackupVerifyPayload({ backupDir: "" })).toEqual({
      ok: false,
      message: "Enter a backup directory.",
    });
    expect(buildBotImportPlanPayload({ sourceDir: " /bots/alpha " })).toEqual({
      ok: true,
      value: { sourceDir: "/bots/alpha" },
    });
    expect(buildBotImportPlanPayload({ sourceDir: " " })).toEqual({
      ok: false,
      message: "Enter a bot directory to import from.",
    });
    expect(
      buildBotImportApplyPayload({ sourceDir: " /bots/alpha ", botId: ` ${BOT_ID} ` }),
    ).toEqual({ ok: true, value: { sourceDir: "/bots/alpha", botId: BOT_ID } });
    expect(buildBotImportApplyPayload({ sourceDir: "/bots/alpha", dryRun: true })).toEqual({
      ok: true,
      value: { sourceDir: "/bots/alpha", dryRun: true },
    });
  });

  it("summarizes an import plan and an apply result", () => {
    expect(
      botImportPlanSummary({
        sourceDir: "/bots/alpha",
        scannedAt: "2026-12-22T00:00:00.000Z",
        items: [
          { id: "soul", kind: "soul" },
          { id: "memory", kind: "memory" },
          { id: "skill-1", kind: "skill" },
          { id: "schedule-1", kind: "schedule" },
        ],
        excluded: [{ path: "statev2.sqlite", category: "chat_history" }],
        warnings: ["memory topic skipped"],
      }),
    ).toEqual({
      sourceDir: "/bots/alpha",
      scannedAt: "2026-12-22T00:00:00.000Z",
      itemCount: 4,
      scheduleCount: 1,
      fileCount: 3,
      excludedCount: 1,
      warningCount: 1,
      kinds: ["soul", "memory", "skill", "schedule"],
    });
    expect(
      botImportApplySummary({
        botId: String(BOT_ID),
        applied: [
          { id: "soul", kind: "soul", status: "imported" },
          { id: "memory", kind: "memory", status: "updated" },
        ],
        skipped: [{ id: "skill-1", kind: "skill", reason: "already_present" }],
        warnings: ["schedule disabled"],
      }),
    ).toEqual({
      botId: String(BOT_ID),
      appliedCount: 1,
      updatedCount: 1,
      skippedCount: 1,
      warningCount: 1,
    });
  });

  it("wires backup create/verify and import plan/apply through the real RPCs", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("client[BOT_WS_METHODS.backupCreate](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.backupVerify](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.importPlan](payload.value)");
    expect(hook).toContain("client[BOT_WS_METHODS.importApply](payload.value)");
    expect(hook).toContain("setBackupManifest(result.value)");
    expect(hook).toContain("setBackupVerification(result.value)");
    expect(hook).toContain("setImportPlan(result.value)");
    expect(hook).toContain("setImportApplyResult(result.value)");

    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("label={gt`Create backup`}");
    expect(screen).toContain("label={gt`Verify backup`}");
    expect(screen).toContain("label={gt`Preview import plan`}");
    expect(screen).toContain("label={gt`Apply import`}");
    expect(screen).toContain("onPlan={home.planImport}");
    expect(screen).toContain("onApply={home.applyImport}");
  });
});

describe("Orca bot create semantics", () => {
  it("sends modelSelection, purpose and the auto-detected time zone in one bots.create payload", () => {
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    };
    const wire = botCreateWireInput({
      name: "Release helper",
      mascot: "🦊",
      purpose: "Keeps releases moving and drafts release notes",
      modelSelection,
      defaultMachine: String(ENVIRONMENT_ID),
      projectIds: [String(ProjectId.make("project-1"))],
      timeZone: "Asia/Shanghai",
    });
    expect(wire.name).toBe("Release helper");
    expect(wire.mascot).toBe("🦊");
    expect(wire.projectIds).toEqual([ProjectId.make("project-1")]);
    expect(wire.defaultMachine).toBe(String(ENVIRONMENT_ID));
    expect(wire.modelSelection).toEqual(modelSelection);
    expect(wire.goal).toBe("Keeps releases moving and drafts release notes");
    expect(wire.timeZone).toBe("Asia/Shanghai");
    expect(wire.soulContent).toBe(
      "## Goal\nKeeps releases moving and drafts release notes\n\n## Time zone\nAsia/Shanghai",
    );

    const automatic = botCreateWireInput({ name: "Ops", purpose: "Watches deploys" });
    expect(automatic.timeZone).toBe(deviceTimeZone());
    expect(automatic.goal).toBe("Watches deploys");
    expect(automatic.soulContent).toContain(deviceTimeZone());
  });

  it("replaces the goal field with avatar, purpose, model, run on and collapsed advanced time zone", () => {
    const screen = NodeFS.readFileSync(new URL("./BotCreateScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("BOT_MASCOT_CHOICES");
    expect(screen).toContain("Purpose");
    expect(screen).toContain("What is this bot responsible for? You can change it later.");
    expect(screen).toContain(
      "Start with just a name and purpose, without preset skills or schedules.",
    );
    expect(screen).toContain("modelSelection");
    expect(screen).toContain("Run on");
    expect(screen).toContain("Project");
    expect(screen).toContain("useState(false)");
    expect(screen).toContain("deviceTimeZone()");
    expect(screen).toContain("setShowAdvanced");
    expect(screen).toContain("border border-primary");
    expect(screen).not.toContain("border-2 border-primary");
    expect(screen).toContain("selectTemplate");
    expect(screen).toContain("botTemplatePrefill(");
    expect(screen).toContain("botCreateDisabled(");
    expect(screen).toContain("onSelect={selectTemplate}");
    // The template picker sits above the form card.
    expect(screen.indexOf("Search templates")).toBeLessThan(screen.indexOf("Bot name"));
    expect(screen).not.toContain("Who is this bot & what is it responsible for?");
    expect(screen).not.toContain("What should this bot look after?");
    expect(screen).not.toContain("Goal and time zone are saved when the bot is created.");
  });
});

describe("Orca machine switcher and chat-first mobile navigation", () => {
  it("uses one-step bots.switch.move with only user-impacting notices", () => {
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("Run on");
    expect(screen).toContain("active workers may be interrupted");
    expect(screen).toContain("Confirm on");
    expect(screen).toContain("onReconfirm={home.reconfirmCoordinator}");
    expect(screen).not.toContain("label={gt`Preflight`}");
    expect(screen).not.toContain("label={gt`Initiate switch`}");
    expect(screen).not.toContain("label={gt`Commit switch`}");
  });

  it("orders workers by native runStatus, never controlState", () => {
    const makeWorker = (
      id: string,
      runStatus: string,
      controlState: "bot_managed" | "user_taken_over" | "user_owned",
    ) =>
      botWorkerSummaryFromView({
        botId: String(BOT_ID),
        workerEnvironmentId: String(ENVIRONMENT_ID),
        workerThreadId: id,
        bindingId: "binding-1",
        updatedAt: SNAPSHOT_TIMESTAMP,
        control: { state: controlState, controlVersion: 1 },
        runStatus,
      })!;
    const workers = [
      makeWorker("done", "completed", "bot_managed"),
      makeWorker("running-taken", "running", "user_taken_over"),
      makeWorker("waiting", "waiting", "user_owned"),
      makeWorker("failed", "failed", "bot_managed"),
    ];
    expect(activeBotWorkers(workers).map((worker) => String(worker.threadId))).toEqual([
      "running-taken",
      "waiting",
    ]);
    expect(sortBotWorkersForProgress(workers).map((worker) => String(worker.threadId))).toEqual([
      "running-taken",
      "failed",
      "waiting",
      "done",
    ]);
    expect(botWorkerStage("running")).toBe("running");
    expect(botWorkerStage("waiting")).toBe("waiting");
    expect(botWorkerStage("completed")).toBe("done");
    expect(botWorkerStage("failed")).toBe("needs_attention");
    expect(botWorkerStage("idle")).toBe("waiting");
  });

  it("maps needs and machines to plain language", () => {
    expect(botNeedFallbackTitle("decision")).toBe("Decision needed");
    expect(botNeedFallbackTitle("approval")).toBe("Approval needed");
    expect(botNeedFallbackTitle("owner-action")).toBe("Action needed");
    expect(botNeedFallbackTitle("waiting-chat")).toBe("Waiting for you");
    expect(botNeedFallbackTitle("connector-sign-in")).toBe("Sign-in needed");
    expect(botNeedWaitId("wait:wait-1")).toBe("wait-1");
    expect(botNeedWaitId("item:item-1")).toBeNull();
    expect(
      botMachineLabel(
        [{ environmentId: String(ENVIRONMENT_ID), environmentLabel: "Studio Mac" }],
        String(ENVIRONMENT_ID),
        "Unknown machine",
      ),
    ).toBe("Studio Mac");
    expect(botMachineLabel([], String(ENVIRONMENT_ID), "Unknown machine")).toBe("Unknown machine");
  });

  it("opens a bot's bound native thread directly from BotStrip with an explicit info fallback", () => {
    const strip = NodeFS.readFileSync(new URL("./BotStrip.tsx", import.meta.url), "utf8");
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(strip).toContain("const openThread = useOpenThread();");
    expect(strip).toContain("resolveBotHomeThreadTarget(environmentId, bot.id)");
    expect(strip).toContain("Bot info and settings for");
    expect(strip).toContain("openBotHome(bot)");
    expect(hook).toContain("export async function resolveBotHomeThreadTarget");
    expect(hook).toContain("const home = botChatThreadState(result.value.homeChat)");
    expect(hook).toContain('home.locationState === "ready" ? home.target : null');
    expect(hook).toContain("if (!acceptBotHomeResult(requestToken)) return null;");
  });

  it("removes developer jargon from primary mobile surfaces", () => {
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    for (const jargon of [
      "need.kind",
      "Upsert a wait",
      "Wait kind",
      "Wait ID",
      "Operation → action → command → run",
      "Sent as the owner",
      "Replies:",
      "label={gt`Preflight`}",
      "Initiate switch",
      "Commit switch",
    ]) {
      expect(screen).not.toContain(jargon);
    }
    expect(screen).toContain("Needs you");
    expect(screen).toContain("In progress");
    expect(screen).toContain("Waiting");
    expect(screen).toContain("Chats & Groups");
    expect(screen).toContain("Settings & Diagnostics");
    expect(screen).toContain("Run on");
  });
});

describe("bot summaries and change sync", () => {
  it("loads real needs-you and working counts from bots.summaries.list", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("BOT_WS_METHODS.summariesList");
    expect(hook).toContain("botSummaryFromRecord(summary.bot, summary.now)");
    expect(hook).not.toContain("client[BOT_WS_METHODS.list]({})");

    const summary = botSummaryFromRecord(
      {
        botId: String(BOT_ID),
        name: "Wire bot",
        status: "active",
        templateId: null,
        mascot: null,
        createdAt: SNAPSHOT_TIMESTAMP,
        updatedAt: SNAPSHOT_TIMESTAMP,
      },
      { needsYou: 2, working: 3 },
    );
    expect(summary).toMatchObject({ needsYou: 2, working: 3 });
  });

  it("auto-clears an answered wait after another device changes it", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(ENVIRONMENT_ID);
    guard.observeSnapshotSeq(4);
    let activeWaits = ["wait-1"];
    let needsYou = 1;
    const sync = createBotChangesSync({
      invoke: async () => ({
        latestSeq: 5,
        changes: [
          {
            seq: 5,
            resourceKind: "wait",
            resourceId: "wait-1",
            botId: BOT_ID,
            version: 2,
            deleted: false,
            createdAt: SNAPSHOT_TIMESTAMP,
          },
        ],
        resetRequired: false,
      }),
      guard,
      getScope: () => ({ environmentId: ENVIRONMENT_ID, selectedBotId: BOT_ID }),
      onRelevantChanges: (changes) => {
        if (changes.some((change) => change.resourceKind === "wait")) {
          activeWaits = activeWaits.filter((id) => id !== "wait-1");
          needsYou = 0;
        }
      },
      onResetRequired: () => undefined,
    });
    sync.observeSnapshotSeq(4);
    const result = await sync.pollNow();
    expect(result.resetRequired).toBe(false);
    expect(result.relevant.map((change) => change.resourceKind)).toEqual(["wait"]);
    expect(activeWaits).toEqual([]);
    expect(needsYou).toBe(0);
    expect(sync.getCursor()).toBe(5);
    expect(guard.latestSeq()).toBe(5);

    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("createBotChangesSync({");
    expect(hook).toContain("guard: botHomeGuard");
    expect(hook).toContain("client[BOT_WS_METHODS.changesList]");
    expect(hook).toContain("observeBotSnapshotSeq(snapshot.changeSeq)");
    expect(hook).toContain("retainBotChangesSync()");
    expect(botChangeTouchesBot({ resourceKind: "wait", botId: BOT_ID }, String(BOT_ID))).toBe(true);
  });

  it("offers an explicit Home re-bind from the bot screen instead of leaving the record unreachable", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("client[BOT_WS_METHODS.homeAuthorityRebind]");
    expect(hook).toContain("buildBotHomeAuthorityRebindDraft(");
    expect(hook).toContain("setHomeAuthorityRebind(result.value);");
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("HomeAuthorityCard");
    expect(screen).toContain(
      "useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope)",
    );
    expect(screen).toContain("home.rebindHomeAuthority");
    expect(screen).toContain("isBotHomeAuthorityMismatchText");
  });

  it("prefers the structured recordedHomeMachineId over regex fallback", () => {
    const mismatch =
      "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.";
    expect(preferredRecordedHomeMachineId("machine-recorded", mismatch)).toBe("machine-recorded");
    expect(preferredRecordedHomeMachineId(null, mismatch)).toBe("machine-old");
    expect(preferredRecordedHomeMachineId("  ", mismatch)).toBe("machine-old");
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain(
      "preferredRecordedHomeMachineId(props.recordedHomeMachineId, props.mismatchText)",
    );
    expect(screen).toContain("recordedHomeMachineId={");
  });

  it("maps active workers to their stop targets and keeps dispatched remote workers stoppable", () => {
    const localView: BotWorkerViewLike = {
      botId: String(BOT_ID),
      workerEnvironmentId: String(ENVIRONMENT_ID),
      workerThreadId: String(THREAD_ID),
      bindingId: "binding-local",
      updatedAt: "2026-12-22T00:00:00.000Z",
      control: { state: "bot_managed", controlVersion: 1 },
      runStatus: "running",
      latestRunId: "run-local",
    };
    const remoteThreadId = ThreadId.make("thread-remote");
    const remoteView: BotWorkerViewLike = {
      botId: String(BOT_ID),
      workerEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      workerThreadId: String(remoteThreadId),
      bindingId: "binding-remote",
      updatedAt: "2026-12-22T00:00:00.000Z",
      control: { state: "bot_managed", controlVersion: 1 },
      runStatus: "running",
      latestRunId: "run-remote",
    };
    const finishedView: BotWorkerViewLike = {
      ...localView,
      runStatus: "completed",
      latestRunId: "run-done",
    };
    const summaries = botWorkerSummariesFromViews([localView, remoteView, finishedView]);
    expect(activeBotWorkers(summaries).map((worker) => String(worker.threadId))).toEqual([
      String(THREAD_ID),
      String(remoteThreadId),
    ]);
    expect(botWorkerLatestRunId(remoteView)).toBe("run-remote");
    expect(botWorkerRunStatusFromView(finishedView)).toBe("completed");
    expect(botWorkerBindingsFromViews([localView, remoteView])).toEqual({
      [`${String(ENVIRONMENT_ID)}:${String(THREAD_ID)}`]: "binding-local",
      [`${String(OTHER_ENVIRONMENT_ID)}:${String(remoteThreadId)}`]: "binding-remote",
    });
  });

  it("shows pending Home writes in the Bot memory UI with retry, conflict and abandon exits", () => {
    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    expect(hook).toContain("botHomeWriteIntentsList(client, { botId })");
    expect(hook).toContain("botHomeWriteIntentRetry(client, { botId, intentId })");
    expect(hook).toContain("botHomeWriteIntentAbandon(client, { botId, intentId })");
    expect(hook).toContain("botHomeWriteIntentsList(client, { botId, includeClosed: true })");
    expect(hook).toContain("openBotHomeWriteIntents(");
    expect(hook).toContain("closedBotHomeWriteIntents(");
    expect(hook).toContain("setHomeWriteIntents(");
    expect(hook).toContain("setClosedHomeWriteIntents(");
    expect(hook).toContain("homeWriteIntents,");
    expect(hook).toContain("closedHomeWriteIntents,");
    expect(hook).toContain("retryHomeWriteIntent,");
    expect(hook).toContain("abandonHomeWriteIntent,");
    expect(hook).toContain("loadClosedHomeWriteIntents,");

    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toMatch(/<MemoryCard[\s\S]*?<HomeWriteIntentsCard/);
    expect(screen).toContain("intents={home.homeWriteIntents}");
    expect(screen).toContain("closedIntents={home.closedHomeWriteIntents}");
    expect(screen).toContain("onRetry={home.retryHomeWriteIntent}");
    expect(screen).toContain("onAbandon={home.abandonHomeWriteIntent}");
    expect(screen).toContain("onLoadClosed={home.loadClosedHomeWriteIntents}");
    expect(screen).toContain("Home was not overwritten");
    expect(screen).toContain("botHomeWriteIntentConflictReasonBody");
    expect(screen).toContain("botHomeWriteIntentAbandonCopy");
    expect(screen).toContain("botHomeWriteIntentAbandonReasonNotice");
    expect(screen).toContain("botHomeWriteIntentCommittedRevisionLabel");
    expect(screen).toContain("botHomeWriteIntentUnverifiedCommitNotice");
    expect(screen).toContain("clientRequestId");
    expect(screen).toContain("setActionError(result.error.message)");
    expect(screen).not.toContain("Overwrite Home");

    const card = screen.slice(
      screen.indexOf("function HomeWriteIntentsCard"),
      screen.indexOf("function UndeliveredResultsCard"),
    );
    expect(card).toContain(
      "useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope)",
    );
    expect(card).not.toContain('size="compact"');
    expect(card).toContain("Dialog.confirm({");

    // The recently closed section is read-only: no retry or abandon exits, but it keeps the
    // unverified warning, the committed revision and the owner-abandon explanation.
    const closedStart = card.indexOf("Recently closed");
    expect(closedStart).toBeGreaterThan(-1);
    const closedCard = card.slice(closedStart);
    expect(closedCard).toContain("botHomeWriteIntentUnverifiedCommitNotice");
    expect(closedCard).toContain("botHomeWriteIntentCommittedRevisionLabel");
    expect(closedCard).toContain("botHomeWriteIntentAbandonReasonNotice");
    expect(closedCard).not.toContain("botHomeWriteIntentRetryLabel");
    expect(closedCard).not.toContain("botHomeWriteIntentAbandonLabel");
    expect(closedCard).not.toContain("props.onRetry");
    expect(closedCard).not.toContain("props.onAbandon");
    expect(closedCard).not.toContain("confirmAbandon");
    expect(closedCard).not.toContain("void retry(");

    expect(botHomeWriteIntentConflictReasonBody("latest is 3")).toContain("both versions are kept");
    expect(botHomeWriteIntentConflictReasonBody("latest is 3")).toContain("not overwritten");
    const abandonCopy = botHomeWriteIntentAbandonCopy();
    expect(abandonCopy).toContain("only stops retries");
    expect(abandonCopy).toContain("cannot change or undo");
    expect(abandonCopy).not.toMatch(/\b(restore|revert|roll back)\b/i);
  });

  it("paginates persisted group threads and messages across earlier and after pages", () => {
    const loaded = [
      { id: "m-5", sequence: 5 },
      { id: "m-6", sequence: 6 },
    ];
    const earlier = [
      { id: "m-3", sequence: 3 },
      { id: "m-4", sequence: 4 },
    ];
    const after = [{ id: "m-7", sequence: 7 }];
    const withEarlier = mergeBotGroupMessages(loaded, earlier);
    expect(withEarlier.map((message) => message.sequence)).toEqual([3, 4, 5, 6]);
    expect(botGroupEarliestSequence(withEarlier)).toBe(3);
    expect(botGroupLatestSequence(withEarlier)).toBe(6);
    const withAfter = mergeBotGroupMessages([...withEarlier, { id: "m-7", sequence: 7 }], after);
    expect(withAfter.map((message) => message.sequence)).toEqual([3, 4, 5, 6, 7]);
    expect(
      mergeBotGroupMessages(withAfter, [
        { id: "m-7", sequence: 7 },
        { id: "m-8", sequence: 8 },
      ]).map((message) => message.id),
    ).toEqual(["m-3", "m-4", "m-5", "m-6", "m-7", "m-8"]);

    const hook = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
    for (const token of [
      "client[BOT_WS_METHODS.groupsThreadsList]",
      "client[BOT_WS_METHODS.groupsMessagesList]",
      "beforeSequence",
      "afterSequence",
      "setGroupThreads(result.value.threads)",
      "setSelectedGroupThreadId(result.value.threads[0]?.id ?? null)",
      "setGroupMessages(result.value.messages)",
      "loadEarlierGroupMessages",
      "loadMoreGroupThreads",
    ]) {
      expect(hook).toContain(token);
    }
    const screen = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
    expect(screen).toContain("Load earlier");
    expect(screen).toContain("More threads");
    expect(screen).toContain("home.loadMoreGroupThreads");
    expect(screen).toContain("home.loadEarlierGroupMessages");
    expect(screen).not.toContain("groupRoute");
  });
});

describe("R3 mobile bot regression guards", () => {
  const hookSource = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
  const screenSource = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
  const createSource = NodeFS.readFileSync(
    new URL("./BotCreateScreen.tsx", import.meta.url),
    "utf8",
  );
  const stripSource = NodeFS.readFileSync(new URL("./BotStrip.tsx", import.meta.url), "utf8");

  const hookFunction = (declaration: string): string => {
    const start = hookSource.indexOf(declaration);
    expect(start).toBeGreaterThan(-1);
    const end = hookSource.indexOf("\n  };\n", start);
    expect(end).toBeGreaterThan(start);
    return hookSource.slice(start, end);
  };

  it("advances the group poll cursor to nextAfterSequence and drains hasMoreNewer", () => {
    expect(nextBotGroupAfterSequence({ nextAfterSequence: 7 })).toBe(7);
    expect(nextBotGroupAfterSequence({ nextAfterSequence: 12 })).toBe(12);
    expect(hookSource).toContain("nextBotGroupAfterSequence(page)");
    expect(hookSource).toContain("hasMoreNewer");
    expect(hookSource).toContain("afterSequence: cursor");
    expect(hookSource).toContain("setGroupMessagesHasMoreOlder(result.value.hasMoreOlder)");
    expect(hookSource).not.toContain("Math.max(page.latestSequence");
    expect(hookSource).not.toContain("setGroupMessagesLatestSequence");
    expect(screenSource).toContain("messagesHasMoreOlder");
    expect(screenSource).not.toContain("messagesHasMore={");
  });

  it("guards group thread, earlier-page and send state updates with the captured scope token", () => {
    const scope = { environmentId: "env-1", groupId: "group-1", threadId: "thread-1" };
    expect(botGroupScopeMatches(scope, scope)).toBe(true);
    expect(botGroupScopeMatches(scope, { ...scope, groupId: "group-2" })).toBe(false);
    expect(botGroupScopeMatches(scope, { ...scope, threadId: "thread-2" })).toBe(false);
    expect(botGroupScopeMatches(scope, { ...scope, environmentId: "env-2" })).toBe(false);
    expect(
      botGroupScopeMatches({ environmentId: null, groupId: null, threadId: null }, scope),
    ).toBe(false);
    expect(hookSource).toContain("activeGroupScopeRef");
    for (const declaration of [
      "const loadMoreGroupThreads = async",
      "const loadEarlierGroupMessages = async",
      "const sendGroupMessageOnce = async",
    ]) {
      const body = hookFunction(declaration);
      const scopeAt = body.indexOf("const scope: BotGroupScopeToken");
      const awaitAt = body.indexOf("await runBotAction");
      const guardAt = body.indexOf("botGroupScopeMatches(activeGroupScopeRef.current, scope)");
      expect(scopeAt).toBeGreaterThan(-1);
      expect(awaitAt).toBeGreaterThan(scopeAt);
      expect(guardAt).toBeGreaterThan(awaitAt);
    }
  });

  it("resolves recovery sentinels to a real environment before reconfirming", () => {
    expect(isBotSentinelMachineId("restore-pending")).toBe(true);
    expect(isBotSentinelMachineId("revoked-superseded")).toBe(true);
    expect(isBotSentinelMachineId("environment:test")).toBe(false);
    expect(
      resolveBotReconfirmTargetEnvironmentId({
        activeMachineId: "restore-pending",
        localEnvironmentId: String(ENVIRONMENT_ID),
      }),
    ).toBe(String(ENVIRONMENT_ID));
    expect(
      resolveBotReconfirmTargetEnvironmentId({
        activeMachineId: "revoked-superseded",
        localEnvironmentId: null,
        selectedTargetEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      }),
    ).toBe(String(OTHER_ENVIRONMENT_ID));
    expect(
      resolveBotReconfirmTargetEnvironmentId({
        activeMachineId: "restore-pending",
        localEnvironmentId: null,
      }),
    ).toBeNull();
    expect(
      resolveBotReconfirmTargetEnvironmentId({
        activeMachineId: String(ENVIRONMENT_ID),
        localEnvironmentId: String(OTHER_ENVIRONMENT_ID),
      }),
    ).toBe(String(ENVIRONMENT_ID));

    expect(botSwitchMovesAllowed(null)).toBe(true);
    expect(botSwitchMovesAllowed({ status: "active" })).toBe(true);
    expect(botSwitchMovesAllowed({ status: "recovering" })).toBe(false);
    expect(botSwitchMovesAllowed({ status: "paused_switching" })).toBe(false);

    const reconfirm = hookFunction("const reconfirmCoordinator = async");
    expect(reconfirm).toContain("resolveBotReconfirmTargetEnvironmentId(");
    expect(reconfirm).toContain('target ?? ""');
    expect(reconfirm).not.toContain("restore-pending");
    expect(reconfirm).not.toContain("revoked-superseded");
    expect(hookSource).not.toContain("restore-pending");
    expect(screenSource).not.toContain("restore-pending");
    expect(screenSource).toContain("resolveBotReconfirmTargetEnvironmentId(");
    expect(screenSource).toContain("botSwitchMovesAllowed(");
    expect(screenSource).toContain("onCancelSwitch={home.cancelSwitch}");
    expect(screenSource).toContain("onSetStatus={home.setBotStatus}");
    expect(hookSource).toContain("client[BOT_WS_METHODS.update]");
  });

  it("resets every bot-scoped field in useBotHome when botId or environment changes", () => {
    const start = hookSource.indexOf("groupMessagesAfterSequenceRef.current = 0;");
    expect(start).toBeGreaterThan(-1);
    const reset = hookSource.slice(start, hookSource.indexOf("}, [environmentId, botId]);", start));
    for (const setter of [
      "setBot(null)",
      "setHomeChat(null)",
      "setItems([])",
      "setNow(null)",
      "setSideChats([])",
      "setComments({})",
      "setWaits([])",
      "setThreadControl(null)",
      "setWorkers([])",
      "setWorkerBindings({})",
      "setActions([])",
      "setAutomations([])",
      "setConnectorAccounts([])",
      "setGroups([])",
      "setCoordinatorStatus(null)",
      "setGroupMessagesHasMoreOlder(false)",
      "setGroupMessagesAfterSequence(0)",
    ]) {
      expect(reset).toContain(setter);
    }
  });

  it("branches approval waits into Approve/Reject and keeps other answers progressive", () => {
    expect(botIsApprovalWaitKind("approval")).toBe(true);
    expect(botIsApprovalWaitKind("connector_sign_in")).toBe(false);
    expect(botIsApprovalWaitKind("decision")).toBe(false);
    const sorted = sortBotNeedsApprovalFirst([
      { id: "question", kind: "decision" },
      { id: "sign-in", kind: "connector_sign_in" },
      { id: "approval", kind: "approval" },
    ]);
    expect(sorted.map((need) => need.id)).toEqual(["approval", "question", "sign-in"]);

    const waitRow = screenSource.slice(
      screenSource.indexOf("function WaitAnswerRow"),
      screenSource.indexOf("function NeedsYouSection"),
    );
    expect(waitRow).toContain("const isApproval = botIsApprovalWaitKind(props.kind);");
    const approvalBranchStart = waitRow.indexOf("{isApproval ? (");
    const nonApprovalBranchStart = waitRow.indexOf(") : (", approvalBranchStart);
    expect(approvalBranchStart).toBeGreaterThan(-1);
    expect(nonApprovalBranchStart).toBeGreaterThan(approvalBranchStart);
    const approvalBranch = waitRow.slice(approvalBranchStart, nonApprovalBranchStart);
    expect(approvalBranch).toContain("label={gt`Approve`}");
    expect(approvalBranch).toContain("label={gt`Reject`}");
    expect(approvalBranch).not.toContain("AppTextInput");
    const nonApprovalBranch = waitRow.slice(nonApprovalBranchStart);
    expect(nonApprovalBranch).toContain("showAnswerInput");
    expect(nonApprovalBranch).toContain("gt`Answer`");
    expect(nonApprovalBranch).not.toContain("label={gt`Approve`}");
    expect(nonApprovalBranch).not.toContain("label={gt`Reject`}");
    expect(screenSource).toContain("sortBotNeedsApprovalFirst(props.now?.needs ?? [])");
    expect(screenSource).toContain("botWorkerRunStatusLabel(props.worker.status)");
    expect(screenSource).not.toContain("{gt`Worker`}");
  });

  it("gates create on name or template and prefills untouched template fields", () => {
    expect(
      botCreateDisabled({ name: " ", templateId: null, creating: false, templatesDisabled: false }),
    ).toBe(true);
    expect(
      botCreateDisabled({
        name: "Ops",
        templateId: null,
        creating: false,
        templatesDisabled: false,
      }),
    ).toBe(false);
    expect(
      botCreateDisabled({
        name: "",
        templateId: "dependency-updates",
        creating: false,
        templatesDisabled: false,
      }),
    ).toBe(false);
    expect(
      botCreateDisabled({
        name: "Ops",
        templateId: null,
        creating: true,
        templatesDisabled: false,
      }),
    ).toBe(true);
    expect(
      botCreateDisabled({
        name: "Ops",
        templateId: null,
        creating: false,
        templatesDisabled: true,
      }),
    ).toBe(true);

    const template = {
      name: "Dependency updates",
      mascot: "fox",
      line: "Keeps dependencies current",
    };
    expect(botTemplatePrefill(template, { name: false, mascot: false, purpose: false })).toEqual({
      name: "Dependency updates",
      mascot: "fox",
      purpose: "Keeps dependencies current",
    });
    expect(botTemplatePrefill(template, { name: true, mascot: false, purpose: true })).toEqual({
      mascot: "fox",
    });
    expect(botTemplatePrefill(null, { name: false, mascot: false, purpose: false })).toEqual({
      name: "",
      mascot: null,
      purpose: "",
    });
    expect(createSource).toContain("const createBlocked = botCreateDisabled({");
    expect(createSource).toContain("disabled={createBlocked}");
    expect(createSource).toContain("onSelect={selectTemplate}");
    expect(createSource).toContain("botTemplatePrefill(nextTemplate,");
  });

  it("uses shared status copy, safe recovery UI and calmer secondary styling", () => {
    expect(screenSource).toContain("botItemStatusLabel(props.item.status)");
    expect(screenSource).toContain("title: botItemStatusLabel(status)");
    expect(screenSource).toContain("botConnectorStatusLabel(account.status)");
    expect(screenSource).toContain("botActionStatusLabel(action.status)");
    expect(screenSource).toContain("botWaitKindLabel(props.kind)");
    expect(screenSource).not.toContain("function itemStatusLabel");
    expect(screenSource).not.toContain("function actionStatusLabel");
    expect(screenSource).not.toContain("function connectorStatusLabel");
    expect(screenSource).toContain("sortBotWorkersForProgress(activeBotWorkers(props.workers))");
    expect(screenSource).toContain("defaultAutomationTimeZone()");
    expect(screenSource).not.toContain("Asia/Shanghai");
    expect(screenSource).toContain(
      'label={gt`Stop replies`}\n                  size="compact"\n                  tone="secondary"',
    );
    expect(screenSource).toContain("min-h-11 flex-row items-center gap-1 rounded-full bg-subtle");
    expect(screenSource).toContain("botImportApplyReady(props.plan, sourceDir)");
    expect(screenSource).toContain("connectorPlatformLabel(account.platform, gt)");
    expect(screenSource).not.toContain("(expected v");
    expect(screenSource).not.toContain("${{ kind: revision.kind }}");
    expect(screenSource).not.toContain("Home files with revisioned writes and undo");
    expect(createSource).toContain("Purpose");
    expect(stripSource).toContain("border-warning-border bg-warning");
    expect(stripSource).toContain("props.bot.needsYou > 0");
    expect(stripSource).toContain(": props.bot.name;");
    expect(defaultAutomationTimeZone().length).toBeGreaterThan(0);
    expect(botImportApplyReady({ sourceDir: "/bots/alpha" }, " /bots/alpha ")).toBe(true);
    expect(botImportApplyReady({ sourceDir: "/bots/alpha" }, "/bots/beta")).toBe(false);
    expect(botImportApplyReady(null, "/bots/alpha")).toBe(false);
  });
});

describe("R4 visual schedules, proactive upkeep, write-only credentials and folders", () => {
  const hookSource = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
  const logicSource = NodeFS.readFileSync(new URL("./botLogic.ts", import.meta.url), "utf8");
  const screenSource = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
  const stripSource = NodeFS.readFileSync(new URL("./BotStrip.tsx", import.meta.url), "utf8");

  it("parses stored schedules into visual drafts and back without losing the expression", () => {
    const daily = botScheduleDraftFromSchedule("30 7 * * *");
    expect(daily).toMatchObject({ kind: "daily", hour: "07", minute: "30" });
    expect(botScheduleDraftToExpression(daily)).toEqual({ ok: true, value: "30 7 * * *" });

    const weekdays = botScheduleDraftFromSchedule("0 9 * * 1-5");
    expect(weekdays).toMatchObject({ kind: "weekdays", hour: "09", minute: "00" });
    expect(botScheduleDraftToExpression(weekdays)).toEqual({ ok: true, value: "0 9 * * 1-5" });

    const weekly = botScheduleDraftFromSchedule("30 8 * * 1,3,5");
    expect(weekly).toMatchObject({
      kind: "weekly",
      hour: "08",
      minute: "30",
      days: [1, 3, 5],
    });
    expect(botScheduleDraftToExpression(weekly)).toEqual({ ok: true, value: "30 8 * * 1,3,5" });

    const hourly = botScheduleDraftFromSchedule("0 */6 * * *");
    expect(hourly).toMatchObject({ kind: "hourly", everyHours: "6" });
    expect(botScheduleDraftToExpression(hourly)).toEqual({ ok: true, value: "0 */6 * * *" });

    const event = botScheduleDraftFromSchedule("event:pr.changed");
    expect(event).toMatchObject({ kind: "event", eventSource: "pr.changed" });
    expect(botScheduleDraftToExpression(event)).toEqual({
      ok: true,
      value: "event:pr.changed",
    });

    const exotic = botScheduleDraftFromSchedule("0 0 1 * *");
    expect(exotic).toMatchObject({ kind: "custom", custom: "0 0 1 * *" });
    expect(botScheduleDraftToExpression(exotic)).toEqual({ ok: true, value: "0 0 1 * *" });
  });

  it("defaults empty schedules and keeps event automations on the event preset", () => {
    expect(defaultBotScheduleDraft()).toMatchObject({ kind: "daily", hour: "09", minute: "00" });
    expect(botScheduleDraftFromSchedule("")).toEqual(defaultBotScheduleDraft());
    expect(botScheduleDraftFromSchedule(null)).toEqual(defaultBotScheduleDraft());
    expect(botScheduleDraftFromAutomation({ schedule: null, eventSource: " ci " })).toMatchObject({
      kind: "event",
      eventSource: "ci",
    });
    expect(
      botScheduleDraftFromAutomation({ schedule: "0 9 * * 1-5", eventSource: "ci" }),
    ).toMatchObject({ kind: "weekdays" });
  });

  it("rejects incomplete drafts and humanizes every schedule label in plain language", () => {
    expect(
      botScheduleDraftToExpression({ ...defaultBotScheduleDraft(), hour: "24" }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({ ...defaultBotScheduleDraft(), minute: "60" }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({
        ...defaultBotScheduleDraft(),
        kind: "weekly",
        days: [],
      }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({
        ...defaultBotScheduleDraft(),
        kind: "hourly",
        everyHours: "0",
      }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({
        ...defaultBotScheduleDraft(),
        kind: "event",
        eventSource: " ",
      }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({ ...defaultBotScheduleDraft(), kind: "custom", custom: " " }),
    ).toMatchObject({ ok: false });

    expect(
      botScheduleDraftPreview({ ...defaultBotScheduleDraft(), hour: "09", minute: "05" }),
    ).toBe("Every day at 9:05 AM");
    expect(botScheduleDraftPreview({ ...defaultBotScheduleDraft(), hour: "9", minute: "5" })).toBe(
      "Every day at 9:05 AM",
    );
    expect(humanizeBotSchedule("0 9 * * 1-5")).toBe("Weekdays at 9:00 AM");
    expect(humanizeBotSchedule("0 */6 * * *")).toBe("Every 6 hours");
    expect(humanizeBotSchedule("event:pr.changed")).toBe("When PR changes");
    expect(humanizeBotSchedule("event:ci")).toBe("When CI changes");
    expect(humanizeBotSchedule("0 9 * * *")).toContain("Every day at 9:00 AM");

    expect(logicSource).toContain("parseScheduleToPreset(trimmed, kind)");
    expect(logicSource).toContain("schedulePresetToCron(");
    expect(logicSource).toContain("humanizeBotSchedule(");
    expect(screenSource).toContain("humanizeBotSchedule(");
    expect(screenSource).toContain("SchedulePresetPicker");
    expect(screenSource).toContain("defaultBotScheduleDraft()");
    expect(screenSource).toContain("botScheduleDraftFromAutomation(automation)");
    expect(screenSource).toContain("botScheduleDraftToExpression(scheduleDraft)");
    expect(screenSource).not.toContain("Schedule, such as 0 9 * * *");
    for (const label of [
      "Daily",
      "Weekdays",
      "Weekly",
      "Every N hours",
      "Event",
      "Custom",
      "Advanced",
    ]) {
      expect(screenSource).toContain(label);
    }
    expect(screenSource).not.toContain("label={gt`Hourly`}");
  });

  it("builds proactive save payloads and validates their schedules", () => {
    const valid = buildBotProactiveSavePayload({
      botId: " bot-1 ",
      lookAround: { enabled: true, schedule: " 0 9 * * * ", focus: "  PRs and reviews " },
      tidyUp: { enabled: true, schedule: " 0 3 * * * " },
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value).toMatchObject({ botId: BOT_ID });
      expect(valid.value.lookAround).toEqual({
        enabled: true,
        schedule: "0 9 * * *",
        focus: "PRs and reviews",
      });
      expect(valid.value.tidyUp).toEqual({ enabled: true, schedule: "0 3 * * *" });
    }
    expect(
      buildBotProactiveSavePayload({
        botId: " ",
        tidyUp: { enabled: true, schedule: "0 3 * * *" },
      }),
    ).toMatchObject({ ok: false });
    expect(
      buildBotProactiveSavePayload({
        botId: "bot-1",
        lookAround: { enabled: true, schedule: " ", focus: "" },
      }),
    ).toMatchObject({ ok: false });
    expect(
      buildBotProactiveSavePayload({ botId: "bot-1", tidyUp: { enabled: false, schedule: " " } }),
    ).toMatchObject({ ok: false });
  });

  it("reads the tidy revision from the run context and validates undo payloads", () => {
    expect(tidyRevisionIdFromRun({ trigger: "tidy-up", context: { revision: 7 } })).toBe(7);
    expect(
      tidyRevisionIdFromRun({ trigger: "manual", context: { kind: "tidy-up", revision: 4 } }),
    ).toBe(4);
    expect(
      tidyRevisionIdFromRun({ trigger: "tidy-up", context: { revision: 7, changed: false } }),
    ).toBeNull();
    expect(tidyRevisionIdFromRun({ trigger: "look-around", context: { revision: 7 } })).toBeNull();
    expect(tidyRevisionIdFromRun(null)).toBeNull();
    expect(tidyRevisionIdFromRun({ trigger: "tidy-up", context: { revision: 0 } })).toBeNull();

    const undo = buildBotTidyUpUndoPayload({ botId: " bot-1 ", revisionId: 7 });
    expect(undo.ok).toBe(true);
    if (undo.ok) {
      expect(undo.value.botId).toBe(BOT_ID);
      expect(undo.value.revisionId).toBe(7);
    }
    expect(buildBotTidyUpUndoPayload({ botId: "bot-1", revisionId: 0 })).toMatchObject({
      ok: false,
    });
    expect(buildBotTidyUpUndoPayload({ botId: "", revisionId: 3 })).toMatchObject({ ok: false });
  });

  it("keeps only open suggestions visible and removes settled ones", () => {
    const rows = [
      { suggestionId: "s1", status: "open" as const },
      { suggestionId: "s2", status: "accepted" as const },
      { suggestionId: "s3", status: "open" as const },
    ];
    expect(openBotSuggestions(rows).map((row) => row.suggestionId)).toEqual(["s1", "s3"]);
    expect(removeBotSuggestion(rows, "s1").map((row) => row.suggestionId)).toEqual(["s2", "s3"]);
  });

  it("wires all ten new RPCs plus suggestions, proactive upkeep and undo in the screen", () => {
    for (const method of [
      "proactiveGet",
      "proactiveSave",
      "proactiveRunNow",
      "suggestionsList",
      "suggestionsAccept",
      "suggestionsDismiss",
      "tidyUpUndo",
      "foldersList",
      "foldersUpsert",
      "foldersDelete",
    ]) {
      expect(hookSource).toContain(`client[BOT_WS_METHODS.${method}](`);
    }
    expect(hookSource).toContain("buildBotProfileUpdatePayload(");
    expect(hookSource).toContain("setLastTidyRevisionId(revisionId)");
    expect(hookSource).toContain("setSuggestions(");
    expect(screenSource).toContain("home.suggestions.length > 0 ?");
    expect(screenSource).toContain("onAccept={home.acceptSuggestion}");
    expect(screenSource).toContain("onDismiss={home.dismissSuggestion}");
    expect(screenSource).toContain("label={gt`Start`}");
    expect(screenSource).toContain("label={gt`Dismiss`}");
    expect(screenSource).toContain("Look Around");
    expect(screenSource).toContain("Look now");
    expect(screenSource).toContain("Memory Upkeep");
    expect(screenSource).toContain("Tidy now");
    expect(screenSource).toContain("Undo last tidy");
    expect(screenSource).toContain("lastTidyRevisionId === null");
    expect(screenSource).toContain("onUndoTidy={home.undoLastTidy}");
  });

  it("sends only the selected platform's write-only connector credentials", () => {
    expect(buildBotConnectorCredentials({ botToken: "  ", appSecret: "" })).toBeNull();
    expect(
      botConnectorCredentialsForPlatform("telegram", {
        botToken: " 123:abc ",
        appId: "cli_123",
        appSecret: "secret",
      }),
    ).toEqual({ botToken: "123:abc" });
    expect(
      botConnectorCredentialsForPlatform("lark", {
        botToken: "123:abc",
        appId: " cli_123 ",
        appSecret: " secret ",
        verificationToken: " verify ",
        signingSecret: " ",
      }),
    ).toEqual({ appId: "cli_123", appSecret: "secret", verificationToken: "verify" });

    const telegram = buildBotConnectorConnectPayload({
      botId: "bot-1",
      platform: "telegram",
      accountId: "acct-1",
      credentials: { botToken: " token ", appSecret: "should-not-travel" },
    });
    expect(telegram.ok).toBe(true);
    if (telegram.ok) {
      expect(telegram.value.credentials).toEqual({ botToken: "token" });
    }
    const lark = buildBotConnectorConnectPayload({
      botId: "bot-1",
      platform: "lark",
      accountId: "acct-1",
      pairingCode: " pair ",
      allowedSenderIds: [" ou_1 ", "ou_1", ""],
      credentials: {
        botToken: "should-not-travel",
        appId: " cli_123 ",
        appSecret: " secret ",
        verificationToken: " verify ",
        signingSecret: " sign ",
      },
    });
    expect(lark.ok).toBe(true);
    if (lark.ok) {
      expect(lark.value.pairingCode).toBe("pair");
      expect(lark.value.allowedSenderIds).toEqual(["ou_1"]);
      expect(lark.value.credentials).toEqual({
        appId: "cli_123",
        appSecret: "secret",
        verificationToken: "verify",
        signingSecret: "sign",
      });
    }
    const noSecrets = buildBotConnectorConnectPayload({
      botId: "bot-1",
      platform: "lark",
      accountId: "acct-1",
      credentials: { appId: " " },
    });
    expect(noSecrets).toEqual({ ok: false, message: "Enter the Lark verification token." });
    const blankVerification = buildBotConnectorConnectPayload({
      botId: "bot-1",
      platform: "lark",
      accountId: "acct-1",
      credentials: { appId: "cli_123", verificationToken: "  " },
    });
    expect(blankVerification).toEqual({
      ok: false,
      message: "Enter the Lark verification token.",
    });
    expect(botLarkWebhookPath(" acct-1 ")).toBe("/bot-connectors/lark/webhook/acct-1");
    expect(botLarkWebhookPath(" acct/1 ")).toBe("/bot-connectors/lark/webhook/acct%2F1");
    expect(botLarkWebhookPath("")).toBeNull();
    expect(botLarkWebhookPath("  ")).toBeNull();
    expect(botLarkWebhookUrl("", "https://host.test")).toBeNull();
    expect(botLarkWebhookUrl("acct-1")).toBe("/bot-connectors/lark/webhook/acct-1");
    expect(botLarkWebhookUrl(" acct/1 ", "https://host.test/")).toBe(
      "https://host.test/bot-connectors/lark/webhook/acct%2F1",
    );
  });

  it("keeps write-only secrets private, clears them only after success, and scopes them to the target", () => {
    expect(screenSource).toContain("secureTextEntry");
    expect(screenSource).toContain("Paste the token from @BotFather in Telegram.");
    expect(screenSource).toContain("Lark App secret");
    expect(screenSource).toContain("Lark verification token");
    expect(screenSource).toContain("Lark signing secret");
    expect(screenSource).toContain("Verification token (required)");
    expect(screenSource).toContain("App ID (required)");
    expect(screenSource).toContain("App secret (required)");
    expect(screenSource).toContain("botLarkWebhookUrl(accountId, props.serverBaseUrl)");
    expect(screenSource).toContain("Short label used in the webhook URL path.");
    expect(screenSource).toContain("Allowed sender IDs");
    expect(screenSource).toContain("Pairing code");
    expect(screenSource).toContain("accessibilityState={{ expanded: advancedOpen }}");
    // Lark App ID is a public identifier, so it stays visible.
    const appIdBlock = screenSource.slice(
      screenSource.indexOf("accessibilityLabel={gt`Lark App ID`}"),
      screenSource.indexOf("accessibilityLabel={gt`Lark App secret`}"),
    );
    expect(appIdBlock).not.toContain("secureTextEntry");
    // Display name and signing secret live inside Advanced, like Desktop's primary fields.
    const advancedAt = screenSource.indexOf("accessibilityLabel={gt`Advanced connector options`}");
    const advancedOpenAt = screenSource.indexOf("{advancedOpen ? (", advancedAt);
    const connectLabelAt = screenSource.indexOf("label={gt`Connect`}", advancedOpenAt);
    const primary = screenSource.slice(screenSource.indexOf("function ConnectorsCard"), advancedAt);
    expect(primary).not.toContain("Connector display name");
    expect(primary).not.toContain("Lark signing secret");
    const advancedBlock = screenSource.slice(advancedOpenAt, connectLabelAt);
    expect(advancedBlock).toContain("Connector display name");
    expect(advancedBlock).toContain("Lark signing secret");
    // Secrets survive a failed connect and clear only after a successful one.
    const connect = screenSource.slice(
      screenSource.indexOf("const connect = async"),
      screenSource.indexOf("const disconnect = (account"),
    );
    const submitAt = connect.indexOf("props.onConnect({");
    expect(submitAt).toBeGreaterThan(-1);
    const awaitAt = connect.indexOf("const result = await pending");
    expect(awaitAt).toBeGreaterThan(submitAt);
    const okAt = connect.indexOf("if (result.ok)", awaitAt);
    expect(okAt).toBeGreaterThan(awaitAt);
    for (const setter of [
      'setBotToken("")',
      'setAppSecret("")',
      'setVerificationToken("")',
      'setSigningSecret("")',
    ]) {
      expect(connect.indexOf(setter)).toBeGreaterThan(okAt);
    }
    // Changing bot, environment or platform (or closing the screen) drops secrets.
    const effect = screenSource.slice(
      screenSource.indexOf("const secretScope"),
      screenSource.indexOf("const larkWebhookUrl"),
    );
    for (const setter of [
      'setBotToken("")',
      'setAppSecret("")',
      'setVerificationToken("")',
      'setSigningSecret("")',
    ]) {
      expect(effect).toContain(setter);
    }
    expect(screenSource).toContain("}, [props.botId, props.environmentId, platform]);");
  });

  const folderRows = [
    { folderId: "f-later", name: "Later", position: 2, collapsed: false },
    { folderId: "f-early", name: "Early", position: 0, collapsed: false },
    { folderId: "f-mid", name: "Mid", position: 1, collapsed: false },
  ];

  it("sorts pinned bots first and filters by folder with a safe fallback", () => {
    const bots = [
      botSummary({
        id: BotId.make("bot-a"),
        name: "A",
        position: 0,
        folderId: BotFolderId.make("f-early"),
      }),
      botSummary({
        id: BotId.make("bot-b"),
        name: "B",
        folderId: BotFolderId.make("f-early"),
      }),
      botSummary({
        id: BotId.make("bot-p"),
        name: "Pinned",
        pinned: true,
        folderId: BotFolderId.make("f-later"),
      }),
      botSummary({
        id: BotId.make("bot-c"),
        name: "C",
        folderId: BotFolderId.make("f-early"),
      }),
    ];
    const sorted = sortMobileBots(bots);
    expect(sorted.map((bot) => bot.name)).toEqual(["Pinned", "A", "B", "C"]);
    expect(filterMobileBotsByFolder(sorted, "f-early").map((bot) => bot.name)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect(mobileBotsForFolderView(bots, folderRows, "f-later").map((bot) => bot.name)).toEqual([
      "Pinned",
    ]);
    expect(mobileBotsForFolderView(bots, folderRows, "missing").map((bot) => bot.name)).toEqual([
      "Pinned",
      "A",
      "B",
      "C",
    ]);
    expect(mobileBotsForFolderView(bots, folderRows, null).map((bot) => bot.name)).toEqual([
      "Pinned",
      "A",
      "B",
      "C",
    ]);
  });

  it("builds folder and bot-update payloads and keeps folder lists ordered and deduped", () => {
    expect(sortBotFolders(folderRows).map((folder) => folder.name)).toEqual([
      "Early",
      "Mid",
      "Later",
    ]);
    const updated = upsertBotFolder(folderRows, { ...folderRows[0]!, name: "Soon" });
    expect(updated).toHaveLength(3);
    expect(updated.find((folder) => folder.folderId === "f-later")?.name).toBe("Soon");
    expect(
      upsertBotFolder(folderRows, {
        folderId: "f-new",
        name: "New",
        position: 3,
        collapsed: false,
      }),
    ).toHaveLength(4);

    expect(buildBotFolderUpsertPayload({ name: "  Work  " })).toMatchObject({
      ok: true,
      value: { name: "Work" },
    });
    const rename = buildBotFolderUpsertPayload({
      folderId: " f-early ",
      name: " Focus ",
      position: 1,
      collapsed: true,
    });
    expect(rename).toMatchObject({
      ok: true,
      value: { name: "Focus", position: 1, collapsed: true },
    });
    expect(buildBotFolderUpsertPayload({ name: " " })).toMatchObject({ ok: false });
    expect(buildBotFolderDeletePayload({ folderId: " f-early " })).toMatchObject({ ok: true });
    expect(buildBotFolderDeletePayload({ folderId: " " })).toMatchObject({ ok: false });

    const update = buildBotProfileUpdatePayload({
      botId: " bot-1 ",
      pinned: true,
      folderId: " f-early ",
      position: 2,
    });
    expect(update.ok).toBe(true);
    if (update.ok) {
      expect(update.value).toMatchObject({ botId: BOT_ID, pinned: true, position: 2 });
      expect(update.value.folderId).toBe("f-early");
    }
    const clear = buildBotProfileUpdatePayload({
      botId: "bot-1",
      pinned: null,
      folderId: null,
      position: null,
    });
    expect(clear.ok).toBe(true);
    if (clear.ok) {
      expect(clear.value.pinned).toBeNull();
      expect(clear.value.folderId).toBeNull();
      expect(clear.value.position).toBeNull();
    }
    expect(buildBotProfileUpdatePayload({ botId: "bot-1", position: -1 })).toMatchObject({
      ok: false,
    });
  });

  it("shows folder filter pills only when folders exist and keeps pin/folder controls in Settings", () => {
    expect(stripSource).toContain("folders.length > 0 ?");
    expect(stripSource).toContain("mobileBotsForFolderView(bots, folders, activeFolderFilter)");
    expect(stripSource).toContain("FolderPill");
    expect(stripSource).toContain("label={gt`All`}");
    expect(hookSource).toContain("BOT_WS_METHODS.foldersList");
    expect(hookSource).toContain("BOT_WS_METHODS.foldersUpsert");
    expect(hookSource).toContain("BOT_WS_METHODS.foldersDelete");
    expect(screenSource).toContain("<FoldersCard");
    expect(screenSource).toContain("Pin this bot");
    expect(screenSource).toContain("No folder");
    expect(screenSource).toContain("Manage folders");
    expect(screenSource).toContain("onUpdateProfile={updateBotProfile}");
  });
});

describe("R4 mobile closeout fixes", () => {
  const hookSource = NodeFS.readFileSync(new URL("./useMobileBots.ts", import.meta.url), "utf8");
  const logicSource = NodeFS.readFileSync(new URL("./botLogic.ts", import.meta.url), "utf8");
  const screenSource = NodeFS.readFileSync(new URL("./BotHomeScreen.tsx", import.meta.url), "utf8");
  const stripSource = NodeFS.readFileSync(new URL("./BotStrip.tsx", import.meta.url), "utf8");

  const section = (source: string, start: string, end: string): string => {
    const startAt = source.indexOf(start);
    expect(startAt).toBeGreaterThan(-1);
    const endAt = source.indexOf(end, startAt + start.length);
    expect(endAt).toBeGreaterThan(startAt);
    return source.slice(startAt, endAt);
  };

  it("returns startedThreadId and startedRunId from accept and offers Open chat", () => {
    expect(botSuggestionAcceptOutcome({})).toEqual({
      startedThreadId: null,
      startedRunId: null,
    });
    expect(
      botSuggestionAcceptOutcome({
        startedThreadId: THREAD_ID,
        startedRunId: RunId.make("run-1"),
      }),
    ).toEqual({ startedThreadId: THREAD_ID, startedRunId: RunId.make("run-1") });

    const accept = section(
      hookSource,
      "const acceptSuggestion = async",
      "const dismissSuggestion = async",
    );
    expect(accept).toContain("client[BOT_WS_METHODS.suggestionsAccept]({ suggestionId })");
    expect(accept).toContain("if (!result.ok) return { ok: false, error: result.error };");
    expect(accept).toContain("return { ok: true, ...botSuggestionAcceptOutcome(result.value) }");
    expect(accept).toContain("removeBotSuggestion(current, settled.suggestionId)");

    expect(safeSuggestionLink("javascript:alert(1)")).toBeNull();
    expect(safeSuggestionLink("https://user:pass@example.com/x")).toBeNull();
    expect(suggestionLinkLabel("https://www.example.com/docs")).toBe("Open example.com");

    const suggestions = section(
      screenSource,
      "function SuggestionsSection",
      "function ProactiveSettingsCard",
    );
    expect(suggestions).toContain('Started "${{ title: started.title }}"');
    expect(suggestions).toContain("openStarted(started.startedThreadId)");
    expect(suggestions).toContain("props.onOpenHomeChat()");
    expect(suggestions).toContain("accessibilityLabel={gt`Open chat`}");
    expect(suggestions).toContain(
      "min-h-11 flex-row items-center gap-2 self-start rounded-full bg-secondary",
    );
    expect(suggestions).toContain("safeSuggestionLink(suggestion.link)");
    expect(suggestions).toContain("suggestionLinkLabel(link)");
    expect(suggestions).toContain("Linking.openURL(link)");
    expect(suggestions).toContain('accessibilityRole="link"');
    expect(suggestions).toContain(
      "min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle",
    );
    expect(suggestions).not.toContain('size="compact"');
    expect(screenSource).toContain("onOpenHomeChat={home.openHomeChat}");
    expect(screenSource).toContain("environmentId={environmentId}");
  });

  it("hydrates lastTidyRevisionId, clears it on unchanged/undo runs, and confirms undo", () => {
    const load = section(
      hookSource,
      "client[BOT_WS_METHODS.proactiveGet]",
      "observeBotSnapshotSeq(snapshot.changeSeq)",
    );
    expect(load).toContain(
      "setLastTidyRevisionId(proactiveResult.value.lastTidyRevisionId ?? null)",
    );
    const runNow = section(
      hookSource,
      "const runProactiveNow = async",
      "const undoLastTidy = async",
    );
    expect(runNow).toContain('if (kind === "tidy_up")');
    expect(runNow).toContain("const revisionId = tidyRevisionIdFromRun(result.value.run);");
    expect(runNow).toContain("setLastTidyRevisionId(revisionId);");
    expect(runNow).not.toContain("if (revisionId !== null)");
    const undo = section(hookSource, "const undoLastTidy = async", "const createBackup = async");
    expect(undo).toContain("setLastTidyRevisionId(null);");

    expect(
      tidyRevisionIdFromRun({
        trigger: "tidy-up",
        context: { kind: "tidy-up", revision: 7, unchanged: true },
      }),
    ).toBeNull();
    expect(
      tidyRevisionIdFromRun({
        trigger: "tidy-up",
        context: { kind: "tidy-up", revision: 7, changed: false },
      }),
    ).toBeNull();
    expect(
      tidyRevisionIdFromRun({
        trigger: "tidy-up",
        context: { kind: "tidy-up", revision: 7, unchanged: false },
      }),
    ).toBe(7);

    const proactive = section(
      screenSource,
      "function ProactiveSettingsContent",
      "function FoldersCard",
    );
    expect(proactive).toContain("Dialog.confirm({");
    expect(proactive).toContain("Undo last tidy?");
    expect(proactive).toContain("onPress={confirmUndoLastTidy}");
  });

  it("gates proactive Save on dirty state, keeps errors in each sub-card, and previews UTC", () => {
    expect(BOT_PROACTIVE_TIME_ZONE).toBe("UTC");
    expect(botScheduleDraftDirty(botScheduleDraftFromSchedule("0 9 * * *"), "0 9 * * *")).toBe(
      false,
    );
    expect(
      botScheduleDraftDirty(
        { ...botScheduleDraftFromSchedule("0 9 * * *"), hour: "10" },
        "0 9 * * *",
      ),
    ).toBe(true);
    expect(botScheduleDraftDirty({ ...defaultBotScheduleDraft(), hour: "24" }, "0 9 * * *")).toBe(
      true,
    );
    expect(humanizeBotSchedule("0 9 * * *", BOT_PROACTIVE_TIME_ZONE)).toBe(
      "Every day at 9:00 AM UTC",
    );

    const proactive = section(
      screenSource,
      "function ProactiveSettingsContent",
      "function FoldersCard",
    );
    expect(proactive.match(/previewTimeZone=\{BOT_PROACTIVE_TIME_ZONE\}/g) ?? []).toHaveLength(2);
    expect(proactive.match(/allowEvent=\{false\}/g) ?? []).toHaveLength(2);
    expect(proactive).toContain("disabled={disabled || !lookAroundDirty}");
    expect(proactive).toContain("disabled={disabled || !tidyUpDirty}");
    expect(proactive).toContain("Saved and looking around...");
    expect(proactive).toContain("Looking around...");
    expect(proactive).toContain("Saved and tidying memory...");
    expect(proactive).toContain("Tidying memory...");

    const lookPickerAt = proactive.indexOf("<SchedulePresetPicker");
    const lookErrorAt = proactive.indexOf("message={lookAroundError}");
    const lookFocusAt = proactive.indexOf("accessibilityLabel={gt`Look Around focus`}");
    expect(lookErrorAt).toBeGreaterThan(lookPickerAt);
    expect(lookErrorAt).toBeLessThan(lookFocusAt);
    const tidyPickerAt = proactive.indexOf("<SchedulePresetPicker", lookPickerAt + 1);
    const tidyErrorAt = proactive.indexOf("message={tidyUpError}");
    expect(tidyErrorAt).toBeGreaterThan(tidyPickerAt);
    expect(proactive).not.toContain('size="compact"');
  });

  it("round-trips once: schedules without dropping them into the custom cron box", () => {
    const once = botScheduleDraftFromSchedule("once:2026-12-25T09:00:00.000Z");
    expect(once).toMatchObject({ kind: "once", onceAt: "2026-12-25T09:00:00.000Z" });
    expect(once.custom).toBe("");
    expect(botScheduleDraftToExpression(once)).toEqual({
      ok: true,
      value: "once:2026-12-25T09:00:00.000Z",
    });
    expect(
      botScheduleDraftFromAutomation({
        schedule: null,
        eventSource: null,
        onceAt: "2026-12-25T09:00:00.000Z",
      }),
    ).toMatchObject({ kind: "once", onceAt: "2026-12-25T09:00:00.000Z" });
    expect(
      botScheduleDraftFromAutomation({ schedule: "once:2026-12-25T09:00:00.000Z" }),
    ).toMatchObject({ kind: "once" });
    expect(
      botScheduleDraftToExpression({ ...defaultBotScheduleDraft(), kind: "once", onceAt: " " }),
    ).toMatchObject({ ok: false });
    expect(
      botScheduleDraftToExpression({
        ...defaultBotScheduleDraft(),
        kind: "once",
        onceAt: "not-a-date",
      }),
    ).toMatchObject({ ok: false });
    expect(botScheduleDraftPreview(once, "America/Los_Angeles")).toContain("Once on Dec 25, 2026");
    expect(botRecurringScheduleDraftFromSchedule("once:2026-12-25T09:00:00.000Z")).toMatchObject({
      kind: "daily",
    });
    expect(botRecurringScheduleDraftFromSchedule("event:ci")).toMatchObject({ kind: "daily" });
    expect(logicSource).not.toContain('return { ...base, kind: "custom", custom: trimmed }');
    expect(logicSource).toContain('kind: "once"');
    expect(screenSource).toContain("Runs once");

    expect(formatBotScheduleTimeField("9")).toBe("09");
    expect(formatBotScheduleTimeField("5")).toBe("05");
    expect(formatBotScheduleTimeField("09")).toBe("09");
    expect(formatBotScheduleTimeField("")).toBe("");
    expect(screenSource).toContain("formatBotScheduleTimeField(props.draft.hour)");
    expect(screenSource).toContain("formatBotScheduleTimeField(props.draft.minute)");
  });

  it("hides the Lark webhook URL until an account ID exists and copies the encoded full URL", () => {
    expect(botLarkWebhookUrl("", "https://host.test")).toBeNull();
    expect(botLarkWebhookUrl("   ", null)).toBeNull();
    expect(botLarkWebhookUrl("main lark/bot", "https://host.test")).toBe(
      "https://host.test/bot-connectors/lark/webhook/main%20lark%2Fbot",
    );
    expect(botLarkWebhookUrl("main-lark-bot")).toBe("/bot-connectors/lark/webhook/main-lark-bot");

    const connectors = section(
      screenSource,
      "function ConnectorsCard",
      "type BotProfileUpdateInput",
    );
    expect(connectors).toContain("larkWebhookUrl === null ? null : (");
    expect(connectors).not.toContain(":accountId");
    expect(connectors).toContain("Clipboard.setStringAsync(larkWebhookUrl)");
    expect(connectors).toContain("copiedWebhook ? gt`Copied` : gt`Copy`");
    expect(connectors).toContain(
      "min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle",
    );
    expect(connectors).toContain("verificationError === null ? null : (");
    expect(connectors).toContain("Enter the Lark verification token.");
  });

  it("gates Disconnect on paired/configured and falls back blank display names", () => {
    expect(botConnectorAccountCanDisconnect("paired")).toBe(true);
    expect(botConnectorAccountCanDisconnect("configured")).toBe(true);
    expect(botConnectorAccountCanDisconnect("disconnected")).toBe(false);
    expect(botConnectorAccountCanDisconnect("revoked")).toBe(false);
    expect(botConnectorAccountCanDisconnect("error")).toBe(false);

    const account: BotConnectorAccountViewLike = {
      accountId: "telegram-1",
      botId: String(BOT_ID),
      platform: "telegram",
      externalAccountId: "tg-42",
      displayName: "  ",
      status: "paired",
      updatedAt: SNAPSHOT_TIMESTAMP,
    };
    expect(botConnectorAccountSummaryFromView(account).displayName).toBe("tg-42");
    expect(
      botConnectorAccountSummaryFromView({ ...account, displayName: "Release bot" }).displayName,
    ).toBe("Release bot");

    const connectors = section(
      screenSource,
      "function ConnectorsCard",
      "type BotProfileUpdateInput",
    );
    expect(connectors).toContain("botConnectorAccountCanDisconnect(account.status)");
    expect(connectors).not.toContain('account.status === "revoked"');
    expect(connectors).toContain("account.displayName.trim().length > 0");
  });

  it("offers recurring-only proactive recipes and appends the zone label once", () => {
    expect([...BOT_RECURRING_SCHEDULE_PRESET_KINDS]).toEqual([
      "daily",
      "weekdays",
      "weekly",
      "hourly",
      "custom",
    ]);
    expect(BOT_RECURRING_SCHEDULE_PRESET_KINDS).not.toContain("event");
    expect(BOT_RECURRING_SCHEDULE_PRESET_KINDS).not.toContain("once");

    const zone = "America/Los_Angeles";
    const zoneLabel = friendlyTimeZoneLabel(zone);
    const humanized = humanizeBotSchedule("0 9 * * *", zone);
    expect(humanized).toContain(`Every day at 9:00 AM ${zoneLabel}`);
    const withoutZone = humanizeBotSchedule("0 9 * * *", zone, { includeTimeZone: false });
    expect(withoutZone).toBe("Every day at 9:00 AM");
    expect(withoutZone).not.toContain(zoneLabel);
    const rowLabel = `${withoutZone} · ${zoneLabel}`;
    expect(rowLabel.split(zoneLabel)).toHaveLength(2);
    expect(rowLabel).not.toContain(zone);

    const row = section(screenSource, "function AutomationRow", "function AutomationsCard");
    expect(row).toContain("includeTimeZone: false");
    expect(row).toContain("friendlyTimeZoneLabel(automation.timeZone)");
    expect(row).toContain("automation.onceAt");
    expect(row).toContain("`once:${automation.onceAt}`");
    expect(row).not.toContain("· ${{ timeZone: automation.timeZone }}");
    expect(row).not.toContain("timeZone: automation.timeZone");
  });

  it("curates the timezone picker and keeps pinned bots inside their assigned folders", () => {
    const localOptions = botTimeZoneOptions("Asia/Shanghai");
    expect(localOptions[0]).toEqual({
      value: "Asia/Shanghai",
      label: friendlyTimeZoneLabel("Asia/Shanghai"),
    });
    expect(localOptions.map((option) => option.value)).toEqual([
      "Asia/Shanghai",
      "UTC",
      "America/Los_Angeles",
      "America/New_York",
      "Europe/London",
      "Asia/Tokyo",
    ]);
    expect(botTimeZoneOptions("UTC").map((option) => option.value)).toEqual([
      "UTC",
      "America/Los_Angeles",
      "America/New_York",
      "Europe/London",
      "Asia/Shanghai",
      "Asia/Tokyo",
    ]);
    expect(localOptions.every((option) => option.label.length > 0)).toBe(true);

    const automations = section(
      screenSource,
      "function AutomationsCard",
      "function BackupAndImportCard",
    );
    expect(automations).toContain("botTimeZoneOptions()");
    expect(automations).toContain("{gt`Custom`}");
    expect(automations).toContain("isValidIanaTimeZone(timeZone)");
    expect(screenSource).not.toContain("The time zone is an IANA name");
    expect(screenSource).not.toContain("placeholder={gt`UTC`}");

    const pinnedInFolder = [
      botSummary({
        id: BotId.make("pinned-early"),
        name: "Pinned early",
        pinned: true,
        folderId: BotFolderId.make("f-early"),
      }),
      botSummary({
        id: BotId.make("plain-early"),
        name: "Plain early",
        folderId: BotFolderId.make("f-early"),
      }),
      botSummary({
        id: BotId.make("pinned-later"),
        name: "Pinned later",
        pinned: true,
        folderId: BotFolderId.make("f-later"),
      }),
    ];
    const folderRows = [
      { folderId: "f-later", name: "Later", position: 1, collapsed: false },
      { folderId: "f-early", name: "Early", position: 0, collapsed: false },
    ];
    expect(
      mobileBotsForFolderView(pinnedInFolder, folderRows, "f-early").map((bot) => bot.name),
    ).toEqual(["Pinned early", "Plain early"]);
    expect(
      mobileBotsForFolderView(pinnedInFolder, folderRows, "f-later").map((bot) => bot.name),
    ).toEqual(["Pinned later"]);
    expect(
      mobileBotsForFolderView(pinnedInFolder, folderRows, null).map((bot) => bot.name),
    ).toEqual(["Pinned early", "Pinned later", "Plain early"]);
  });

  it("gives standalone BotStrip and BotHome actions 44pt touch targets", () => {
    expect(stripSource).toContain(
      "min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle",
    );
    expect(stripSource).toContain(
      "min-h-11 flex-row items-center gap-2 self-start rounded-full border border-dashed",
    );
    const suggestions = section(
      screenSource,
      "function SuggestionsSection",
      "function ProactiveSettingsCard",
    );
    expect(suggestions).not.toContain('size="compact"');
    const folders = section(screenSource, "function FoldersCard", "function automationStatusLabel");
    expect(folders).not.toContain('size="compact"');
    // Connecting an account is a standalone Bot card action too, so it keeps the 44pt Button.
    const connectors = section(
      screenSource,
      "function ConnectorsCard",
      "type BotProfileUpdateInput",
    );
    expect(connectors).not.toContain('size="compact"');
    expect(connectors).toContain("label={gt`Connect`}");
    expect(connectors).toContain("label={gt`Disconnect`}");
  });

  it("never lets the weekly picker drop its last selected day", () => {
    const picker = section(
      screenSource,
      "function SchedulePresetPicker",
      "function connectorPlatformLabel",
    );
    expect(picker).toContain(
      "if (props.draft.days.includes(day) && props.draft.days.length <= 1) return;",
    );
    expect(picker).toContain(
      "disabled={props.disabled || (selected && props.draft.days.length <= 1)}",
    );
  });
});
