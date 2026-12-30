/* oxlint-disable t3code/no-mock-soup-in-tests -- unit test imports useMobileBots, which reads mobile server config atoms; keep Expo/native modules stubbed here */
import {
  BotConflictError,
  BotFolderId,
  type BotItemSummary,
  type BotNeedSummary,
  type BotSummary,
  type BotTemplateSummary,
  type BotWorkerSummary,
} from "@t3tools/contracts/bots";
import { BotId } from "@t3tools/contracts/botMcp";
import {
  BotRuntimeError,
  WS_METHODS,
  type BotActionTraceView,
  type BotWorkspaceSnapshotView,
} from "@t3tools/contracts/rpc";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  BotMascotEventCoordinator,
  applyBotSnapshotUpdate,
  botGroupMessageIntentKey,
  botGroupMessageSendPayload,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentConflictReasonBody,
  botIsApprovalWaitKind,
  botMascotAvatarKey,
  buildBotCreateDraft,
  computeGlobalNeedsYouBadge,
  createBotChangesSync,
  createBotEnvironmentController,
  filterTemplatesByCategoryAndQuery,
  friendlyTimeZoneLabel,
  humanizeBotSchedule,
  parseBotMascot,
  partitionWorkersByState,
  resolveBotMascotActivityFromTurnItem,
  resolveBotMascotState,
  safeSuggestionLink,
  serializeBotMascot,
  sortBotsForHeader,
  suggestionLinkLabel,
  type BotShellState,
} from "@t3tools/client-runtime/bots";
import { it as effectIt } from "@effect/vitest";
import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionTransientError,
  CredentialStore,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  RelayConnectionTarget,
  SshConnectionTarget,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  type ConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ ??= false;
});

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove() {} }),
  },
  AccessibilityInfo: {
    addEventListener: () => ({ remove() {} }),
    isReduceMotionEnabled: async () => false,
  },
}));

vi.mock("expo-secure-store", () => {
  const values = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    deleteItemAsync: async (key: string) => {
      values.delete(key);
    },
    getItemAsync: async (key: string) => values.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      values.set(key, value);
    },
  };
});

vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [],
}));

vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useEnvironmentServerConfig: () => ({
    providers: [],
    environment: { capabilities: { bots: true } },
  }),
  useServerConfigs: () => new Map(),
}));

vi.mock("../../state/use-thread-detail", () => ({
  useQuietVisibleTurnItems: () => [],
}));

import { BOT_APPS, filterBotApps, findBotApp } from "./botApps";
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
  botConnectorAccountPresentation,
  botConnectorAccountSummaryFromView,
  botConnectorCredentialsForPlatform,
  botLarkWebhookPath,
  botLarkWebhookUrl,
  botCoordinatorStateFromSwitch,
  botCreateDestination,
  botCreateDisabled,
  botCreateFailureKind,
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
  botTemplatePreview,
  botTemplatePrefill,
  botTimeZoneOptions,
  botSoulGoal,
  withBotSoulGoal,
  buildBotPrWatchDraft,
  isBotPrWatchAutomation,
  normalizeBotSectionRouteParams,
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
  botGroupSendScopeIsCurrent,
  completeBotMoveIfCurrent,
  createBotRpcClientPool,
  createThreadBotProbeCache,
  freshBotSocketAuthorization,
  loadBotHomeSnapshot,
  normalizeBotRpcSocketUrl,
  orderBotConnectionRoutes,
  preferredRecordedHomeMachineId,
  resolveBotCapableEnvironments,
  resolveBotHomeThreadTarget,
  resolveBotThreadHomeTarget,
} from "./useMobileBots";
import { mobileKnownBotThreadStorage } from "./knownBotThreadsStorage";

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

describe("bot mascot materials and activity semantics", () => {
  it("roundtrips plush and ceramic appearances and keeps custom emoji fallback", () => {
    expect(serializeBotMascot({ kind: "plush", shape: "cloud", glaze: "celadon" })).toBe(
      "plush:cloud:celadon",
    );
    expect(parseBotMascot("plush:cloud:celadon", "bot_ignored")).toEqual({
      kind: "plush",
      shape: "cloud",
      glaze: "celadon",
    });
    expect(parseBotMascot("  plush: Bear : Obsidian ", "bot_ignored")).toEqual({
      kind: "plush",
      shape: "bear",
      glaze: "obsidian",
    });
    const fallback = parseBotMascot("🦊", "bot_emoji");
    expect(fallback.customEmoji).toBe("🦊");
    expect(fallback.kind).toBe("ceramic");
    expect(serializeBotMascot(fallback)).toBe(`ceramic:${fallback.shape}:${fallback.glaze}`);
  });

  it("keeps state priority and structured turn-item activity mapping", () => {
    expect(
      resolveBotMascotState({
        paused: true,
        failed: true,
        needsYou: true,
        working: true,
      }),
    ).toBe("paused");
    expect(
      resolveBotMascotState({
        failed: true,
        needsYou: true,
        working: true,
      }),
    ).toBe("failed");
    expect(resolveBotMascotState({ needsYou: true, working: true })).toBe("needs-you");
    expect(resolveBotMascotState({ working: true, waiting: true })).toBe("working");
    expect(resolveBotMascotState({ waiting: true, done: true })).toBe("waiting");
    expect(resolveBotMascotState({ done: true, greeting: true })).toBe("done");
    expect(resolveBotMascotActivityFromTurnItem({ type: "file_search" })).toBe("searching");
    expect(resolveBotMascotActivityFromTurnItem({ type: "file_change" })).toBe("editing");
    expect(resolveBotMascotActivityFromTurnItem({ type: "command_execution" })).toBe("running");
    expect(resolveBotMascotActivityFromTurnItem({ type: "dynamic_tool", toolName: "Read" })).toBe(
      "reading",
    );
    expect(
      resolveBotMascotActivityFromTurnItem({
        type: "assistant_message",
        title: "read file",
        text: "file_search",
      } as never),
    ).toBe("focus");
  });

  it("renders the initial snapshot statically and never celebrates unknown, cancelled, or taken-over outcomes", () => {
    const coordinator = new BotMascotEventCoordinator();
    const initial = coordinator.hydrate({
      atMs: 100,
      bots: [
        {
          environmentId: "environment:test",
          botId: "bot-1",
          state: "working",
          activity: "editing",
        },
      ],
    });
    expect(initial.static).toBe(true);
    expect(initial.bots[botMascotAvatarKey("environment:test", "bot-1")]?.celebration).toBeNull();

    const outcomes = [
      { kind: "unknown-outcome" as const, refId: "unknown-1" },
      { kind: "cancelled" as const, refId: "cancelled-1" },
      { kind: "taken-over" as const, refId: "taken-over-1" },
    ];
    outcomes.forEach((outcome, index) => {
      coordinator.dispatch({
        kind: outcome.kind,
        environmentId: "environment:test",
        botId: "bot-1",
        refId: outcome.refId,
        atMs: 200 + index,
      });
      const snapshot = coordinator.snapshot(200 + index);
      const bot = snapshot.bots[botMascotAvatarKey("environment:test", "bot-1")];
      expect(bot?.celebration).toBeNull();
      expect(bot?.state).not.toBe("done");
      expect(bot?.activity).toBe("focus");
      expect(bot?.preempted).toBe(true);
    });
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

  it("seeds SOUL.md only when a goal is provided, without the time zone", () => {
    expect(botSoulSeed({ existing: null, goal: " " })).toBeNull();
    expect(
      botSoulSeed({
        existing: "# Soul\n\nBe kind.",
        goal: "Watch releases",
      }),
    ).toBe("# Soul\n\nBe kind.\n\n## Goal\nWatch releases");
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
        accountId: " x ",
      }),
    ).toEqual({
      ok: true,
      value: { botId: BOT_ID, platform: "discord", accountId: "x" },
    });
    expect(
      buildBotConnectorConnectPayload({
        botId: String(BOT_ID),
        platform: "signal",
        accountId: "x",
      }),
    ).toEqual({ ok: false, message: "Choose Telegram, Lark, Slack or Discord." });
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
  it("presents terminal, pending and runtime connector states accurately", () => {
    expect(botConnectorAccountPresentation(account)).toMatchObject({
      kind: "connected",
      label: "Connected",
      connected: true,
    });
    expect(
      botConnectorAccountPresentation({
        ...account,
        platform: "lark",
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "connected",
          appEnabled: false,
          groupMsgStatus: "pending_admin",
        },
      }),
    ).toMatchObject({ kind: "pending_enable", label: "Needs enable", connected: false });
    expect(
      botConnectorAccountPresentation({
        ...account,
        platform: "lark",
        lark: {
          region: "lark",
          connectionMode: "long_connection",
          wsState: "failed",
          wsFailureReason: "auth_error",
          appEnabled: true,
          groupMsgStatus: "pending_admin",
        },
      }),
    ).toMatchObject({ kind: "pending_admin", label: "Needs admin approval", connected: false });
    expect(
      botConnectorAccountPresentation({
        ...account,
        platform: "lark",
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "failed",
          wsFailureReason: "auth_error",
          appEnabled: true,
          groupMsgStatus: "active",
          canSendReplies: true,
        },
        config: { allowedSenderIds: ["ou_1"] },
      }),
    ).toMatchObject({
      kind: "failed",
      label: "Needs attention",
      connected: false,
    });
    const failedLark = botConnectorAccountPresentation({
      ...account,
      platform: "lark",
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "failed",
        wsFailureReason: "auth_error",
        appEnabled: true,
        groupMsgStatus: "active",
      },
    });
    expect(failedLark.details.join(" ")).toContain("Live connection: Failed");
    expect(failedLark.details.join(" ")).toContain("Sign-in failed");

    const slack = botConnectorAccountPresentation({
      ...account,
      platform: "slack",
      config: {
        ownerExternalId: "UOWNER",
        allowedSenderIds: ["U1", "U2"],
        allowedChannelIds: ["C1"],
      },
      slack: {
        state: "reconnecting",
        reconnectAttempts: 2,
        nextRetryDelayMs: 4_000,
        lastError: "socket closed",
        appTokenConfigured: true,
        botTokenConfigured: true,
      },
    });
    expect(slack).toMatchObject({
      kind: "reconnecting",
      label: "Reconnecting",
      connected: false,
    });
    expect(slack.details.join(" ")).toContain("Reconnect attempts: 2");
    expect(slack.details.join(" ")).toContain("Next retry in 4s");
    expect(slack.details.join(" ")).toContain("Last error: socket closed");
    expect(slack.details.join(" ")).toContain("Allowed senders: U1, U2");
    expect(slack.details.join(" ")).toContain("Owner paired: UOWNER");

    const discord = botConnectorAccountPresentation({
      ...account,
      platform: "discord",
      config: {
        allowedGuildIds: ["G1"],
        allowedChannelIds: ["C1"],
        allowDirectMessages: false,
      },
      discord: {
        state: "connected",
        reconnectAttempts: 0,
        hasSession: true,
        resumeAvailable: true,
        botTokenConfigured: true,
      },
    });
    expect(discord).toMatchObject({ kind: "connected", label: "Connected", connected: true });
    expect(discord.details.join(" ")).toContain("Allowed guilds: G1");
    expect(discord.details.join(" ")).toContain("Direct messages disabled");

    // An old host that omits live runtime state must never present Slack/Discord as connected.
    expect(
      botConnectorAccountPresentation({ ...account, platform: "slack", status: "paired" }),
    ).toMatchObject({ kind: "unavailable", connected: false });
    expect(
      botConnectorAccountPresentation({ ...account, platform: "discord", status: "paired" }),
    ).toMatchObject({ kind: "unavailable", connected: false });
    // Legacy Lark webhooks without runtime metadata keep their old-host fallback.
    expect(
      botConnectorAccountPresentation({ ...account, platform: "lark", status: "paired" }),
    ).toMatchObject({ kind: "connected", connected: true });
    expect(
      botConnectorAccountPresentation({ ...account, platform: "lark", status: "configured" }),
    ).toMatchObject({ kind: "configured", connected: false });
  });

  it("copies runtime connector metadata into account summaries", () => {
    const summary = botConnectorAccountSummaryFromView({
      ...account,
      platform: "lark",
      config: { allowedSenderIds: ["ou_1"] },
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "connected",
      },
    });
    expect(summary.lark).toMatchObject({ connectionMode: "long_connection", wsState: "connected" });
    expect(summary.config).toEqual({ allowedSenderIds: ["ou_1"] });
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
    expect(
      normalizeBotSectionRouteParams({
        botId: [" bot-1 "],
        environmentId: " environment:test ",
        section: "machine",
        groupId: " group-1 ",
      }),
    ).toEqual({
      botId: BotId.make("bot-1"),
      environmentId: EnvironmentId.make("environment:test"),
      section: "machine",
      groupId: "group-1",
    });
    expect(normalizeBotSectionRouteParams({ botId: "bot-1", section: "unknown" })).toEqual({
      botId: BotId.make("bot-1"),
      environmentId: null,
      section: null,
      groupId: null,
    });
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

describe("bot environment resolution with mixed official and Chaos servers", () => {
  const OFFICIAL_ENVIRONMENT_ID = EnvironmentId.make("environment:official");
  const CHAOS_ENVIRONMENT_ID = EnvironmentId.make("environment:chaos");

  it("prefers a connected Bots-capable Chaos environment over an earlier connected official one", () => {
    const environments = [
      {
        environmentId: OFFICIAL_ENVIRONMENT_ID,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: false,
      },
      {
        environmentId: CHAOS_ENVIRONMENT_ID,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: true,
      },
    ];
    expect(resolveBotEnvironmentId({ selectedEnvironmentId: null, environments })).toBe(
      CHAOS_ENVIRONMENT_ID,
    );
  });

  it("prefers a Bots-capable environment over a connected official one, preferring connected Chaos", () => {
    const disconnectedChaos = EnvironmentId.make("environment:chaos-disconnected");
    const connectedChaos = EnvironmentId.make("environment:chaos-connected");
    const environments = [
      {
        environmentId: OFFICIAL_ENVIRONMENT_ID,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: false,
      },
      {
        environmentId: disconnectedChaos,
        connectionState: "disconnected",
        isEnabled: true,
        supportsBots: true,
      },
      {
        environmentId: connectedChaos,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: true,
      },
    ];
    expect(resolveBotEnvironmentId({ selectedEnvironmentId: null, environments })).toBe(
      connectedChaos,
    );
    expect(
      resolveBotEnvironmentId({
        selectedEnvironmentId: null,
        environments: environments.filter(
          (environment) => environment.environmentId !== connectedChaos,
        ),
      }),
    ).toBe(disconnectedChaos);
  });

  it("keeps an explicit official environment selection scoped to that environment", () => {
    const environments = [
      {
        environmentId: OFFICIAL_ENVIRONMENT_ID,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: false,
      },
      {
        environmentId: CHAOS_ENVIRONMENT_ID,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: true,
      },
    ];
    expect(
      resolveBotEnvironmentId({
        selectedEnvironmentId: OFFICIAL_ENVIRONMENT_ID,
        environments,
      }),
    ).toBe(OFFICIAL_ENVIRONMENT_ID);
  });

  it("keeps the existing fallback order when every environment is official", () => {
    const disconnectedOfficial = EnvironmentId.make("environment:official-disconnected");
    const connectedOfficial = EnvironmentId.make("environment:official-connected");
    const disabledChaos = EnvironmentId.make("environment:chaos-disabled");
    const environments = [
      {
        environmentId: disconnectedOfficial,
        connectionState: "disconnected",
        isEnabled: true,
      },
      {
        environmentId: connectedOfficial,
        connectionState: "connected",
        isEnabled: true,
        supportsBots: false,
      },
      {
        environmentId: disabledChaos,
        connectionState: "connected",
        isEnabled: false,
        supportsBots: true,
      },
    ];
    expect(resolveBotEnvironmentId({ selectedEnvironmentId: null, environments })).toBe(
      connectedOfficial,
    );
    expect(
      resolveBotEnvironmentId({
        selectedEnvironmentId: null,
        environments: [environments[0]!, environments[2]!],
      }),
    ).toBe(disconnectedOfficial);
  });
});

describe("bot-capable environment resolution for aggregated bots", () => {
  const OFFICIAL_ENVIRONMENT_ID = EnvironmentId.make("environment:official");
  const DISABLED_ENVIRONMENT_ID = EnvironmentId.make("environment:disabled");
  const configFor = (bots?: boolean) =>
    ({
      environment: { capabilities: bots === undefined ? {} : { bots } },
    }) as unknown as ServerConfig;
  const environments = [
    {
      environmentId: ENVIRONMENT_ID,
      environmentLabel: "Studio Mac",
      connectionState: "connected",
      isEnabled: true,
    },
    {
      environmentId: OFFICIAL_ENVIRONMENT_ID,
      environmentLabel: "Official Server",
      connectionState: "connected",
      isEnabled: true,
    },
    {
      environmentId: OTHER_ENVIRONMENT_ID,
      environmentLabel: "Laptop",
      connectionState: "disconnected",
      isEnabled: true,
    },
    {
      environmentId: DISABLED_ENVIRONMENT_ID,
      environmentLabel: "Disabled Mac",
      connectionState: "connected",
      isEnabled: false,
    },
  ];
  const serverConfigs = new Map<EnvironmentId, ServerConfig>([
    [ENVIRONMENT_ID, configFor(true)],
    [OFFICIAL_ENVIRONMENT_ID, configFor(undefined)],
    [OTHER_ENVIRONMENT_ID, configFor(true)],
    [DISABLED_ENVIRONMENT_ID, configFor(true)],
  ]);

  it("returns every enabled Bot-capable environment for all-environments selection", () => {
    expect(
      resolveBotCapableEnvironments({
        selectedEnvironmentId: null,
        environments,
        serverConfigs,
      }).map((environment) => String(environment.environmentId)),
    ).toEqual([String(ENVIRONMENT_ID), String(OTHER_ENVIRONMENT_ID)]);
  });

  it("keeps an explicit selection scoped to that enabled Bot-capable environment", () => {
    expect(
      resolveBotCapableEnvironments({
        selectedEnvironmentId: OTHER_ENVIRONMENT_ID,
        environments,
        serverConfigs,
      }).map((environment) => String(environment.environmentId)),
    ).toEqual([String(OTHER_ENVIRONMENT_ID)]);
    expect(
      resolveBotCapableEnvironments({
        selectedEnvironmentId: OFFICIAL_ENVIRONMENT_ID,
        environments,
        serverConfigs,
      }),
    ).toEqual([]);
    expect(
      resolveBotCapableEnvironments({
        selectedEnvironmentId: DISABLED_ENVIRONMENT_ID,
        environments,
        serverConfigs,
      }),
    ).toEqual([]);
    expect(
      resolveBotCapableEnvironments({
        selectedEnvironmentId: EnvironmentId.make("environment:unknown"),
        environments,
        serverConfigs,
      }),
    ).toEqual([]);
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
});

describe("bot chat header entry", () => {
  it("opens the existing BotHome with the same params the bots strip passes", async () => {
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

  it("resolves a ready Home thread target and reports an unbound or superseded read as null", async () => {
    const ready = await resolveBotHomeThreadTarget(ENVIRONMENT_ID, BOT_ID, {
      invoke: async () => ({ ok: true, value: { homeChat: snapshotChat() } }),
    });
    expect(ready).toEqual({
      ok: true,
      value: { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID },
    });

    const unbound = await resolveBotHomeThreadTarget(ENVIRONMENT_ID, BOT_ID, {
      invoke: async () => ({
        ok: true,
        value: {
          homeChat: snapshotChat({
            threadId: null,
            environmentId: null,
            locationState: "preparing",
          }),
        },
      }),
    });
    expect(unbound).toEqual({ ok: true, value: null });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = resolveBotHomeThreadTarget(ENVIRONMENT_ID, BOT_ID, {
      invoke: async () => {
        await gate;
        return { ok: true, value: { homeChat: snapshotChat() } };
      },
    });
    beginBotHomeRequest(ENVIRONMENT_ID, BotId.make("bot-2"));
    release();
    expect(await pending).toBeNull();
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

describe("bot create result helpers", () => {
  it("opens the bound thread only for a ready Home chat and leaves every other state on Bot Home", () => {
    const target = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };
    expect(
      botCreateDestination({
        botId: BOT_ID,
        environmentId: ENVIRONMENT_ID,
        homeChat: { ...target, locationState: "ready" },
      }),
    ).toEqual({ kind: "thread", target });
    for (const homeChat of [
      null,
      { environmentId: null, threadId: null, locationState: "preparing" as const },
      { environmentId: null, threadId: null, locationState: "failed" as const },
      { ...target, locationState: "failed" as const },
      { ...target, locationState: "closed" as const },
    ]) {
      expect(
        botCreateDestination({
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          homeChat,
        }),
      ).toEqual({ kind: "home", botId: BOT_ID, environmentId: ENVIRONMENT_ID });
    }
  });

  it("distinguishes unknown transport/offline outcomes from an application rejection", () => {
    expect(
      botCreateFailureKind(
        toBotRpcFailure({ _tag: "RpcClientError", cause: { _tag: "SocketError" } }),
      ),
    ).toBe("unknown");
    expect(
      botCreateFailureKind({
        message: "The bot request failed.",
        disabled: false,
        conflict: null,
        cause: new Error("offline"),
      }),
    ).toBe("unknown");
    expect(
      botCreateFailureKind(
        toBotRpcFailure({ _tag: "BotConflictError", message: "That name is already used." }),
      ),
    ).toBe("failed");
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
    expect(wire.soulContent).toBe("## Goal\nWatch releases");

    const retry = botCreateWireInput({
      name: "Ops",
      templateId: null,
      goal: "Watch releases",
      timeZone: "Asia/Shanghai",
    });
    expect(retry.clientRequestId).toBe(wire.clientRequestId);

    const zoneOnly = botCreateWireInput({ name: "Ops" });
    expect(zoneOnly.timeZone).toBe(deviceTimeZone());
    expect(zoneOnly.soulContent).toBeUndefined();
    expect("soulContent" in zoneOnly).toBe(false);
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

const LAN_HTTP_BASE_URL = "http://10.1.0.4:3773/";
const LAN_WS_BASE_URL = "ws://10.1.0.4:3773/ws";

type RemoteAuthorizer = Partial<
  Pick<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"],
    "authorizeBearer" | "authorizeDpop" | "authorizeDirectDpop"
  >
>;

const authorizationLayer = Effect.fn("TestBotAuthorization.layer")(function* (input: {
  readonly entry: ConnectionCatalogEntry;
  readonly preparedTarget?: ConnectionTarget;
  readonly remote?: RemoteAuthorizer;
}) {
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map([[ENVIRONMENT_ID, input.entry]]),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
    input.preparedTarget === undefined
      ? Option.none()
      : Option.some({
          environmentId: ENVIRONMENT_ID,
          label: input.preparedTarget.label,
          httpBaseUrl: LAN_HTTP_BASE_URL,
          socketUrl: LAN_WS_BASE_URL,
          httpAuthorization: null,
          target: input.preparedTarget,
        }),
  );
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: input.entry.target,
    prepared,
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const registry = {
    entries,
    run: <A, E, R>(_environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
  const unexpected = () =>
    Effect.fail(
      new ConnectionTransientError({
        reason: "transport",
        detail: "Unexpected authorization call.",
      }),
    );
  const remote = {
    authorizeBearer: unexpected,
    authorizeDpop: unexpected,
    authorizeDirectDpop: unexpected,
    ...input.remote,
  } as unknown as RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"];
  return Layer.mergeAll(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
    Layer.succeed(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization, remote),
    Layer.succeed(
      ClientCapabilities.PrimaryEnvironmentAuth,
      ClientCapabilities.PrimaryEnvironmentAuth.of({
        bearerToken: Effect.succeedNone,
      }),
    ),
    Layer.succeed(
      ClientCapabilities.ClientPresentation,
      {} as unknown as ClientCapabilities.ClientPresentation["Service"],
    ),
    Layer.succeed(
      CredentialStore.ConnectionCredentialStore,
      CredentialStore.ConnectionCredentialStore.of({
        get: () => Effect.succeedNone,
        put: () => Effect.void,
        remove: () => Effect.void,
      }),
    ),
  );
});

describe("mobile bot connection route selection", () => {
  const lanTarget = new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "tx-dev",
    connectionId: "connection-lan",
  });
  const lanProfile = new BearerConnectionProfile({
    connectionId: "connection-lan",
    environmentId: ENVIRONMENT_ID,
    label: "tx-dev",
    httpBaseUrl: LAN_HTTP_BASE_URL,
    wsBaseUrl: LAN_WS_BASE_URL,
    authorization: "t3-connect",
  });
  const lanRoute: ConnectionRoute = { target: lanTarget, profile: Option.some(lanProfile) };
  const relayTarget = new RelayConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "tx-dev",
  });
  const relayRoute: ConnectionRoute = { target: relayTarget, profile: Option.none() };
  const sshTarget = new SshConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "tx-dev",
    connectionId: "connection-ssh",
  });
  const lanEntry: ConnectionCatalogEntry = {
    target: lanTarget,
    profile: Option.some(lanProfile),
    alternateRoutes: [relayRoute],
    enabled: true,
  };
  const relayAuthorization = {
    environmentId: ENVIRONMENT_ID,
    label: "tx-dev",
    httpBaseUrl: "https://relay.example.test/",
    socketUrl: "wss://relay.example.test/ws?wsTicket=relay-ticket",
    socketHeaders: { authorization: "Bearer relay-token" },
    httpAuthorization: {
      _tag: "Dpop" as const,
      accessToken: "relay-access-token",
      expiresAtEpochMs: 1,
    },
  };

  it("orders the prepared Relay route ahead of an unreachable LAN target", () => {
    const ordered = orderBotConnectionRoutes(lanEntry, relayTarget);
    expect(ordered.map((route) => route.target._tag)).toEqual([
      "RelayConnectionTarget",
      "BearerConnectionTarget",
    ]);
    expect(ordered[0]?.target).toBe(relayTarget);
    expect(ordered[1]?.target).toBe(lanTarget);
    expect(orderBotConnectionRoutes(lanEntry, lanTarget)).toEqual([lanRoute, relayRoute]);
    expect(orderBotConnectionRoutes(lanEntry, undefined)).toEqual([lanRoute, relayRoute]);

    const tailnetTarget = new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "tx-dev",
      connectionId: "connection-tailnet",
    });
    const tailnetRoute: ConnectionRoute = { target: tailnetTarget, profile: Option.none() };
    const threeRoutes: ConnectionCatalogEntry = {
      ...lanEntry,
      alternateRoutes: [relayRoute, tailnetRoute],
    };
    expect(
      orderBotConnectionRoutes(threeRoutes, tailnetTarget).map((route) => route.target),
    ).toEqual([tailnetTarget, lanTarget, relayTarget]);
  });

  effectIt.effect("authorizes the active prepared route before entry.target", () =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const layer = yield* authorizationLayer({
        entry: lanEntry,
        preparedTarget: relayTarget,
        remote: {
          authorizeDpop: (input) => {
            calls.push(input);
            return Effect.succeed(relayAuthorization);
          },
        },
      });
      const authorized = yield* freshBotSocketAuthorization(ENVIRONMENT_ID).pipe(
        Effect.provide(layer),
      );
      expect(calls).toEqual([{ expectedEnvironmentId: ENVIRONMENT_ID }]);
      expect(authorized.socketUrl.startsWith("wss://relay.example.test/ws?")).toBe(true);
      expect(authorized.socketUrl).toContain("wsTicket=relay-ticket");
      expect(authorized.socketHeaders).toEqual({ authorization: "Bearer relay-token" });
    }),
  );

  effectIt.effect("falls back to the alternate Relay route when the LAN target times out", () =>
    Effect.gen(function* () {
      const calls: Array<{
        readonly expectedEnvironmentId: EnvironmentId;
        readonly directEndpoint?: {
          readonly httpBaseUrl: string;
          readonly wsBaseUrl: string;
        };
      }> = [];
      const layer = yield* authorizationLayer({
        entry: lanEntry,
        remote: {
          authorizeDpop: (input) => {
            calls.push(input);
            if (input.directEndpoint !== undefined) {
              return Effect.fail(
                new ConnectionTransientError({
                  reason: "timeout",
                  detail: "http://10.1.0.4:3773/.well-known/t3/environment timed out after 3000ms",
                }),
              );
            }
            return Effect.succeed(relayAuthorization);
          },
        },
      });
      const authorized = yield* freshBotSocketAuthorization(ENVIRONMENT_ID).pipe(
        Effect.provide(layer),
      );
      expect(calls).toEqual([
        {
          expectedEnvironmentId: ENVIRONMENT_ID,
          directEndpoint: {
            httpBaseUrl: LAN_HTTP_BASE_URL,
            wsBaseUrl: LAN_WS_BASE_URL,
          },
        },
        { expectedEnvironmentId: ENVIRONMENT_ID },
      ]);
      expect(authorized.socketUrl.startsWith("wss://relay.example.test/ws?")).toBe(true);
      expect(authorized.socketUrl).toContain("wsTicket=relay-ticket");
      expect(authorized.socketUrl).toContain("orchestrationProtocol=");
      expect(authorized.socketHeaders).toEqual({ authorization: "Bearer relay-token" });
    }),
  );

  effectIt.effect("reports a transport failure instead of an SSH-unsupported route error", () =>
    Effect.gen(function* () {
      const relayFailure = new ConnectionTransientError({
        reason: "timeout",
        detail: "The Relay route timed out.",
      });
      const layer = yield* authorizationLayer({
        entry: {
          target: sshTarget,
          profile: Option.none(),
          alternateRoutes: [relayRoute],
          enabled: true,
        },
        remote: {
          authorizeDpop: () => Effect.fail(relayFailure),
        },
      });
      const failure = yield* freshBotSocketAuthorization(ENVIRONMENT_ID).pipe(
        Effect.provide(layer),
        Effect.flip,
      );
      expect(failure).toBe(relayFailure);
    }),
  );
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
    const groupIntentKey = botGroupMessageIntentKey({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "group-1",
      threadId: "thread-1",
      text: "@alpha build",
    });
    expect(groupIntentKey).toBe(
      JSON.stringify([String(ENVIRONMENT_ID), "group-1", "thread-1", "@alpha build"]),
    );
    expect(
      botGroupMessageIntentKey({
        environmentId: String(OTHER_ENVIRONMENT_ID),
        groupId: "group-1",
        threadId: "thread-1",
        text: "@alpha build",
      }),
    ).not.toBe(groupIntentKey);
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
});

describe("mobile known Bot thread cache storage", () => {
  it("round-trips snapshots past one SecureStore value in bounded chunks and clears stale chunks", () => {
    const key = "t3code.known-bot-threads.test";
    const value = JSON.stringify({
      version: 1,
      threads: Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `environment:test:thread-${index}`,
          {
            environmentId: "environment:test",
            threadId: `thread-${index}`,
            botId: "bot-1",
            homeEnvironmentId: "environment:test",
            chatId: `chat-${index}`,
            chatKind: "side",
          },
        ]),
      ),
    });
    expect(value.length).toBeGreaterThan(2048);
    mobileKnownBotThreadStorage.setItem(key, value);
    expect(mobileKnownBotThreadStorage.getItem(key)).toBe(value);
    mobileKnownBotThreadStorage.setItem(key, "{}");
    expect(mobileKnownBotThreadStorage.getItem(key)).toBe("{}");
    mobileKnownBotThreadStorage.removeItem?.(key);
    expect(mobileKnownBotThreadStorage.getItem(key)).toBeNull();
  });
});

describe("bot profile purpose, template preview and PR watch helpers", () => {
  it("reads and rewrites only the SOUL goal while preserving other sections", () => {
    expect(botSoulGoal(null)).toBe("");
    expect(botSoulGoal("# Soul\n\n## Goal\nWatch releases\n\n## Rules\nBe calm")).toBe(
      "Watch releases",
    );
    expect(withBotSoulGoal("# Soul\n\n## Goal\nOld goal\n\n## Rules\nBe calm", "New goal")).toBe(
      "# Soul\n\n## Goal\nNew goal\n\n## Rules\nBe calm",
    );
    expect(withBotSoulGoal("# Soul\n\n## Rules\nBe calm", "New goal")).toBe(
      "# Soul\n\n## Rules\nBe calm\n\n## Goal\nNew goal",
    );
    expect(withBotSoulGoal("## Goal\nOld goal", "  ")).toBe("");
  });

  it("projects template preview fields and falls back for old hosts", () => {
    const base: BotTemplateSummary = {
      id: "pr-review",
      category: "coding",
      name: "Pull request review",
      line: "Reviews pull requests",
      mascot: "fox",
      skills: ["pr-review"],
      connectors: ["github", "linear"],
      scheduleCount: 2,
    };
    expect(botTemplatePreview(base)).toEqual({
      firstChat: null,
      skills: ["pr-review"],
      integrations: ["GitHub", "Linear"],
      schedules: [],
      scheduleFallbackCount: 2,
      needsSetup: null,
    });
    expect(
      botTemplatePreview({
        ...base,
        firstChat: "Asks which repos to cover.",
        schedules: [{ when: "Mondays at 9 AM", what: "Weekly report" }],
        needsSetup: "Connect GitHub first.",
      } as BotTemplateSummary),
    ).toEqual({
      firstChat: "Asks which repos to cover.",
      skills: ["pr-review"],
      integrations: ["GitHub", "Linear"],
      schedules: [{ when: "Mondays at 9 AM", what: "Weekly report" }],
      scheduleFallbackCount: 0,
      needsSetup: "Connect GitHub first.",
    });
  });

  it("keeps the mobile local connector apps scoped to Telegram, Lark, Slack and Discord and searchable", () => {
    expect(BOT_APPS.map((app) => app.id)).toEqual(["telegram", "lark", "slack", "discord"]);
    expect(BOT_APPS.map((app) => app.connectorPlatform)).toEqual([
      "telegram",
      "lark",
      "slack",
      "discord",
    ]);
    expect(BOT_APPS.map((app) => app.setup)).toEqual([
      "connector",
      "connector",
      "connector",
      "connector",
    ]);
    expect(BOT_APPS.some((app) => String(app.id) === "github")).toBe(false);
    expect(findBotApp("telegram").name).toBe("Telegram");
    expect(findBotApp("lark").name).toBe("Lark");
    expect(findBotApp("slack").name).toBe("Slack Socket Mode");
    expect(findBotApp("discord").name).toBe("Discord Gateway");
    expect(filterBotApps("botfather").map((app) => app.id)).toEqual(["telegram"]);
    expect(filterBotApps("feishu").map((app) => app.id)).toEqual(["lark"]);
    expect(filterBotApps("  ").map((app) => app.id)).toEqual([
      "telegram",
      "lark",
      "slack",
      "discord",
    ]);
    expect(filterBotApps("slack").map((app) => app.id)).toEqual(["slack"]);
    expect(filterBotApps("intents").map((app) => app.id)).toEqual(["discord"]);
  });

  it("builds web-compatible GitHub PR watch automations and recognizes existing watches", () => {
    const draft = buildBotPrWatchDraft({
      repo: " owner/repo ",
      branch: " main",
      event: "ci.failed",
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.value).toEqual({
      title: "PR watch: owner/repo",
      prompt: "Watch owner/repo on main for ci.failed and report when something needs attention.",
      schedule: "event:github",
      timeZone: defaultAutomationTimeZone(),
      status: "active",
    });
    expect(buildBotPrWatchDraft({ repo: "  " })).toMatchObject({ ok: false });
    expect(isBotPrWatchAutomation({ schedule: "event:github", eventSource: null })).toBe(true);
    expect(isBotPrWatchAutomation({ schedule: null, eventSource: "github" })).toBe(true);
    expect(isBotPrWatchAutomation({ schedule: "0 9 * * *", eventSource: null })).toBe(false);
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
    expect(wire.soulContent).toBe("## Goal\nKeeps releases moving and drafts release notes");

    const automatic = botCreateWireInput({ name: "Ops", purpose: "Watches deploys" });
    expect(automatic.timeZone).toBe(deviceTimeZone());
    expect(automatic.goal).toBe("Watches deploys");
    expect(automatic.soulContent).toBe("## Goal\nWatches deploys");
    expect(automatic.soulContent).not.toContain(deviceTimeZone());
  });
});

describe("Orca machine switcher and chat-first mobile navigation", () => {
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
});

describe("bot summaries and change sync", () => {
  it("maps needs-you and working counts from a bot summary record", () => {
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
    expect(botChangeTouchesBot({ resourceKind: "wait", botId: BOT_ID }, String(BOT_ID))).toBe(true);
  });

  it("prefers the structured recordedHomeMachineId over regex fallback", () => {
    const mismatch =
      "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.";
    expect(preferredRecordedHomeMachineId("machine-recorded", mismatch)).toBe("machine-recorded");
    expect(preferredRecordedHomeMachineId(null, mismatch)).toBe("machine-old");
    expect(preferredRecordedHomeMachineId("  ", mismatch)).toBe("machine-old");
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

  it("offers Home write conflict and abandon copy that never promises an undo", () => {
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
  });
});

describe("R3 mobile bot regression guards", () => {
  it("advances the group poll cursor to nextAfterSequence", () => {
    expect(nextBotGroupAfterSequence({ nextAfterSequence: 7 })).toBe(7);
    expect(nextBotGroupAfterSequence({ nextAfterSequence: 12 })).toBe(12);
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
    expect(botGroupSendScopeIsCurrent(scope, scope, 2, 2)).toBe(true);
    expect(botGroupSendScopeIsCurrent(scope, { ...scope, environmentId: "env-2" }, 2, 2)).toBe(
      false,
    );
    // A -> B -> A restores the same ids, so only the bumped generation distinguishes it.
    expect(botGroupSendScopeIsCurrent(scope, scope, 3, 1)).toBe(false);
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
  });

  it("gates import apply on the exact previewed directory", () => {
    expect(defaultAutomationTimeZone().length).toBeGreaterThan(0);
    expect(botImportApplyReady({ sourceDir: "/bots/alpha" }, " /bots/alpha ")).toBe(true);
    expect(botImportApplyReady({ sourceDir: "/bots/alpha" }, "/bots/beta")).toBe(false);
    expect(botImportApplyReady(null, "/bots/alpha")).toBe(false);
  });
});

describe("R4 visual schedules, proactive upkeep, write-only credentials and folders", () => {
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

    expect(
      botConnectorCredentialsForPlatform(
        "lark",
        {
          appId: " cli_123 ",
          appSecret: " secret ",
          verificationToken: " should-not-travel ",
          signingSecret: " should-not-travel ",
        },
        "long_connection",
      ),
    ).toEqual({ appId: "cli_123", appSecret: "secret" });
    expect(
      botConnectorCredentialsForPlatform("slack", {
        appToken: " xapp-secret ",
        botToken: " xoxb-secret ",
        botUserId: " UBOT ",
        botUsername: " fixture_bot ",
        appId: "cli_should_not_travel",
        verificationToken: "should-not-travel",
      }),
    ).toEqual({
      appToken: "xapp-secret",
      botToken: "xoxb-secret",
      botUserId: "UBOT",
      botUsername: "fixture_bot",
    });
    expect(
      botConnectorCredentialsForPlatform("discord", {
        botToken: " discord-secret ",
        appToken: "should-not-travel",
        appSecret: "should-not-travel",
      }),
    ).toEqual({ botToken: "discord-secret" });

    const longConnection = buildBotConnectorConnectPayload({
      botId: "bot-1",
      platform: " lark ",
      accountId: "acct-1",
      region: "lark",
      connectionMode: "long_connection",
      credentials: {
        appId: " cli_lark ",
        appSecret: " secret ",
        verificationToken: "legacy-verification-secret",
        signingSecret: "legacy-signing-secret",
      },
    });
    expect(longConnection).toEqual({
      ok: true,
      value: {
        botId: BOT_ID,
        platform: "lark",
        accountId: "acct-1",
        region: "lark",
        connectionMode: "long_connection",
        credentials: { appId: "cli_lark", appSecret: "secret" },
      },
    });
    expect(
      buildBotConnectorConnectPayload({
        botId: "bot-1",
        platform: "lark",
        accountId: "acct-1",
        connectionMode: "long_connection",
        credentials: { appId: "cli_lark" },
      }),
    ).toEqual({ ok: false, message: "Enter the Lark app secret." });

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
      expect(lark.value.region).toBe("feishu");
      expect(lark.value.connectionMode).toBe("webhook");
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

  it("forwards mascot tokens verbatim and omits an undefined mascot from bot profile updates", () => {
    const starC = buildBotProfileUpdatePayload({ botId: "bot-1", mascot: "brand:star-c" });
    expect(starC).toEqual({
      ok: true,
      value: { botId: BOT_ID, mascot: "brand:star-c" },
    });
    const ceramic = buildBotProfileUpdatePayload({ botId: "bot-1", mascot: "ceramic:cube:ivory" });
    expect(ceramic).toEqual({
      ok: true,
      value: { botId: BOT_ID, mascot: "ceramic:cube:ivory" },
    });
    const plush = buildBotProfileUpdatePayload({ botId: "bot-1", mascot: "plush:bear:sky" });
    expect(plush).toEqual({
      ok: true,
      value: { botId: BOT_ID, mascot: "plush:bear:sky" },
    });
    const emoji = buildBotProfileUpdatePayload({ botId: "bot-1", mascot: "🦊" });
    expect(emoji).toEqual({ ok: true, value: { botId: BOT_ID, mascot: "🦊" } });
    const cleared = buildBotProfileUpdatePayload({ botId: "bot-1", mascot: null });
    expect(cleared).toEqual({ ok: true, value: { botId: BOT_ID, mascot: null } });

    const omitted = buildBotProfileUpdatePayload({ botId: "bot-1", name: "Alpha" });
    expect(omitted.ok).toBe(true);
    if (omitted.ok) {
      expect(omitted.value).toEqual({ botId: BOT_ID, name: "Alpha" });
      expect("mascot" in omitted.value).toBe(false);
    }
  });
});

describe("R4 mobile closeout fixes", () => {
  it("returns startedThreadId and startedRunId from accept", () => {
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

    expect(safeSuggestionLink("javascript:alert(1)")).toBeNull();
    expect(safeSuggestionLink("https://user:pass@example.com/x")).toBeNull();
    expect(suggestionLinkLabel("https://www.example.com/docs")).toBe("Open example.com");
  });

  it("reads the tidy revision from unchanged and changed tidy-up runs", () => {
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

    const undo = buildBotTidyUpUndoPayload({ botId: " bot-1 ", revisionId: 7 });
    expect(undo).toEqual({
      ok: true,
      value: { botId: BOT_ID, revisionId: 7 },
    });
    expect(buildBotTidyUpUndoPayload({ botId: "bot-1", revisionId: 0 })).toMatchObject({
      ok: false,
    });
    expect(buildBotTidyUpUndoPayload({ botId: "", revisionId: 3 })).toMatchObject({ ok: false });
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

    expect(formatBotScheduleTimeField("9")).toBe("09");
    expect(formatBotScheduleTimeField("5")).toBe("05");
    expect(formatBotScheduleTimeField("09")).toBe("09");
    expect(formatBotScheduleTimeField("")).toBe("");
  });

  it("hides the Lark webhook URL until an account ID exists and copies the encoded full URL", () => {
    expect(botLarkWebhookUrl("", "https://host.test")).toBeNull();
    expect(botLarkWebhookUrl("   ", null)).toBeNull();
    expect(botLarkWebhookUrl("main lark/bot", "https://host.test")).toBe(
      "https://host.test/bot-connectors/lark/webhook/main%20lark%2Fbot",
    );
    expect(botLarkWebhookUrl("main-lark-bot")).toBe("/bot-connectors/lark/webhook/main-lark-bot");
  });

  it("gates Disconnect on paired/configured and falls back blank display names", () => {
    expect(botConnectorAccountCanDisconnect("paired")).toBe(true);
    expect(botConnectorAccountCanDisconnect("configured")).toBe(true);
    expect(botConnectorAccountCanDisconnect("disconnected")).toBe(false);
    expect(botConnectorAccountCanDisconnect("revoked")).toBe(false);
    expect(botConnectorAccountCanDisconnect("error")).toBe(true);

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
});
