// oxlint-disable t3code/no-dom-test-environment -- the only allowed test file cannot add a separate browser project file; this suite exercises effect timers and portals in jsdom
// oxlint-disable t3code/require-disposable-render -- jsdom effects, owner-window timers and portals need a directly managed root and act in this unit environment
// @vitest-environment jsdom
import { AuthOrchestrationOperateScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { BotId, BotOfferId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  BotFolderView,
  BotNeedSummary,
  BotOfferPreviewView,
  BotOfferView,
  BotSummary,
  BotTemplateSummary,
  BotWorkerSummary,
} from "@t3tools/contracts/bots";
import type {
  BotHomeWriteIntentView,
  BotProactiveSettingsView,
  BotResourceChangeView,
  BotSuggestionView,
  BotWorkerStopResult,
  BotWorkspaceSnapshotView,
} from "@t3tools/contracts/rpc";
import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  BOT_MASCOT_ACTIVITIES,
  BOT_MASCOT_STAR_C_TOKEN,
  CHAOS_BRAND_MASCOT_GLAZE_GRADIENT,
  CHAOS_BRAND_MASCOT_SMALL,
  BotMascotEventCoordinator,
  type AggregatedBotEntry,
  type BotMascotEventSnapshot,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentConflictReasonBody,
  botHomeWriteIntentUnverifiedCommitNotice,
  botMascotAvatarKey,
  brandStarCMascotAppearance,
  buildBotCreateDraft,
  botGroupDrafts,
  botGroupMessageIntentKey,
  botGroupMessageSendPayload,
  computeGlobalNeedsYouBadge,
  filterBotsByQuery,
  filterKnownBotThreads,
  filterTemplatesByCategoryAndQuery,
  getKnownBotThreadsSnapshot,
  humanizeBotSchedule,
  isKnownBotThread,
  parseScheduleToPreset,
  partitionWorkersByState,
  resolveBotMascotPersonality,
  schedulePresetToCron,
  sortBotsForHeader,
} from "@t3tools/client-runtime/bots";
import { act, createElement, Fragment, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { useRightPanelStore } from "../../rightPanelStore";
import { environmentSession } from "../../state/session";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { PortalContainerContext } from "../ui/portal-container";
import { SidebarProvider } from "../ui/sidebar";
import { BotCreateDialog, type BotCreateSubmitInput } from "./BotCreateDialog";
import { getBotOfferStore } from "./BotOfferCardRpc";
import { submitBotCreateOnce } from "./botCreateFlow";
import {
  clearBotProfileDraftDirty,
  confirmDiscardBotDraft,
  isBotProfileDraftDirty,
} from "./botDraftGuard";
import { BotHomePanel, botHomeSelectionTarget, safeSuggestionLink } from "./BotHomePanel";
import {
  BotMascot,
  BotMascotTransferHost,
  buildBotMascotObservedEvents,
  resolveBotMascotActivityFromTurnItems,
} from "./BotMascot";
import { getBotMascotPlushAssetUrl } from "./botMascotPlushAssets";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import { BotTopBar, groupBotsForHeader } from "./BotTopBar";
import {
  AutomationsPanel,
  BotBackupImportPanel,
  BotGroupChatPanel,
  BotMachineAuthorityPanel,
  BotWorkspacePanels,
  ConnectorsPanel,
  EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  GroupsPanel,
  MachinePanel,
  MemoryPanel,
  NativeChatThread,
  botWorkspacePanelKeys,
  buildBotConnectorCredentials,
  clearBotConnectorSecretFields,
  larkWebhookPath,
  larkWebhookUrl,
  preferredRecordedHomeMachineId,
  resolveReconfirmTargetMachineId,
} from "./BotWorkspaceView";
import { BotAppCatalogView, botConnectorAccountPresentation } from "./settings/BotAppCatalog";
import { BotSettingsModal } from "./settings/BotSettingsModal";
import { BotMemoryEditorStatusText, botMemoryEditorStatus } from "./settings/BotMemoryPanel";
import { buildBotCustomTemplateDefinition } from "./settings/BotBackupImportPanel";
import { BotWorkerList } from "./BotWorkerList";
import { botGroupRouteSearch, validateBotGroupRouteSearch } from "./groups/botGroupNavigation";
import { BotGroupRoomPage } from "./groups/BotGroupRoomPage";
import { BotGroupsDirectoryPage } from "./groups/BotGroupsDirectoryPage";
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
  hasBotThreadId,
  mergeWorkersWithThreadScan,
  workerFromView,
  createBotRpcClientPool,
  defaultAutomationTimeZone,
  makeDefaultBotRpcInvoker,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  setWorkerScanThreadsForTest,
  useBotsStore,
  createInitialBotsControllerState,
  createMemoryEditorState,
  effectiveBotTimeZone,
  disabledBotsMessage,
  needsFromBotNow,
  reduceBotsControllerState,
  reduceMemoryEditorState,
  switchSidebarView,
  threadControlToWorker,
  tidyRevisionFromRun,
  type BotChatView,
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

function groupMessageFixture(
  overrides: Partial<BotGroupRouteView["message"]> = {},
): BotGroupRouteView["message"] {
  return { ...groupRouteFixture().message, ...overrides };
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
    sourceReachability: "reachable",
    homeReachable: true,
    lastConfirmedAt: T0,
    unresolvedActions: [],
    sourceBoundWorkers: [],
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
  useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
  useBotsStore.setState({
    environmentId: ENVIRONMENT_ID,
    botCapableEnvironmentIds: [ENVIRONMENT_ID],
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
  const base = {
    ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID),
    connectorsTelegramSetup: async (input: {
      readonly deleteExistingWebhook?: boolean;
    }): Promise<Awaited<ReturnType<BotRpcInvoker["connectorsTelegramSetup"]>>> => ({
      ok: true,
      value: {
        status: "ready",
        bot: { id: "bot-1", username: "test_bot", firstName: "Test Bot" },
        webhook: { url: "" },
        deletedExistingWebhook: input.deleteExistingWebhook === true,
      },
    }),
  };
  delete base.summariesList;
  delete base.botThreadResolve;
  return { ...base, ...overrides };
}

beforeEach(() => {
  useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
});

afterEach(() => {
  setBotRpcInvokerFactoryForTest(null);
  getBotOfferStore().reset();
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
      workspaceOpen: false,
      workspaceSection: "memory",
      preparingBotId: null,
      settingsDrawerOpen: false,
      settingsDrawerTab: "memory",
    };
    const switched = switchSidebarView(ui, "workers");
    expect(switched).toEqual({ ...ui, view: "workers" });
    expect(switchSidebarView(switched, "workers")).toBe(switched);
    expect(switchSidebarView(switched, "projects")).toEqual(ui);
  });
});

describe("bot helpers normalized for the desktop UI", () => {
  it("normalizes create drafts and seeds only the goal into SOUL.md", () => {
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
      }),
    ).toBe("# Soul\n\n## Goal\nWatch releases");
    expect(botSoulSeed({ existing: null, goal: " " })).toBeNull();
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
    expect(html).not.toContain('data-testid="bots-machine-selector"');
    expect(html).not.toContain('aria-label="Environment"');
    expect(html).toContain("<ul");
    expect(html).not.toContain('role="listitem"');
    expect(html).toContain('data-testid="bots-collapse-toggle"');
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
    expect(closed).toContain("This chat is closed.");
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
    expect(html).toContain('data-testid="worker-group-bot-1"');
    expect(html).toContain('data-testid="worker-row-t-running"');
    expect(html).toContain('data-testid="worker-row-t-taken"');
    expect(html).toContain('data-testid="worker-row-t-complete"');
    expect(html).toContain("Running");
    expect(html).toContain("Completed");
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

  it("dispatches identical group sends independently across A -> B without leaking A results into B", async () => {
    const otherEnvironmentId = EnvironmentId.make("environment:other");
    const calls: Array<{
      readonly environmentId: string;
      readonly text: string;
      readonly clientRequestId: string | undefined;
    }> = [];
    const aSuccess = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const aFailure = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const bSuccess = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        list: async () => ({ ok: true, value: { bots: [] } }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        groupsMessageSend: async (input) => {
          calls.push({
            environmentId: String(environmentId),
            text: input.text,
            clientRequestId: input.clientRequestId,
          });
          if (String(environmentId) === String(ENVIRONMENT_ID)) {
            return input.text === "Race" ? await aSuccess.promise : await aFailure.promise;
          }
          return await bSuccess.promise;
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID, otherEnvironmentId] });
    const selectGroup = () =>
      useBotsStore.setState((state) => ({
        controller: {
          ...state.controller,
          selectedGroupId: "group-1",
          selectedGroupThreadId: "group-thread-1",
        },
      }));
    selectGroup();
    const store = useBotsStore.getState();
    const aRace = store.sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Race",
    });
    const aError = store.sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Stale error",
    });
    await drain();
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.environmentId === String(ENVIRONMENT_ID))).toBe(true);

    store.setEnvironment(otherEnvironmentId);
    await drain();
    selectGroup();
    const bRace = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Race",
    });
    await drain();
    expect(calls.map((call) => call.environmentId)).toEqual([
      String(ENVIRONMENT_ID),
      String(ENVIRONMENT_ID),
      String(otherEnvironmentId),
    ]);
    expect(calls[0]?.clientRequestId).not.toBe(calls[2]?.clientRequestId);

    aSuccess.resolve({
      ok: true,
      value: groupRouteFixture({
        message: groupMessageFixture({ id: "message-a", sequence: 1, text: "Race" }),
      }),
    });
    aFailure.resolve({
      ok: false,
      error: { kind: "unavailable", message: "stale A error" },
    });
    bSuccess.resolve({
      ok: true,
      value: groupRouteFixture({
        message: groupMessageFixture({ id: "message-b", sequence: 2, text: "Race" }),
      }),
    });
    await Promise.all([aRace, aError, bRace]);
    await drain();

    expect(calls).toHaveLength(3);
    const controller = useBotsStore.getState().controller;
    expect(controller.environmentId).toBe(otherEnvironmentId);
    expect(controller.groupRoutes.map((route) => route.message.id)).toEqual(["message-b"]);
    expect(controller.groupMessages.map((message) => message.id)).toEqual(["message-b"]);
    expect(controller.notice).toBeNull();
    expect(controller.error).toBeNull();
  });

  it("drops stale A -> B -> A group send success and failure after the generation changes", async () => {
    const otherEnvironmentId = EnvironmentId.make("environment:other");
    const staleSuccess = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const staleFailure = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const calls: Array<{ readonly text: string; readonly clientRequestId: string | undefined }> =
      [];
    let freshCalls = 0;
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        list: async () => ({ ok: true, value: { bots: [] } }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        groupsMessageSend: async (input) => {
          calls.push({ text: input.text, clientRequestId: input.clientRequestId });
          if (String(environmentId) !== String(ENVIRONMENT_ID)) {
            return { ok: false, error: { kind: "unavailable", message: "unexpected B send" } };
          }
          if (input.text === "Stale success") return await staleSuccess.promise;
          if (input.text === "Stale failure") return await staleFailure.promise;
          freshCalls += 1;
          return {
            ok: true,
            value: groupRouteFixture({
              message: groupMessageFixture({ id: "fresh-message", sequence: 3, text: "Fresh A" }),
            }),
          };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID, otherEnvironmentId] });
    const selectGroup = () =>
      useBotsStore.setState((state) => ({
        controller: {
          ...state.controller,
          selectedGroupId: "group-1",
          selectedGroupThreadId: "group-thread-1",
        },
      }));
    selectGroup();
    const store = useBotsStore.getState();
    const staleSuccessSend = store.sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Stale success",
    });
    const staleFailureSend = store.sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Stale failure",
    });
    await drain();

    store.setEnvironment(otherEnvironmentId);
    await drain();
    store.setEnvironment(ENVIRONMENT_ID);
    await drain();
    selectGroup();

    const fresh = await useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Fresh A",
    });
    expect(fresh.ok).toBe(true);
    expect(freshCalls).toBe(1);
    const before = useBotsStore.getState().controller;
    expect(before.groupRoutes.map((route) => route.message.id)).toEqual(["fresh-message"]);
    expect(before.groupMessages.map((message) => message.id)).toEqual(["fresh-message"]);
    expect(before.notice).toBeNull();
    expect(before.error).toBeNull();

    staleSuccess.resolve({
      ok: true,
      value: groupRouteFixture({
        message: groupMessageFixture({
          id: "stale-message",
          sequence: 4,
          text: "Stale success",
        }),
      }),
    });
    staleFailure.resolve({
      ok: false,
      error: { kind: "unavailable", message: "stale A error" },
    });
    await Promise.all([staleSuccessSend, staleFailureSend]);
    await drain();

    const after = useBotsStore.getState().controller;
    expect(after.groupRoutes.map((route) => route.message.id)).toEqual(["fresh-message"]);
    expect(after.groupMessages.map((message) => message.id)).toEqual(["fresh-message"]);
    expect(after.notice).toBeNull();
    expect(after.error).toBeNull();
    expect(after.status).toBe("ready");

    const next = await useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Stale success",
    });
    expect(next.ok).toBe(true);
    expect(calls).toHaveLength(4);
    expect(calls[3]?.clientRequestId).not.toBe(calls[0]?.clientRequestId);
  });

  it("joins identical-text group send across A -> B -> A and applies the route and message on return", async () => {
    const pending = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    let calls = 0;
    const otherEnvironmentId = EnvironmentId.make("env-other");
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        list: async () => ({ ok: true, value: { bots: [] } }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        groupsMessageSend: async () => {
          if (environmentId === ENVIRONMENT_ID) {
            calls += 1;
            return await pending.promise;
          }
          return { ok: true, value: groupRouteFixture() };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID, otherEnvironmentId] });
    const selectGroup = () =>
      useBotsStore.setState((state) => ({
        controller: {
          ...state.controller,
          selectedGroupId: "group-1",
          selectedGroupThreadId: "group-thread-1",
        },
      }));
    selectGroup();
    const store = useBotsStore.getState();
    const first = store.sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Same text",
    });
    await drain();

    store.setEnvironment(otherEnvironmentId);
    await drain();
    store.setEnvironment(ENVIRONMENT_ID);
    await drain();
    selectGroup();

    const second = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Same text",
    });
    await drain();
    expect(calls).toBe(1);

    pending.resolve({
      ok: true,
      value: groupRouteFixture({
        message: groupMessageFixture({ id: "joined-msg", sequence: 2, text: "Same text" }),
      }),
    });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const after = useBotsStore.getState().controller;
    expect(after.groupRoutes.map((route) => route.message.id)).toEqual(["joined-msg"]);
    expect(after.groupMessages.map((message) => message.id)).toEqual(["joined-msg"]);
  });

  it("drops a stale group send failure after switching bots on the same environment", async () => {
    const pendingFailure = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMessageSend: async () => await pendingFailure.promise,
      }),
    );
    seedSelectedBot();
    const botTwo = BotId.make("bot-2");
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedBotId: BOT_ID,
        selectedGroupId: "group-1",
        selectedGroupThreadId: "group-thread-1",
      },
    }));
    const inflight = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Will fail after bot switch",
    });
    await drain();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedBotId: botTwo,
        error: null,
        notice: null,
      },
    }));
    pendingFailure.resolve({ ok: false, error: { kind: "unavailable", message: "stale boom" } });
    const result = await inflight;
    expect(result.ok).toBe(false);
    const after = useBotsStore.getState().controller;
    expect(after.error).toBeNull();
    expect(after.notice).toBeNull();
  });

  it("drops a stale group send failure across null -> bot B -> null selection changes", async () => {
    const pendingFailure = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMessageSend: async () => await pendingFailure.promise,
      }),
    );
    seedSelectedBot();
    const botTwo = BotId.make("bot-2");
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedBotId: null,
        selectedGroupId: "group-1",
        selectedGroupThreadId: "group-thread-1",
        error: null,
        notice: null,
      },
    }));
    const inflight = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Will fail after null round-trip",
    });
    await drain();

    await useBotsStore.getState().selectBot(botTwo);
    await drain();
    await useBotsStore.getState().selectBot(null);
    await drain();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        error: null,
        notice: null,
      },
    }));

    pendingFailure.resolve({
      ok: false,
      error: { kind: "unavailable", message: "stale null boom" },
    });
    const result = await inflight;
    expect(result.ok).toBe(false);
    const after = useBotsStore.getState().controller;
    expect(after.error).toBeNull();
    expect(after.notice).toBeNull();
  });

  it("drops stale group send failure and success across bot-created and bot-deleted null round-trips", async () => {
    const pendingFailure = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const pendingSuccess = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMessageSend: async (input) =>
          input.text === "fail" ? await pendingFailure.promise : await pendingSuccess.promise,
      }),
    );
    seedBotsTestEnvironment();
    const botTwo = BotId.make("bot-created-deleted");
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedBotId: null,
        selectedGroupId: "group-1",
        selectedGroupThreadId: "group-thread-1",
        error: null,
        notice: null,
      },
    }));
    const inflightFailure = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "fail",
    });
    const inflightSuccess = useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "ok",
    });
    await drain();

    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "bot-created",
        bot: botRecord({ botId: botTwo }),
        homeChat: chatFixture({ botId: botTwo, kind: "home" }),
      }),
    }));
    expect(useBotsStore.getState().controller.selectedBotId).toBe(botTwo);
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "bot-deleted",
        botId: botTwo,
      }),
    }));
    expect(useBotsStore.getState().controller.selectedBotId).toBeNull();

    pendingFailure.resolve({
      ok: false,
      error: { kind: "unavailable", message: "stale reducer boom" },
    });
    pendingSuccess.resolve({
      ok: true,
      value: groupRouteFixture({
        message: groupMessageFixture({ id: "stale-reducer-msg", sequence: 3, text: "ok" }),
      }),
    });
    const [rFail, rOk] = await Promise.all([inflightFailure, inflightSuccess]);
    expect(rFail.ok).toBe(false);
    expect(rOk.ok).toBe(true);
    const after = useBotsStore.getState().controller;
    expect(after.error).toBeNull();
    expect(after.notice).toBeNull();
    expect(after.groupRoutes).toEqual([]);
    expect(after.groupMessages).toEqual([]);
  });

  it("reuses the group send clientRequestId after failure and rotates it after acknowledgement", async () => {
    const inputs: Array<{ readonly text: string; readonly clientRequestId: string | undefined }> =
      [];
    let attempts = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMessageSend: async (input) => {
          attempts += 1;
          inputs.push({ text: input.text, clientRequestId: input.clientRequestId });
          if (attempts === 1) {
            return { ok: false, error: { kind: "unavailable", message: "lost ack" } };
          }
          return {
            ok: true,
            value: groupRouteFixture({
              message: groupMessageFixture({
                id: `message-${attempts}`,
                text: input.text,
                clientRequestId: input.clientRequestId ?? "missing",
              }),
            }),
          };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedGroupId: "group-1",
        selectedGroupThreadId: "group-thread-1",
      },
    }));
    const input = {
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Retry after lost ack",
    };
    const first = await useBotsStore.getState().sendGroupMessage(input);
    expect(first.ok).toBe(false);
    const second = await useBotsStore.getState().sendGroupMessage(input);
    expect(second.ok).toBe(true);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.clientRequestId).toBe(inputs[1]?.clientRequestId);

    const third = await useBotsStore.getState().sendGroupMessage(input);
    expect(third.ok).toBe(true);
    expect(inputs).toHaveLength(3);
    expect(inputs[2]?.clientRequestId).not.toBe(inputs[1]?.clientRequestId);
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
    expect(
      botGroupMessageIntentKey({
        environmentId: "environment:test",
        groupId: "g",
        threadId: "t",
        text: "a",
      }),
    ).toBe(JSON.stringify(["environment:test", "g", "t", "a"]));
  });

  it("switches machines directly through bots.switch.move, cancel and reconfirm without a manual preflight gate", async () => {
    let preflightCalls = 0;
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
        switchPreflight: async () => {
          preflightCalls += 1;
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

    const move = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
      sourceOffline: true,
    });
    expect(move.ok).toBe(true);
    expect(preflightCalls).toBe(0);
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

  it("re-binds the recorded Home through bots.homeAuthority.rebind and refuses an unusable draft", async () => {
    const rebindInputs: Array<Parameters<BotRpcInvoker["homeAuthorityRebind"]>[0]> = [];
    let workspaceReads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeAuthorityRebind: async (input) => {
          rebindInputs.push(input);
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              previousHomeMachineId: "machine-old",
              homeMachineId: String(TARGET_ENVIRONMENT_ID),
              reboundPreparations: 1,
            },
          };
        },
        workspaceGet: async () => {
          workspaceReads += 1;
          return { ok: true, value: workspaceSnapshotFixture() };
        },
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "notice",
        notice:
          "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.",
      }),
    }));

    const unchanged = await useBotsStore.getState().rebindHomeAuthority({
      botId: String(BOT_ID),
      expectedHomeMachineId: "machine-old",
      homeMachineId: "machine-old",
    });
    expect(unchanged.ok).toBe(false);
    expect(rebindInputs).toEqual([]);

    const rebound = await useBotsStore.getState().rebindHomeAuthority({
      botId: String(BOT_ID),
      expectedHomeMachineId: "machine-old",
      homeMachineId: String(TARGET_ENVIRONMENT_ID),
    });
    expect(rebound.ok).toBe(true);
    expect(rebindInputs).toEqual([
      {
        botId: BOT_ID,
        expectedHomeMachineId: "machine-old",
        homeMachineId: String(TARGET_ENVIRONMENT_ID),
      },
    ]);
    expect(useBotsStore.getState().controller.homeAuthorityRebind).toMatchObject({
      previousHomeMachineId: "machine-old",
      homeMachineId: String(TARGET_ENVIRONMENT_ID),
      reboundPreparations: 1,
    });
    expect(useBotsStore.getState().controller.notice).toBeNull();
    expect(workspaceReads).toBe(1);
  });

  it("keeps undelivered results until another bot is selected", () => {
    let state = reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "select-bot",
      botId: BOT_ID,
    });
    state = reduceBotsControllerState(state, {
      type: "workspace-loaded",
      snapshot: workspaceSnapshotFixture({
        undeliveredResults: [
          {
            outcomeId: "outcome-1",
            consumerKind: "chat",
            resultState: "failed",
            deliveryState: "waiting_for_review",
            finalText: null,
            errorCode: "connector_send_failed",
            errorMessage: "Telegram rejected the reply.",
            settledAt: T0,
            updatedAt: T0,
          },
        ],
      }),
    });
    expect(state.undeliveredResults).toMatchObject([
      { outcomeId: "outcome-1", deliveryState: "waiting_for_review" },
    ]);

    state = reduceBotsControllerState(state, { type: "select-bot", botId: OTHER_BOT_ID });
    expect(state.undeliveredResults).toEqual([]);
  });

  it("lists open Home write intents and handles retry, conflict and abandon refusals", async () => {
    const abandonInputs: Array<Parameters<BotRpcInvoker["homeWriteIntentAbandon"]>[0]> = [];
    const retryInputs: Array<Parameters<BotRpcInvoker["homeWriteIntentRetry"]>[0]> = [];
    const listInputs: Array<{ readonly botId: BotId; readonly includeClosed?: boolean }> = [];
    const intent = (overrides: Partial<BotHomeWriteIntentView> = {}): BotHomeWriteIntentView => ({
      intentId: "intent-pending",
      botId: BOT_ID,
      path: "MEMORY.md",
      baseVersion: 2,
      content: "proposed memory",
      clientRequestId: "req-1",
      status: "pending",
      source: "mcp",
      attemptCount: 1,
      conflictReason: null,
      lastError: null,
      committedRevision: null,
      executionEnvironmentId: ENVIRONMENT_ID,
      executionEpoch: 1,
      createdAt: T0,
      updatedAt: T0,
      committedAt: null,
      ...overrides,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeWriteIntentsList: async (botId, _limit, options) => {
          listInputs.push({
            botId,
            ...(options?.includeClosed === undefined
              ? {}
              : { includeClosed: options.includeClosed }),
          });
          const all =
            botId === BOT_ID
              ? [
                  intent(),
                  intent({
                    intentId: "intent-conflict",
                    status: "conflict",
                    conflictReason: "Version conflict: latest revision is 3.",
                  }),
                  intent({
                    intentId: "intent-committed",
                    status: "committed",
                    committedRevision: 4,
                  }),
                  intent({
                    intentId: "intent-rejected",
                    status: "rejected",
                    lastError:
                      "abandoned_by_owner: not needed; commit status could not be verified (提交状态未能核实): timeout",
                  }),
                ]
              : [];
          return {
            ok: true,
            value: {
              intents:
                options?.includeClosed === true
                  ? all
                  : all.filter((row) => row.status === "pending" || row.status === "conflict"),
            },
          };
        },
        homeWriteIntentRetry: async (input) => {
          retryInputs.push(input);
          if (input.intentId === "intent-committed") {
            return {
              ok: true,
              value: {
                intent: intent({
                  intentId: "intent-committed",
                  status: "committed",
                  committedRevision: 4,
                }),
              },
            };
          }
          if (input.intentId === "intent-conflict") {
            return {
              ok: true,
              value: {
                intent: intent({
                  intentId: "intent-conflict",
                  status: "conflict",
                  conflictReason: "Version conflict: latest revision is 3.",
                }),
              },
            };
          }
          return {
            ok: true,
            value: {
              intent: intent({ attemptCount: 2, lastError: "Home unreachable" }),
            },
          };
        },
        homeWriteIntentAbandon: async (input) => {
          abandonInputs.push(input);
          if (input.intentId === "intent-pending") {
            return {
              ok: false,
              error: {
                kind: "conflict",
                message:
                  "Intent intent-pending is already committed at revision 4; abandoning only stops local retries and cannot change a committed Home revision",
              },
            };
          }
          return {
            ok: true,
            value: {
              intent: intent({
                intentId: "intent-conflict",
                status: "rejected",
                lastError:
                  "abandoned_by_owner: the owner stopped retrying this write; commit status could not be verified (提交状态未能核实): timeout",
              }),
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const listed = await useBotsStore.getState().loadHomeWriteIntents(BOT_ID);
    expect(listed?.ok).toBe(true);
    expect(useBotsStore.getState().controller.homeWriteIntents.map((row) => row.intentId)).toEqual([
      "intent-pending",
      "intent-conflict",
    ]);
    // The default list never asks for closed rows and never exposes them as open.
    expect(listInputs).toEqual([{ botId: BOT_ID }]);
    expect(useBotsStore.getState().controller.closedHomeWriteIntents).toEqual([]);

    // Closed rows are read-only audit data, loaded only when the closed section asks for them.
    const closedListed = await useBotsStore.getState().loadClosedHomeWriteIntents(BOT_ID);
    expect(closedListed?.ok).toBe(true);
    expect(
      useBotsStore.getState().controller.closedHomeWriteIntents.map((row) => row.intentId),
    ).toEqual(["intent-committed", "intent-rejected"]);
    expect(
      useBotsStore.getState().controller.closedHomeWriteIntents.map((row) => row.status),
    ).toEqual(["committed", "rejected"]);
    expect(useBotsStore.getState().controller.homeWriteIntents.map((row) => row.intentId)).toEqual([
      "intent-pending",
      "intent-conflict",
    ]);
    expect(listInputs).toEqual([{ botId: BOT_ID }, { botId: BOT_ID, includeClosed: true }]);

    // Still pending: stays open so it can be tried again.
    const stillPending = await useBotsStore.getState().retryHomeWriteIntent({
      botId: BOT_ID,
      intentId: "intent-pending",
    });
    expect(stillPending.ok).toBe(true);
    expect(
      useBotsStore
        .getState()
        .controller.homeWriteIntents.find((row) => row.intentId === "intent-pending"),
    ).toMatchObject({ status: "pending", attemptCount: 2, lastError: "Home unreachable" });

    // Committed: the open row leaves the list.
    const committed = await useBotsStore.getState().retryHomeWriteIntent({
      botId: BOT_ID,
      intentId: "intent-committed",
    });
    expect(committed.ok).toBe(true);
    expect(
      useBotsStore
        .getState()
        .controller.homeWriteIntents.some((row) => row.intentId === "intent-committed"),
    ).toBe(false);

    // Conflict: stays visible with the reason, Home was not overwritten.
    const conflict = await useBotsStore.getState().retryHomeWriteIntent({
      botId: BOT_ID,
      intentId: "intent-conflict",
    });
    expect(conflict.ok).toBe(true);
    expect(
      useBotsStore
        .getState()
        .controller.homeWriteIntents.find((row) => row.intentId === "intent-conflict"),
    ).toMatchObject({
      status: "conflict",
      conflictReason: "Version conflict: latest revision is 3.",
    });
    expect(retryInputs).toEqual([
      { botId: BOT_ID, intentId: "intent-pending" },
      { botId: BOT_ID, intentId: "intent-committed" },
      { botId: BOT_ID, intentId: "intent-conflict" },
    ]);

    // A committed refusal is returned verbatim and leaves the row open.
    const refused = await useBotsStore.getState().abandonHomeWriteIntent({
      botId: BOT_ID,
      intentId: "intent-pending",
    });
    expect(refused).toMatchObject({
      ok: false,
      error: {
        kind: "conflict",
        message:
          "Intent intent-pending is already committed at revision 4; abandoning only stops local retries and cannot change a committed Home revision",
      },
    });
    expect(
      useBotsStore
        .getState()
        .controller.homeWriteIntents.some((row) => row.intentId === "intent-pending"),
    ).toBe(true);

    // Abandon without a verifiable commit closes the row and keeps the unverified note.
    const abandoned = await useBotsStore.getState().abandonHomeWriteIntent({
      botId: BOT_ID,
      intentId: "intent-conflict",
    });
    expect(abandoned).toMatchObject({
      ok: true,
      value: { intent: { status: "rejected", botId: BOT_ID } },
    });
    if (abandoned.ok) {
      expect(abandoned.value.intent.lastError).toContain("提交状态未能核实");
    }
    expect(abandonInputs).toEqual([
      { botId: BOT_ID, intentId: "intent-pending" },
      { botId: BOT_ID, intentId: "intent-conflict" },
    ]);
    expect(
      useBotsStore
        .getState()
        .controller.homeWriteIntents.some((row) => row.intentId === "intent-conflict"),
    ).toBe(false);
  });

  const renderMemoryPanel = (controller: BotsControllerState, canOperate: boolean): string => {
    const session = {
      authenticated: true,
      permissions: canOperate ? [AuthOrchestrationOperateScope] : [],
      scopes: canOperate ? [AuthOrchestrationOperateScope] : [],
      auth: {},
    } as unknown as AuthSessionState;
    const registry = AtomRegistry.make({
      initialValues: [
        [
          environmentSession.sessionStateAtom(ENVIRONMENT_ID),
          AsyncResult.success(session),
          { skipInitialRun: true },
        ],
      ],
    });
    try {
      return renderToStaticMarkup(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(MemoryPanel, { controller, botId: BOT_ID, environmentId: ENVIRONMENT_ID }),
        ),
      );
    } finally {
      registry.dispose();
    }
  };

  it("renders pending, conflict and recently closed Home writes at the client boundary", () => {
    const intent = (overrides: Partial<BotHomeWriteIntentView> = {}): BotHomeWriteIntentView => ({
      intentId: "intent-pending",
      botId: BOT_ID,
      path: "MEMORY.md",
      baseVersion: 2,
      content: "pending memory",
      clientRequestId: "req-pending",
      status: "pending",
      source: "mcp",
      attemptCount: 1,
      conflictReason: null,
      lastError: null,
      committedRevision: null,
      executionEnvironmentId: ENVIRONMENT_ID,
      executionEpoch: 1,
      createdAt: T0,
      updatedAt: T0,
      committedAt: null,
      ...overrides,
    });
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      homeWriteIntents: [
        intent(),
        intent({
          intentId: "intent-conflict",
          content: "conflict memory",
          status: "conflict",
          conflictReason: "Version conflict: latest revision is 3.",
        }),
      ],
      closedHomeWriteIntents: [
        intent({
          intentId: "intent-committed",
          content: "committed memory",
          status: "committed",
          committedRevision: 4,
        }),
        intent({
          intentId: "intent-rejected",
          content: "rejected memory",
          status: "rejected",
          lastError:
            "abandoned_by_owner: not needed; commit status could not be verified (提交状态未能核实): timeout",
        }),
      ],
    };

    const html = renderMemoryPanel(controller, true);
    expect(html).toContain('data-testid="bot-home-write-intents"');
    const buttonTag = (markup: string, testId: string): string => {
      const match = markup.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
      expect(match).not.toBeNull();
      return match![0];
    };
    const isDisabled = (tag: string): boolean => /\sdisabled(?:=|\s|>)/.test(tag);
    const rowBetween = (markup: string, testId: string): string => {
      const start = markup.indexOf(`data-testid="${testId}"`);
      expect(start).toBeGreaterThan(-1);
      const end = markup.indexOf("</li>", start);
      expect(end).toBeGreaterThan(start);
      return markup.slice(start, end);
    };

    const pendingRow = rowBetween(html, "bot-home-write-intent-intent-pending");
    expect(pendingRow).toContain("pending memory");
    expect(isDisabled(buttonTag(pendingRow, "bot-home-write-intent-retry-intent-pending"))).toBe(
      false,
    );
    expect(isDisabled(buttonTag(pendingRow, "bot-home-write-intent-abandon-intent-pending"))).toBe(
      false,
    );
    expect(pendingRow.match(/<button/g) ?? []).toHaveLength(3);
    expect(isDisabled(buttonTag(pendingRow, "bot-home-write-intent-refresh-intent-pending"))).toBe(
      false,
    );
    expect(pendingRow).toContain("Refresh from Home");
    expect(pendingRow).not.toMatch(/\b(overwrite|force|replace)\b/i);
    const pendingCopy = pendingRow.match(/<p[^>]*>([^<]*Abandoning[^<]*)<\/p>/)?.[1];
    expect(pendingCopy).toBe(botHomeWriteIntentAbandonCopy());
    expect(pendingCopy).toContain("only stops retries");
    expect(pendingCopy).not.toMatch(/\b(restore|revert|roll back)\b/i);
    expect(pendingCopy!.replace(/cannot change or undo/gi, "")).not.toMatch(/\bundo\b/i);
    expect(pendingCopy).not.toMatch(/\b(can|will|to)\s+(undo|restore|revert|roll back)\b/i);

    const conflictRow = rowBetween(html, "bot-home-write-intent-intent-conflict");
    expect(conflictRow).toContain("conflict memory");
    expect(isDisabled(buttonTag(conflictRow, "bot-home-write-intent-retry-intent-conflict"))).toBe(
      true,
    );
    expect(
      isDisabled(buttonTag(conflictRow, "bot-home-write-intent-abandon-intent-conflict")),
    ).toBe(false);
    expect(conflictRow).toContain(
      botHomeWriteIntentConflictReasonBody("Version conflict: latest revision is 3."),
    );
    expect(conflictRow).not.toContain("Overwrite Home");
    expect(conflictRow).not.toMatch(/\b(overwrite|force|replace)\b/i);
    expect(conflictRow.match(/<button/g) ?? []).toHaveLength(3);
    expect(
      isDisabled(buttonTag(conflictRow, "bot-home-write-intent-refresh-intent-conflict")),
    ).toBe(false);

    const closedStart = html.indexOf('data-testid="bot-home-write-intents-closed"');
    expect(closedStart).toBeGreaterThan(-1);
    const closedEnd = html.indexOf("</details>", closedStart);
    expect(closedEnd).toBeGreaterThan(closedStart);
    const closedSection = html.slice(closedStart, closedEnd);
    expect(closedSection).toContain('data-testid="bot-home-write-intent-closed-intent-committed"');
    expect(closedSection).toContain(
      'data-testid="bot-home-write-intent-committed-revision-intent-committed"',
    );
    expect(closedSection).toContain("Committed to Home at revision 4.");
    expect(closedSection).toContain('data-testid="bot-home-write-intent-closed-intent-rejected"');
    expect(closedSection).toContain(
      "abandoned_by_owner: not needed; commit status could not be verified (提交状态未能核实): timeout",
    );
    expect(closedSection).toContain(
      'data-testid="bot-home-write-intent-closed-unverified-intent-rejected"',
    );
    expect(closedSection).toContain(
      botHomeWriteIntentUnverifiedCommitNotice(
        "abandoned_by_owner: not needed; commit status could not be verified (提交状态未能核实): timeout",
      )!,
    );
    expect(closedSection).toContain(
      'data-testid="bot-home-write-intent-abandoned-intent-rejected"',
    );
    expect(closedSection).not.toContain("<button");
    expect(closedSection).not.toContain("bot-home-write-intent-retry-");
    expect(closedSection).not.toContain("bot-home-write-intent-abandon-");
  });

  it("renders pending Home writes read-only without operate permission", () => {
    const intent = (overrides: Partial<BotHomeWriteIntentView> = {}): BotHomeWriteIntentView => ({
      intentId: "intent-pending",
      botId: BOT_ID,
      path: "MEMORY.md",
      baseVersion: 2,
      content: "pending memory",
      clientRequestId: "req-pending",
      status: "pending",
      source: "mcp",
      attemptCount: 1,
      conflictReason: null,
      lastError: null,
      committedRevision: null,
      executionEnvironmentId: ENVIRONMENT_ID,
      executionEpoch: 1,
      createdAt: T0,
      updatedAt: T0,
      committedAt: null,
      ...overrides,
    });
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      homeWriteIntents: [
        intent(),
        intent({
          intentId: "intent-conflict",
          content: "conflict memory",
          status: "conflict",
          conflictReason: "Version conflict: latest revision is 3.",
        }),
      ],
      closedHomeWriteIntents: [
        intent({ intentId: "intent-committed", status: "committed", committedRevision: 4 }),
      ],
    };

    const html = renderMemoryPanel(controller, false);
    const rowBetween = (markup: string, testId: string): string => {
      const start = markup.indexOf(`data-testid="${testId}"`);
      expect(start).toBeGreaterThan(-1);
      const end = markup.indexOf("</li>", start);
      expect(end).toBeGreaterThan(start);
      return markup.slice(start, end);
    };
    for (const testId of [
      "bot-home-write-intent-intent-pending",
      "bot-home-write-intent-intent-conflict",
    ]) {
      const row = rowBetween(html, testId);
      expect(row).toContain(
        "Retrying or abandoning a write needs permission to operate this environment.",
      );
      expect(row).not.toContain("<button");
      expect(row).not.toContain("bot-home-write-intent-retry-");
      expect(row).not.toContain("bot-home-write-intent-abandon-");
      expect(row).not.toContain("Abandon change");
    }
    const closedStart = html.indexOf('data-testid="bot-home-write-intents-closed"');
    expect(closedStart).toBeGreaterThan(-1);
    const closedEnd = html.indexOf("</details>", closedStart);
    expect(closedEnd).toBeGreaterThan(closedStart);
    expect(html.slice(closedStart, closedEnd)).not.toContain("<button");
  });

  it("reuses the move clientRequestId on retry and starts a fresh intent after the move settles", async () => {
    const moveInputs: Array<Parameters<BotRpcInvoker["switchMove"]>[0]> = [];
    let attempts = 0;
    let preflightCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        switchPreflight: async () => {
          preflightCalls += 1;
          return { ok: true, value: preflightReportFixture() };
        },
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
    const intent = { targetEnvironmentId: TARGET_ENVIRONMENT_ID, expectedEpoch: 1 };

    const failed = await useBotsStore.getState().moveBot(BOT_ID, intent);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toBe("peer transport failed");

    const retried = await useBotsStore.getState().moveBot(BOT_ID, intent);
    expect(retried.ok).toBe(true);
    expect(moveInputs).toHaveLength(2);
    expect(moveInputs[0]?.clientRequestId).toBeTruthy();
    expect(moveInputs[1]?.clientRequestId).toBe(moveInputs[0]?.clientRequestId);

    // The settled move is acknowledged, so the next move is a new intent with a fresh key.
    const next = await useBotsStore.getState().moveBot(BOT_ID, {
      ...intent,
      expectedEpoch: 2,
    });
    expect(next.ok).toBe(true);
    expect(moveInputs).toHaveLength(3);
    expect(moveInputs[2]?.clientRequestId).toBeTruthy();
    expect(moveInputs[2]?.clientRequestId).not.toBe(moveInputs[0]?.clientRequestId);
    expect(preflightCalls).toBe(0);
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
    expect(controller.workerIds[`${ENVIRONMENT_ID}:${THREAD_ID}`]).toBe("worker-1");
  });

  it("stops a worker through bots.workers.stop, refreshes, and reports idle and error outcomes", async () => {
    const stopInputs: Array<Parameters<BotRpcInvoker["workersStop"]>[0]> = [];
    let workersReads = 0;
    let workspaceReads = 0;
    let stopResult: BotRpcResult<BotWorkerStopResult> = {
      ok: true,
      value: {
        stopped: true,
        workerId: "worker-1",
        threadId: THREAD_ID,
        runId: RunId.make("run-1"),
        status: "interrupted",
      },
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workersStop: async (input) => {
          stopInputs.push(input);
          return stopResult;
        },
        workersList: async () => {
          workersReads += 1;
          return { ok: true, value: { workers: [workerViewFixture()] } };
        },
        workspaceGet: async () => {
          workspaceReads += 1;
          return { ok: true, value: workspaceSnapshotFixture() };
        },
      }),
    );
    seedSelectedBot();
    setWorkerScanThreadsForTest([]);

    const stopped = await useBotsStore.getState().stopWorker({
      botId: BOT_ID,
      workerId: "worker-1",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(stopped.ok).toBe(true);
    expect(stopInputs[0]).toEqual({
      botId: BOT_ID,
      workerId: "worker-1",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(useBotsStore.getState().controller.notice).toBe("Stopped the worker run.");
    expect(workersReads).toBe(1);
    expect(workspaceReads).toBe(1);

    stopResult = {
      ok: true,
      value: {
        stopped: false,
        workerId: "worker-1",
        threadId: THREAD_ID,
        runId: null,
        status: "already_idle",
      },
    };
    const alreadyIdle = await useBotsStore.getState().stopWorker({
      botId: BOT_ID,
      workerId: "worker-1",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(alreadyIdle.ok).toBe(true);
    expect(useBotsStore.getState().controller.notice).toBe("This worker is already idle.");

    stopResult = {
      ok: false,
      error: { kind: "validation", message: "Worker cannot be stopped" },
    };
    const failed = await useBotsStore.getState().stopWorker({
      botId: BOT_ID,
      workerId: "worker-1",
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
    });
    expect(failed.ok).toBe(false);
    expect(useBotsStore.getState().controller.notice).toBe("Worker cannot be stopped");
  });

  it("prefers the structured recordedHomeMachineId over mismatch text", () => {
    expect(
      preferredRecordedHomeMachineId({
        recordedHomeMachineId: "machine-recorded",
        mismatchText:
          "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.",
        reboundHomeMachineId: "machine-rebound",
        activeMachineId: "machine-active",
      }),
    ).toBe("machine-recorded");
    expect(
      preferredRecordedHomeMachineId({
        recordedHomeMachineId: null,
        mismatchText:
          "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.",
        activeMachineId: "machine-active",
      }),
    ).toBe("machine-old");
    expect(
      preferredRecordedHomeMachineId({
        recordedHomeMachineId: null,
        mismatchText: null,
        activeMachineId: "machine-active",
      }),
    ).toBe("machine-active");
  });

  it("renders a Stop button only for active worker runs", () => {
    const noop = () => {};
    const activeThreadId = ThreadId.make("thread-active");
    const doneThreadId = ThreadId.make("thread-done");
    const html = renderToStaticMarkup(
      createElement(BotWorkerList, {
        workers: [
          worker({ threadId: activeThreadId, title: "Active worker" }),
          worker({ threadId: doneThreadId, title: "Done worker", status: "completed" }),
        ],
        controls: [],
        runs: {
          [`${ENVIRONMENT_ID}:${activeThreadId}`]: { runStatus: "running", latestRunId: "run-1" },
          [`${ENVIRONMENT_ID}:${doneThreadId}`]: { runStatus: "completed", latestRunId: null },
        },
        workerIds: {
          [`${ENVIRONMENT_ID}:${activeThreadId}`]: "worker-active",
          [`${ENVIRONMENT_ID}:${doneThreadId}`]: "worker-done",
        },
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
        onStopWorker: noop,
      }),
    );
    expect(html).toContain('data-testid="worker-stop-thread-active"');
    expect(html).not.toContain('data-testid="worker-stop-thread-done"');
    expect(html).toContain("Stop");
  });
});

describe("desktop Machine controls unified switch flow", () => {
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

  it("switches machines through one direct control without a preflight gate and keeps legacy bypasses out", () => {
    const activeHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          activeMachineId: String(TARGET_ENVIRONMENT_ID),
          status: "active",
          activeEpoch: 1,
        }),
      }),
    );
    expect(activeHtml).toContain('data-testid="bot-machine-panel"');
    expect(activeHtml).toContain('data-testid="bot-machine-switcher"');
    expect(activeHtml).toContain("Run on:");
    expect(activeHtml).not.toContain("Run preflight");
    expect(activeHtml).not.toContain("Target environment ID");
    expect(activeHtml).not.toContain("bot-switch-move");
    expect(activeHtml).not.toContain("Cancel switch");
    expect(activeHtml).not.toContain("Reconfirm");
    expect(activeHtml).not.toContain("Initiate switch");
    expect(activeHtml).not.toContain("Commit switch");

    const activeWorkersHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          activeMachineId: String(TARGET_ENVIRONMENT_ID),
          status: "active",
          activeEpoch: 1,
        }),
        shell: {
          ...createInitialBotsControllerState().shell,
          workers: [worker({ title: "Running release checks" })],
        },
      }),
    );
    expect(activeWorkersHtml).toContain('data-testid="bot-machine-activity-warning"');
    expect(activeWorkersHtml).toContain("active work");

    const pausedHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "paused_switching",
          pendingSwitchId: "switch-1",
        }),
      }),
    );
    expect(pausedHtml).toContain('data-testid="bot-switch-cancel"');
    expect(pausedHtml).toContain("Cancel switch");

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
    expect(recoveringHtml).toContain('data-testid="bot-switch-reconfirm"');
    expect(recoveringHtml).toContain("Reconfirm");
    expect(recoveringHtml).not.toContain("Cancel switch");

    const sentinelHtml = renderMachine(
      controllerFixture({
        coordinatorState: coordinatorStateFixture({
          status: "recovering",
          activeMachineId: "restore-pending",
          pendingSwitchId: null,
        }),
      }),
    );
    expect(sentinelHtml).toContain('data-testid="bot-switch-reconfirm"');
  });

  it("surfaces revokedSource false as a plain-language Machine panel notice", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({ ok: true, value: workspaceSnapshotFixture() }),
        switchMove: async () => ({
          ok: true,
          value: switchMoveResultFixture({ revokedSource: false }),
        }),
      }),
    );
    seedSelectedBot();
    const moved = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    expect(moved.ok).toBe(true);
    const controller = useBotsStore.getState().controller;
    expect(controller.notice).toContain("old machine did not confirm it stopped this Bot");
    expect(controller.notice).not.toContain("fenced by H");
    expect(controller.coordinatorState?.activeMachineId).toBe(String(TARGET_ENVIRONMENT_ID));
    const html = renderMachine(controller);
    expect(html).toContain('data-testid="bot-machine-notice"');
    expect(html).toContain("old machine did not confirm it stopped this Bot");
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
  it("never offers a send-as-Bot control in the Groups panel", () => {
    // The owner author is pinned by the shared payload builder, so no surface can pick it.
    const payload = botGroupMessageSendPayload({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Check the build",
    });
    expect(payload).toMatchObject({ senderKind: "user", senderId: "user" });
    expect(payload).not.toHaveProperty("senderBotId");

    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      shell: { ...createInitialBotsControllerState().shell, bots: [botSummary()] },
      groups: [groupFixture()],
      groupThreads: [groupThreadFixture()],
      selectedGroupId: "group-1",
      selectedGroupThreadId: "group-thread-1",
      groupMessages: [
        groupMessageFixture({
          id: "message-owner",
          senderKind: "user",
          senderBotId: null,
          text: "From the owner",
        }),
        groupMessageFixture({
          id: "message-bot",
          senderKind: "bot",
          senderBotId: BOT_ID,
          text: "From Alpha",
        }),
      ],
    };
    const html = renderToStaticMarkup(createElement(GroupsPanel, { controller }));
    expect(html).toContain('data-testid="bot-groups-panel"');
    expect(html).toContain("Group chats");
    expect(html).toContain("Release Room");
    expect(html).not.toContain("As bot");
    expect(html).not.toContain("Group sender kind");
    expect(html).not.toContain('value="bot"');
    expect(html).not.toContain("senderKind");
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

    // The goal rides inside bots.create; the time zone stays for scheduling only.
    expect(memoryCalls).toEqual([]);
    expect(createInputs).toHaveLength(2);
    expect(createInputs[0]?.timeZone).toBe("Asia/Shanghai");
    expect(createInputs[0]?.goal).toBe("Watch releases");
    expect(createInputs[0]?.soulContent).toBe("## Goal\nWatch releases");
    expect(createInputs[1]?.soulContent).toBe("## Goal\nWatch releases");
    expect(createInputs[1]?.soulContent).not.toContain("Time zone");
    expect(createInputs[1]?.clientRequestId).toBe(createInputs[0]?.clientRequestId);

    await useBotsStore.getState().createBot({ name: "Beta", clientRequestId: "create-2" });
    expect(createInputs[2]?.timeZone).toBe(defaultAutomationTimeZone());
    expect(createInputs[2]?.soulContent).toBeUndefined();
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
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID, otherEnvironmentId] });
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

    // A bound thread opens directly; an unbound chat retries.
    const renderThread = (chat: BotChatView): string =>
      renderToStaticMarkup(
        createElement(NativeChatThread, {
          chat,
          disabled: false,
          onOpen: () => {},
          onRetry: () => {},
        }),
      );
    const readyHtml = renderThread(ready);
    expect(readyHtml).toContain('data-testid="bot-chat-open-thread"');
    expect(readyHtml).not.toContain('data-testid="bot-chat-thread-retry"');
    const preparingHtml = renderThread(chatFixture({ locationState: "preparing" }));
    expect(preparingHtml).toContain('data-testid="bot-chat-thread-retry"');
    expect(preparingHtml).not.toContain('data-testid="bot-chat-open-thread"');
    const failedHtml = renderThread(chatFixture({ locationState: "failed" }));
    expect(failedHtml).toContain('data-testid="bot-chat-thread-retry"');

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
    expect(html).toContain("Completed");
    expect(html).toContain('data-testid="worker-control-state-thread-1"');
    expect(html).toContain("Taken over");
    expect(html).not.toContain("Latest run:");
    expect(html).not.toContain("Run: Idle");
    expect(html).not.toContain("Control: Taken over");
  });
});

describe("desktop Orca Bot home, create and live sync flows", () => {
  const noop = () => {};

  it("renders Needs you, In progress and Waiting without developer jargon", () => {
    const needs = needsFromBotNow(
      BOT_ID,
      {
        needsYou: 1,
        working: 1,
        needs: [{ kind: "approval", key: "deploy", title: "Approve deploy", chatId: "chat-home" }],
        passiveWaits: [{ key: "ci", label: "Waiting on CI", chatId: "chat-home" }],
      },
      T0,
    );
    const machines = [
      {
        environmentId: ENVIRONMENT_ID,
        label: "Mac Mini",
        connected: true,
        machine: "mac-mini" as const,
      },
    ];
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary({ needsYou: 1, working: 1 })],
        items: [
          botItemSummaryFromView(
            itemFixture({ itemId: "item-1", title: "Update release notes", status: "working" }),
          ),
        ],
        workers: [worker({ title: "Investigate login", status: "running" })],
        needs,
      },
      waits: [
        waitFixture({
          waitId: "wait-1",
          kind: "approval",
          reason: "Ship release?",
          status: "active",
        }),
      ],
      workerRuns: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: { runStatus: "running", latestRunId: "run-1" },
      },
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-home-panel"');
    expect(html).toContain('data-testid="bot-home-settings"');
    expect(html).toContain('data-testid="bot-machine-switcher"');
    expect(html).not.toContain("Run on:");
    expect(html).toContain("Mac Mini");
    expect(html).toContain("2 in progress");
    expect(html).toContain("Needs you");
    expect(html).toContain("Ship release?");
    expect(html).toContain("Approve");
    expect(html).toContain("In progress");
    expect(html).toContain("Investigate login");
    expect(html).toContain("Update release notes");
    expect(html).toContain("Waiting");
    expect(html).toContain("Waiting on CI");
    expect(html).not.toContain("Waiting on event");
    expect(html).not.toContain("Question for you");
    expect(html).not.toContain("Bot · Mac Mini");
    expect(html).not.toContain("From bots.now.get");
    expect(html).not.toContain("waiting_chat");
    expect(html).not.toContain("owner_action");
    expect(html).not.toContain("Operation → action");
  });

  it("routes a Bot chip directly to its bound native thread, retrying only while not ready", async () => {
    let workspaceCalls = 0;
    let ensureCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot: botRecord(),
                now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
              },
            ],
          },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              homeChat: chatFixture({
                environmentId: ENVIRONMENT_ID,
                threadId: THREAD_ID,
                generation: 1,
                locationState: "preparing",
              }),
              chats: [],
            }),
          };
        },
        chatsEnsureReady: async () => {
          ensureCalls += 1;
          if (ensureCalls === 1) {
            return {
              ok: true,
              value: {
                chat: chatFixture({
                  environmentId: ENVIRONMENT_ID,
                  threadId: THREAD_ID,
                  generation: 1,
                  locationState: "preparing",
                }),
              },
            };
          }
          return {
            ok: true,
            value: {
              chat: chatFixture({
                environmentId: ENVIRONMENT_ID,
                threadId: THREAD_ID,
                generation: 2,
                locationState: "ready",
              }),
            },
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();

    const preparing = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(preparing.kind).toBe("preparing");
    expect(useBotsStore.getState().ui.preparingBotId).toBe(BOT_ID);

    const ready = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(ready).toEqual({
      kind: "ready",
      threadRef: { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID },
    });
    expect(workspaceCalls).toBe(1);
    expect(ensureCalls).toBe(2);
    expect(useBotsStore.getState().ui.preparingBotId).toBeNull();
    expect(useBotsStore.getState().controller.selectedBotId).toBe(BOT_ID);
    expect(
      useBotsStore.getState().controller.threadBindings[`${ENVIRONMENT_ID}:${THREAD_ID}`]?.botId,
    ).toBe(BOT_ID);
  });

  it("recognises a Bot-bound native thread after a direct reload from summaries and workspace bindings", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot: botRecord(),
                now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
              },
            ],
          },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({
            homeChat: chatFixture({
              environmentId: ENVIRONMENT_ID,
              threadId: THREAD_ID,
              generation: 1,
              locationState: "ready",
            }),
            chats: [],
          }),
        }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    expect(useBotsStore.getState().controller.botRecords).toHaveLength(1);

    const found = await useBotsStore
      .getState()
      .resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID));
    expect(found).toBe(true);
    const binding =
      useBotsStore.getState().controller.threadBindings[`${ENVIRONMENT_ID}:${THREAD_ID}`];
    expect(binding?.botId).toBe(BOT_ID);
    expect(binding?.chatKind).toBe("home");

    const normalThread = ThreadId.make("thread-normal");
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, normalThread)),
    ).toBe(false);
    expect(
      useBotsStore.getState().controller.threadBindings[`${ENVIRONMENT_ID}:${normalThread}`],
    ).toBeUndefined();
  });

  it("creates an Orca Bot with purpose-seeded SOUL.md, model selection, machine, projects and auto timezone", async () => {
    const createInputs: Array<Parameters<BotRpcInvoker["create"]>[0]> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        create: async (input) => {
          createInputs.push(input);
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
      }),
    );
    seedBotsTestEnvironment();
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    };
    const result = await useBotsStore.getState().createBot({
      name: "Release helper",
      templateId: null,
      purpose: "Own release notes and watch CI",
      mascot: "🦊",
      defaultMachine: "mac-mini",
      modelSelection,
      projectIds: [ProjectId.make("project-1")],
      clientRequestId: "orca-create-1",
    });
    expect(result.ok).toBe(true);
    expect(createInputs).toHaveLength(1);
    const input = createInputs[0]!;
    expect(input.name).toBe("Release helper");
    expect(input.mascot).toBe("🦊");
    expect(input.defaultMachine).toBe("mac-mini");
    expect(input.modelSelection).toEqual(modelSelection);
    expect(input.projectIds).toEqual([ProjectId.make("project-1")]);
    expect(input.goal).toBe("Own release notes and watch CI");
    expect(input.timeZone).toBe(defaultAutomationTimeZone());
    expect(input.soulContent).toBe("## Goal\nOwn release notes and watch CI");
    expect(input.soulContent).not.toContain("Time zone");

    const templates = [
      template({
        id: "release-notes",
        name: "Release notes",
        category: "releases",
        connectors: ["github"],
      }),
      template({ id: "incident", name: "Incident helper", category: "ops", connectors: ["slack"] }),
      template({ id: "support-triage", name: "Support triage", category: "support" }),
    ];
    expect(
      filterTemplatesByCategoryAndQuery(templates, "ops", "slack").map((row) => row.id),
    ).toEqual(["incident"]);
    expect(
      filterTemplatesByCategoryAndQuery(templates, "all", "release").map((row) => row.id),
    ).toEqual(["release-notes"]);
    expect(
      filterTemplatesByCategoryAndQuery(templates, "releases", "").map((row) => row.id),
    ).toEqual(["release-notes"]);
  });

  it("batches homepage summaries in one bots.summaries.list call instead of per-bot bots.now.get", async () => {
    const calls: string[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        list: async () => {
          calls.push("bots.list");
          return { ok: false, error: { kind: "unknown", message: "should not be called" } };
        },
        nowGet: async () => {
          calls.push("bots.now.get");
          return { ok: false, error: { kind: "unknown", message: "should not be called" } };
        },
        summariesList: async (input) => {
          calls.push(`bots.summaries.list:${JSON.stringify(input ?? {})}`);
          return {
            ok: true,
            value: {
              summaries: [
                {
                  bot: botRecord(),
                  now: {
                    needsYou: 1,
                    working: 1,
                    needs: [
                      {
                        kind: "approval",
                        key: "deploy",
                        title: "Approve deploy",
                        chatId: "chat-home",
                      },
                    ],
                    passiveWaits: [],
                  },
                },
                {
                  bot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }),
                  now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
                },
              ],
            },
          };
        },
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();

    expect(calls).toEqual(["bots.summaries.list:{}"]);
    const controller = useBotsStore.getState().controller;
    expect(controller.botRecords.map((record) => record.name)).toEqual(["Alpha", "Beta"]);
    expect(controller.shell.bots.find((bot) => bot.id === BOT_ID)?.needsYou).toBe(1);
    expect(controller.shell.bots.find((bot) => bot.id === BOT_ID)?.working).toBe(1);
    expect(controller.globalNeedsYou).toBe(1);
  });

  it("paginates group threads and messages scoped strictly to the selected group and thread", async () => {
    const threadInputs: unknown[] = [];
    const messageInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({
          ok: true,
          value: {
            groups: [groupFixture(), groupFixture({ id: "group-2", name: "Other Room" })],
          },
        }),
        groupsThreadsList: async (input) => {
          threadInputs.push(input);
          if (input.groupId !== "group-1") {
            return { ok: true, value: { threads: [], nextCursor: null } };
          }
          return {
            ok: true,
            value: {
              threads: [groupThreadFixture()],
              nextCursor: input.cursor === undefined ? "cursor-1" : null,
            },
          };
        },
        groupsMessagesList: async (input) => {
          messageInputs.push(input);
          if (input.afterSequence !== undefined) {
            if (input.afterSequence === 2) {
              return {
                ok: true,
                value: {
                  messages: [groupMessageFixture({ id: "m3", sequence: 3, text: "Third message" })],
                  hasMore: false,
                  hasMoreOlder: false,
                  hasMoreNewer: true,
                  nextAfterSequence: 3,
                  latestSequence: 5,
                },
              };
            }
            if (input.afterSequence === 3) {
              return {
                ok: true,
                value: {
                  messages: [
                    groupMessageFixture({ id: "m4", sequence: 4, text: "Fourth message" }),
                  ],
                  hasMore: false,
                  hasMoreOlder: false,
                  hasMoreNewer: false,
                  nextAfterSequence: 5,
                  latestSequence: 5,
                },
              };
            }
            return {
              ok: true,
              value: {
                messages: [],
                hasMore: false,
                hasMoreOlder: false,
                hasMoreNewer: false,
                nextAfterSequence: input.afterSequence,
                latestSequence: 5,
              },
            };
          }
          if (input.beforeSequence !== undefined) {
            return {
              ok: true,
              value: {
                messages: [groupMessageFixture({ id: "m0", sequence: 0, text: "Older message" })],
                hasMore: false,
                hasMoreOlder: false,
                hasMoreNewer: false,
                nextAfterSequence: 1,
                latestSequence: 5,
              },
            };
          }
          return {
            ok: true,
            value: {
              messages: [
                groupMessageFixture({ id: "m1", sequence: 1, text: "First message" }),
                groupMessageFixture({ id: "m2", sequence: 2, text: "Second message" }),
              ],
              hasMore: true,
              hasMoreOlder: true,
              hasMoreNewer: true,
              nextAfterSequence: 2,
              latestSequence: 5,
            },
          };
        },
      }),
    );
    seedBotsTestEnvironment();
    await useBotsStore.getState().loadGroups();
    await useBotsStore.getState().selectGroup("group-1");
    expect(threadInputs).toEqual([{ groupId: "group-1", limit: 30 }]);
    expect(useBotsStore.getState().controller.groupThreads.map((thread) => thread.id)).toEqual([
      "group-thread-1",
    ]);
    expect(useBotsStore.getState().controller.groupThreadsNextCursor).toBe("cursor-1");

    await useBotsStore.getState().selectGroupThread("group-1", "group-thread-1");
    expect(messageInputs).toEqual([{ groupId: "group-1", threadId: "group-thread-1" }]);
    let controller = useBotsStore.getState().controller;
    expect(controller.groupMessages.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(controller.groupMessagesLatestSequence).toBe(5);
    expect(controller.groupMessagesHasMoreOlder).toBe(true);
    expect(controller.groupMessagesHasMoreNewer).toBe(true);
    expect(controller.groupMessagesNextAfterSequence).toBe(2);

    await useBotsStore.getState().loadOlderGroupMessages();
    expect(messageInputs[1]).toEqual({
      groupId: "group-1",
      threadId: "group-thread-1",
      beforeSequence: 1,
    });
    controller = useBotsStore.getState().controller;
    expect(controller.groupMessages.map((message) => message.id)).toEqual(["m0", "m1", "m2"]);
    expect(controller.groupMessagesHasMoreOlder).toBe(false);
    expect(controller.groupMessagesNextAfterSequence).toBe(2);

    await useBotsStore.getState().pollGroupMessages();
    expect(messageInputs[2]).toEqual({
      groupId: "group-1",
      threadId: "group-thread-1",
      afterSequence: 2,
    });
    expect(messageInputs[3]).toEqual({
      groupId: "group-1",
      threadId: "group-thread-1",
      afterSequence: 3,
    });
    controller = useBotsStore.getState().controller;
    expect(controller.groupMessages.map((message) => message.id)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(controller.groupMessagesHasMoreNewer).toBe(false);
    expect(controller.groupMessagesNextAfterSequence).toBe(5);

    const html = renderToStaticMarkup(createElement(GroupsPanel, { controller }));
    expect(html).toContain('data-testid="bot-groups-panel"');
    expect(html).toContain("Release Room");
    expect(html).toContain("Mentions only");
    expect(html).not.toContain("senderKind");
    expect(html).not.toContain("replyMode");

    const inputCountBeforeSwitch = messageInputs.length;
    await useBotsStore.getState().selectGroup("group-2");
    controller = useBotsStore.getState().controller;
    expect(controller.selectedGroupId).toBe("group-2");
    expect(controller.selectedGroupThreadId).toBeNull();
    expect(controller.groupMessages).toEqual([]);
    expect(controller.groupThreads).toEqual([]);
    await useBotsStore.getState().pollGroupMessages();
    await useBotsStore.getState().loadOlderGroupMessages();
    expect(messageInputs).toHaveLength(inputCountBeforeSwitch);
    const switchedHtml = renderToStaticMarkup(createElement(GroupsPanel, { controller }));
    expect(switchedHtml).toContain("Other Room");
    expect(switchedHtml).not.toContain("Third message");
    expect(switchedHtml).not.toContain("Older message");
  });

  it("clears an answered wait when bots.changes.list reports a wait update", async () => {
    let phase = 0;
    let summariesCalls = 0;
    let workspaceCalls = 0;
    const changesInputs: unknown[] = [];
    const activeWait = waitFixture({
      waitId: "wait-1",
      kind: "approval",
      reason: "Approve deploy",
      status: "active",
    });
    const activeNow = {
      needsYou: 1,
      working: 0,
      needs: [{ kind: "approval", key: "wait-1", title: "Approve deploy", chatId: "chat-home" }],
      passiveWaits: [],
    };
    const resolvedNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => {
          summariesCalls += 1;
          return {
            ok: true,
            value: {
              summaries: [{ bot: botRecord(), now: phase === 0 ? activeNow : resolvedNow }],
            },
          };
        },
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              waits: phase === 0 ? [activeWait] : [],
              now: phase === 0 ? activeNow : resolvedNow,
              changeSeq: phase === 0 ? 0 : 1,
            }),
          };
        },
        changesList: async (input) => {
          changesInputs.push(input);
          return {
            ok: true,
            value: {
              latestSeq: 1,
              changes: [
                {
                  seq: 1,
                  resourceKind: "wait",
                  resourceId: "wait-1",
                  botId: BOT_ID,
                  version: 2,
                  deleted: false,
                  createdAt: T0,
                },
              ],
              resetRequired: false,
              hasMore: false,
            },
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(useBotsStore.getState().controller.waits).toHaveLength(1);
    expect(useBotsStore.getState().controller.globalNeedsYou).toBe(1);

    phase = 1;
    const poll = await useBotsStore.getState().pollBotChanges();
    expect(poll.error).toBeUndefined();
    expect(changesInputs).toEqual([{ sinceSeq: 0, limit: 200 }]);
    const controller = useBotsStore.getState().controller;
    expect(controller.waits).toEqual([]);
    expect(controller.shell.needs).toEqual([]);
    expect(controller.globalNeedsYou).toBe(0);
    expect(controller.shell.bots[0]?.needsYou).toBe(0);
    expect(summariesCalls).toBe(2);
    expect(workspaceCalls).toBe(2);
  });
});

describe("desktop Bot R3 race and calmness regressions", () => {
  const noop = () => {};
  const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };

  it("drops nullable workerThreadId and thread control rows instead of navigating or keying null", () => {
    const blankView = workerViewFixture({ workerThreadId: null, outboxActionId: null });
    expect(workerFromView(blankView)).toBeNull();
    expect(workerFromView(workerViewFixture())?.threadId).toBe(THREAD_ID);
    expect(threadControlToWorker(threadControl({ threadId: null }), threadFixture())).toBeNull();
    const merged = mergeWorkersWithThreadScan(
      [blankView, workerViewFixture()],
      [threadControl({ threadId: null }), threadControl()],
      [],
    );
    expect(merged.workers.map((row) => row.threadId)).toEqual([THREAD_ID]);
    expect(merged.controls.map((row) => row.threadId)).toEqual([THREAD_ID]);
    expect(hasBotThreadId(null)).toBe(false);
    expect(hasBotThreadId(THREAD_ID)).toBe(true);

    let state = reduceBotsControllerState(createInitialBotsControllerState(), {
      type: "select-bot",
      botId: BOT_ID,
    });
    state = reduceBotsControllerState(state, {
      type: "workspace-loaded",
      snapshot: workspaceSnapshotFixture({
        workers: [blankView],
        chats: [],
      }),
    });
    expect(state.shell.workers).toEqual([]);
    expect(state.threadControls).toEqual([]);
    expect(state.workerRuns).toEqual({});
  });

  it("resolves a bound thread with one bots.thread.resolve call and never caches a failed read", async () => {
    let resolveCalls = 0;
    let workspaceCalls = 0;
    let failResolve = false;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        botThreadResolve: async ({ threadId }) => {
          resolveCalls += 1;
          if (failResolve) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return {
            ok: true,
            value: {
              match:
                threadId === THREAD_ID
                  ? { botId: BOT_ID, chatId: "chat-home", kind: "home" }
                  : null,
            },
          };
        },
        workspaceGet: async () => {
          workspaceCalls += 1;
          return { ok: true, value: workspaceSnapshotFixture() };
        },
      }),
    );
    seedBotsTestEnvironment();
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID)),
    ).toBe(true);
    expect(resolveCalls).toBe(1);
    expect(workspaceCalls).toBe(0);
    const binding =
      useBotsStore.getState().controller.threadBindings[`${ENVIRONMENT_ID}:${THREAD_ID}`];
    expect(binding).toMatchObject({
      botId: BOT_ID,
      chatId: "chat-home",
      chatKind: "home",
    });
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID)),
    ).toBe(true);
    expect(resolveCalls).toBe(1);

    const missingThread = ThreadId.make("thread-missing");
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, missingThread)),
    ).toBe(false);
    expect(resolveCalls).toBe(2);
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, missingThread)),
    ).toBe(false);
    expect(resolveCalls).toBe(2);

    const retryThread = ThreadId.make("thread-retry");
    failResolve = true;
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, retryThread)),
    ).toBe(false);
    expect(resolveCalls).toBe(3);
    failResolve = false;
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, retryThread)),
    ).toBe(false);
    expect(resolveCalls).toBe(4);
  });

  it("does not negatively cache a fallback workspace scan when any read failed", async () => {
    let workspaceCalls = 0;
    let fail = true;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => {
          workspaceCalls += 1;
          if (fail) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return { ok: true, value: workspaceSnapshotFixture() };
        },
      }),
    );
    seedBotsTestEnvironment();
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "load-succeeded",
        environmentId: ENVIRONMENT_ID,
        botRecords: [botRecord()],
        templates: [],
        nowByBotId: {},
      }),
    }));
    const missingThread = ThreadId.make("thread-scan-miss");
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, missingThread)),
    ).toBe(false);
    expect(workspaceCalls).toBe(1);
    fail = false;
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(ENVIRONMENT_ID, missingThread)),
    ).toBe(false);
    expect(workspaceCalls).toBe(2);
  });

  it("marks a slow openBotHomeThread superseded when the user switches to another Bot", async () => {
    let releaseAlpha: (() => void) | null = null;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              { bot: botRecord(), now: emptyNow },
              { bot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }), now: emptyNow },
            ],
          },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async ({ botId }) => {
          if (botId === BOT_ID) {
            await new Promise<void>((resolve) => {
              releaseAlpha = resolve;
            });
            return {
              ok: true,
              value: workspaceSnapshotFixture({
                homeChat: chatFixture({
                  environmentId: ENVIRONMENT_ID,
                  threadId: THREAD_ID,
                  generation: 1,
                  locationState: "ready",
                }),
                chats: [],
              }),
            };
          }
          const betaThreadId = ThreadId.make("thread-beta");
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              bot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }),
              homeChat: chatFixture({
                chatId: "chat-beta",
                botId: OTHER_BOT_ID,
                environmentId: ENVIRONMENT_ID,
                threadId: betaThreadId,
                generation: 1,
                locationState: "ready",
              }),
              chats: [],
            }),
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();

    const alphaOpen = useBotsStore.getState().openBotHomeThread(BOT_ID);
    await drain();
    const beta = await useBotsStore.getState().openBotHomeThread(OTHER_BOT_ID);
    expect(beta.kind).toBe("ready");
    releaseAlpha!();
    expect(await alphaOpen).toEqual({ kind: "superseded" });
    expect(useBotsStore.getState().controller.selectedBotId).toBe(OTHER_BOT_ID);
    expect(useBotsStore.getState().ui.preparingBotId).toBeNull();

    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "home-chat-updated",
        chat: chatFixture({
          chatId: "chat-alpha",
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          generation: 1,
          locationState: "ready",
        }),
      }),
    }));
    expect(useBotsStore.getState().controller.selectedHomeChat?.botId).toBe(OTHER_BOT_ID);
  });

  it("preserves persisted thread bindings across environment selection and pruning", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: botRecord(), now: emptyNow }] },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    const binding = {
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      botId: BOT_ID,
      chatId: "chat-home",
      chatKind: "home" as const,
      title: "Home",
    };
    const otherEnvironmentBinding = {
      environmentId: TARGET_ENVIRONMENT_ID,
      threadId: ThreadId.make("thread-other-env"),
      botId: OTHER_BOT_ID,
      chatId: "chat-other",
      chatKind: "home" as const,
      title: "Other",
    };
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        threadBindings: {
          [`${ENVIRONMENT_ID}:${THREAD_ID}`]: binding,
          [`${TARGET_ENVIRONMENT_ID}:thread-other-env`]: otherEnvironmentBinding,
        },
      },
    }));
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    const bindings = useBotsStore.getState().controller.threadBindings;
    expect(bindings[`${ENVIRONMENT_ID}:${THREAD_ID}`]).toEqual(binding);
    expect(bindings[`${TARGET_ENVIRONMENT_ID}:thread-other-env`]).toEqual(otherEnvironmentBinding);
  });

  it("filters In progress to active work and branches wait actions by approval kind", () => {
    const machines = [
      {
        environmentId: ENVIRONMENT_ID,
        label: "Mac Mini",
        connected: true,
        machine: "mac-mini" as const,
      },
    ];
    const matchedNeeds = needsFromBotNow(
      BOT_ID,
      {
        needsYou: 1,
        working: 1,
        needs: [
          {
            kind: "approval",
            key: "wait:wait-approval",
            title: "Approve deploy",
            chatId: "chat-home",
          },
        ],
        passiveWaits: [{ key: "wait:item-waiting", label: "Waiting item", chatId: "chat-home" }],
      },
      T0,
    );
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary()],
        items: [
          botItemSummaryFromView(
            itemFixture({ itemId: "item-active", title: "Active item", status: "planned" }),
          ),
          botItemSummaryFromView(
            itemFixture({ itemId: "item-waiting", title: "Waiting item", status: "waiting" }),
          ),
          botItemSummaryFromView(
            itemFixture({ itemId: "item-needs", title: "Needs you item", status: "needs_you" }),
          ),
          botItemSummaryFromView(
            itemFixture({ itemId: "item-done", title: "Done item", status: "done" }),
          ),
        ],
        workers: [
          worker({
            threadId: ThreadId.make("thread-active"),
            title: "Active worker",
            status: "running",
          }),
          worker({
            threadId: ThreadId.make("thread-done"),
            title: "Done worker",
            status: "completed",
          }),
          worker({
            threadId: ThreadId.make("thread-idle-run"),
            title: "Idle run worker",
            status: "running",
          }),
        ],
        needs: matchedNeeds,
      },
      waits: [
        waitFixture({ waitId: "wait-decision", kind: "decision", reason: "Which env?" }),
        waitFixture({
          waitId: "wait-signin",
          kind: "connector_sign_in",
          reason: "Sign in to Slack",
        }),
        waitFixture({ waitId: "wait-approval", kind: "approval", reason: "Approve deploy" }),
      ],
      workerRuns: {
        [`${ENVIRONMENT_ID}:thread-active`]: { runStatus: "running", latestRunId: "run-active" },
        [`${ENVIRONMENT_ID}:thread-done`]: { runStatus: "completed", latestRunId: "run-done" },
        [`${ENVIRONMENT_ID}:thread-idle-run`]: { runStatus: "idle", latestRunId: "run-idle" },
      },
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-wait-approve-wait-approval"');
    expect(html).toContain('data-testid="bot-wait-reject-wait-approval"');
    expect(html).toContain('data-testid="bot-wait-open-wait-approval"');
    expect(html).not.toContain('data-testid="bot-wait-answer-wait-approval"');
    expect(html).not.toContain('data-testid="bot-wait-approve-wait-decision"');
    expect(html).not.toContain('data-testid="bot-wait-reject-wait-decision"');
    expect(html).toContain('data-testid="bot-wait-answer-wait-decision"');
    expect(html).toContain('data-testid="bot-wait-open-wait-decision"');
    expect(html).toContain('data-testid="bot-wait-answer-wait-signin"');
    expect(html).not.toContain('data-testid="bot-wait-approve-wait-signin"');
    expect(html).not.toContain('data-testid="bot-wait-reject-wait-signin"');
    expect(html).not.toContain("Question for you");
    expect(html).toContain("Sign in");
    expect(html.split("Approve deploy").length - 1).toBe(1);

    const needsStart = html.indexOf('data-testid="bot-home-needs-you"');
    const progressStart = html.indexOf('data-testid="bot-home-in-progress"');
    const needsSection = html.slice(needsStart, progressStart);
    expect(needsSection.indexOf('data-testid="bot-need-wait-approval"')).toBeGreaterThan(-1);
    expect(needsSection.indexOf('data-testid="bot-need-wait-approval"')).toBeLessThan(
      needsSection.indexOf('data-testid="bot-need-wait-decision"'),
    );

    const progressEnd = html.indexOf('data-testid="bot-home-waiting"');
    const progressSection = html.slice(progressStart, progressEnd === -1 ? undefined : progressEnd);
    expect(progressSection).toContain("Active worker");
    expect(progressSection).toContain("Active item");
    expect(progressSection).not.toContain("Waiting item");
    expect(progressSection).not.toContain("Done worker");
    expect(progressSection).not.toContain("Idle run worker");
    expect(progressSection).not.toContain("Needs you item");
    expect(progressSection).not.toContain("Done item");
    expect(progressSection).toMatch(/>2<\/span>/);
    expect(progressSection).not.toContain("Working on Waiting item");

    const waitingSection = html.slice(html.indexOf('data-testid="bot-home-waiting"'));
    expect(waitingSection).toContain("Waiting item");
    expect(html.split("Waiting item").length - 1).toBe(1);
  });

  it("keeps a waiting item out of Working on and In progress so it only appears in Waiting", () => {
    const needs = needsFromBotNow(
      BOT_ID,
      {
        needsYou: 0,
        working: 1,
        needs: [],
        passiveWaits: [{ key: "wait:item-waiting", label: "Waiting item", chatId: "chat-home" }],
      },
      T0,
    );
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary()],
        items: [
          botItemSummaryFromView(
            itemFixture({ itemId: "item-waiting", title: "Waiting item", status: "waiting" }),
          ),
        ],
        needs,
      },
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines: [],
        onOpenThread: noop,
      }),
    );
    const statusStart = html.indexOf('data-testid="bot-home-status"');
    const statusSection = html.slice(statusStart, statusStart + 200);
    expect(statusSection).not.toContain("Working on");
    expect(statusSection).toContain("Idle");
    expect(html).not.toContain('data-testid="bot-home-in-progress"');
    expect(html).not.toContain("No work in progress.");
    expect(html).not.toContain('data-testid="bot-home-needs-you"');
    const waitingStart = html.indexOf('data-testid="bot-home-waiting"');
    const chatsStart = html.indexOf('data-testid="bot-home-chats"');
    expect(waitingStart).toBeGreaterThan(-1);
    const waitingSection = html.slice(waitingStart, chatsStart);
    expect(waitingSection).toContain("Waiting item");
    expect(waitingSection).not.toContain("Waiting on event");
    expect(html.split("Waiting item").length - 1).toBe(1);
    expect(html).not.toContain('data-testid="bot-home-item-item-waiting"');
  });

  it("selects the bound Bot from the compact home when the sidebar never did", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({
            homeChat: chatFixture({
              environmentId: ENVIRONMENT_ID,
              threadId: THREAD_ID,
              generation: 1,
              locationState: "ready",
            }),
            chats: [],
          }),
        }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    const binding = {
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      botId: BOT_ID,
      chatId: "chat-home",
      chatKind: "home" as const,
      title: "Home",
    };
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      threadBindings: { [`${ENVIRONMENT_ID}:${THREAD_ID}`]: binding },
    };
    expect(botHomeSelectionTarget(controller, BOT_ID)).toBe(BOT_ID);
    expect(
      botHomeSelectionTarget(
        { ...controller, selectedBotId: BOT_ID, selectedBot: botRecord() },
        BOT_ID,
      ),
    ).toBeNull();
    expect(botHomeSelectionTarget({ ...controller, environmentId: null }, BOT_ID)).toBeNull();
    expect(botHomeSelectionTarget({ ...controller, status: "unavailable" }, BOT_ID)).toBeNull();

    const loadingHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines: [],
        onOpenThread: noop,
      }),
    );
    expect(loadingHtml).toContain('data-testid="bot-home-loading"');

    useBotsStore.setState({ controller });
    const target = botHomeSelectionTarget(useBotsStore.getState().controller, BOT_ID);
    expect(target).toBe(BOT_ID);
    await useBotsStore.getState().selectBot(target!);
    expect(useBotsStore.getState().controller.selectedBotId).toBe(BOT_ID);
    expect(useBotsStore.getState().controller.selectedBot?.botId).toBe(BOT_ID);
    expect(botHomeSelectionTarget(useBotsStore.getState().controller, BOT_ID)).toBeNull();

    const loadedHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        machines: [],
        onOpenThread: noop,
      }),
    );
    expect(loadedHtml).not.toContain('data-testid="bot-home-loading"');
  });

  it("does not revert a Bot chip switch while the bound Bot home stays mounted", () => {
    const baseController: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
    };
    const syncedBoundKey = `${String(ENVIRONMENT_ID)}:${String(BOT_ID)}`;
    const switchedToOther: BotsControllerState = {
      ...baseController,
      selectedBotId: OTHER_BOT_ID,
      selectedBot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }),
    };
    expect(botHomeSelectionTarget(switchedToOther, BOT_ID, syncedBoundKey)).toBeNull();
    expect(botHomeSelectionTarget(switchedToOther, BOT_ID, null)).toBe(BOT_ID);
    expect(
      botHomeSelectionTarget(
        { ...baseController, selectedBotId: BOT_ID, selectedBot: botRecord() },
        BOT_ID,
        syncedBoundKey,
      ),
    ).toBeNull();

    const selectedBound: BotsControllerState = {
      ...baseController,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
    };
    expect(botHomeSelectionTarget(selectedBound, OTHER_BOT_ID, syncedBoundKey)).toBe(OTHER_BOT_ID);
    const noSelection: BotsControllerState = {
      ...baseController,
      selectedBotId: null,
      selectedBot: null,
    };
    expect(botHomeSelectionTarget(noSelection, BOT_ID, syncedBoundKey)).toBe(BOT_ID);
  });

  it("gives sibling workspace panels distinct keys and renders one General or Memory panel", () => {
    const keys = botWorkspacePanelKeys(BOT_ID);
    const values = Object.values(keys);
    expect(new Set(values).size).toBe(values.length);
    expect(keys.general).toBe(`general:${BOT_ID}`);
    expect(keys.memory).toBe(`memory:${BOT_ID}`);
    expect(keys.homeAuthority).toBe(`home-authority:${BOT_ID}`);

    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      shell: { ...createInitialBotsControllerState().shell, bots: [botSummary()] },
    };
    const baseProps = {
      controller,
      bot: botRecord(),
      environmentId: ENVIRONMENT_ID,
      pendingAction: null,
      machines: [],
      onPause: noop,
      onCopy: noop,
      onDelete: noop,
      onReload: async () => {},
    };
    const renderSection = (activeSection: "general" | "memory" | "machine"): string => {
      const session = {
        authenticated: true,
        permissions: [AuthOrchestrationOperateScope],
        scopes: [AuthOrchestrationOperateScope],
        auth: {},
      } as unknown as AuthSessionState;
      const registry = AtomRegistry.make({
        initialValues: [
          [
            environmentSession.sessionStateAtom(ENVIRONMENT_ID),
            AsyncResult.success(session),
            { skipInitialRun: true },
          ],
        ],
      });
      try {
        return renderToStaticMarkup(
          createElement(
            RegistryContext.Provider,
            { value: registry },
            createElement(BotWorkspacePanels, { ...baseProps, activeSection }),
          ),
        );
      } finally {
        registry.dispose();
      }
    };
    const count = (html: string, testId: string): number =>
      html.split(`data-testid="${testId}"`).length - 1;

    const general = renderSection("general");
    expect(count(general, "bot-general-panel")).toBe(1);
    expect(count(general, "bot-memory-panel")).toBe(0);
    expect(count(general, "bot-home-authority-panel")).toBe(0);

    const memory = renderSection("memory");
    expect(count(memory, "bot-memory-panel")).toBe(1);
    expect(count(memory, "bot-general-panel")).toBe(0);
    expect(count(memory, "bot-home-authority-panel")).toBe(0);

    const machine = renderSection("machine");
    expect(count(machine, "bot-machine-section")).toBe(1);
    expect(count(machine, "bot-general-panel")).toBe(0);
    expect(count(machine, "bot-home-authority-panel")).toBe(1);
    expect(count(machine, "bot-diagnostics")).toBe(1);

    const otherKeys = Object.values(botWorkspacePanelKeys(OTHER_BOT_ID));
    expect(new Set(otherKeys).size).toBe(otherKeys.length);
    expect(otherKeys.some((key) => values.includes(key))).toBe(false);
  });

  it("registers bot home without stealing an active panel tab", () => {
    const ref = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);
    useRightPanelStore.setState({
      byThreadKey: {},
      userActionRevisionByThreadKey: {},
      threadPanelVisibilityByThreadKey: {},
    });
    useRightPanelStore.getState().open(ref, "diff");
    useRightPanelStore.getState().openBotHome(ref);
    const key = scopedThreadKey(ref);
    let panel = useRightPanelStore.getState().byThreadKey[key];
    expect(panel?.activeSurfaceId).toBe("diff");
    expect(panel?.surfaces.some((surface) => surface.kind === "bot_home")).toBe(true);

    useRightPanelStore.getState().close(ref);
    useRightPanelStore.getState().openBotHome(ref);
    panel = useRightPanelStore.getState().byThreadKey[key];
    expect(panel?.isOpen).toBe(false);
    expect(panel?.activeSurfaceId).toBe("diff");

    const freshRef = scopeThreadRef(TARGET_ENVIRONMENT_ID, ThreadId.make("thread-fresh"));
    useRightPanelStore.getState().openBotHome(freshRef);
    const freshPanel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(freshRef)];
    expect(freshPanel?.isOpen).toBe(true);
    expect(freshPanel?.activeSurfaceId).toBe("bot_home");

    useRightPanelStore.getState().open(ref, "diff");
    useRightPanelStore.getState().openBotHome(ref, { activate: true });
    panel = useRightPanelStore.getState().byThreadKey[key];
    expect(panel?.activeSurfaceId).toBe("bot_home");
    useRightPanelStore.setState({
      byThreadKey: {},
      userActionRevisionByThreadKey: {},
      threadPanelVisibilityByThreadKey: {},
    });
  });
});

describe("cross-machine Bot navigation bindings", () => {
  const PEER_ENV = EnvironmentId.make("environment:peer-b");
  const PEER_HOME_THREAD = ThreadId.make("thread-b-home");
  const OTHER_HOME_ENV = EnvironmentId.make("environment:other-home");
  const OTHER_HOME_THREAD = ThreadId.make("thread-other-home");
  const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };

  it("opens a moved Bot's remote home thread from fresh and cached bindings without crossing Home servers", async () => {
    let workspaceCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: botRecord(), now: emptyNow }] },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              homeChat: chatFixture({
                environmentId: PEER_ENV,
                threadId: PEER_HOME_THREAD,
                generation: 1,
                locationState: "ready",
              }),
              chats: [],
            }),
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();

    const opened = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(opened).toEqual({
      kind: "ready",
      threadRef: { environmentId: PEER_ENV, threadId: PEER_HOME_THREAD },
    });
    expect(workspaceCalls).toBe(1);
    expect(
      useBotsStore.getState().controller.threadBindings[`${PEER_ENV}:${PEER_HOME_THREAD}`],
    ).toMatchObject({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
      botId: BOT_ID,
      homeEnvironmentId: ENVIRONMENT_ID,
    });

    useBotsStore.setState((state) => ({
      controller: { ...state.controller, selectedHomeChat: null },
    }));
    const cached = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(cached).toEqual({
      kind: "ready",
      threadRef: { environmentId: PEER_ENV, threadId: PEER_HOME_THREAD },
    });
    expect(workspaceCalls).toBe(1);

    useBotsStore.setState((state) => ({
      environmentId: OTHER_HOME_ENV,
      controller: {
        ...state.controller,
        environmentId: OTHER_HOME_ENV,
        selectedHomeChat: null,
        threadBindings: {
          ...state.controller.threadBindings,
          [`${PEER_ENV}:${OTHER_HOME_THREAD}`]: {
            environmentId: PEER_ENV,
            threadId: OTHER_HOME_THREAD,
            botId: BOT_ID,
            chatId: "chat-other",
            chatKind: "home",
            title: "Other",
            homeEnvironmentId: OTHER_HOME_ENV,
          },
        },
      },
    }));
    const otherHome = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(otherHome).toEqual({
      kind: "ready",
      threadRef: { environmentId: PEER_ENV, threadId: OTHER_HOME_THREAD },
    });
    expect(workspaceCalls).toBe(1);
  });

  it("clears stale Home thread bindings on moveBot and refreshes the workspace to the new coordinator thread", async () => {
    let workspaceCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: botRecord(), now: emptyNow }] },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          const moved = workspaceCalls > 1;
          return {
            ok: true,
            value: workspaceSnapshotFixture({
              homeChat: chatFixture({
                environmentId: moved ? PEER_ENV : ENVIRONMENT_ID,
                threadId: moved ? PEER_HOME_THREAD : THREAD_ID,
                generation: moved ? 2 : 1,
                locationState: "ready",
              }),
              chats: [],
            }),
          };
        },
        switchMove: async () => ({
          ok: true,
          value: switchMoveResultFixture({
            toMachineId: String(PEER_ENV),
            state: coordinatorStateFixture({
              activeMachineId: String(PEER_ENV),
              activeEpoch: 2,
              status: "active",
              pendingSwitchId: null,
              updatedAt: T1,
            }),
          }),
        }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(workspaceCalls).toBe(1);
    expect(
      useBotsStore.getState().controller.threadBindings[`${ENVIRONMENT_ID}:${THREAD_ID}`],
    ).toBeDefined();

    const moved = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: PEER_ENV,
      expectedEpoch: 1,
    });
    expect(moved.ok).toBe(true);
    expect(workspaceCalls).toBe(2);
    const bindings = useBotsStore.getState().controller.threadBindings;
    expect(bindings[`${ENVIRONMENT_ID}:${THREAD_ID}`]).toBeUndefined();
    expect(bindings[`${PEER_ENV}:${PEER_HOME_THREAD}`]).toMatchObject({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
      botId: BOT_ID,
      homeEnvironmentId: ENVIRONMENT_ID,
    });
    expect(useBotsStore.getState().controller.selectedHomeChat).toMatchObject({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
    });

    const opened = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(opened).toEqual({
      kind: "ready",
      threadRef: { environmentId: PEER_ENV, threadId: PEER_HOME_THREAD },
    });
    expect(workspaceCalls).toBe(2);
  });

  it("keeps remote coordinator environments on home and side chat bindings", async () => {
    const sideThread = ThreadId.make("thread-b-side");
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeChatOpen: async () => ({
          ok: true,
          value: {
            chat: chatFixture({
              environmentId: PEER_ENV,
              threadId: PEER_HOME_THREAD,
              generation: 1,
              locationState: "ready",
            }),
          },
        }),
        sideChatOpen: async () => ({
          ok: true,
          value: {
            chat: chatFixture({
              chatId: "chat-side",
              kind: "side",
              title: "Side",
              environmentId: PEER_ENV,
              threadId: sideThread,
              generation: 1,
              locationState: "ready",
            }),
          },
        }),
        chatsEnsureReady: async () => ({
          ok: true,
          value: {
            chat: chatFixture({
              chatId: "chat-side",
              kind: "side",
              title: "Side",
              environmentId: PEER_ENV,
              threadId: sideThread,
              generation: 2,
              locationState: "ready",
            }),
          },
        }),
      }),
    );
    seedSelectedBot();

    const home = await useBotsStore.getState().openHomeChat(BOT_ID);
    expect(botChatThreadRef(home)).toEqual({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
    });
    expect(
      useBotsStore.getState().controller.threadBindings[`${PEER_ENV}:${PEER_HOME_THREAD}`],
    ).toMatchObject({ environmentId: PEER_ENV, homeEnvironmentId: ENVIRONMENT_ID });

    const side = await useBotsStore.getState().openSideChat(BOT_ID, "Side");
    expect(botChatThreadRef(side)).toEqual({
      environmentId: PEER_ENV,
      threadId: sideThread,
    });
    expect(useBotsStore.getState().controller.sideChats[0]).toMatchObject({
      environmentId: PEER_ENV,
      threadId: sideThread,
    });
    expect(
      useBotsStore.getState().controller.threadBindings[`${PEER_ENV}:${sideThread}`],
    ).toMatchObject({ environmentId: PEER_ENV, homeEnvironmentId: ENVIRONMENT_ID });

    const ensured = await useBotsStore.getState().ensureChatReady(BOT_ID, "chat-side");
    expect(botChatThreadRef(ensured)).toEqual({
      environmentId: PEER_ENV,
      threadId: sideThread,
    });
    expect(
      useBotsStore.getState().controller.threadBindings[`${PEER_ENV}:${sideThread}`],
    ).toMatchObject({ environmentId: PEER_ENV, homeEnvironmentId: ENVIRONMENT_ID });
  });

  it("resolves a moved Bot's coordinator thread from the Home server and scopes its binding", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        botThreadResolve: async ({ threadId }) => ({
          ok: true,
          value: {
            match:
              threadId === PEER_HOME_THREAD
                ? { botId: BOT_ID, chatId: "chat-home", kind: "home" }
                : null,
          },
        }),
      }),
    );
    seedBotsTestEnvironment();
    expect(
      await useBotsStore.getState().resolveBotThread(scopeThreadRef(PEER_ENV, PEER_HOME_THREAD)),
    ).toBe(true);
    expect(
      useBotsStore.getState().controller.threadBindings[`${PEER_ENV}:${PEER_HOME_THREAD}`],
    ).toMatchObject({
      environmentId: PEER_ENV,
      threadId: PEER_HOME_THREAD,
      botId: BOT_ID,
      homeEnvironmentId: ENVIRONMENT_ID,
    });
  });

  it("leaves a newly selected Bot's state and notice untouched when moveBot settles after a switch", async () => {
    let releaseMove: (() => void) | null = null;
    const workspaceCalls: BotId[] = [];
    const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };
    const betaThread = ThreadId.make("thread-beta");
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              { bot: botRecord(), now: emptyNow },
              { bot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }), now: emptyNow },
            ],
          },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async ({ botId }) => {
          workspaceCalls.push(botId);
          if (botId === OTHER_BOT_ID) {
            const homeChat = chatFixture({
              chatId: "chat-beta",
              botId: OTHER_BOT_ID,
              environmentId: ENVIRONMENT_ID,
              threadId: betaThread,
              generation: 1,
              locationState: "ready",
            });
            return {
              ok: true,
              value: workspaceSnapshotFixture({
                bot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }),
                homeChat,
                chats: [homeChat],
              }),
            };
          }
          return { ok: true, value: workspaceSnapshotFixture() };
        },
        switchMove: async () => {
          await new Promise<void>((resolve) => {
            releaseMove = resolve;
          });
          return { ok: true, value: switchMoveResultFixture({ revokedSource: false }) };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(useBotsStore.getState().controller.selectedHomeChat?.chatId).toBe("chat-home");

    const moving = useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    await drain();
    await useBotsStore.getState().selectBot(OTHER_BOT_ID);
    useBotsStore.getState().setNotice("Keep Beta's notice");
    const betaState = useBotsStore.getState().controller;
    expect(betaState.selectedHomeChat?.chatId).toBe("chat-beta");
    expect(workspaceCalls.filter((botId) => botId === BOT_ID)).toHaveLength(1);

    releaseMove!();
    const moved = await moving;
    expect(moved.ok).toBe(true);
    const after = useBotsStore.getState().controller;
    expect(after.selectedBotId).toBe(OTHER_BOT_ID);
    expect(after.selectedHomeChat).toEqual(betaState.selectedHomeChat);
    expect(after.sideChats).toEqual(betaState.sideChats);
    expect(after.threadBindings).toEqual(betaState.threadBindings);
    expect(after.coordinatorState).toEqual(betaState.coordinatorState);
    expect(after.notice).toBe("Keep Beta's notice");
    expect(workspaceCalls.filter((botId) => botId === BOT_ID)).toHaveLength(1);
  });

  it("leaves a newly selected environment untouched when moveBot settles after a switch", async () => {
    let releaseMove: (() => void) | null = null;
    let workspaceCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: botRecord(), now: emptyNow }] },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => {
          workspaceCalls += 1;
          return { ok: true, value: workspaceSnapshotFixture() };
        },
        switchMove: async () => {
          await new Promise<void>((resolve) => {
            releaseMove = resolve;
          });
          return { ok: true, value: switchMoveResultFixture({ revokedSource: false }) };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID, TARGET_ENVIRONMENT_ID],
    });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await useBotsStore.getState().reload();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(workspaceCalls).toBe(1);

    const moving = useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    await drain();
    useBotsStore.getState().setEnvironment(TARGET_ENVIRONMENT_ID);
    await drain();
    useBotsStore.getState().setNotice("Keep the new environment's notice");
    const switched = useBotsStore.getState().controller;
    expect(switched.environmentId).toBe(TARGET_ENVIRONMENT_ID);
    expect(switched.selectedBotId).toBeNull();

    releaseMove!();
    const moved = await moving;
    expect(moved.ok).toBe(true);
    const after = useBotsStore.getState().controller;
    expect(after.environmentId).toBe(TARGET_ENVIRONMENT_ID);
    expect(after.selectedBotId).toBeNull();
    expect(after.selectedHomeChat).toBeNull();
    expect(after.sideChats).toEqual([]);
    expect(after.coordinatorState).toBeNull();
    expect(after.threadBindings).toEqual(switched.threadBindings);
    expect(after.notice).toBe("Keep the new environment's notice");
    expect(workspaceCalls).toBe(1);
  });

  it("preserves a workspaceGet failure after moveBot instead of overwriting it with the move notice", async () => {
    let workspaceCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => {
          workspaceCalls += 1;
          if (workspaceCalls > 1) {
            return {
              ok: false,
              error: { kind: "unavailable", message: "workspace refresh failed" },
            };
          }
          return { ok: true, value: workspaceSnapshotFixture() };
        },
        switchMove: async () => ({
          ok: true,
          value: switchMoveResultFixture({ revokedSource: false }),
        }),
      }),
    );
    seedBotsTestEnvironment();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(workspaceCalls).toBe(1);

    const moved = await useBotsStore.getState().moveBot(BOT_ID, {
      targetEnvironmentId: TARGET_ENVIRONMENT_ID,
      expectedEpoch: 1,
    });
    expect(moved.ok).toBe(true);
    expect(workspaceCalls).toBe(2);
    const controller = useBotsStore.getState().controller;
    expect(controller.notice).toBe("workspace refresh failed");
    expect(controller.notice).not.toContain("old machine did not confirm");
    expect(controller.coordinatorState?.activeMachineId).toBe(String(TARGET_ENVIRONMENT_ID));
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

function folderFixture(overrides: Partial<BotFolderView> = {}): BotFolderView {
  return {
    folderId: "folder-1",
    name: "Work",
    position: 0,
    collapsed: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function suggestionFixture(overrides: Partial<BotSuggestionView> = {}): BotSuggestionView {
  return {
    suggestionId: "suggestion-1",
    botId: BOT_ID,
    runId: "run-1",
    title: "Refresh release checklist",
    why: "Three checklist items are stale.",
    ask: "Update the checklist before the next release.",
    link: "https://example.com/checklist",
    source: "look_around",
    status: "open",
    createdAt: T0,
    resolvedAt: null,
    ...overrides,
  };
}

function proactiveSettingsFixture(
  overrides: Partial<BotProactiveSettingsView> = {},
): BotProactiveSettingsView {
  return {
    botId: BOT_ID,
    lookAround: { enabled: true, schedule: "0 9 * * *", focus: "release risks" },
    tidyUp: { enabled: false, schedule: "0 3 * * *" },
    updatedAt: T1,
    ...overrides,
  };
}

describe("desktop Bot R4 schedule, proactive, suggestions, credentials and folders", () => {
  const noop = () => {};

  it("renders visual schedule presets and humanized automation schedule lines", () => {
    expect(humanizeBotSchedule("0 18 * * 1,3,5", "UTC")).toBe("Mon, Wed, Fri at 6:00 PM UTC");
    expect(schedulePresetToCron({ kind: "weekdays", hour: 9, minute: 30 })).toBe("30 9 * * 1-5");
    expect(parseScheduleToPreset("30 9 * * 1-5")).toEqual({
      kind: "weekdays",
      hour: 9,
      minute: 30,
    });

    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      proactive: proactiveSettingsFixture(),
      automations: [
        automationFixture({ schedule: "0 18 * * 1,3,5", timeZone: "UTC" }),
        automationFixture({
          automationId: "auto-event",
          name: "Watch PRs",
          schedule: null,
          eventSource: "pr.changed",
          timeZone: "America/Los_Angeles",
        }),
        automationFixture({
          automationId: "auto-once",
          name: "One time",
          schedule: null,
          onceAt: "2026-12-25T10:00:00.000Z",
          timeZone: "America/Los_Angeles",
        }),
      ],
    };
    const html = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller, botId: BOT_ID }),
    );
    expect(html).toContain("Mon, Wed, Fri at 6:00 PM");
    expect(html).toContain("· UTC");
    expect(html).not.toContain("UTC · UTC");
    expect(html).toContain("When PR changes · PT");
    expect(html).toContain("Once on Dec 25, 2026");
    expect(html).not.toContain("PT · PT");
    expect(html).not.toContain("America/Los_Angeles");
    expect(html).not.toContain("0 18 * * 1,3,5");
    expect(html).toContain('data-testid="bot-automation-schedule-label-auto-1"');
    expect(html).toContain('data-testid="bot-automation-new"');
    expect(html).not.toContain('data-testid="bot-automation-editor"');
    expect(html).toContain('data-testid="bot-automation-runs"');
    expect(html).toContain("<details");
    expect(html).toContain('data-testid="bot-proactive-panel"');
    expect(html).toContain('data-testid="bot-proactive-look-now"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-now"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-schedule-wrap"');
    expect(html).toContain('data-testid="bot-proactive-tidy-toggle"');
    expect(html).toContain("What should it watch for?");
    expect(html).toContain("Look Around");
    expect(html).toContain("Memory Upkeep");
    expect(html).toContain('type="time"');
    expect(html).toContain('value="09:00"');
    expect(html).toContain('data-testid="bot-proactive-look-schedule-preset-daily"');
    expect(html).toContain('data-testid="bot-proactive-look-schedule-preset-custom"');
    expect(html).not.toContain('data-testid="bot-proactive-look-schedule-preset-event"');
    expect(html).not.toContain('data-testid="bot-proactive-look-schedule-preset-once"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-schedule-preset-event"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-schedule-preset-once"');

    const focusedController: BotsControllerState = {
      ...controller,
      selectedBot: botRecord({ timeZone: "America/Los_Angeles" }),
      proactive: proactiveSettingsFixture({
        lookAround: { enabled: true, schedule: "0 9 * * *", focus: "release risks" },
        tidyUp: { enabled: true, schedule: "0 3 * * *" },
      }),
    };
    const focusedHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller: focusedController, botId: BOT_ID }),
    );
    expect(focusedHtml).toContain("Every day at 9:00 AM PT");
    expect(focusedHtml).toContain("Every day at 3:00 AM PT");
    expect(focusedHtml).toContain('data-testid="bot-automation-new"');
    expect(focusedHtml).not.toContain("America/Los_Angeles");
    expect(effectiveBotTimeZone(botRecord({ timeZone: "America/Los_Angeles" }))).toBe(
      "America/Los_Angeles",
    );
    expect(effectiveBotTimeZone(null)).toBe(defaultAutomationTimeZone());

    const chinaController: BotsControllerState = {
      ...focusedController,
      selectedBot: botRecord({ timeZone: "Asia/Shanghai" }),
    };
    const chinaHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller: chinaController, botId: BOT_ID }),
    );
    expect(chinaHtml).toContain("Every day at 9:00 AM China Time");
    expect(chinaHtml).toContain("Every day at 3:00 AM China Time");
    expect(chinaHtml).not.toContain("Every day at 9:00 AM UTC");
    expect(chinaHtml).not.toContain("Every day at 3:00 AM UTC");
  });

  it("wires proactive settings, run-now, suggestions and tidy-up undo through the controller", async () => {
    const calls: Record<string, unknown> = {};
    let activeTidyRevision: number | null = 7;
    const lookRun = automationRunFixture({
      runId: "run-look",
      trigger: "look-around",
      automationId: "builtin:look:bot-1",
    });
    const openSuggestion = suggestionFixture();
    const secondSuggestion = suggestionFixture({
      suggestionId: "suggestion-2",
      title: "Prune stale notes",
    });
    const accepted = suggestionFixture({ status: "accepted", resolvedAt: T1 });
    const dismissed = suggestionFixture({
      suggestionId: "suggestion-2",
      status: "dismissed",
      resolvedAt: T1,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({ ok: true, value: workspaceSnapshotFixture() }),
        proactiveGet: async (botId) => {
          calls.proactiveGet = botId;
          return { ok: true, value: proactiveSettingsFixture({ lastTidyRevisionId: 12 }) };
        },
        proactiveSave: async (input) => {
          calls.proactiveSave = input;
          return {
            ok: true,
            value: proactiveSettingsFixture({ updatedAt: T1, lastTidyRevisionId: 13 }),
          };
        },
        proactiveRunNow: async (input) => {
          calls.proactiveRunNow = input;
          if (input.kind === "tidy_up") {
            return {
              ok: true,
              value: {
                run: automationRunFixture({
                  runId: "run-tidy",
                  trigger: "tidy-up",
                  automationId: "builtin:tidy:bot-1",
                  context: activeTidyRevision === null ? {} : { revision: activeTidyRevision },
                }),
              },
            };
          }
          return { ok: true, value: { run: lookRun } };
        },
        suggestionsList: async (input) => {
          calls.suggestionsList = input;
          return { ok: true, value: { suggestions: [openSuggestion, secondSuggestion] } };
        },
        suggestionsAccept: async (input) => {
          calls.suggestionsAccept = input;
          return {
            ok: true,
            value: {
              suggestion: accepted,
              startedThreadId: THREAD_ID,
              startedRunId: RunId.make("run-started"),
            },
          };
        },
        suggestionsDismiss: async (input) => {
          calls.suggestionsDismiss = input;
          return { ok: true, value: { suggestion: dismissed } };
        },
        tidyUpUndo: async (input) => {
          calls.tidyUpUndo = input;
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              path: "MEMORY.md",
              revision: 8,
              content: "restored memory",
              revertedFromRevision: 7,
              createdAt: T1,
              replayed: false,
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const store = useBotsStore.getState();
    await store.loadProactiveSettings(BOT_ID);
    expect(calls.proactiveGet).toBe(BOT_ID);
    expect(useBotsStore.getState().controller.proactive?.lookAround.focus).toBe("release risks");
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBe(12);

    const saved = await useBotsStore.getState().saveProactiveSettings(BOT_ID, {
      lookAround: { enabled: false, schedule: "30 9 * * 1-5", focus: "stay calm" },
    });
    expect(saved.ok).toBe(true);
    expect(calls.proactiveSave).toEqual({
      botId: BOT_ID,
      lookAround: { enabled: false, schedule: "30 9 * * 1-5", focus: "stay calm" },
    });
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBe(13);

    const look = await useBotsStore.getState().runProactiveNow(BOT_ID, "look_around");
    expect(look.ok).toBe(true);
    expect(calls.proactiveRunNow).toEqual({ botId: BOT_ID, kind: "look_around" });
    expect(useBotsStore.getState().controller.automationRuns[0]?.runId).toBe("run-look");

    const tidy = await useBotsStore.getState().runProactiveNow(BOT_ID, "tidy_up");
    expect(tidy.ok).toBe(true);
    expect(
      tidyRevisionFromRun(
        automationRunFixture({
          runId: "run-tidy",
          trigger: "tidy-up",
          automationId: "builtin:tidy:bot-1",
          context: { revision: 7 },
        }),
      ),
    ).toBe(7);
    expect(tidyRevisionFromRun(lookRun)).toBeNull();
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBe(7);

    activeTidyRevision = null;
    const unchangedTidy = await useBotsStore.getState().runProactiveNow(BOT_ID, "tidy_up");
    expect(unchangedTidy.ok).toBe(true);
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBeNull();

    activeTidyRevision = 7;
    await useBotsStore.getState().runProactiveNow(BOT_ID, "tidy_up");
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBe(7);

    await useBotsStore.getState().loadSuggestions(BOT_ID);
    expect(calls.suggestionsList).toEqual({ botId: BOT_ID });
    expect(useBotsStore.getState().controller.suggestions).toHaveLength(2);

    const acceptedResult = await useBotsStore.getState().acceptSuggestion("suggestion-1");
    expect(acceptedResult).toEqual({
      ok: true,
      startedThreadId: THREAD_ID,
      startedRunId: RunId.make("run-started"),
    });
    expect(calls.suggestionsAccept).toEqual({ suggestionId: "suggestion-1" });
    expect(
      useBotsStore
        .getState()
        .controller.suggestions.find((suggestion) => suggestion.suggestionId === "suggestion-1")
        ?.status,
    ).toBe("accepted");

    const dismissedResult = await useBotsStore.getState().dismissSuggestion("suggestion-2");
    expect(dismissedResult.ok).toBe(true);
    expect(calls.suggestionsDismiss).toEqual({ suggestionId: "suggestion-2" });
    expect(
      useBotsStore
        .getState()
        .controller.suggestions.find((suggestion) => suggestion.suggestionId === "suggestion-2")
        ?.status,
    ).toBe("dismissed");

    const undone = await useBotsStore.getState().undoTidyUp(BOT_ID, 7);
    expect(undone.ok).toBe(true);
    expect(calls.tidyUpUndo).toEqual({ botId: BOT_ID, revisionId: 7 });
    expect(useBotsStore.getState().controller.lastTidyRevisionId).toBeNull();

    let state = createInitialBotsControllerState();
    state = reduceBotsControllerState(state, { type: "select-bot", botId: BOT_ID });
    state = reduceBotsControllerState(state, { type: "select-bot", botId: null });
    state = {
      ...state,
      selectedBotId: BOT_ID,
      lastTidyRevisionId: 5,
    };
    state = reduceBotsControllerState(state, {
      type: "proactive-loaded",
      settings: proactiveSettingsFixture({ lastTidyRevisionId: 9 }),
    });
    expect(state.lastTidyRevisionId).toBe(9);
    state = reduceBotsControllerState(state, {
      type: "proactive-loaded",
      settings: proactiveSettingsFixture({ lastTidyRevisionId: null }),
    });
    expect(state.lastTidyRevisionId).toBeNull();
  });

  it("returns suggestion accept failures unchanged", async () => {
    const failure = { kind: "validation" as const, message: "Suggestion is already dismissed." };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        suggestionsAccept: async () => ({ ok: false, error: failure }),
      }),
    );
    seedSelectedBot();
    const failed = await useBotsStore.getState().acceptSuggestion("suggestion-1");
    expect(failed).toEqual({ ok: false, error: failure });
  });

  it("renders open suggestions below Needs you with safe links and hides the section when empty", () => {
    expect(safeSuggestionLink("https://example.com/checklist")).toBe(
      "https://example.com/checklist",
    );
    expect(safeSuggestionLink("http://example.com")).toBe("http://example.com/");
    expect(safeSuggestionLink("https://user@example.com/x")).toBeNull();
    expect(safeSuggestionLink("javascript:alert(1)")).toBeNull();
    expect(safeSuggestionLink("data:text/html,hi")).toBeNull();
    expect(safeSuggestionLink("not a link")).toBeNull();
    expect(safeSuggestionLink(null)).toBeNull();

    const base: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary()],
      },
    };
    const longAsk = "Review the release checklist and flag anything stale. ".repeat(4);
    const withSuggestions: BotsControllerState = {
      ...base,
      suggestions: [
        suggestionFixture(),
        suggestionFixture({
          suggestionId: "suggestion-long",
          title: "Long checklist",
          ask: longAsk,
        }),
        suggestionFixture({
          suggestionId: "suggestion-bad-link",
          title: "Avoid unsafe links",
          link: "javascript:alert(1)",
        }),
        suggestionFixture({
          suggestionId: "suggestion-done",
          title: "Already handled",
          status: "dismissed",
          resolvedAt: T1,
        }),
      ],
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: withSuggestions,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-home-suggestions"');
    expect(html).toContain("Refresh release checklist");
    expect(html).toContain("Three checklist items are stale.");
    expect(html).toContain("Update the checklist before the next release.");
    expect(html).toContain('data-testid="bot-suggestion-start-suggestion-1"');
    expect(html).toContain('data-testid="bot-suggestion-dismiss-suggestion-1"');
    expect(html).toContain('href="https://example.com/checklist"');
    expect(html).toContain("Open example.com");
    expect(html).not.toContain("Open link");
    expect(html).toContain("line-clamp-3");
    expect(html).toContain("Show more");
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).not.toContain("Already handled");
    const suggestionsStart = html.indexOf('data-testid="bot-home-suggestions"');
    const chatsStart = html.indexOf('data-testid="bot-home-chats"');
    expect(suggestionsStart).toBeGreaterThan(-1);
    expect(suggestionsStart).toBeLessThan(chatsStart);

    const emptyHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: { ...base, suggestions: [] },
        onOpenThread: noop,
      }),
    );
    expect(emptyHtml).not.toContain('data-testid="bot-home-suggestions"');

    const resolvedHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: {
          ...base,
          suggestions: [
            suggestionFixture({ status: "accepted", resolvedAt: T1 }),
            suggestionFixture({
              suggestionId: "suggestion-dismissed",
              title: "Dismissed suggestion",
              status: "dismissed",
              resolvedAt: T1,
            }),
          ],
        },
        onOpenThread: noop,
      }),
    );
    expect(resolvedHtml).not.toContain('data-testid="bot-home-suggestions"');
    expect(resolvedHtml).not.toContain("Dismissed suggestion");
  });

  it("submits write-only connector credentials and never keeps secrets in controller state", async () => {
    expect(buildBotConnectorCredentials("telegram", EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS)).toBe(
      undefined,
    );
    expect(
      buildBotConnectorCredentials("telegram", {
        ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
        botToken: "  tg-secret  ",
        apiBaseUrl: " https://api.telegram.org ",
      }),
    ).toEqual({ botToken: "tg-secret", apiBaseUrl: "https://api.telegram.org" });
    expect(
      buildBotConnectorCredentials("lark", {
        ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
        appId: "cli_123",
        appSecret: " app-secret ",
        verificationToken: "verify-me",
        signingSecret: "sign-me",
      }),
    ).toEqual({
      appId: "cli_123",
      appSecret: "app-secret",
      verificationToken: "verify-me",
      signingSecret: "sign-me",
    });
    expect(larkWebhookPath(" lark-1 ")).toBe("/bot-connectors/lark/webhook/lark-1");
    expect(larkWebhookPath("")).toBe("");
    expect(larkWebhookPath("my lark/1")).toBe("/bot-connectors/lark/webhook/my%20lark%2F1");
    expect(larkWebhookUrl("main-lark-bot", "https://app.example.com")).toBe(
      "https://app.example.com/bot-connectors/lark/webhook/main-lark-bot",
    );
    expect(larkWebhookUrl("main-lark-bot", "https://app.example.com/")).toBe(
      "https://app.example.com/bot-connectors/lark/webhook/main-lark-bot",
    );
    expect(larkWebhookUrl("", "https://app.example.com")).toBe("");
    expect(
      clearBotConnectorSecretFields({
        ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
        botToken: "tg-secret",
        appToken: "xapp-secret",
        apiBaseUrl: "https://api.telegram.org",
        appId: "cli_123",
        appSecret: "app-secret",
        verificationToken: "verify-me",
        signingSecret: "sign-me",
        botUserId: "UBOT",
        botUsername: "fixture_bot",
      }),
    ).toEqual({
      ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
      botToken: "",
      appToken: "",
      apiBaseUrl: "https://api.telegram.org",
      appId: "cli_123",
      appSecret: "",
      verificationToken: "",
      signingSecret: "",
      botUserId: "UBOT",
      botUsername: "fixture_bot",
    });

    const submitted = {
      ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
      botToken: "write-only-secret-token",
      apiBaseUrl: " https://api.telegram.org ",
      appId: "cli_123",
      appSecret: "app-secret",
      verificationToken: "verify-me",
      signingSecret: "sign-me",
    };
    expect(buildBotConnectorCredentials("telegram", submitted)).toEqual({
      botToken: "write-only-secret-token",
      apiBaseUrl: "https://api.telegram.org",
    });
    // Building the write-only payload never mutates the form fields, so a failed connect keeps them.
    expect(submitted).toEqual({
      ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
      botToken: "write-only-secret-token",
      apiBaseUrl: " https://api.telegram.org ",
      appId: "cli_123",
      appSecret: "app-secret",
      verificationToken: "verify-me",
      signingSecret: "sign-me",
    });
    // Success clears only the secrets from the form helper, keeping non-secret fields.
    expect(clearBotConnectorSecretFields(submitted)).toEqual({
      ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
      botToken: "",
      apiBaseUrl: " https://api.telegram.org ",
      appId: "cli_123",
      appSecret: "",
      verificationToken: "",
      signingSecret: "",
    });
    // Lark long connections only send app credentials; legacy webhook keeps its challenge secrets.
    expect(
      buildBotConnectorCredentials(
        "lark",
        { ...submitted, appId: "cli_123", appSecret: " app-secret " },
        { larkConnectionMode: "long_connection" },
      ),
    ).toEqual({
      appId: "cli_123",
      appSecret: "app-secret",
      apiBaseUrl: "https://api.telegram.org",
    });
    expect(
      buildBotConnectorCredentials("slack", {
        ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
        appToken: " xapp-secret ",
        botToken: " xoxb-secret ",
        botUserId: " UBOT ",
        botUsername: " fixture_bot ",
      }),
    ).toEqual({
      appToken: "xapp-secret",
      botToken: "xoxb-secret",
      botUserId: "UBOT",
      botUsername: "fixture_bot",
    });
    expect(
      buildBotConnectorCredentials("discord", {
        ...EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
        appToken: "must-not-travel",
        botToken: " discord-secret ",
      }),
    ).toEqual({ botToken: "discord-secret" });

    const connectInputs: unknown[] = [];
    let failConnect = false;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          if (failConnect) {
            return {
              ok: false,
              error: { kind: "validation", message: "Telegram rejected the bot token." },
            };
          }
          return { ok: true, value: { account: connectorFixture({ accountId: "tg-1" }) } };
        },
      }),
    );
    seedSelectedBot();
    const connected = await useBotsStore.getState().connectConnector(BOT_ID, {
      platform: "telegram",
      accountId: "tg-1",
      credentials: { botToken: "write-only-secret-token" },
    });
    expect(connected.ok).toBe(true);
    expect(connectInputs[0]).toEqual({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "tg-1",
      credentials: { botToken: "write-only-secret-token" },
    });
    expect(JSON.stringify(useBotsStore.getState().controller)).not.toContain(
      "write-only-secret-token",
    );
    expect(useBotsStore.getState().controller.connectors[0]?.accountId).toBe("tg-1");

    failConnect = true;
    const failedCredentials = {
      botToken: "bad-secret-token",
      apiBaseUrl: "https://api.telegram.org",
    };
    const failed = await useBotsStore.getState().connectConnector(BOT_ID, {
      platform: "telegram",
      accountId: "tg-failed",
      credentials: failedCredentials,
    });
    expect(failed).toEqual({
      ok: false,
      error: { kind: "validation", message: "Telegram rejected the bot token." },
    });
    expect(connectInputs[1]).toEqual({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "tg-failed",
      credentials: { botToken: "bad-secret-token", apiBaseUrl: "https://api.telegram.org" },
    });
    // A failed connect leaves the existing accounts untouched and never caches the rejected secret.
    expect(failedCredentials).toEqual({
      botToken: "bad-secret-token",
      apiBaseUrl: "https://api.telegram.org",
    });
    expect(JSON.stringify(useBotsStore.getState().controller)).not.toContain("bad-secret-token");
    expect(
      useBotsStore.getState().controller.connectors.map((account) => account.accountId),
    ).toEqual(["tg-1"]);

    const controller = useBotsStore.getState().controller;
    const panelHtml = renderToStaticMarkup(
      createElement(ConnectorsPanel, { controller, botId: BOT_ID }),
    );
    expect(panelHtml).toContain('data-testid="bot-connectors-panel"');
    expect(panelHtml).toContain('data-testid="bot-connector-tg-1"');
    expect(panelHtml).toContain("Telegram Bot");
    expect(panelHtml).toContain('data-testid="bot-connectors-add"');
    expect(panelHtml).toContain("Add app");
    expect(panelHtml).not.toContain('data-testid="bot-connector-apps"');
    expect(panelHtml).not.toContain('data-testid="bot-connector-app-telegram"');
    expect(panelHtml).not.toContain('data-testid="bot-connector-add-telegram"');
    expect(panelHtml).not.toContain('data-testid="bot-pr-watches"');
    expect(panelHtml).not.toContain("&lt;accountId&gt;");
    expect(panelHtml).not.toContain("write-only-secret-token");
    expect(panelHtml).not.toContain("bad-secret-token");
  });

  it("groups Bots by pin, folder and search, collapses folders, and persists folder CRUD", async () => {
    const THIRD_BOT_ID = BotId.make("bot-3");
    const bots = [
      botSummary({ id: BOT_ID, name: "Alpha", folderId: "folder-1", position: 2 }),
      botSummary({
        id: OTHER_BOT_ID,
        name: "Beta",
        pinned: true,
        folderId: "folder-1",
        position: 5,
        working: 1,
      }),
      botSummary({ id: THIRD_BOT_ID, name: "Gamma" }),
    ];
    const folders = [
      folderFixture(),
      folderFixture({ folderId: "folder-2", name: "Personal", position: 1 }),
    ];
    const layout = groupBotsForHeader(bots, folders, "");
    expect(layout.pinned.map((bot) => bot.id)).toEqual([OTHER_BOT_ID]);
    expect(
      layout.folders.map((group) => [group.folder.folderId, group.bots.map((bot) => bot.id)]),
    ).toEqual([
      ["folder-1", [BOT_ID]],
      ["folder-2", []],
    ]);
    expect(layout.folders[0]?.bots).toHaveLength(1);
    expect(layout.ungrouped.map((bot) => bot.id)).toEqual([THIRD_BOT_ID]);

    const searched = groupBotsForHeader(bots, folders, "alpha");
    expect(searched.pinned).toEqual([]);
    expect(searched.folders[0]?.bots.map((bot) => bot.id)).toEqual([BOT_ID]);
    expect(searched.ungrouped).toEqual([]);

    const searchedByChat = groupBotsForHeader(
      bots,
      folders,
      "release notes",
      new Map([[String(BOT_ID), "Release notes"]]),
    );
    expect(searchedByChat.folders[0]?.bots.map((bot) => bot.id)).toEqual([BOT_ID]);

    const baseTopBarProps = {
      activeBotId: null,
      globalNeedsYou: 0,
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Mac Mini",
          connected: true,
          machine: "mac-mini" as const,
        },
      ],
      environmentId: ENVIRONMENT_ID,
      status: "ready" as const,
      disabled: false,
      error: null,
      busy: false,
      onSelectBot: noop,
      onCreateBot: noop,
      onRetry: noop,
    };
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const topBarContainer = document.createElement("div");
    document.body.append(topBarContainer);
    const topBarRoot = createRoot(topBarContainer);
    try {
      await act(async () => {
        topBarRoot.render(createElement(BotTopBar, { ...baseTopBarProps, bots, folders }));
      });
      await act(async () => {
        await drain();
      });
      expect(topBarContainer.querySelector('[data-testid="bots-chips"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-list-search"]')).toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-group-pinned"]')).toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-folder-group-folder-1"]')).toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bots-dock-create"]')).toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bots-create-button"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-chat-label-bot-1"]')).toBeNull();
      expect(topBarContainer.textContent).not.toContain("Home chat");
      expect(topBarContainer.querySelector('[data-testid="bot-chip-bot-2"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-chip-bot-1"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-chip-bot-3"]')).not.toBeNull();
      expect(topBarContainer.querySelectorAll('[data-testid="bot-chip-bot-2"]').length).toBe(1);
      expect(topBarContainer.querySelector('[role="img"][aria-label="1 working"]')).not.toBeNull();

      await act(async () => {
        topBarContainer
          .querySelector<HTMLButtonElement>('[data-testid="bot-list-search-toggle"]')
          ?.click();
      });
      await act(async () => {
        await drain();
      });
      expect(topBarContainer.querySelector('[data-testid="bot-list-search"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-group-pinned"]')).not.toBeNull();
      expect(
        topBarContainer.querySelector('[data-testid="bot-folder-group-folder-1"]'),
      ).not.toBeNull();
      expect(
        topBarContainer.querySelector('[data-testid="bot-folder-group-folder-2"]'),
      ).not.toBeNull();
      expect(
        topBarContainer.querySelector('[data-testid="bot-folder-toggle-folder-1"]'),
      ).not.toBeNull();
      expect(
        [...topBarContainer.querySelectorAll('[data-testid^="bot-chip-bot-"]')].map((row) =>
          row.getAttribute("data-testid"),
        ),
      ).toEqual(["bot-chip-bot-2", "bot-chip-bot-1", "bot-chip-bot-3"]);

      await act(async () => {
        topBarRoot.render(
          createElement(BotTopBar, {
            ...baseTopBarProps,
            bots,
            folders: [folderFixture({ collapsed: true })],
          }),
        );
      });
      await act(async () => {
        await drain();
      });
      expect(
        topBarContainer.querySelector('[data-testid="bot-folder-group-folder-1"]'),
      ).not.toBeNull();
      expect(
        topBarContainer.querySelector('[data-testid="bot-folder-toggle-folder-1"]'),
      ).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-chip-bot-1"]')).toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-chip-bot-2"]')).not.toBeNull();

      await act(async () => {
        topBarRoot.render(createElement(BotTopBar, { ...baseTopBarProps, bots, folders: [] }));
      });
      await act(async () => {
        await drain();
      });
      expect(topBarContainer.querySelector('[data-testid="bots-chips"]')).not.toBeNull();
      expect(topBarContainer.querySelector('[data-testid="bot-folder-group-folder-1"]')).toBeNull();
    } finally {
      await act(async () => {
        topBarRoot.unmount();
      });
      topBarContainer.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }

    const folderInputs: unknown[] = [];
    const deleteInputs: unknown[] = [];
    const updateInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        foldersList: async () => ({ ok: true, value: { folders: [folderFixture()] } }),
        foldersUpsert: async (input) => {
          folderInputs.push(input);
          return {
            ok: true,
            value: {
              folder: folderFixture({
                folderId: input.folderId ?? "folder-1",
                name: input.name,
                collapsed: input.collapsed ?? false,
              }),
            },
          };
        },
        foldersDelete: async (input) => {
          deleteInputs.push(input);
          return { ok: true, value: { folderId: input.folderId, deleted: true } };
        },
        update: async (input) => {
          updateInputs.push(input);
          return {
            ok: true,
            value: {
              bot: botRecord({
                ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
                ...(input.pinned === undefined || input.pinned === null
                  ? {}
                  : { pinned: input.pinned }),
              }),
            },
          };
        },
        workspaceGet: async () => ({ ok: true, value: workspaceSnapshotFixture() }),
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "load-succeeded",
        environmentId: ENVIRONMENT_ID,
        botRecords: [botRecord()],
        templates: [],
        nowByBotId: {},
      }),
    }));
    await useBotsStore.getState().loadFolders();
    expect(useBotsStore.getState().controller.folders.map((folder) => folder.folderId)).toEqual([
      "folder-1",
    ]);

    const collapsed = await useBotsStore.getState().upsertFolder({
      folderId: "folder-1",
      name: "Work",
      collapsed: true,
    });
    expect(collapsed.ok).toBe(true);
    expect(folderInputs[0]).toEqual({ folderId: "folder-1", name: "Work", collapsed: true });
    expect(useBotsStore.getState().controller.folders[0]?.collapsed).toBe(true);

    const pinned = await useBotsStore.getState().updateBot({
      botId: BOT_ID,
      pinned: true,
      folderId: "folder-1",
    });
    expect(pinned.ok).toBe(true);
    expect(updateInputs[0]).toMatchObject({
      botId: BOT_ID,
      pinned: true,
      folderId: "folder-1",
    });
    const selectedAfterUpdate = useBotsStore.getState().controller.selectedBot;
    expect(selectedAfterUpdate?.pinned).toBe(true);
    expect(selectedAfterUpdate?.folderId).toBe("folder-1");
    const summaryAfterUpdate = useBotsStore
      .getState()
      .controller.shell.bots.find((bot) => bot.id === BOT_ID);
    expect(summaryAfterUpdate?.pinned).toBe(true);
    expect(summaryAfterUpdate?.folderId).toBe("folder-1");

    const deleted = await useBotsStore.getState().deleteFolder("folder-1");
    expect(deleted.ok).toBe(true);
    expect(deleteInputs[0]).toEqual({ folderId: "folder-1" });
    expect(useBotsStore.getState().controller.folders).toEqual([]);
    expect(useBotsStore.getState().controller.selectedBot?.folderId).toBeNull();
  });

  it("keeps proactive schedules recurring-only and renders upgraded schedule controls", () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      proactive: proactiveSettingsFixture({
        lookAround: { enabled: true, schedule: "0 18 * * 1", focus: "release risks" },
        tidyUp: { enabled: true, schedule: "0 */2 * * *" },
      }),
    };
    const html = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller, botId: BOT_ID }),
    );
    for (const prefix of ["bot-proactive-look-schedule", "bot-proactive-tidy-schedule"]) {
      for (const kind of ["daily", "weekdays", "weekly", "hourly", "custom"]) {
        expect(html).toContain(`data-testid="${prefix}-preset-${kind}"`);
      }
      for (const kind of ["event", "once"]) {
        expect(html).not.toContain(`data-testid="${prefix}-preset-${kind}"`);
      }
      expect(html).toContain(`data-testid="${prefix}-advanced"`);
      expect(html).toContain(`data-testid="${prefix}-custom"`);
      expect(html).not.toContain(`data-testid="${prefix}-timezone"`);
    }
    expect(html).toContain('data-testid="bot-proactive-look-schedule-time"');
    expect(html).toContain('value="18:00"');
    expect(html).toContain("Mon at 6:00 PM");
    expect(html).toContain('data-testid="bot-proactive-look-schedule-day-1"');
    expect(html).toContain('title="At least one day is required"');
    expect(html).toContain('data-testid="bot-proactive-tidy-schedule-every-hours"');
    expect(html).toContain('value="2"');
    expect(html).toContain("Every 2 hours");
    expect(html).not.toContain("One-shot");

    // Regular automations are list-first: the editor opens on demand.
    expect(html).toContain('data-testid="bot-automation-new"');
    expect(html).not.toContain('data-testid="bot-automation-editor"');

    // Recurring presets round-trip through the shared helpers the controls use.
    const presets = [
      { kind: "daily" as const, hour: 9, minute: 0 },
      { kind: "weekdays" as const, hour: 9, minute: 30 },
      { kind: "weekly" as const, days: [1, 3, 5], hour: 18, minute: 0 },
      { kind: "hourly" as const, everyHours: 2 },
    ];
    for (const preset of presets) {
      expect(parseScheduleToPreset(schedulePresetToCron(preset))).toEqual(preset);
    }

    const reloadedHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, {
        controller: {
          ...controller,
          proactive: proactiveSettingsFixture({
            lookAround: { enabled: false, schedule: "15 4 * * *", focus: "calm" },
            tidyUp: { enabled: false, schedule: "0 9 * * 1-5" },
          }),
        },
        botId: BOT_ID,
      }),
    );
    expect(reloadedHtml).not.toContain('data-testid="bot-proactive-look-schedule-editor"');
    expect(reloadedHtml).not.toContain('data-testid="bot-proactive-look-now"');
    expect(reloadedHtml).not.toContain("What should it watch for?");
    expect(reloadedHtml).not.toContain('value="04:15"');
    expect(reloadedHtml).not.toContain('data-testid="bot-proactive-tidy-schedule-editor"');
    expect(reloadedHtml).not.toContain('data-testid="bot-proactive-tidy-schedule-wrap"');
    expect(reloadedHtml).not.toContain('data-testid="bot-proactive-tidy-now"');
    expect(reloadedHtml).not.toContain('value="09:00"');

    const undoWhileOffHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, {
        controller: {
          ...controller,
          proactive: proactiveSettingsFixture({
            lookAround: { enabled: false, schedule: "15 4 * * *", focus: "calm" },
            tidyUp: { enabled: false, schedule: "0 9 * * 1-5" },
          }),
          lastTidyRevisionId: 7,
        },
        botId: BOT_ID,
      }),
    );
    expect(undoWhileOffHtml).toContain('data-testid="bot-proactive-undo-tidy"');
    expect(undoWhileOffHtml).not.toContain('data-testid="bot-proactive-tidy-now"');
    expect(undoWhileOffHtml).not.toContain('data-testid="bot-proactive-tidy-schedule-wrap"');

    const withTidyRevision: BotsControllerState = {
      ...controller,
      lastTidyRevisionId: 7,
    };
    const savedHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller: withTidyRevision, botId: BOT_ID }),
    );
    expect(savedHtml).toContain('data-testid="bot-proactive-undo-tidy"');
    expect(savedHtml).toContain("Undo last tidy");
    expect(savedHtml).not.toContain('data-testid="bot-proactive-undo-confirm"');
    expect(savedHtml).toContain('data-testid="bot-proactive-save"');
    expect(savedHtml).toContain('data-testid="bot-proactive-look-now"');
    expect(savedHtml).toContain('data-testid="bot-proactive-tidy-now"');
  });
});

describe("desktop Bot A5-1 RPC wiring and capability gating", () => {
  it("wires templates, automation runs, group members, import selection, chat history and the settings drawer", async () => {
    const calls = {
      templatesSave: [] as unknown[],
      templatesDelete: [] as unknown[],
      automationsDelete: [] as unknown[],
      automationsCancelRun: [] as unknown[],
      automationsListRuns: [] as unknown[],
      groupsCreate: [] as unknown[],
      groupsMembersList: [] as unknown[],
      groupsMembersAdd: [] as unknown[],
      groupsMembersRemove: [] as unknown[],
      chatsHistory: [] as unknown[],
      importApply: [] as unknown[],
    };
    const customTemplate = {
      templateId: "tpl-1",
      name: "Release checklist",
      description: "Release checks",
      category: "releases",
      mascot: "ceramic:cube:ivory",
      template: { prompt: "check release" },
      createdAt: T0,
      updatedAt: T0,
    };
    const member = {
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "mac-mini",
      handle: "Alpha",
      sessionId: null,
      mentionKey: "@alpha",
      active: true,
      joinedAt: T0,
      leftAt: null,
    };
    const historySegment = {
      chatId: "chat-home",
      generation: 1,
      environmentId: ENVIRONMENT_ID,
      threadId: THREAD_ID,
      originEventId: "event-1",
      originSeq: 0,
      role: "assistant" as const,
      source: "owner" as const,
      commandId: null,
      messageId: null,
      text: "Hello from history",
      attachments: [],
      status: "complete" as const,
      occurredAt: T0,
      syncedAt: T0,
      homeSeq: 1,
      homeOrderState: "assigned" as const,
      homeSeqOrigin: "arrival" as const,
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        templatesListCustom: async () => ({ ok: true, value: { templates: [customTemplate] } }),
        templatesSave: async (input) => {
          calls.templatesSave.push(input);
          return { ok: true, value: { template: customTemplate } };
        },
        templatesDelete: async (input) => {
          calls.templatesDelete.push(input);
          return { ok: true, value: { templateId: input.templateId, deleted: true } };
        },
        automationsDelete: async (input) => {
          calls.automationsDelete.push(input);
          return { ok: true, value: { automationId: input.automationId, deleted: true } };
        },
        automationsCancelRun: async (input) => {
          calls.automationsCancelRun.push(input);
          return {
            ok: true,
            value: { run: automationRunFixture({ runId: input.runId, status: "cancelled" }) },
          };
        },
        automationsListRuns: async (input) => {
          calls.automationsListRuns.push(input);
          return { ok: true, value: { runs: [automationRunFixture()] } };
        },
        groupsCreate: async (input) => {
          calls.groupsCreate.push(input);
          return { ok: true, value: { group: groupFixture() } };
        },
        groupsMembersList: async (input) => {
          calls.groupsMembersList.push(input);
          return { ok: true, value: { members: [member] } };
        },
        groupsMembersAdd: async (input) => {
          calls.groupsMembersAdd.push(input);
          return { ok: true, value: { member } };
        },
        groupsMembersRemove: async (input) => {
          calls.groupsMembersRemove.push(input);
          return {
            ok: true,
            value: { groupId: input.groupId, botId: input.botId, removed: true, member },
          };
        },
        chatsHistory: async (input) => {
          calls.chatsHistory.push(input);
          return { ok: true, value: { chatId: input.chatId, segments: [historySegment] } };
        },
        importApply: async (input) => {
          calls.importApply.push(input);
          return {
            ok: true,
            value: { botId: String(BOT_ID), applied: [], skipped: [], warnings: [] },
          };
        },
        workspaceGet: async () => ({ ok: true, value: workspaceSnapshotFixture() }),
      }),
    );
    seedSelectedBot();
    const store = useBotsStore.getState();
    await store.loadCustomTemplates();
    expect(useBotsStore.getState().controller.customTemplates).toHaveLength(1);
    const saved = await useBotsStore.getState().saveCustomTemplate({
      name: "Release checklist",
      description: "Release checks",
      category: "releases",
      mascot: "ceramic:cube:ivory",
      template: { prompt: "check release" },
    });
    expect(saved.ok).toBe(true);
    expect(calls.templatesSave[0]).toMatchObject({
      name: "Release checklist",
      mascot: "ceramic:cube:ivory",
    });
    const deletedTemplate = await useBotsStore.getState().deleteCustomTemplate("tpl-1");
    expect(deletedTemplate).toEqual({ ok: true, value: true });
    expect(calls.templatesDelete[0]).toEqual({ templateId: "tpl-1" });
    expect(useBotsStore.getState().controller.customTemplates).toEqual([]);

    const deletedAutomation = await useBotsStore.getState().deleteAutomation("auto-1", 2);
    expect(deletedAutomation).toEqual({ ok: true, value: true });
    expect(calls.automationsDelete[0]).toEqual({ automationId: "auto-1", expectedEpoch: 2 });
    const cancelled = await useBotsStore.getState().cancelAutomationRun("run-1");
    expect(cancelled.ok).toBe(true);
    expect(calls.automationsCancelRun[0]).toEqual({ runId: "run-1" });
    await useBotsStore.getState().loadAutomationRuns({ automationId: "auto-1", limit: 10 });
    expect(useBotsStore.getState().controller.automationRuns).toHaveLength(1);
    expect(calls.automationsListRuns[0]).toMatchObject({
      botId: BOT_ID,
      automationId: "auto-1",
      limit: 10,
    });

    await useBotsStore.getState().createGroup({
      name: "Release Room",
      members: [{ botId: String(BOT_ID), machineId: "mac-mini", handle: "Alpha" }],
    });
    expect(calls.groupsCreate[0]).toMatchObject({
      name: "Release Room",
      members: [{ botId: String(BOT_ID), machineId: "mac-mini", handle: "Alpha" }],
    });
    useBotsStore.setState((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "group-selected",
        groupId: "group-1",
      }),
    }));
    await useBotsStore.getState().loadGroupMembers("group-1");
    expect(useBotsStore.getState().controller.groupMembers).toHaveLength(1);
    expect(calls.groupsMembersList[0]).toEqual({ groupId: "group-1" });
    const added = await useBotsStore.getState().addGroupMember({
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "mac-mini",
      handle: "Alpha",
    });
    expect(added.ok).toBe(true);
    expect(calls.groupsMembersAdd[0]).toMatchObject({ groupId: "group-1", botId: BOT_ID });
    const removed = await useBotsStore.getState().removeGroupMember({
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "mac-mini",
    });
    expect(removed).toEqual({ ok: true, value: true });
    expect(calls.groupsMembersRemove[0]).toEqual({
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "mac-mini",
    });

    useBotsStore.setState((state) => ({
      controller: { ...state.controller, selectedHomeChat: chatFixture({ chatId: "chat-home" }) },
    }));
    await useBotsStore.getState().loadChatHistory({ botId: BOT_ID, chatId: "chat-home" });
    expect(useBotsStore.getState().controller.chatHistory).toHaveLength(1);
    expect(calls.chatsHistory[0]).toEqual({ botId: BOT_ID, chatId: "chat-home" });
    const applied = await useBotsStore.getState().applyImport({
      sourceDir: "/tmp/export",
      selectedIds: ["item-1", "item-2"],
    });
    expect(applied.ok).toBe(true);
    expect(calls.importApply[0]).toEqual({
      sourceDir: "/tmp/export",
      selectedIds: ["item-1", "item-2"],
    });

    useBotsStore.getState().openSettingsDrawer("machine");
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(true);
    expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("machine");
    useBotsStore.getState().closeSettingsDrawer();
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(false);
  });

  it("does not select or query an environment whose capabilities omit bots", async () => {
    const officialEnvironmentId = EnvironmentId.make("environment:official");
    let loads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => {
          loads += 1;
          return { ok: true, value: { summaries: [] } };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(officialEnvironmentId);
    await drain();
    expect(loads).toBe(0);
    expect(useBotsStore.getState().controller.environmentId).toBeNull();

    useBotsStore.getState().setBotCapableEnvironments([ENVIRONMENT_ID]);
    useBotsStore.getState().setEnvironment(officialEnvironmentId);
    await drain();
    expect(loads).toBe(0);
    expect(useBotsStore.getState().controller.environmentId).toBeNull();

    useBotsStore.getState().setBotCapableEnvironments([]);
    useBotsStore.setState((state) => ({
      controller: { ...state.controller, environmentId: ENVIRONMENT_ID },
      environmentId: ENVIRONMENT_ID,
    }));
    useBotsStore.getState().setBotCapableEnvironments([]);
    expect(useBotsStore.getState().controller.environmentId).toBeNull();
  });
});

describe("desktop Bot settings drawer and modular panels", () => {
  it("renders settings in the centered BotSettingsModal with sidebar navigation for every section", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: { botId, path, revision: 1, content: "", updatedAt: T0 },
        }),
        memoryRevisionsList: async () => ({ ok: true, value: { revisions: [] } }),
      }),
    );
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord({ mascot: "ceramic:cube:ivory" }),
      shell: { ...createInitialBotsControllerState().shell, bots: [botSummary()] },
      automations: [],
      automationRuns: [],
      connectors: [],
      groups: [],
      customTemplates: [],
    };
    useBotsStore.setState({
      controller,
      ui: {
        ...useBotsStore.getState().ui,
        settingsDrawerOpen: true,
        settingsDrawerTab: "memory",
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(createElement(SidebarProvider, null, createElement(BotSettingsModal)));
        await drain();
      });
      const modal = document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
      expect(modal).not.toBeNull();
      expect(modal?.getAttribute("aria-label")).toBe("Alpha settings");
      expect(modal?.querySelector('[data-testid="bot-settings-sidebar"]')).not.toBeNull();
      expect(modal?.querySelector('[data-testid="bot-settings-bot-identity"]')).not.toBeNull();
      expect(modal?.querySelector('[data-testid="bot-settings-bot-switcher"]')).toBeNull();
      expect(modal?.querySelector('[data-testid="bot-settings-body-memory"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="bot-settings-body-directory"]')).toBeNull();
      expect(document.querySelector('[data-testid="bot-settings-directory"]')).toBeNull();
      expect(modal?.querySelector('[role="tablist"]')).toBeNull();
      expect(modal?.querySelector("nav")?.getAttribute("aria-label")).toBe("Bot settings sections");
      for (const section of [
        "general",
        "organization",
        "machine",
        "memory",
        "automations",
        "connectors",
        "groups",
        "backup",
      ] as const) {
        expect(modal?.querySelector(`[data-testid="bot-settings-nav-${section}"]`)).not.toBeNull();
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  it("renders cross-machine members, overlapping ceramic avatars, mentions and a user-only composer", () => {
    useBotsStore.setState({
      machines: [
        { environmentId: ENVIRONMENT_ID, label: "Mac Mini", connected: true, machine: "mac-mini" },
        {
          environmentId: TARGET_ENVIRONMENT_ID,
          label: "Remote Box",
          connected: true,
          machine: "server",
        },
      ],
    });
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary({ name: "Alpha", mascot: "ceramic:cube:ivory" })],
      },
      groups: [groupFixture()],
      groupThreads: [groupThreadFixture()],
      selectedGroupId: "group-1",
      selectedGroupThreadId: "group-thread-1",
      groupMembers: [
        {
          groupId: "group-1",
          botId: String(BOT_ID),
          machineId: "mac-mini",
          handle: "Alpha",
          sessionId: null,
          mentionKey: "@alpha",
          active: true,
          joinedAt: T0,
          leftAt: null,
        },
        {
          groupId: "group-1",
          botId: String(OTHER_BOT_ID),
          machineId: String(TARGET_ENVIRONMENT_ID),
          handle: "Beta",
          sessionId: null,
          mentionKey: "@beta",
          active: true,
          joinedAt: T0,
          leftAt: null,
        },
      ],
      groupMembersGroupId: "group-1",
      groupMessages: [
        groupMessageFixture({
          id: "msg-user",
          senderKind: "user",
          senderBotId: null,
          text: "Hello @alpha",
        }),
        groupMessageFixture({
          id: "msg-bot",
          senderKind: "bot",
          senderBotId: BOT_ID,
          text: "On it",
        }),
      ],
      groupMessagesHasMoreOlder: true,
    };
    const html = renderToStaticMarkup(createElement(BotGroupChatPanel, { controller }));
    expect(html).toContain('data-testid="bot-groups-panel"');
    expect(html).toContain('data-testid="bot-groups-open"');
    expect(html).toContain("Release Room");
    expect(html).toContain("Mentions only");
    expect(html).not.toContain("Group messages always come from you");
    expect(html).not.toContain("senderKind");
    expect(html).not.toContain("replyMode");
    expect(html).not.toContain("As bot");
  });

  it("wires automation runs with cancel and delete plus monthly and cron controls", () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      automations: [automationFixture({ timeZone: "UTC" })],
      automationRuns: [
        automationRunFixture({ runId: "run-active", status: "dispatched" }),
        automationRunFixture({ runId: "run-done", status: "completed" }),
      ],
    };
    const html = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller, botId: BOT_ID }),
    );
    expect(html).toContain('data-testid="bot-automation-runs"');
    expect(html).toContain('data-testid="bot-automation-run-run-active"');
    expect(html).toContain('data-testid="bot-automation-run-cancel-run-active"');
    expect(html).not.toContain('data-testid="bot-automation-run-cancel-run-done"');
    expect(html).toContain('data-testid="bot-automation-more-auto-1"');
    expect(html).not.toContain('data-testid="bot-automation-delete-auto-1"');
    expect(html).toContain('data-testid="bot-automation-new"');
    expect(html).toContain('data-testid="bot-pr-watches"');
    expect(html).not.toContain('data-testid="bot-automation-editor"');
  });

  it("renders selective import items and personal templates in the backup panel", () => {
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
        {
          id: "mem-1",
          kind: "memory",
          group: "comes_over",
          sourcePath: "MEMORY.md",
          targetPath: "MEMORY.md",
          sha256: "sha-2",
          bytes: 8,
          content: "# Memory",
        },
      ],
      excluded: [],
      warnings: [],
    };
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      importPlan: plan,
      customTemplates: [
        {
          templateId: "tpl-1",
          name: "Release checklist",
          description: "Release checks",
          category: "releases",
          mascot: "ceramic:cube:ivory",
          template: { prompt: "check release" },
          createdAt: T0,
          updatedAt: T0,
        },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(BotBackupImportPanel, { controller, botId: BOT_ID }),
    );
    expect(html).toContain('data-testid="bot-import-item-soul-1"');
    expect(html).toContain('data-testid="bot-import-item-mem-1"');
    expect(html).toContain("Apply import (2/2)");
    expect(html).toContain('data-testid="bot-template-save"');
    expect(html).toContain("Save current Bot as personal template");
    expect(html).toContain('data-testid="bot-custom-template-tpl-1"');
    expect(html).toContain('data-testid="bot-custom-template-delete-tpl-1"');
  });

  it("renders the ceremony picker and calm recovering card with confirm, cancel and rebind", () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord({ mascot: "ceramic:cube:ivory" }),
      coordinatorState: coordinatorStateFixture({
        status: "recovering",
        activeMachineId: "machine-a",
        pendingSwitchId: "switch-1",
      }),
    };
    const html = renderToStaticMarkup(
      createElement(BotMachineAuthorityPanel, {
        controller,
        bot: botRecord(),
        environmentId: ENVIRONMENT_ID,
        machines: [
          {
            environmentId: ENVIRONMENT_ID,
            label: "Mac Mini",
            connected: true,
            machine: "mac-mini",
          },
        ],
      }),
    );
    expect(html).toContain('data-testid="bot-recovering-card"');
    expect(html).toContain('data-testid="bot-recovering-confirm"');
    expect(html).toContain('data-testid="bot-recovering-cancel"');
    expect(html).toContain('data-testid="bot-recovering-rebind"');
    expect(html).toContain("Recovering: confirm before this Bot continues");
    expect(html.match(/data-testid="bot-general-mascot-shape-/g) ?? []).toHaveLength(7);
    expect(html.match(/data-testid="bot-general-mascot-glaze-/g) ?? []).toHaveLength(8);
    expect(html).toContain('data-testid="bot-diagnostics"');

    const starCHtml = renderToStaticMarkup(
      createElement(BotMachineAuthorityPanel, {
        controller: {
          ...controller,
          selectedBot: botRecord({ mascot: BOT_MASCOT_STAR_C_TOKEN }),
        },
        bot: botRecord({ mascot: BOT_MASCOT_STAR_C_TOKEN }),
        environmentId: ENVIRONMENT_ID,
        machines: [],
        includeAuthority: false,
        includeDiagnostics: false,
        includeUndelivered: false,
      }),
    );
    expect(starCHtml).toContain('data-testid="bot-general-mascot-preset-star-c"');
    expect(starCHtml).not.toContain('data-testid="bot-general-mascot-shape-');
    expect(starCHtml).not.toContain('data-testid="bot-general-mascot-glaze-');
  });
});

describe("desktop Bot A5-UI-Helium and A5-UI-Review regressions", () => {
  const noop = () => {};

  it("UX-P0-1: does not render a blank Home authority mismatch alert", () => {
    const base: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
    };
    const render = (controller: BotsControllerState): string =>
      renderToStaticMarkup(
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: botRecord(),
          environmentId: ENVIRONMENT_ID,
          machines: [],
        }),
      );
    const clean = render({ ...base, notice: "Saved", error: null });
    expect(clean).not.toContain('data-testid="bot-home-authority-mismatch"');
    const mismatchText =
      "Bot bot-1 is homed on machine-old; bot.homeFile.write may only rewrite its Home on machine-old.";
    const mismatched = render({ ...base, notice: mismatchText });
    expect(mismatched).toContain('data-testid="bot-home-authority-mismatch"');
    expect(mismatched).toContain(mismatchText);
  });

  it("R1-P1-1: fails closed when Bot capabilities are unknown", async () => {
    let loads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => {
          loads += 1;
          return { ok: true, value: { summaries: [] } };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await drain();
    expect(loads).toBe(0);
    expect(useBotsStore.getState().controller.environmentId).toBeNull();
    expect(useBotsStore.getState().botCapableEnvironmentIds).toBeNull();
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: {
          ...createInitialBotsControllerState(),
          environmentId: ENVIRONMENT_ID,
        },
        machines: [],
        onOpenThread: noop,
      }),
    );
    expect(html).toBe("");
  });

  it("R1-P1-2: resets workspace overlays and rejects an in-flight load when capability is lost", async () => {
    const loadResolvers: Array<
      (value: BotRpcResult<{ readonly bots: ReadonlyArray<BotRecord> }>) => void
    > = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        list: () =>
          new Promise((resolve) => {
            loadResolvers.push(resolve);
          }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        nowGet: async () => ({
          ok: true,
          value: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
        }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({ botCapableEnvironmentIds: [ENVIRONMENT_ID] });
    useBotsStore.getState().setEnvironment(ENVIRONMENT_ID);
    await drain();
    useBotsStore.setState((state) => ({
      ui: {
        ...state.ui,
        workspaceOpen: true,
        preparingBotId: BOT_ID,
        workspaceSection: "memory",
        settingsDrawerOpen: true,
      },
    }));
    useBotsStore.getState().setBotCapableEnvironments([]);
    const afterLoss = useBotsStore.getState();
    expect(afterLoss.environmentId).toBeNull();
    expect(afterLoss.controller.environmentId).toBeNull();
    expect(afterLoss.ui.workspaceOpen).toBe(false);
    expect(afterLoss.ui.preparingBotId).toBeNull();
    expect(afterLoss.ui.workspaceSection).toBe("general");
    expect(afterLoss.ui.settingsDrawerOpen).toBe(false);

    loadResolvers[0]!({ ok: true, value: { bots: [botRecord({ name: "Stale" })] } });
    await drain();
    expect(useBotsStore.getState().controller.botRecords).toEqual([]);
  });

  it("R1-P1-3 and R1-P1-4: drops stale group, chat, template, automation and import answers", async () => {
    const memberResolvers: Array<
      (value: BotRpcResult<{ members: ReadonlyArray<unknown> }>) => void
    > = [];
    const historyResolvers: Array<
      (value: BotRpcResult<{ chatId: string; segments: ReadonlyArray<never> }>) => void
    > = [];
    const templateResolvers: Array<
      (value: BotRpcResult<{ templates: ReadonlyArray<never> }>) => void
    > = [];
    const runResolvers: Array<(value: BotRpcResult<{ runs: ReadonlyArray<never> }>) => void> = [];
    const importResolvers: Array<(value: BotRpcResult<BotImportApplyResultView>) => void> = [];
    const deleteResolvers: Array<
      (value: BotRpcResult<{ automationId: string; deleted: boolean }>) => void
    > = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsMembersList: () =>
          new Promise((resolve) => {
            memberResolvers.push(resolve as (typeof memberResolvers)[number]);
          }),
        chatsHistory: () =>
          new Promise((resolve) => {
            historyResolvers.push(resolve as (typeof historyResolvers)[number]);
          }),
        templatesListCustom: () =>
          new Promise((resolve) => {
            templateResolvers.push(resolve as (typeof templateResolvers)[number]);
          }),
        automationsListRuns: () =>
          new Promise((resolve) => {
            runResolvers.push(resolve as (typeof runResolvers)[number]);
          }),
        importApply: () =>
          new Promise((resolve) => {
            importResolvers.push(resolve);
          }),
        automationsDelete: () =>
          new Promise((resolve) => {
            deleteResolvers.push(resolve);
          }),
      }),
    );
    seedSelectedBot();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedGroupId: "group-1",
        groupMembersGroupId: "group-1",
        selectedHomeChat: chatFixture({ chatId: "chat-home" }),
      },
    }));
    const store = useBotsStore.getState();
    const membersLoad = store.loadGroupMembers("group-1");
    const historyLoad = store.loadChatHistory({ botId: BOT_ID, chatId: "chat-home" });
    const templatesLoad = store.loadCustomTemplates();
    const runsLoad = store.loadAutomationRuns({ botId: BOT_ID, limit: 5 });
    const importLoad = store.applyImport({ sourceDir: "/tmp/import", selectedIds: ["item-1"] });
    const deleteLoad = store.deleteAutomation("auto-1", 1);
    await drain();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedGroupId: "group-2",
        groupMembersGroupId: "group-2",
        selectedHomeChat: chatFixture({ chatId: "chat-other" }),
        selectedBotId: OTHER_BOT_ID,
        selectedBot: botRecord({ botId: OTHER_BOT_ID, name: "Beta" }),
      },
    }));
    memberResolvers[0]!({ ok: true, value: { members: [] } });
    historyResolvers[0]!({ ok: true, value: { chatId: "chat-home", segments: [] } });
    templateResolvers[0]!({ ok: true, value: { templates: [] } });
    runResolvers[0]!({ ok: true, value: { runs: [] } });
    importResolvers[0]!({
      ok: true,
      value: { botId: String(BOT_ID), applied: [], skipped: [], warnings: [] },
    });
    deleteResolvers[0]!({ ok: true, value: { automationId: "auto-1", deleted: true } });
    await Promise.all([membersLoad, historyLoad, templatesLoad, runsLoad, importLoad, deleteLoad]);
    await drain();
    const controller = useBotsStore.getState().controller;
    expect(controller.groupMembers).toEqual([]);
    expect(controller.chatHistory).toEqual([]);
    expect(controller.automationRuns).toEqual([]);
    expect(controller.importApplyResult).toBeNull();
    expect(controller.automations).toEqual([]);

    const mismatchedGroup = reduceBotsControllerState(
      { ...controller, selectedGroupId: "group-2" },
      { type: "group-members-loaded", groupId: "group-1", members: [] },
    );
    expect(mismatchedGroup.groupMembers).toEqual([]);
    const mismatchedChat = reduceBotsControllerState(
      {
        ...controller,
        selectedBotId: BOT_ID,
        selectedHomeChat: chatFixture({ chatId: "chat-other" }),
      },
      { type: "chat-history-loaded", botId: BOT_ID, chatId: "chat-home", segments: [] },
    );
    expect(mismatchedChat.chatHistory).toEqual([]);
  });

  it("R1-P1-5: builds personal templates from real SOUL, memory, skills and schedules", async () => {
    const reads: string[] = [];
    const invoker = mockInvoker({
      homeFileRead: async (botId, path) => {
        reads.push(String(path));
        return {
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: path === "SOUL.md" ? "# Soul" : "# Memory",
            updatedAt: T0,
          },
        };
      },
    });
    const built = await buildBotCustomTemplateDefinition({
      invoker,
      botId: BOT_ID,
      bot: botRecord({ templateId: "dependency-updates" }),
      templates: [template()],
      automations: [
        automationFixture({
          schedule: "0 9 * * *",
          timeZone: "UTC",
          kind: "scheduled",
          config: { prompt: "Triage new issues" },
        }),
      ],
    });
    expect(reads).toEqual(["SOUL.md", "MEMORY.md"]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.template).toEqual({
      soul: "# Soul",
      memory: "# Memory",
      skills: ["dependency-upgrade"],
      schedules: [
        {
          id: "auto-1",
          when: humanizeBotSchedule("0 9 * * *", "UTC"),
          what: "Daily triage",
          rrule: "0 9 * * *",
          prompt: "Triage new issues",
          enabledByDefault: false,
        },
      ],
    });
    expect(built.template).not.toHaveProperty("version");
    expect(built.template).not.toHaveProperty("name");
    expect(built.template).not.toHaveProperty("timeZone");
    expect(built.template).not.toHaveProperty("defaultMachine");
    expect(built.template).not.toHaveProperty("projectIds");
  });

  it("renders an explicit emoji mascot and takes over badges from run status", () => {
    const emojiHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: {
          ...createInitialBotsControllerState(),
          environmentId: ENVIRONMENT_ID,
          selectedBotId: BOT_ID,
          selectedBot: botRecord({ mascot: "🦊" }),
          threadBindings: {
            [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
              environmentId: ENVIRONMENT_ID,
              threadId: THREAD_ID,
              botId: BOT_ID,
              chatId: "chat-home",
              chatKind: "home",
              title: "Home",
            },
          },
          shell: {
            ...createInitialBotsControllerState().shell,
            bots: [botSummary({ mascot: "🦊" })],
          },
        },
        machines: [],
        onOpenThread: noop,
      }),
    );
    expect(emojiHtml).toContain("bm-mascot__emoji");
    expect(emojiHtml).toContain("🦊");
  });
});

describe("Bot pop-out window behavior", () => {
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const elements: HTMLElement[] = [];

  const createContainer = (): HTMLElement => {
    const container = document.createElement("div");
    document.body.append(container);
    elements.push(container);
    return container;
  };

  const mountIn = async (
    container: HTMLElement,
    element: ReturnType<typeof createElement>,
  ): Promise<void> => {
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(element);
    });
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const element of elements.splice(0)) {
      element.remove();
    }
    Reflect.deleteProperty(document, "visibilityState");
    vi.restoreAllMocks();
    vi.useRealTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("fires one-shot blinks from the owner window timer and stops on hidden or blur", async () => {
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const blinkInterval = resolveBotMascotPersonality("bot-1").blinkIntervalMs;
    const container = createContainer();
    await mountIn(
      container,
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMascot, { botId: "bot-1", state: "idle", size: 64 }),
      ),
    );
    const mascotClass = () => container.querySelector<HTMLElement>(".bm-mascot")?.className ?? "";

    expect(mascotClass()).toContain("bm-mascot--ambient");
    expect(mascotClass()).not.toContain("bm-mascot--blinking");

    await act(async () => {
      vi.advanceTimersByTime(blinkInterval + 1);
    });
    expect(mascotClass()).toContain("bm-mascot--blinking");

    await act(async () => {
      vi.advanceTimersByTime(580);
    });
    expect(mascotClass()).not.toContain("bm-mascot--blinking");

    await act(async () => {
      vi.advanceTimersByTime(blinkInterval + 1);
    });
    expect(mascotClass()).toContain("bm-mascot--blinking");

    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mascotClass()).not.toContain("bm-mascot--ambient");
    expect(mascotClass()).not.toContain("bm-mascot--blinking");
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(mascotClass()).not.toContain("bm-mascot--blinking");

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mascotClass()).toContain("bm-mascot--ambient");
    await act(async () => {
      vi.advanceTimersByTime(blinkInterval + 1);
    });
    expect(mascotClass()).toContain("bm-mascot--blinking");

    hasFocus.mockReturnValue(false);
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(mascotClass()).not.toContain("bm-mascot--ambient");
    expect(mascotClass()).not.toContain("bm-mascot--blinking");
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(mascotClass()).not.toContain("bm-mascot--blinking");
  });

  it("renders settings in a centered modal portal and closes on Escape", async () => {
    vi.useRealTimers();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: { botId, path, revision: 1, content: "", updatedAt: T0 },
        }),
        memoryRevisionsList: async () => ({ ok: true, value: { revisions: [] } }),
      }),
    );
    const base = createInitialBotsControllerState();
    useBotsStore.setState({
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: botRecord({ mascot: "ceramic:cube:ivory" }),
        shell: { ...base.shell, bots: [botSummary()] },
      },
      ui: {
        ...useBotsStore.getState().ui,
        settingsDrawerOpen: true,
        settingsDrawerTab: "memory",
      },
    });
    const reactRoot = createContainer();
    const portalTarget = createContainer();
    const ownerWindow = Object.assign(new EventTarget(), {
      document,
      matchMedia: (query: string) => window.matchMedia(query),
    }) as unknown as Window;

    await mountIn(
      reactRoot,
      createElement(
        OwnerWindowContext,
        { value: ownerWindow },
        createElement(
          PortalContainerContext,
          { value: portalTarget },
          createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });

    expect(reactRoot.querySelector('[data-testid="bot-settings-modal"]')).toBeNull();
    expect(portalTarget.querySelector('[data-testid="bot-settings-drawer"]')).toBeNull();
    const modal = document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector('[data-testid="bot-settings-body-memory"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-settings-body-directory"]')).toBeNull();

    await act(async () => {
      modal?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await drain();
    });
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(false);
    expect(document.querySelector('[data-testid="bot-settings-modal"]')).toBeNull();
  });
});

describe("Bot Home declutter layout and interactions", () => {
  const machines = [
    {
      environmentId: ENVIRONMENT_ID,
      label: "Mac Pro",
      connected: true,
      machine: "desktop" as const,
    },
    {
      environmentId: TARGET_ENVIRONMENT_ID,
      label: "dev",
      connected: true,
      machine: "server" as const,
    },
  ];
  const noop = () => {};

  const baseHomeController = (
    overrides: Partial<BotsControllerState> = {},
  ): BotsControllerState => {
    const base = createInitialBotsControllerState();
    return {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: { ...base.shell, bots: [botSummary()] },
      ...overrides,
    };
  };

  it("auto-hides empty active sections and shows a calm idle cue with chats", () => {
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller: baseHomeController(),
        machines,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-home-idle"');
    expect(html).toContain("Nothing needs you");
    expect(html).not.toContain("Send a message to get started");
    expect(html).not.toContain('data-testid="bot-home-needs-you"');
    expect(html).not.toContain('data-testid="bot-home-in-progress"');
    expect(html).not.toContain('data-testid="bot-home-waiting"');
    expect(html).not.toContain('data-testid="bot-home-suggestions"');
    expect(html).toContain('data-testid="bot-home-chats"');
    expect(html).toContain("Home chat");
    expect(html).not.toContain("No side chats yet.");
    expect(html).not.toContain("No groups yet.");
  });

  it("renders unified two-line progress rows with quiet worker metadata and collapsed groups", () => {
    const localThread = ThreadId.make("thread-local");
    const remoteThread = ThreadId.make("thread-remote");
    const base = baseHomeController();
    const controller: BotsControllerState = {
      ...base,
      shell: {
        ...base.shell,
        bots: [botSummary()],
        workers: [
          worker({
            threadId: localThread,
            title: "Fix the login state regression",
            environmentId: ENVIRONMENT_ID,
          }),
          worker({
            threadId: remoteThread,
            title: "Check payment callback timeouts",
            environmentId: TARGET_ENVIRONMENT_ID,
          }),
        ],
        items: [
          botItemSummaryFromView(
            itemFixture({
              itemId: "item-notes",
              title: "Draft v2.4.1 release notes",
              description: "Summarize 18 commits into 4 groups",
              status: "working",
            }),
          ),
        ],
      },
      workerRuns: {
        [`${ENVIRONMENT_ID}:${localThread}`]: { runStatus: "running", latestRunId: "run-1" },
        [`${TARGET_ENVIRONMENT_ID}:${remoteThread}`]: {
          runStatus: "running",
          latestRunId: "run-2",
        },
      },
      groups: [groupFixture({ id: "group-1", name: "Release Room" })],
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain("Fix the login state regression");
    expect(html).toContain("Check payment callback timeouts");
    expect(html).toContain("Draft v2.4.1 release notes");
    expect(html).toContain("Summarize 18 commits into 4 groups");
    expect(html).toContain("Worker · dev");
    expect(html).toContain(">Worker<");
    expect(html).not.toContain("Bot · Mac Pro");
    expect(html).not.toContain(">Running<");
    expect(html).toContain('data-testid="bot-home-worker-stop-thread-local"');
    expect(html).toContain('aria-label="Stop Fix the login state regression"');
    expect(html).toContain('data-testid="bot-home-groups-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="bot-home-group-group-1"');
    expect(html).not.toContain("No groups yet.");
  });

  describe("portaled controls", () => {
    const roots: Array<ReturnType<typeof createRoot>> = [];
    const elements: HTMLElement[] = [];

    const createContainer = (): HTMLElement => {
      const container = document.createElement("div");
      document.body.append(container);
      elements.push(container);
      return container;
    };

    const mountIn = async (
      container: HTMLElement,
      element: ReturnType<typeof createElement>,
    ): Promise<void> => {
      const root = createRoot(container);
      roots.push(root);
      await act(async () => {
        root.render(element);
      });
    };

    beforeEach(() => {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    });

    afterEach(async () => {
      for (const root of roots.splice(0)) {
        await act(async () => {
          root.unmount();
        });
      }
      for (const element of elements.splice(0)) {
        element.remove();
      }
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    });

    it("reveals the active-work warning only inside the machine popover and confirms a move inline", async () => {
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          groupsList: async () => ({ ok: true, value: { groups: [] } }),
          suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
          switchPreflight: async () => ({ ok: true, value: preflightReportFixture() }),
        }),
      );
      seedSelectedBot();
      const base = baseHomeController();
      const controller: BotsControllerState = {
        ...base,
        shell: {
          ...base.shell,
          bots: [botSummary()],
          workers: [worker({ title: "Fix the login state regression" })],
        },
        workerRuns: {
          [`${ENVIRONMENT_ID}:${THREAD_ID}`]: { runStatus: "running", latestRunId: "run-1" },
        },
      };
      const panelRoot = createContainer();
      const portalRoot = createContainer();
      await mountIn(
        panelRoot,
        createElement(
          PortalContainerContext,
          { value: portalRoot },
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
            controller,
            machines,
            onOpenThread: noop,
          }),
        ),
      );
      expect(panelRoot.querySelector('[data-testid="bot-machine-activity-warning"]')).toBeNull();
      expect(portalRoot.querySelector('[data-testid="bot-machine-activity-warning"]')).toBeNull();
      const trigger = panelRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-machine-switcher"]',
      );
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger?.click();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-machine-switcher-popover"]'),
      ).not.toBeNull();
      expect(
        portalRoot.querySelector('[data-testid="bot-machine-activity-warning"]')?.textContent,
      ).toContain("active work");
      const option = portalRoot.querySelector<HTMLButtonElement>(
        `[data-testid="bot-machine-option-${TARGET_ENVIRONMENT_ID}"]`,
      );
      expect(option).not.toBeNull();
      await act(async () => {
        option?.click();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-machine-inline-confirm-move"]'),
      ).not.toBeNull();
      const cancel = portalRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-machine-inline-confirm"] button',
      );
      expect(cancel).not.toBeNull();
      await act(async () => {
        cancel?.click();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-machine-inline-confirm-move"]'),
      ).toBeNull();
    });

    it("confirms an offline takeover with saved-progress facts and reuses its stable switch id on retry", async () => {
      const moveInputs: Array<Parameters<BotRpcInvoker["switchMove"]>[0]> = [];
      let attempts = 0;
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          switchPreflight: async () => ({
            ok: true,
            value: preflightReportFixture({
              sourceReachability: "unreachable",
              homeReachable: true,
              lastConfirmedAt: null,
              unresolvedActions: [
                {
                  actionId: "action-source-1",
                  botId: BOT_ID,
                  source: "inflight",
                  machineId: String(ENVIRONMENT_ID),
                  epoch: 1,
                  description: "send chat reply",
                  status: "unknown",
                  outcome: "unknown",
                  commandId: null,
                  recordedAt: T0,
                },
              ],
              sourceBoundWorkers: [
                {
                  workerId: "worker-source-1",
                  botId: BOT_ID,
                  workerEnvironmentId: String(ENVIRONMENT_ID),
                  workerThreadId: String(THREAD_ID),
                  title: null,
                  status: "running",
                  runStatus: "running",
                  controlState: "bot_managed",
                  itemId: "item-1",
                  updatedAt: T0,
                },
              ],
            }),
          }),
          switchMove: async (input) => {
            moveInputs.push(input);
            attempts += 1;
            if (attempts === 1) {
              return {
                ok: false,
                error: { kind: "unavailable", message: "transport interrupted" },
              };
            }
            return { ok: true, value: switchMoveResultFixture() };
          },
        }),
      );
      seedSelectedBot();
      const base = baseHomeController();
      const controller: BotsControllerState = {
        ...base,
        coordinatorState: coordinatorStateFixture(),
        shell: {
          ...base.shell,
          bots: [botSummary()],
        },
      };
      const panelRoot = createContainer();
      const portalRoot = createContainer();
      await mountIn(
        panelRoot,
        createElement(
          PortalContainerContext,
          { value: portalRoot },
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
            controller,
            machines,
            onOpenThread: noop,
          }),
        ),
      );
      await act(async () => {
        panelRoot.querySelector<HTMLButtonElement>('[data-testid="bot-machine-switcher"]')?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>(
            `[data-testid="bot-machine-option-${TARGET_ENVIRONMENT_ID}"]`,
          )
          ?.click();
        await drain();
      });
      const offlinePanel = portalRoot.querySelector('[data-testid="bot-machine-offline-confirm"]');
      expect(offlinePanel).not.toBeNull();
      expect(offlinePanel?.textContent).toContain("Continue from last saved progress");
      expect(offlinePanel?.textContent).toContain("Unknown");
      expect(offlinePanel?.textContent).toContain("send chat reply");
      expect(offlinePanel?.textContent).toContain("worker-source-1");
      expect(moveInputs).toHaveLength(0);

      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-machine-offline-confirm-move"]')
          ?.click();
        await drain();
      });
      expect(moveInputs).toHaveLength(1);
      expect(moveInputs[0]).toMatchObject({
        botId: BOT_ID,
        targetEnvironmentId: TARGET_ENVIRONMENT_ID,
        expectedEpoch: 1,
        sourceOffline: true,
        switchId: expect.any(String),
      });
      const stableSwitchId = moveInputs[0]?.switchId;
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-machine-move-error"] button')
          ?.click();
        await drain();
      });
      expect(moveInputs).toHaveLength(2);
      expect(moveInputs[1]?.switchId).toBe(stableSwitchId);
      expect(moveInputs[1]?.sourceOffline).toBe(true);
    });

    it("refuses to switch when Home is offline and never opens offline takeover", async () => {
      const moves: Array<unknown> = [];
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          switchPreflight: async () => ({
            ok: true,
            value: preflightReportFixture({
              ok: false,
              sourceReachability: "unreachable",
              homeReachable: false,
            }),
          }),
          switchMove: async (input) => {
            moves.push(input);
            return { ok: true, value: switchMoveResultFixture() };
          },
        }),
      );
      seedSelectedBot();
      const base = baseHomeController();
      const panelRoot = createContainer();
      const portalRoot = createContainer();
      await mountIn(
        panelRoot,
        createElement(
          PortalContainerContext,
          { value: portalRoot },
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
            controller: {
              ...base,
              coordinatorState: coordinatorStateFixture(),
              shell: { ...base.shell, bots: [botSummary()] },
            },
            machines,
            onOpenThread: noop,
          }),
        ),
      );
      await act(async () => {
        panelRoot.querySelector<HTMLButtonElement>('[data-testid="bot-machine-switcher"]')?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>(
            `[data-testid="bot-machine-option-${TARGET_ENVIRONMENT_ID}"]`,
          )
          ?.click();
        await drain();
      });
      expect(portalRoot.querySelector('[data-testid="bot-machine-offline-confirm"]')).toBeNull();
      expect(portalRoot.textContent).toContain("Home machine is offline; cannot switch right now");
      expect(moves).toHaveLength(0);
    });

    it("does not degrade a normal preflight failure into offline takeover", async () => {
      const moves: Array<Parameters<BotRpcInvoker["switchMove"]>[0]> = [];
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          switchPreflight: async () => ({
            ok: true,
            value: preflightReportFixture({
              ok: false,
              sourceReachability: "unreachable",
              homeReachable: true,
            }),
          }),
          switchMove: async (input) => {
            moves.push(input);
            return {
              ok: false,
              error: { kind: "conflict", message: "Preflight failed: auth" },
            };
          },
        }),
      );
      seedSelectedBot();
      const base = baseHomeController();
      const panelRoot = createContainer();
      const portalRoot = createContainer();
      await mountIn(
        panelRoot,
        createElement(
          PortalContainerContext,
          { value: portalRoot },
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
            controller: {
              ...base,
              coordinatorState: coordinatorStateFixture(),
              shell: { ...base.shell, bots: [botSummary()] },
            },
            machines,
            onOpenThread: noop,
          }),
        ),
      );
      await act(async () => {
        panelRoot.querySelector<HTMLButtonElement>('[data-testid="bot-machine-switcher"]')?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>(
            `[data-testid="bot-machine-option-${TARGET_ENVIRONMENT_ID}"]`,
          )
          ?.click();
        await drain();
      });
      expect(portalRoot.querySelector('[data-testid="bot-machine-offline-confirm"]')).toBeNull();
      expect(moves).toHaveLength(1);
      expect(moves[0]?.sourceOffline).toBeUndefined();
      expect(moves[0]?.switchId).toBeUndefined();
      expect(portalRoot.textContent).toContain("Preflight failed: auth");
    });

    it("moves archive and reset into the overflow menu, confirms reset, and expands groups", async () => {
      const resetCalls: string[] = [];
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          groupsList: async () => ({ ok: true, value: { groups: [] } }),
          suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
          chatsHistory: async (input) => ({
            ok: true,
            value: { chatId: input.chatId, segments: [] },
          }),
          homeChatReset: async (botId) => {
            resetCalls.push(String(botId));
            return {
              ok: true,
              value: {
                chat: chatFixture({
                  environmentId: ENVIRONMENT_ID,
                  threadId: THREAD_ID,
                  generation: 2,
                  locationState: "ready",
                }),
                archivedChatId: null,
              },
            };
          },
        }),
      );
      seedBotsTestEnvironment();
      const historySegment = {
        chatId: "chat-home",
        generation: 1,
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        originEventId: "event-1",
        originSeq: 0,
        role: "assistant" as const,
        source: "owner" as const,
        commandId: null,
        messageId: null,
        text: "Hello from history",
        attachments: [],
        status: "complete" as const,
        occurredAt: T0,
        syncedAt: T0,
        homeSeq: 1,
        homeOrderState: "assigned" as const,
        homeSeqOrigin: "arrival" as const,
      };
      const controller: BotsControllerState = {
        ...baseHomeController(),
        groups: [groupFixture({ id: "group-1", name: "Release Room" })],
        chatHistoryChatId: "chat-home",
        chatHistory: [historySegment],
      };
      useBotsStore.setState({ controller });
      const panelRoot = createContainer();
      const portalRoot = createContainer();
      await mountIn(
        panelRoot,
        createElement(
          PortalContainerContext,
          { value: portalRoot },
          createElement(
            Fragment,
            null,
            createElement(BotHomePanel, {
              threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
              controller,
              machines,
              onOpenThread: noop,
            }),
            createElement(SidebarProvider, null, createElement(BotSettingsModal)),
          ),
        ),
      );
      const more = panelRoot.querySelector<HTMLButtonElement>('[data-testid="bot-home-more"]');
      expect(more).not.toBeNull();
      await act(async () => {
        more?.click();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-home-archived-history"]')?.textContent,
      ).toContain("Archived History");
      expect(
        portalRoot.querySelector('[data-testid="bot-home-reset-home"]')?.textContent,
      ).toContain("Reset Home");
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-home-archived-history"]')
          ?.click();
      });
      expect(portalRoot.querySelector('[data-testid="bot-home-archived-history"]')).toBeNull();
      expect(
        panelRoot.querySelector('[data-testid="bot-home-chat-history"]')?.textContent,
      ).toContain("Hello from history");

      await act(async () => {
        more?.click();
      });
      await act(async () => {
        portalRoot.querySelector<HTMLButtonElement>('[data-testid="bot-home-reset-home"]')?.click();
      });
      const confirmView = portalRoot.querySelector('[data-testid="bot-home-reset-confirm-view"]');
      expect(confirmView?.textContent).toContain("Reset home chat?");
      const cancel = [...(confirmView?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === "Cancel",
      );
      expect(cancel).not.toBeUndefined();
      await act(async () => {
        cancel?.click();
      });
      expect(portalRoot.querySelector('[data-testid="bot-home-reset-confirm-view"]')).toBeNull();
      expect(portalRoot.querySelector('[data-testid="bot-home-reset-home"]')).not.toBeNull();

      await act(async () => {
        portalRoot.querySelector<HTMLButtonElement>('[data-testid="bot-home-reset-home"]')?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-home-reset-confirm"]')
          ?.click();
        await Promise.resolve();
      });
      expect(resetCalls).toEqual([String(BOT_ID)]);
      expect(portalRoot.querySelector('[data-testid="bot-home-reset-confirm"]')).toBeNull();

      expect(panelRoot.querySelector('[data-testid="bot-home-group-group-1"]')).toBeNull();
      await act(async () => {
        panelRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-home-groups-toggle"]')
          ?.click();
      });
      const groupRow = panelRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-home-group-group-1"]',
      );
      expect(groupRow?.textContent).toContain("Release Room");
      await act(async () => {
        groupRow?.click();
        await drain();
      });
      expect(useBotsStore.getState().ui.workspaceOpen).toBe(false);
      expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("groups");
      expect(document.querySelector('[data-testid="bot-settings-body-groups"]')).not.toBeNull();
    });
  });
});

describe("Chaos mascot materials, brand mark and real-event wiring", () => {
  const noop = () => {};
  const WORKER_THREAD_ID = ThreadId.make("thread-worker");
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const rootsByContainer = new Map<HTMLElement, ReturnType<typeof createRoot>>();
  const elements: HTMLElement[] = [];

  const createContainer = (): HTMLElement => {
    const container = document.createElement("div");
    document.body.append(container);
    elements.push(container);
    return container;
  };

  const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLElement> => {
    const container = createContainer();
    const root = createRoot(container);
    roots.push(root);
    rootsByContainer.set(container, root);
    await act(async () => {
      root.render(element);
    });
    return container;
  };

  const rerender = async (
    container: HTMLElement,
    element: ReturnType<typeof createElement>,
  ): Promise<void> => {
    const root = rootsByContainer.get(container);
    if (root !== undefined) {
      await act(async () => {
        root.render(element);
      });
      return;
    }
    const nextRoot = createRoot(container);
    roots.push(nextRoot);
    rootsByContainer.set(container, nextRoot);
    await act(async () => {
      nextRoot.render(element);
    });
  };

  const clickSelector = async (selector: string): Promise<HTMLButtonElement> => {
    const element = document.querySelector<HTMLButtonElement>(selector);
    expect(element).not.toBeNull();
    await act(async () => {
      element?.click();
    });
    return element!;
  };

  const setInputValue = async (input: HTMLInputElement, value: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const blurInput = async (input: HTMLElement): Promise<void> => {
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await drain();
    });
  };

  const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;

  const mockAvatarRects = (hostRect: DOMRect, rects: Readonly<Record<string, DOMRect>>): void => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute("data-bot-mascot-transfer-host")) return hostRect;
      const avatarId = this.getAttribute("data-bot-mascot-avatar");
      if (avatarId !== null && rects[avatarId] !== undefined) return rects[avatarId]!;
      return domRect(0, 0, 0, 0);
    });
  };

  const transferSnapshot = (
    transfer: BotMascotEventSnapshot["starTransfer"],
    overrides: Partial<BotMascotEventSnapshot> = {},
  ): BotMascotEventSnapshot => ({
    atMs: 0,
    initialized: true,
    static: transfer === null,
    reducedMotion: false,
    starTransfer: transfer,
    bots: {},
    ...overrides,
  });

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const element of elements.splice(0)) {
      element.remove();
    }
    rootsByContainer.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("renders ChaosBrandMascot optical small/large modes and starAway", () => {
    const small = renderToStaticMarkup(
      createElement(ChaosBrandMascot, { size: 24, title: "Chaos brand" }),
    );
    expect(small).toContain('data-mode="small"');
    expect(small).toContain(CHAOS_BRAND_MASCOT_SMALL.fill);
    expect(small).not.toContain("radialGradient");
    expect(small).not.toContain("<ellipse");
    expect(small).toContain('role="img"');
    expect(small).toContain("Chaos brand");
    expect(small).toContain("chaos-brand-mascot__spark");

    const large = renderToStaticMarkup(createElement(ChaosBrandMascot, { size: 64 }));
    expect(large).toContain('data-mode="full"');
    expect(large).toContain("radialGradient");
    expect(large).toContain(CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.stops[0].color);
    expect(large).toContain("<ellipse");
    expect(large).toContain('aria-hidden="true"');
    expect(large).toContain("chaos-brand-mascot__spark");

    const away = renderToStaticMarkup(
      createElement(ChaosBrandMascot, { size: 64, starAway: true, reducedMotion: true }),
    );
    expect(away).toContain('data-star-away="true"');
    expect(away).toContain('data-reduced-motion="true"');
    expect(away).toContain("chaos-brand-mascot--still");
    expect(away).not.toContain("chaos-brand-mascot__spark");

    const liveLayers = renderToStaticMarkup(
      createElement(ChaosBrandMascot, {
        size: 64,
        eyeOffsetX: 1.5,
        eyeOffsetY: -0.5,
        eyeScaleY: 0.12,
        eyeMood: "happy",
        blushOpacity: 0.14,
        starOffsetX: 1.2,
        starOffsetY: -0.4,
      }),
    );
    expect(liveLayers).toContain("chaos-brand-mascot--live");
    expect(liveLayers).toContain('data-live="true"');
    expect(liveLayers).toContain('data-eye-mood="happy"');
    expect(liveLayers).toContain("--cbm-eye-scale-y:0.12");
    expect(liveLayers).toContain('data-testid="bot-mascot-blush"');
    expect(liveLayers).toContain('data-star-offset-x="1.2"');
    expect(liveLayers).toContain('data-star-offset-y="-0.4"');
    expect(liveLayers).toContain("chaos-brand-mascot__pose");
    expect(liveLayers).toContain("chaos-brand-mascot__face");
  });

  it("renders live layered Star-C inside BotMascot across states, optical small mode, starAway and reducedMotion", () => {
    const brand = brandStarCMascotAppearance("bot-brand");
    const idle = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "idle",
        size: 64,
      }),
    );
    expect(idle).toContain('data-bot-mascot-material="brand"');
    expect(idle).toContain('data-bot-mascot-brand="star-c"');
    expect(idle).toContain("bm-mascot--brand-star-c");
    expect(idle).toContain("data-chaos-brand-mascot");
    expect(idle).toContain("chaos-brand-mascot--live");
    expect(idle).toContain("chaos-brand-mascot--full");
    expect(idle).toContain('data-eye-mood="normal"');
    expect(idle).toContain('data-star-away="false"');
    expect(idle).toContain('data-star-offset-x="0"');
    expect(idle).not.toContain("bot-mascot-blush");

    const stateMoods = [
      ["idle", "normal"],
      ["greeting", "happy"],
      ["working", "squint"],
      ["waiting", "sleepy"],
      ["needs-you", "wide"],
      ["done", "happy"],
      ["failed", "sad"],
      ["paused", "paused"],
    ] as const;
    for (const [state, mood] of stateMoods) {
      const html = renderToStaticMarkup(
        createElement(BotMascot, {
          botId: "bot-brand",
          appearance: brand,
          state,
          size: 64,
        }),
      );
      expect(html).toContain(`data-bot-mascot-state="${state}"`);
      expect(html).toContain(`data-eye-mood="${mood}"`);
    }

    const priority = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        stateInput: {
          paused: true,
          failed: true,
          needsYou: true,
          working: true,
          waiting: true,
          done: true,
          greeting: true,
        },
        size: 64,
      }),
    );
    expect(priority).toContain('data-bot-mascot-state="paused"');

    for (const state of ["done", "greeting"] as const) {
      const blushing = renderToStaticMarkup(
        createElement(BotMascot, { botId: "bot-brand", appearance: brand, state, size: 64 }),
      );
      expect(blushing).toContain('data-testid="bot-mascot-blush"');
    }
    const working = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "working",
        size: 64,
        badge: true,
      }),
    );
    expect(working).not.toContain("bot-mascot-blush");
    expect(working).toContain('data-testid="bot-mascot-badge"');
    expect(working.indexOf("data-chaos-brand-mascot")).toBeLessThan(
      working.indexOf('data-testid="bot-mascot-badge"'),
    );
    const workingStarOffset = /data-star-offset-x="([^"]+)"/.exec(working)?.[1];
    expect(Number(workingStarOffset)).not.toBe(0);
    const workingAgain = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "working",
        size: 64,
      }),
    );
    expect(workingAgain).toContain(`data-star-offset-x="${workingStarOffset}"`);
    const paused = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "paused",
        size: 64,
      }),
    );
    expect(paused).toContain('data-star-offset-x="0"');

    for (const size of [24, 32] as const) {
      const small = renderToStaticMarkup(
        createElement(BotMascot, { botId: "bot-brand", appearance: brand, state: "idle", size }),
      );
      expect(small).toContain('data-mode="small"');
      expect(small).toContain(CHAOS_BRAND_MASCOT_SMALL.fill);
      expect(small).not.toContain("radialGradient");
      expect(small).not.toContain("<ellipse");
    }

    const transferring = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "working",
        size: 64,
        handoffHint: {
          refId: "delegation:brand",
          mode: "transfer",
          direction: "to-worker",
          role: "sender",
          startedAtMs: 0,
          durationMs: 900,
          progress: 0.3,
          partnerVisible: true,
          starVisible: true,
          reactionDelayMs: 0,
        },
        starTransferring: "outbound",
      }),
    );
    expect(transferring).toContain('data-star-away="true"');
    expect(transferring).not.toContain("chaos-brand-mascot__spark");
    expect(transferring).toContain("bm-mascot__star-transfer");

    const reduced = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-brand",
        appearance: brand,
        state: "working",
        size: 64,
        reducedMotion: true,
      }),
    );
    expect(reduced).toContain("chaos-brand-mascot--still");
    expect(reduced).toContain('data-reduced-motion="true"');
    expect(reduced).toContain("bm-mascot--still");
    expect(reduced).toContain('data-star-offset-x="0"');
    expect(reduced).toContain("--bm-catch-scale:1");
  });

  it("pins Chaos · Star-C in the create dialog and round-trips brand:star-c through Ceramic and Plush", async () => {
    const submissions: BotCreateSubmitInput[] = [];
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [
            template({ id: "tpl-plush", name: "Plush template", mascot: "ceramic:cube:ivory" }),
          ],
          machines: [],
          onOpenChange: noop,
          onSubmit: async (input) => {
            submissions.push(input);
            return { ok: true };
          },
        }),
      ),
    );
    await clickSelector('[data-testid="bot-create-mode-templates"]');
    await clickSelector('[data-testid="bot-create-template-tpl-plush"]');
    await clickSelector('[data-testid="bot-create-use-template"]');
    await clickSelector('[data-testid="bot-create-mascot-toggle"]');
    const preset = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-mascot-preset-star-c"]',
    );
    expect(preset).not.toBeNull();
    expect(preset?.getAttribute("aria-pressed")).toBe("false");
    expect(preset?.querySelector("[data-chaos-brand-mascot]")).not.toBeNull();
    expect(preset?.textContent).toContain("Chaos · Star-C");
    const pickerHtml =
      document.querySelector('[data-testid="bot-create-mascot-picker"]')?.innerHTML ?? "";
    expect(pickerHtml.indexOf('data-testid="bot-mascot-preset-star-c"')).toBeGreaterThan(-1);
    expect(pickerHtml.indexOf('data-testid="bot-mascot-preset-star-c"')).toBeLessThan(
      pickerHtml.indexOf('data-testid="bot-create-mascot-material-ceramic"'),
    );

    await clickSelector('[data-testid="bot-mascot-preset-star-c"]');
    expect(
      document
        .querySelector('[data-testid="bot-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="bot-create-mascot-material-ceramic"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      document.querySelector('[data-testid="bot-create-mascot-toggle"] [data-chaos-brand-mascot]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]')).toBeNull();

    await clickSelector('[data-testid="bot-create-mascot-material-plush"]');
    expect(
      document
        .querySelector('[data-testid="bot-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]'),
    ).not.toBeNull();
    await clickSelector('[data-testid="bot-create-mascot-shape-bear"]');
    await clickSelector('[data-testid="bot-create-mascot-glaze-obsidian"]');
    await clickSelector('[data-testid="bot-mascot-preset-star-c"]');
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]')).toBeNull();
    await clickSelector('[data-testid="bot-create-mascot-material-ceramic"]');
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]'),
    ).not.toBeNull();
    expect(
      document
        .querySelector('[data-testid="bot-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    await clickSelector('[data-testid="bot-mascot-preset-star-c"]');
    expect(
      document
        .querySelector('[data-testid="bot-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]')).toBeNull();
    await clickSelector('[data-testid="bot-create-submit"]');
    await act(async () => {
      await Promise.resolve();
    });
    expect(submissions.at(-1)?.mascot).toBe(BOT_MASCOT_STAR_C_TOKEN);
  });

  it("removes the Time zone field from Advanced while silently submitting the detected zone", async () => {
    const submissions: BotCreateSubmitInput[] = [];
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [template({ id: "tpl-plain", name: "Plain" })],
          machines: [],
          onOpenChange: noop,
          onSubmit: async (input) => {
            submissions.push(input);
            return { ok: true };
          },
        }),
      ),
    );
    const advanced = document.querySelector('[data-testid="bot-create-advanced"]');
    expect(advanced?.textContent).toContain("Focus projects (optional)");
    expect(advanced?.textContent).not.toContain("Time zone");
    expect(advanced?.querySelector("#bot-create-timezone")).toBeNull();
    expect(document.querySelector("#bot-create-timezone")).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-timezone"]')).toBeNull();

    await clickSelector('[data-testid="bot-create-mode-templates"]');
    await clickSelector('[data-testid="bot-create-template-tpl-plain"]');
    await clickSelector('[data-testid="bot-create-use-template"]');
    await clickSelector('[data-testid="bot-create-submit"]');
    await act(async () => {
      await Promise.resolve();
    });
    const expectedZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    expect(submissions.at(-1)?.timeZone).toBe(expectedZone);
    expect(submissions.at(-1)?.timeZone?.length).toBeGreaterThan(0);
  });

  it("preserves brand:star-c when editing only the name and round-trips Star-C through Ceramic", async () => {
    const updates: Array<{
      readonly botId: BotId;
      readonly name?: string | undefined;
      readonly mascot?: string | null | undefined;
    }> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: "# Soul\n\n## Goal\nKeep releases calm",
            updatedAt: T0,
          },
        }),
        update: async (input) => {
          updates.push({
            botId: input.botId,
            name: input.name,
            mascot: input.mascot,
          });
          return {
            ok: true,
            value: {
              bot: botRecord({
                name: input.name ?? "Alpha",
                mascot: input.mascot === undefined ? BOT_MASCOT_STAR_C_TOKEN : input.mascot,
              }),
            },
          };
        },
      }),
    );
    const base = createInitialBotsControllerState();
    const selectedBot = botRecord({ mascot: BOT_MASCOT_STAR_C_TOKEN });
    const controller: BotsControllerState = {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot,
      shell: { ...base.shell, bots: [botSummary({ mascot: BOT_MASCOT_STAR_C_TOKEN })] },
    };
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller,
    });
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: selectedBot,
          environmentId: ENVIRONMENT_ID,
          machines: [],
          includeAuthority: false,
          includeDiagnostics: false,
          includeUndelivered: false,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    const preset = document.querySelector('[data-testid="bot-general-mascot-preset-star-c"]');
    expect(preset).not.toBeNull();
    expect(preset?.getAttribute("aria-pressed")).toBe("true");
    expect(preset?.querySelector("[data-chaos-brand-mascot]")).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-general-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-general-mascot-glaze-obsidian"]')).toBeNull();
    const panelHtml = document.querySelector('[data-testid="bot-general-panel"]')?.innerHTML ?? "";
    expect(panelHtml.indexOf('data-testid="bot-general-mascot-preset-star-c"')).toBeGreaterThan(-1);
    expect(panelHtml.indexOf('data-testid="bot-general-mascot-preset-star-c"')).toBeLessThan(
      panelHtml.indexOf('data-testid="bot-general-mascot-material-ceramic"'),
    );

    const nameInput = document.querySelector<HTMLInputElement>("#bot-general-name");
    expect(nameInput).not.toBeNull();
    await setInputValue(nameInput!, "Renamed Alpha");
    await blurInput(nameInput!);
    expect(updates.at(-1)).toMatchObject({
      botId: BOT_ID,
      name: "Renamed Alpha",
    });
    expect(updates.at(-1)?.mascot).toBeUndefined();
    expect(
      document
        .querySelector('[data-testid="bot-general-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");

    await clickSelector('[data-testid="bot-general-mascot-material-ceramic"]');
    await act(async () => {
      await drain();
    });
    expect(
      document
        .querySelector('[data-testid="bot-general-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      document
        .querySelector('[data-testid="bot-general-mascot-material-ceramic"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.querySelector('[data-testid="bot-general-mascot-shape-bear"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-general-mascot-glaze-obsidian"]'),
    ).not.toBeNull();
    await clickSelector('[data-testid="bot-general-mascot-preset-star-c"]');
    await act(async () => {
      await drain();
    });
    expect(
      document
        .querySelector('[data-testid="bot-general-mascot-preset-star-c"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="bot-general-mascot-material-ceramic"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(document.querySelector('[data-testid="bot-general-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-general-mascot-glaze-obsidian"]')).toBeNull();
    expect(updates.at(-1)?.mascot).toBe(BOT_MASCOT_STAR_C_TOKEN);
  });

  it("renders Honey Plush WebP beneath live eyes and cutout badge while keeping Ceramic blush transient", () => {
    const plushUrl = getBotMascotPlushAssetUrl("bear", "tangerine");
    const plushHtml = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-plush",
        appearance: { kind: "plush", shape: "bear", glaze: "tangerine" },
        state: "working",
        size: 32,
        badge: true,
      }),
    );
    expect(plushHtml).toContain('data-bot-mascot-material="plush"');
    expect(plushHtml).toContain('class="bm-mascot__plush"');
    expect(plushHtml).toContain(plushUrl);
    expect(plushHtml).toContain("bm-mascot__svg--overlay");
    expect(plushHtml).toContain("bm-mascot__eye--near");
    expect(plushHtml).toContain("bm-mascot__eye--far");
    expect(plushHtml).toContain('data-testid="bot-mascot-badge"');
    expect(plushHtml.indexOf("<img")).toBeGreaterThan(-1);
    expect(plushHtml.indexOf("<img")).toBeLessThan(plushHtml.indexOf("bm-mascot__svg--overlay"));
    expect(plushHtml.indexOf("bm-mascot__svg--overlay")).toBeLessThan(
      plushHtml.indexOf('data-testid="bot-mascot-badge"'),
    );
    expect(plushHtml).not.toContain("bot-mascot-blush");

    const compactPlush = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-plush",
        appearance: { kind: "plush", shape: "cube", glaze: "ivory" },
        state: "working",
        size: 24,
        badge: true,
      }),
    );
    expect(compactPlush).toContain("bm-mascot--compact");
    expect(compactPlush).toContain("bm-mascot__eye--near");
    expect(compactPlush).toContain("bm-mascot__eye--far");
    expect(compactPlush).toContain('data-testid="bot-mascot-badge"');

    const ceramicIdle = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-ceramic",
        appearance: { kind: "ceramic", shape: "cube", glaze: "peach" },
        state: "idle",
        size: 64,
      }),
    );
    expect(ceramicIdle).toContain('data-bot-mascot-material="ceramic"');
    expect(ceramicIdle).not.toContain("bm-mascot__plush");
    expect(ceramicIdle).not.toContain("bot-mascot-blush");

    const ceramicWorking = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: "bot-ceramic",
        appearance: { kind: "ceramic", shape: "cube", glaze: "peach" },
        state: "working",
        size: 64,
      }),
    );
    expect(ceramicWorking).not.toContain("bot-mascot-blush");

    for (const state of ["done", "greeting"] as const) {
      const transientBlush = renderToStaticMarkup(
        createElement(BotMascot, {
          botId: "bot-ceramic",
          appearance: { kind: "ceramic", shape: "cube", glaze: "peach" },
          state,
          size: 64,
        }),
      );
      expect(transientBlush).toContain('data-testid="bot-mascot-blush"');
    }
  });

  it("derives activity from structured turn items and applies per-bot personality and handoff props", () => {
    const items = [
      { item: { type: "file_search", status: "completed", runId: "run-1" } },
      { item: { type: "dynamic_tool", toolName: "Read", status: "running", runId: "run-2" } },
    ];
    expect(resolveBotMascotActivityFromTurnItems(items)).toBe("reading");
    expect(resolveBotMascotActivityFromTurnItems(items, { runId: "run-1" })).toBe("focus");
    expect(
      resolveBotMascotActivityFromTurnItems(
        [{ item: { type: "file_change", status: "running", runId: "run-2" } }],
        { runId: "run-2" },
      ),
    ).toBe("editing");
    expect(
      resolveBotMascotActivityFromTurnItems([
        { item: { type: "command_execution", status: "completed", runId: "run-2" } },
      ]),
    ).toBe("focus");

    for (const activity of BOT_MASCOT_ACTIVITIES) {
      const activityHtml = renderToStaticMarkup(
        createElement(BotMascot, {
          botId: "bot-activity",
          state: "working",
          activity,
          size: 64,
        }),
      );
      expect(activityHtml).toContain(`data-bot-mascot-activity="${activity}"`);
    }

    let botA = "bot-persona-0";
    let botB = "bot-persona-1";
    for (let index = 2; index < 64; index += 1) {
      const a = resolveBotMascotPersonality(botA);
      const b = resolveBotMascotPersonality(botB);
      if (a.tiltBiasDeg !== b.tiltBiasDeg && a.blinkIntervalMs !== b.blinkIntervalMs) break;
      botB = `bot-persona-${index}`;
    }
    expect(resolveBotMascotPersonality(botA).blinkIntervalMs).not.toBe(
      resolveBotMascotPersonality(botB).blinkIntervalMs,
    );
    const idleA = renderToStaticMarkup(
      createElement(BotMascot, { botId: botA, state: "idle", size: 64 }),
    );
    const idleB = renderToStaticMarkup(
      createElement(BotMascot, { botId: botB, state: "idle", size: 64 }),
    );
    const poseA = /--bm-pose-r:([^;]+)/.exec(idleA)?.[1];
    const poseB = /--bm-pose-r:([^;]+)/.exec(idleB)?.[1];
    expect(poseA).toBeDefined();
    expect(poseB).toBeDefined();
    expect(poseA).not.toBe(poseB);

    const handoffHtml = renderToStaticMarkup(
      createElement(BotMascot, {
        botId: botA,
        state: "working",
        size: 48,
        handoffHint: {
          refId: "ref-1",
          mode: "local-hint",
          direction: "to-worker",
          role: "local",
          startedAtMs: 0,
          durationMs: 900,
          progress: 0.2,
          partnerVisible: false,
          starVisible: false,
          reactionDelayMs: 0,
        },
        starTransferring: "outbound",
        celebrating: true,
      }),
    );
    expect(handoffHtml).toContain('data-bot-mascot-handoff="local-hint"');
    expect(handoffHtml).toContain('data-bot-mascot-star="outbound"');
    expect(handoffHtml).toContain('data-bot-mascot-celebrating="true"');
    expect(handoffHtml).toContain("bm-mascot__star-transfer");
    expect(handoffHtml).toContain("bm-mascot--celebrating");
  });

  it("keeps compact pills for narrow Needs you and Suggestions actions", () => {
    const base = createInitialBotsControllerState();
    const controller: BotsControllerState = {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...base.shell,
        bots: [botSummary()],
        needs: [
          {
            id: "need-pill",
            botId: BOT_ID,
            kind: "owner_action",
            title: "Confirm release notes",
            chatId: "chat-home",
            itemId: null,
            createdAt: T0,
          },
        ],
      },
      waits: [
        waitFixture({
          waitId: "wait-pill",
          kind: "decision",
          reason: "Ship release?",
          status: "active",
        }),
      ],
      suggestions: [suggestionFixture()],
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines: [],
        onOpenThread: noop,
      }),
    );
    for (const testId of [
      "bot-wait-answer-wait-pill",
      "bot-need-open-need-pill",
      "bot-suggestion-start-suggestion-1",
    ]) {
      const tag = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";
      expect(tag).toContain('data-slot="button"');
      expect(tag).toContain("h-7 gap-1.5");
      expect(tag).toContain("sm:h-6");
      expect(tag).toContain("sm:text-xs");
      expect(tag).toContain("whitespace-nowrap");
      expect(tag).toContain("min-h-11 sm:min-h-0");
      expect(tag).toContain("sm:[&amp;_svg:not([class*=&#x27;size-&#x27;])]:size-3.5");
      expect(tag).not.toContain("w-full");
    }
    expect(html).toContain("lucide-play size-3.5");
    const needsStart = html.indexOf('data-testid="bot-home-needs-you"');
    const suggestionsStart = html.indexOf('data-testid="bot-home-suggestions"');
    const needsSection = html.slice(needsStart, suggestionsStart);
    expect(needsSection).not.toContain("hover:bg-accent/50");
  });

  it("serializes Ceramic and Plush choices in the create dialog and preserves kind across shape/glaze changes", async () => {
    const submissions: BotCreateSubmitInput[] = [];
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [
            template({ id: "tpl-plush", name: "Plush template", mascot: "ceramic:cube:ivory" }),
          ],
          machines: [],
          onOpenChange: noop,
          onSubmit: async (input) => {
            submissions.push(input);
            return { ok: true };
          },
        }),
      ),
    );
    await clickSelector('[data-testid="bot-create-mode-templates"]');
    await clickSelector('[data-testid="bot-create-template-tpl-plush"]');
    await clickSelector('[data-testid="bot-create-use-template"]');
    await clickSelector('[data-testid="bot-create-mascot-toggle"]');
    await clickSelector('[data-testid="bot-create-mascot-material-plush"]');
    await clickSelector('[data-testid="bot-create-mascot-shape-bear"]');
    await clickSelector('[data-testid="bot-create-mascot-glaze-obsidian"]');
    const createObsidianSwatch = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-glaze-obsidian"]',
    );
    expect(createObsidianSwatch?.getAttribute("aria-pressed")).toBe("true");
    expect(createObsidianSwatch?.querySelector("svg")).not.toBeNull();
    expect(createObsidianSwatch?.querySelector("span")).toBeNull();
    const createIvorySwatch = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-glaze-ivory"]',
    );
    expect(createIvorySwatch?.getAttribute("aria-pressed")).toBe("false");
    expect(createIvorySwatch?.querySelector("svg")).toBeNull();
    const createObsidianPreview = document.querySelector<HTMLElement>(
      '[data-bot-mascot-glaze="obsidian"]',
    );
    expect(createObsidianPreview?.style.getPropertyValue("--bm-mid")).toBe("#232732");
    expect(createObsidianPreview?.style.getPropertyValue("--bm-eye-light")).toBe("#fbf9f5");
    await clickSelector('[data-testid="bot-create-submit"]');
    await act(async () => {
      await Promise.resolve();
    });
    expect(submissions.at(-1)?.mascot).toBe("plush:bear:obsidian");

    await clickSelector('[data-testid="bot-create-mascot-material-ceramic"]');
    await clickSelector('[data-testid="bot-create-mascot-shape-cloud"]');
    await clickSelector('[data-testid="bot-create-submit"]');
    await act(async () => {
      await Promise.resolve();
    });
    expect(submissions.at(-1)?.mascot).toBe("ceramic:cloud:obsidian");
  });

  it("toggles multiple focus projects inside Advanced and submits only the checked projects", async () => {
    const submissions: BotCreateSubmitInput[] = [];
    const projectOne = ProjectId.make("project-1");
    const projectTwo = ProjectId.make("project-2");
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [template({ id: "tpl-plush", name: "Plush template" })],
          machines: [],
          projects: [
            { projectId: projectOne, name: "Alpha" },
            { projectId: projectTwo, name: "Beta" },
          ],
          onOpenChange: noop,
          onSubmit: async (input) => {
            submissions.push(input);
            return { ok: true };
          },
        }),
      ),
    );
    const advanced = document.querySelector('[data-testid="bot-create-advanced"]');
    expect(advanced?.textContent).toContain("Focus projects (optional)");
    expect(advanced?.textContent).toContain("Leave empty for all projects.");
    expect(advanced?.textContent).not.toContain("Bound projects get priority context");
    expect(advanced?.textContent).not.toContain("Time zone");
    expect(advanced?.querySelector("#bot-create-timezone")).toBeNull();
    expect(document.querySelector("#bot-create-timezone")).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-timezone"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="bot-create-execution-bar"]')?.textContent,
    ).not.toContain("Alpha");
    await clickSelector('[data-testid="bot-create-mode-templates"]');
    await clickSelector('[data-testid="bot-create-template-tpl-plush"]');
    await clickSelector('[data-testid="bot-create-use-template"]');
    await clickSelector('[data-testid="bot-create-project-project-1"]');
    await clickSelector('[data-testid="bot-create-project-project-2"]');
    expect(
      document
        .querySelector('[data-testid="bot-create-project-project-1"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      document
        .querySelector('[data-testid="bot-create-project-project-2"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    await clickSelector('[data-testid="bot-create-project-project-1"]');
    expect(
      document
        .querySelector('[data-testid="bot-create-project-project-1"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    await clickSelector('[data-testid="bot-create-submit"]');
    await act(async () => {
      await Promise.resolve();
    });
    expect(submissions.at(-1)?.projectIds).toEqual([projectTwo]);
  });

  it("preserves Plush kind across shape/glaze edits in the General panel and keeps custom emoji compatible", async () => {
    const updates: Array<{ readonly botId: BotId; readonly mascot: string | null }> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: "# Soul\n\n## Goal\nKeep releases calm",
            updatedAt: T0,
          },
        }),
        update: async (input) => {
          updates.push({ botId: input.botId, mascot: input.mascot ?? null });
          return { ok: true, value: { bot: botRecord({ mascot: input.mascot ?? null }) } };
        },
      }),
    );
    const base = createInitialBotsControllerState();
    const selectedBot = botRecord({ mascot: "ceramic:cube:celadon" });
    const controller: BotsControllerState = {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot,
      shell: { ...base.shell, bots: [botSummary({ mascot: "ceramic:cube:celadon" })] },
    };
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller,
    });
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: selectedBot,
          environmentId: ENVIRONMENT_ID,
          machines: [],
          includeAuthority: false,
          includeDiagnostics: false,
          includeUndelivered: false,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickSelector('[data-testid="bot-general-mascot-material-plush"]');
    await act(async () => {
      await drain();
    });
    await clickSelector('[data-testid="bot-general-mascot-shape-bear"]');
    await act(async () => {
      await drain();
    });
    const initialPreview = document.querySelector<HTMLElement>('[data-bot-mascot-glaze="celadon"]');
    expect(initialPreview?.style.getPropertyValue("--bm-mid")).toBe("#9fdcc3");
    expect(initialPreview?.style.getPropertyValue("--bm-eye-light")).toBe("#1b1e26");
    await clickSelector('[data-testid="bot-general-mascot-glaze-obsidian"]');
    await act(async () => {
      await drain();
    });
    const obsidianSwatch = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-general-mascot-glaze-obsidian"]',
    );
    expect(obsidianSwatch?.getAttribute("aria-pressed")).toBe("true");
    expect(obsidianSwatch?.querySelector("svg")).not.toBeNull();
    expect(obsidianSwatch?.querySelector("span")).toBeNull();
    const ivorySwatch = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-general-mascot-glaze-ivory"]',
    );
    expect(ivorySwatch?.getAttribute("aria-pressed")).toBe("false");
    expect(ivorySwatch?.querySelector("svg")).toBeNull();
    const obsidianPreview = document.querySelector<HTMLElement>(
      '[data-bot-mascot-glaze="obsidian"]',
    );
    expect(obsidianPreview?.style.getPropertyValue("--bm-mid")).toBe("#232732");
    expect(obsidianPreview?.style.getPropertyValue("--bm-eye-light")).toBe("#fbf9f5");
    expect(updates.at(-1)?.mascot).toBe("plush:bear:obsidian");

    const emojiController: BotsControllerState = {
      ...controller,
      selectedBot: botRecord({ mascot: "🦊" }),
      shell: { ...base.shell, bots: [botSummary({ mascot: "🦊" })] },
    };
    const emojiHtml = renderToStaticMarkup(
      createElement(BotMachineAuthorityPanel, {
        controller: emojiController,
        bot: botRecord({ mascot: "🦊" }),
        environmentId: ENVIRONMENT_ID,
        machines: [],
        includeAuthority: false,
        includeDiagnostics: false,
        includeUndelivered: false,
      }),
    );
    expect(emojiHtml).toContain("bm-mascot__emoji");
    expect(emojiHtml).toContain("🦊");
    expect(emojiHtml).toContain('data-testid="bot-general-mascot-material-ceramic"');
    expect(emojiHtml).toContain('data-testid="bot-general-mascot-material-plush"');
  });

  it("builds coordinator events only from structured accepted dispatch and confirmed valid report records", () => {
    const environmentId = String(ENVIRONMENT_ID);
    const botId = String(BOT_ID);
    const workerObserved = {
      avatarId: "worker:worker-1",
      workerId: "worker-1",
      botId,
      environmentId,
      threadId: String(WORKER_THREAD_ID),
      controlState: "bot_managed" as const,
      status: "running" as const,
      runStatus: "running" as const,
      latestRunId: "run-1",
      delegationId: "delegation-1",
    };
    const dispatchAction = {
      actionId: "dispatch-1",
      commandType: "bot.worker.dispatch",
      status: "accepted",
      workerId: "worker-1",
      delegationId: "delegation-1",
      targetThreadId: String(WORKER_THREAD_ID),
    };
    const reportAction = {
      actionId: "report-1",
      commandType: "worker.report",
      status: "accepted",
      workerId: "worker-1",
      delegationId: "delegation-1",
      itemId: "item-1",
      reportKind: "completed" as const,
      reportConfirmed: true,
    };

    const acceptedDispatch = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [workerObserved],
      actions: [dispatchAction],
    });
    expect(acceptedDispatch).toEqual([
      expect.objectContaining({
        kind: "dispatch",
        refId: "delegation:delegation-1",
        status: "accepted",
        partnerBotId: "worker:worker-1",
      }),
    ]);

    const fallbackDispatch = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [workerObserved],
    });
    expect(fallbackDispatch).toEqual([
      expect.objectContaining({ kind: "dispatch", status: "accepted" }),
    ]);

    for (const status of ["cancelled", "frozen_unknown", "failed"] as const) {
      const events = buildBotMascotObservedEvents({
        environmentId,
        botId,
        workers: [workerObserved],
        actions: [{ ...dispatchAction, status }],
      });
      expect(events.some((event) => event.kind === "dispatch")).toBe(false);
      expect(events.some((event) => event.kind === "report")).toBe(false);
    }

    const takenOver = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [{ ...workerObserved, controlState: "user_taken_over" }],
      actions: [dispatchAction, reportAction],
    });
    expect(takenOver.some((event) => event.kind === "dispatch")).toBe(false);
    expect(takenOver.some((event) => event.kind === "report")).toBe(false);

    const unknownRun = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [{ ...workerObserved, runStatus: "unknown" }],
    });
    expect(unknownRun.some((event) => event.kind === "dispatch")).toBe(false);

    const idleWorker = {
      ...workerObserved,
      status: "completed" as const,
      runStatus: "completed" as const,
      delegationId: undefined,
    };
    const successReport = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [idleWorker],
      actions: [reportAction],
    });
    expect(successReport.filter((event) => event.kind === "report")).toEqual([
      expect.objectContaining({
        kind: "report",
        outcome: "success",
        confirmed: true,
        partnerBotId: "worker:worker-1",
      }),
    ]);
    expect(successReport.some((event) => event.kind === "dispatch")).toBe(false);

    const quietReport = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [idleWorker],
      actions: [{ ...reportAction, reportKind: "progress" }],
    });
    expect(quietReport.filter((event) => event.kind === "report")).toEqual([
      expect.objectContaining({ kind: "report", outcome: "quiet", confirmed: true }),
    ]);

    const workerComment = {
      commentId: "comment-1",
      itemId: "item-1",
      authorKind: "worker",
      authorId: "worker-1",
    };
    for (const action of [
      { ...reportAction, workerId: undefined },
      { ...reportAction, delegationId: undefined },
      { ...reportAction, reportKind: undefined },
      { ...reportAction, reportConfirmed: false },
      { ...reportAction, status: "pending" },
      { ...reportAction, status: "cancelled" },
      { ...reportAction, status: "frozen_unknown" },
    ]) {
      const events = buildBotMascotObservedEvents({
        environmentId,
        botId,
        workers: [idleWorker],
        actions: [action],
        comments: [workerComment],
        items: [{ id: "item-1", status: "done" }],
      });
      expect(events.some((event) => event.kind === "report")).toBe(false);
    }

    const failedReport = buildBotMascotObservedEvents({
      environmentId,
      botId,
      workers: [idleWorker],
      actions: [{ ...reportAction, reportKind: "failed" }],
    });
    expect(failedReport.some((event) => event.kind === "report")).toBe(false);
    expect(failedReport.some((event) => event.kind === "failed")).toBe(true);

    const reportEvent = successReport.find((event) => event.kind === "report")!;
    const coordinator = new BotMascotEventCoordinator();
    const initial = coordinator.hydrate({
      atMs: 100,
      bots: [{ environmentId, botId, state: "working" }],
      history: [{ ...reportEvent, atMs: 10 }],
    });
    expect(initial.static).toBe(true);
    expect(initial.bots[botMascotAvatarKey(environmentId, botId)]?.celebration).toBeNull();
    coordinator.dispatch({ ...reportEvent, atMs: 200 });
    expect(
      coordinator.snapshot(200).bots[botMascotAvatarKey(environmentId, botId)]?.celebration,
    ).toBeNull();
  });

  const homeController = (overrides: Partial<BotsControllerState> = {}): BotsControllerState => {
    const base = createInitialBotsControllerState();
    const workerSummary = worker({
      threadId: WORKER_THREAD_ID,
      title: "Build release",
      environmentId: ENVIRONMENT_ID,
      status: "running",
    });
    return {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord({ mascot: "ceramic:cube:ivory" }),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...base.shell,
        bots: [botSummary({ mascot: "ceramic:cube:ivory", working: 1 })],
        workers: [workerSummary],
      },
      workerRuns: {
        [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: {
          runStatus: "running",
          latestRunId: "run-1",
        },
      },
      workerIds: { [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: "worker-1" },
      suggestions: [],
      ...overrides,
    };
  };

  const dispatchActionTrace = (
    overrides: Partial<BotActionTraceView> = {},
  ): BotActionTraceView => ({
    ...actionTraceFixture(),
    actionId: "dispatch-action-1",
    commandType: "bot.worker.dispatch",
    commandId: null,
    runId: null,
    targetEnvironmentId: String(ENVIRONMENT_ID),
    targetThreadId: String(WORKER_THREAD_ID),
    status: "accepted",
    lastError: null,
    itemId: "item-1",
    workerId: "worker-1",
    delegationId: "delegation-1",
    reportKind: null,
    reportConfirmed: false,
    ...overrides,
  });

  const reportActionTrace = (overrides: Partial<BotActionTraceView> = {}): BotActionTraceView => ({
    ...actionTraceFixture(),
    actionId: "report-action-1",
    commandType: "worker.report",
    commandId: null,
    runId: "run-1",
    targetEnvironmentId: String(ENVIRONMENT_ID),
    targetThreadId: null,
    status: "accepted",
    lastError: null,
    itemId: "item-1",
    workerId: "worker-1",
    delegationId: "delegation-1",
    reportKind: "completed",
    reportConfirmed: true,
    ...overrides,
  });

  it("hydrates initial Bot Home snapshots statically and only animates live confirmed reports", async () => {
    vi.useFakeTimers();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
      }),
    );
    const baseController = homeController();
    const container = await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: baseController,
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(container.querySelector(".bm-mascot--celebrating")).toBeNull();
    expect(container.querySelector(".bm-mascot__star-transfer")).toBeNull();
    expect(container.querySelector("[data-bot-mascot-handoff]")).toBeNull();

    const historical = homeController({
      shell: {
        ...baseController.shell,
        items: [botItemSummaryFromView(itemFixture({ itemId: "item-1", status: "done" }))],
      },
      actions: [reportActionTrace()],
      comments: [
        commentFixture({
          commentId: "comment-1",
          itemId: "item-1",
          authorKind: "worker",
          authorId: "worker-1",
        }),
      ],
    });
    await rerender(
      container,
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: historical,
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    // The report arrived after mount, so it is a live event; a fresh mount of the same
    // records is hydrated as history and stays static.
    expect(container.querySelector(".bm-mascot--celebrating")).not.toBeNull();
    expect(container.querySelector('[aria-label="Alpha mascot"]')).not.toBeNull();
    const mainAvatar = container.querySelector<HTMLElement>('[aria-label="Alpha mascot"]');
    expect(mainAvatar?.className).toContain("bm-mascot--star-inbound");
    const workerAvatar = container.querySelector<HTMLElement>(
      '[data-testid="bot-home-worker-thread-worker"] .bm-mascot',
    );
    expect(workerAvatar?.className).toContain("bm-mascot--star-outbound");
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(container.querySelector(".bm-mascot--celebrating")).toBeNull();
    expect(container.querySelector(".bm-mascot__star-transfer")).toBeNull();

    const freshContainer = await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: historical,
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(freshContainer.querySelector(".bm-mascot--celebrating")).toBeNull();
    expect(freshContainer.querySelector(".bm-mascot__star-transfer")).toBeNull();
  });

  it("degrades a live report to a local hint without a visible worker avatar and never celebrates invalid outcomes", async () => {
    vi.useFakeTimers();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
      }),
    );
    const base = createInitialBotsControllerState();
    const waitingWorker = worker({
      threadId: WORKER_THREAD_ID,
      title: "Waiting task",
      environmentId: ENVIRONMENT_ID,
      status: "waiting",
    });
    const localBase = homeController({
      shell: {
        ...base.shell,
        bots: [botSummary({ mascot: "ceramic:cube:ivory" })],
        workers: [waitingWorker],
      },
      workerRuns: {
        [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: {
          runStatus: "waiting",
          latestRunId: null,
        },
      },
    });
    const container = await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: localBase,
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    const localReport = homeController({
      shell: {
        ...localBase.shell,
        items: [botItemSummaryFromView(itemFixture({ itemId: "item-1", status: "done" }))],
      },
      workerRuns: localBase.workerRuns,
      actions: [dispatchActionTrace(), reportActionTrace()],
      comments: [
        commentFixture({
          commentId: "comment-1",
          itemId: "item-1",
          authorKind: "worker",
          authorId: "worker-1",
        }),
      ],
    });
    await rerender(
      container,
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: localReport,
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    const mainAvatar = container.querySelector<HTMLElement>('[aria-label="Alpha mascot"]');
    expect(mainAvatar?.className).toContain("bm-mascot--handoff-local-hint");
    expect(mainAvatar?.className).toContain("bm-mascot--celebrating");
    expect(mainAvatar?.getAttribute("data-bot-mascot-handoff")).toBe("local-hint");
    expect(container.querySelector(".bm-mascot__star-transfer")).toBeNull();
    expect(container.querySelector('[data-testid="bot-home-worker-thread-worker"]')).toBeNull();

    for (const invalid of [
      { status: "cancelled" as const },
      { status: "frozen_unknown" as const },
      { status: "rejected" as const },
    ]) {
      const invalidContainer = await mount(
        createElement(
          OwnerWindowContext,
          { value: window },
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
            controller: homeController({
              shell: {
                ...base.shell,
                bots: [botSummary({ mascot: "ceramic:cube:ivory", working: 1 })],
                workers: [worker({ threadId: WORKER_THREAD_ID, title: "Build release" })],
                items: [botItemSummaryFromView(itemFixture({ itemId: "item-1", status: "done" }))],
              },
              actions: [reportActionTrace({ actionId: `invalid-${invalid.status}`, ...invalid })],
              comments: [
                commentFixture({
                  commentId: "comment-1",
                  itemId: "item-1",
                  authorKind: "worker",
                  authorId: "worker-1",
                }),
              ],
            }),
            machines: [],
            onOpenThread: noop,
          }),
        ),
      );
      await act(async () => {
        await drain();
      });
      expect(invalidContainer.querySelector(".bm-mascot--celebrating")).toBeNull();
      expect(invalidContainer.querySelector(".bm-mascot__star-transfer")).toBeNull();
    }

    const takenOverContainer = await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller: homeController({
            shell: {
              ...base.shell,
              bots: [botSummary({ mascot: "ceramic:cube:ivory", working: 1 })],
              workers: [
                worker({
                  threadId: WORKER_THREAD_ID,
                  title: "Build release",
                  controlState: "user_taken_over",
                }),
              ],
              items: [botItemSummaryFromView(itemFixture({ itemId: "item-1", status: "done" }))],
            },
            actions: [reportActionTrace({ actionId: "invalid-taken-over" })],
            comments: [
              commentFixture({
                commentId: "comment-1",
                itemId: "item-1",
                authorKind: "worker",
                authorId: "worker-1",
              }),
            ],
          }),
          machines: [],
          onOpenThread: noop,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(takenOverContainer.querySelector(".bm-mascot--celebrating")).toBeNull();
    expect(takenOverContainer.querySelector(".bm-mascot__star-transfer")).toBeNull();
  });
  it("flies one spatial star between Star-C and a worker with bay anchors and restores the static star", async () => {
    vi.useFakeTimers();
    mockAvatarRects(domRect(0, 0, 400, 300), {
      "bot-brand": domRect(20, 20, 44, 44),
      "worker:worker-a": domRect(240, 140, 22, 22),
    });
    const brand = brandStarCMascotAppearance("bot-brand");
    const renderHost = (transfer: BotMascotEventSnapshot["starTransfer"]) =>
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          BotMascotTransferHost,
          {
            snapshot: transferSnapshot(transfer),
            reducedMotion: false,
            environmentId: String(ENVIRONMENT_ID),
          },
          createElement(BotMascot, {
            botId: "bot-brand",
            appearance: brand,
            state: "working",
            size: 44,
          }),
          createElement(BotMascot, {
            botId: "worker-a",
            avatarId: "worker:worker-a",
            state: "working",
            size: 22,
          }),
        ),
      );
    const toWorker = {
      id: "transfer-1",
      environmentId: String(ENVIRONMENT_ID),
      fromBotId: "bot-brand",
      toBotId: "worker:worker-a",
      direction: "to-worker" as const,
      startedAtMs: 0,
      durationMs: 900,
      progress: 0.1,
    };
    const container = await mount(renderHost(toWorker));
    await act(async () => {
      await Promise.resolve();
    });
    const flights = container.querySelectorAll<HTMLElement>("[data-bot-star-transfer-flight]");
    expect(flights).toHaveLength(1);
    const flight = flights[0]!;
    expect(flight.getAttribute("data-direction")).toBe("to-worker");
    expect(flight.getAttribute("data-from")).toBe("bot-brand");
    expect(flight.getAttribute("data-to")).toBe("worker:worker-a");
    const startX = Number(flight.getAttribute("data-start-x"));
    const startY = Number(flight.getAttribute("data-start-y"));
    const endX = Number(flight.getAttribute("data-end-x"));
    const endY = Number(flight.getAttribute("data-end-y"));
    expect(startX).toBeCloseTo(20 + 44 * 0.665, 1);
    expect(startY).toBeCloseTo(20 + 44 * 0.525, 1);
    expect(endX).toBeGreaterThan(startX);
    expect(endY).toBeGreaterThan(startY);
    expect(endX).toBeGreaterThan(240);
    expect(flight.style.getPropertyValue("--bm-star-start-x")).toContain("px");
    expect(flight.style.getPropertyValue("--bm-star-end-x")).toContain("px");
    expect(container.querySelector(".bm-transfer-layer")?.getAttribute("aria-hidden")).toBe("true");
    const brandMascot = () =>
      container.querySelector<HTMLElement>('[data-bot-mascot-avatar="bot-brand"]');
    expect(brandMascot()?.querySelector('[data-star-away="false"]')).not.toBeNull();
    expect(container.querySelector(".bm-mascot__star-transfer")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    expect(
      container.querySelector("[data-bot-star-transfer-flight]")?.getAttribute("data-phase"),
    ).toBe("flight");
    expect(brandMascot()?.querySelector('[data-star-away="true"]')).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(700);
    });
    expect(container.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(brandMascot()?.querySelector('[data-star-away="false"]')).not.toBeNull();

    const back = {
      ...toWorker,
      id: "transfer-2",
      fromBotId: "worker:worker-a",
      toBotId: "bot-brand",
      direction: "to-main" as const,
    };
    await rerender(container, renderHost(back));
    await act(async () => {
      await Promise.resolve();
    });
    const reverse = container.querySelector<HTMLElement>("[data-bot-star-transfer-flight]");
    expect(reverse).not.toBeNull();
    expect(reverse?.getAttribute("data-direction")).toBe("to-main");
    expect(reverse?.getAttribute("data-from")).toBe("worker:worker-a");
    expect(reverse?.getAttribute("data-to")).toBe("bot-brand");
    expect(Number(reverse?.getAttribute("data-end-x"))).toBeCloseTo(20 + 44 * 0.665, 1);
    expect(Number(reverse?.getAttribute("data-end-y"))).toBeCloseTo(20 + 44 * 0.525, 1);
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    expect(brandMascot()?.querySelector('[data-star-away="true"]')).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(700);
    });
    expect(container.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(brandMascot()?.querySelector('[data-star-away="false"]')).not.toBeNull();
  });

  it("keeps flying stars out of offscreen, single-endpoint, scrolled and reduced-motion cases", async () => {
    vi.useFakeTimers();
    const hostRect = domRect(0, 0, 400, 300);
    const rects: Record<string, DOMRect> = {
      "bot-brand": domRect(20, 20, 44, 44),
      "worker:worker-a": domRect(240, 140, 22, 22),
    };
    mockAvatarRects(hostRect, rects);
    const brand = brandStarCMascotAppearance("bot-brand");
    const transfer = {
      id: "transfer-offscreen",
      environmentId: String(ENVIRONMENT_ID),
      fromBotId: "bot-brand",
      toBotId: "worker:worker-a",
      direction: "to-worker" as const,
      startedAtMs: 0,
      durationMs: 900,
      progress: 0.1,
    };
    const renderHost = (
      activeTransfer: BotMascotEventSnapshot["starTransfer"],
      options?: {
        readonly includeWorker?: boolean;
        readonly reducedMotion?: boolean;
        readonly resetKey?: string;
      },
    ) =>
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          BotMascotTransferHost,
          {
            snapshot: transferSnapshot(activeTransfer, {
              reducedMotion: options?.reducedMotion === true,
            }),
            reducedMotion: options?.reducedMotion === true,
            environmentId: String(ENVIRONMENT_ID),
            resetKey: options?.resetKey,
          },
          createElement(BotMascot, {
            botId: "bot-brand",
            appearance: brand,
            state: "working",
            size: 44,
          }),
          options?.includeWorker === false
            ? null
            : createElement(BotMascot, {
                botId: "worker-a",
                avatarId: "worker:worker-a",
                state: "working",
                size: 22,
              }),
        ),
      );

    const single = await mount(renderHost(transfer, { includeWorker: false }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(single.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(single.querySelector(".bm-mascot__star-transfer")).toBeNull();
    const singleBrand = single.querySelector<HTMLElement>('[data-bot-mascot-avatar="bot-brand"]');
    expect(singleBrand?.getAttribute("data-bot-mascot-handoff")).toBe("local-hint");
    expect(singleBrand?.className).toContain("bm-mascot--handoff-local-hint");
    expect(singleBrand?.querySelector('[data-star-away="false"]')).not.toBeNull();

    rects["worker:worker-a"] = domRect(240, 500, 22, 22);
    const offscreen = await mount(renderHost({ ...transfer, id: "transfer-offscreen-2" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(offscreen.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(
      offscreen
        .querySelector<HTMLElement>('[data-bot-mascot-avatar="bot-brand"]')
        ?.getAttribute("data-bot-mascot-handoff"),
    ).toBe("local-hint");

    rects["worker:worker-a"] = domRect(240, 140, 0, 0);
    const zero = await mount(renderHost({ ...transfer, id: "transfer-zero" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(zero.querySelector("[data-bot-star-transfer-flight]")).toBeNull();

    rects["worker:worker-a"] = domRect(240, 140, 22, 22);
    const reduced = await mount(
      renderHost({ ...transfer, id: "transfer-reduced" }, { reducedMotion: true }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(reduced.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(reduced.querySelector(".bm-mascot__star-transfer")).toBeNull();
    expect(
      reduced.querySelector('[data-bot-mascot-avatar="bot-brand"] [data-star-away="false"]'),
    ).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(reduced.querySelector("[data-bot-star-transfer-flight]")).toBeNull();

    const scrolled = await mount(renderHost({ ...transfer, id: "transfer-scroll" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrolled.querySelector("[data-bot-star-transfer-flight]")).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    const scrolledBrand = scrolled.querySelector<HTMLElement>(
      '[data-bot-mascot-avatar="bot-brand"]',
    );
    expect(scrolledBrand?.querySelector('[data-star-away="true"]')).not.toBeNull();
    const scrollHost = scrolled.querySelector<HTMLElement>("[data-bot-mascot-transfer-host]")!;
    await act(async () => {
      scrollHost.dispatchEvent(new Event("scroll"));
    });
    expect(scrolled.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(scrolledBrand?.querySelector('[data-star-away="false"]')).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(scrolled.querySelector("[data-bot-star-transfer-flight]")).toBeNull();

    const unmounting = await mount(renderHost({ ...transfer, id: "transfer-unmount" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(unmounting.querySelector("[data-bot-star-transfer-flight]")).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    await rerender(
      unmounting,
      renderHost({ ...transfer, id: "transfer-unmount" }, { includeWorker: false }),
    );
    expect(unmounting.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(
      unmounting.querySelector('[data-bot-mascot-avatar="bot-brand"] [data-star-away="false"]'),
    ).not.toBeNull();

    const switching = await mount(
      renderHost({ ...transfer, id: "transfer-machine" }, { resetKey: "machine-a" }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(switching.querySelector("[data-bot-star-transfer-flight]")).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    await rerender(
      switching,
      renderHost({ ...transfer, id: "transfer-machine" }, { resetKey: "machine-b" }),
    );
    expect(switching.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(
      switching.querySelector('[data-bot-mascot-avatar="bot-brand"] [data-star-away="false"]'),
    ).not.toBeNull();

    const hidden = await mount(renderHost({ ...transfer, id: "transfer-visibility" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(hidden.querySelector("[data-bot-star-transfer-flight]")).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(450);
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(hidden.querySelector("[data-bot-star-transfer-flight]")).toBeNull();
    expect(
      hidden.querySelector('[data-bot-mascot-avatar="bot-brand"] [data-star-away="false"]'),
    ).not.toBeNull();
  });

  it("attributes concurrent out-of-order Worker B then A reports to their real worker rows through BotHomePanel", async () => {
    vi.useFakeTimers();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
      }),
    );
    const threadA = ThreadId.make("thread-worker-a");
    const threadB = ThreadId.make("thread-worker-b");
    mockAvatarRects(domRect(0, 0, 400, 400), {
      "bot-1": domRect(20, 20, 44, 44),
      "worker:worker-a": domRect(40, 140, 22, 22),
      "worker:worker-b": domRect(220, 140, 22, 22),
    });
    const base = createInitialBotsControllerState();
    const controllerFor = (actions: ReadonlyArray<BotActionTraceView>): BotsControllerState =>
      homeController({
        shell: {
          ...base.shell,
          bots: [botSummary({ mascot: "ceramic:cube:ivory", working: 2 })],
          workers: [
            worker({ threadId: threadA, title: "Worker A task", status: "running" }),
            worker({ threadId: threadB, title: "Worker B task", status: "running" }),
          ],
        },
        workerRuns: {
          [`${ENVIRONMENT_ID}:${threadA}`]: { runStatus: "running", latestRunId: "run-a" },
          [`${ENVIRONMENT_ID}:${threadB}`]: { runStatus: "running", latestRunId: "run-b" },
        },
        workerIds: {
          [`${ENVIRONMENT_ID}:${threadA}`]: "worker-a",
          [`${ENVIRONMENT_ID}:${threadB}`]: "worker-b",
        },
        actions,
      });
    const renderPanel = (controller: BotsControllerState) =>
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
      );
    const dispatchA = dispatchActionTrace({
      actionId: "dispatch-a",
      workerId: "worker-a",
      delegationId: "delegation-a",
      targetThreadId: String(threadA),
      itemId: "item-a",
    });
    const dispatchB = dispatchActionTrace({
      actionId: "dispatch-b",
      workerId: "worker-b",
      delegationId: "delegation-b",
      targetThreadId: String(threadB),
      itemId: "item-b",
    });
    const reportB = reportActionTrace({
      actionId: "report-b",
      workerId: "worker-b",
      delegationId: "delegation-b",
      itemId: "item-b",
    });
    const reportA = reportActionTrace({
      actionId: "report-a",
      workerId: "worker-a",
      delegationId: "delegation-a",
      itemId: "item-a",
    });
    const unrelatedComments = [
      commentFixture({
        commentId: "comment-b-a",
        itemId: "item-a",
        authorKind: "worker",
        authorId: "worker-b",
      }),
      commentFixture({
        commentId: "comment-a-b",
        itemId: "item-b",
        authorKind: "worker",
        authorId: "worker-a",
      }),
    ];
    const container = await mount(renderPanel(controllerFor([])));
    await act(async () => {
      await drain();
    });
    await rerender(container, renderPanel(controllerFor([dispatchA, dispatchB])));
    await act(async () => {
      await drain();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    const withReportB = controllerFor([
      dispatchA,
      { ...dispatchA, status: "completed" as const },
      dispatchB,
      { ...dispatchB, status: "completed" as const },
      reportB,
      { ...reportB, status: "completed" as const },
    ]);
    await rerender(container, renderPanel({ ...withReportB, comments: unrelatedComments }));
    await act(async () => {
      await drain();
    });
    const firstFlights = container.querySelectorAll<HTMLElement>("[data-bot-star-transfer-flight]");
    expect(firstFlights).toHaveLength(1);
    expect(firstFlights[0]?.getAttribute("data-direction")).toBe("to-main");
    expect(firstFlights[0]?.getAttribute("data-from")).toBe("worker:worker-b");
    expect(firstFlights[0]?.getAttribute("data-to")).toBe("bot-1");
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    const withReportA = controllerFor([
      dispatchA,
      dispatchB,
      reportB,
      reportA,
      { ...reportA, status: "completed" as const },
    ]);
    await rerender(container, renderPanel({ ...withReportA, comments: unrelatedComments }));
    await act(async () => {
      await drain();
    });
    const secondFlights = container.querySelectorAll<HTMLElement>(
      "[data-bot-star-transfer-flight]",
    );
    expect(secondFlights).toHaveLength(1);
    expect(secondFlights[0]?.getAttribute("data-direction")).toBe("to-main");
    expect(secondFlights[0]?.getAttribute("data-from")).toBe("worker:worker-a");
    expect(secondFlights[0]?.getAttribute("data-to")).toBe("bot-1");
    expect(container.querySelectorAll("[data-bot-star-transfer-flight]")).toHaveLength(1);
  });

  it("renders a quiet recent-report anchor for a completed worker and flies the return star from it", async () => {
    vi.useFakeTimers();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
      }),
    );
    mockAvatarRects(domRect(0, 0, 400, 400), {
      "bot-1": domRect(20, 20, 44, 44),
      "worker:worker-1": domRect(220, 160, 22, 22),
    });
    const base = createInitialBotsControllerState();
    const renderPanel = (controller: BotsControllerState) =>
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
      );
    const container = await mount(renderPanel(homeController()));
    await act(async () => {
      await drain();
    });
    const dispatch = dispatchActionTrace();
    await rerender(container, renderPanel(homeController({ actions: [dispatch] })));
    await act(async () => {
      await drain();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const completedWorker = worker({
      threadId: WORKER_THREAD_ID,
      title: "Finished task",
      environmentId: ENVIRONMENT_ID,
      status: "completed",
    });
    const reported = homeController({
      shell: {
        ...base.shell,
        bots: [botSummary({ mascot: "ceramic:cube:ivory" })],
        workers: [completedWorker],
      },
      workerRuns: {
        [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: {
          runStatus: "completed",
          latestRunId: "run-1",
        },
      },
      actions: [dispatch, reportActionTrace()],
    });
    await rerender(container, renderPanel(reported));
    await act(async () => {
      await drain();
    });
    const recentRow = container.querySelector<HTMLElement>(
      '[data-testid="bot-home-recent-report-thread-worker"]',
    );
    expect(recentRow).not.toBeNull();
    expect(recentRow?.textContent).toContain("Completed");
    expect(recentRow?.textContent).not.toContain("Running");
    expect(container.querySelector('[data-testid="bot-home-worker-thread-worker"]')).toBeNull();
    const flight = container.querySelector<HTMLElement>("[data-bot-star-transfer-flight]");
    expect(flight).not.toBeNull();
    expect(flight?.getAttribute("data-from")).toBe("worker:worker-1");
    expect(flight?.getAttribute("data-to")).toBe("bot-1");
    expect(flight?.getAttribute("data-direction")).toBe("to-main");
  });

  it("maps structured turn items to reading/searching/editing/running and preempts immediately", () => {
    const active = (item: Record<string, unknown>) => ({
      item: { status: "running", runId: "run-1", ...item },
    });
    expect(resolveBotMascotActivityFromTurnItems([active({ type: "file_search" })])).toBe(
      "searching",
    );
    expect(resolveBotMascotActivityFromTurnItems([active({ type: "web_search" })])).toBe(
      "searching",
    );
    expect(resolveBotMascotActivityFromTurnItems([active({ type: "image_view" })])).toBe("reading");
    expect(
      resolveBotMascotActivityFromTurnItems([active({ type: "dynamic_tool", toolName: "Read" })]),
    ).toBe("reading");
    expect(resolveBotMascotActivityFromTurnItems([active({ type: "file_change" })])).toBe(
      "editing",
    );
    expect(resolveBotMascotActivityFromTurnItems([active({ type: "command_execution" })])).toBe(
      "running",
    );
    expect(
      resolveBotMascotActivityFromTurnItems([
        active({ type: "command_execution", status: "completed" }),
      ]),
    ).toBe("focus");
    expect(
      resolveBotMascotActivityFromTurnItems([active({ type: "command_execution" })], {
        runId: "run-2",
      }),
    ).toBe("focus");
    expect(
      resolveBotMascotActivityFromTurnItems([
        active({ type: "file_search", runId: "run-old" }),
        active({ type: "file_change", runId: "run-1" }),
      ]),
    ).toBe("editing");

    for (const activity of ["reading", "searching", "editing", "running"] as const) {
      const working = renderToStaticMarkup(
        createElement(BotMascot, {
          botId: "bot-activity",
          state: "working",
          activity,
          size: 64,
        }),
      );
      expect(working).toContain(`data-bot-mascot-activity="${activity}"`);
      for (const preempt of ["needs-you", "paused"] as const) {
        const preempted = renderToStaticMarkup(
          createElement(BotMascot, {
            botId: "bot-activity",
            state: preempt,
            activity,
            size: 64,
          }),
        );
        expect(preempted).toContain(`data-bot-mascot-state="${preempt}"`);
        expect(preempted).toContain('data-bot-mascot-activity="focus"');
      }
    }
  });

  it("falls back to dispatching for the main Bot avatar while workers are active", async () => {
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);
    const controller = homeController({
      shell: {
        ...homeController().shell,
        bots: [botSummary({ mascot: "ceramic:cube:ivory", working: 1 })],
      },
      actions: [],
    });
    const panelHtml = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef,
        controller,
        machines: [],
        onOpenThread: noop,
      }),
    );
    const mainStart = panelHtml.indexOf('data-bot-mascot-avatar="bot-1"');
    expect(mainStart).toBeGreaterThan(-1);
    const mainTag = panelHtml.slice(
      panelHtml.lastIndexOf("<span", mainStart),
      panelHtml.indexOf(">", mainStart) + 1,
    );
    expect(mainTag).toContain('data-bot-mascot-activity="dispatching"');

    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...createInitialBotsControllerState(),
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        selectedHomeChat: chatFixture({
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          generation: 1,
          locationState: "ready",
        }),
        shell: {
          ...createInitialBotsControllerState().shell,
          bots: [botSummary()],
          workers: [
            worker({ threadId: WORKER_THREAD_ID, title: "Worker task", status: "running" }),
          ],
        },
        workerRuns: {
          [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: {
            runStatus: "running",
            latestRunId: "run-1",
          },
        },
        workerIds: { [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: "worker-1" },
      },
    });
    const workerListContainer = await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotWorkerList, {
          workers: [
            worker({ threadId: WORKER_THREAD_ID, title: "Worker task", status: "running" }),
          ],
          controls: [],
          runs: {
            [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: {
              runStatus: "running",
              latestRunId: "run-1",
            },
          },
          bots: [botSummary()],
          query: "",
          status: "ready",
          disabled: false,
          error: null,
          scanning: false,
          workerError: null,
          busy: false,
          workerIds: { [`${ENVIRONMENT_ID}:${WORKER_THREAD_ID}`]: "worker-1" },
          onQueryChange: noop,
          onRetry: noop,
          onScan: noop,
          onTakeOver: noop,
          onHandBack: noop,
          onOpenThread: noop,
        }),
      ),
    );
    expect(
      workerListContainer
        .querySelector<HTMLElement>('[data-bot-mascot-avatar="bot-1"]')
        ?.getAttribute("data-bot-mascot-activity"),
    ).toBe("dispatching");
  });
});

describe("desktop Bot helium visual audit fixes", () => {
  const noop = () => {};
  const session = {
    authenticated: true,
    permissions: [AuthOrchestrationOperateScope],
    scopes: [AuthOrchestrationOperateScope],
    auth: {},
  } as unknown as AuthSessionState;

  const renderWithSession = (element: ReturnType<typeof createElement>): string => {
    const registry = AtomRegistry.make({
      initialValues: [
        [
          environmentSession.sessionStateAtom(ENVIRONMENT_ID),
          AsyncResult.success(session),
          { skipInitialRun: true },
        ],
      ],
    });
    const html = renderToStaticMarkup(
      createElement(RegistryContext.Provider, { value: registry }, element),
    );
    registry.dispose();
    return html;
  };

  const tagFor = (html: string, testId: string): string =>
    new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";

  it("UX-P0-2: removes the environment selector from the Bots card header", () => {
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [botSummary({ name: "Alpha", needsYou: 2 })],
        activeBotId: BOT_ID,
        globalNeedsYou: 2,
        machines: [
          {
            environmentId: ENVIRONMENT_ID,
            label: "chaos.z",
            connected: true,
            machine: "server",
          },
        ],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    expect(html).not.toContain('data-testid="bots-machine-selector"');
    expect(html).not.toContain('aria-label="Environment"');
    expect(html).toContain('data-testid="bots-create-button"');
  });

  it("UX-P1-2/3/6/7: aligns pills, keeps Needs you rows calm, and matches worker/task rows", () => {
    const takenThread = ThreadId.make("thread-taken-home");
    const activeItem = botItemSummaryFromView(
      itemFixture({
        itemId: "item-active-home",
        title: "Review the three open dependency PRs",
        description: "Summarize the dependency updates",
        status: "working",
      }),
    );
    const needs = needsFromBotNow(
      BOT_ID,
      {
        needsYou: 1,
        working: 1,
        needs: [
          {
            kind: "owner_action",
            key: "confirm-release",
            title: "Confirm release notes",
            chatId: "chat-home",
          },
        ],
        passiveWaits: [],
      },
      T0,
    );
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: [botSummary({ working: 1 })],
        items: [activeItem],
        workers: [
          worker({
            threadId: takenThread,
            title: "Check payment callback timeouts",
            controlState: "user_taken_over",
            status: "running",
          }),
        ],
        needs,
      },
      waits: [
        waitFixture({
          waitId: "wait-pill-home",
          kind: "decision",
          reason: "Ship release?",
          status: "active",
        }),
      ],
      workerRuns: {
        [`${ENVIRONMENT_ID}:${takenThread}`]: { runStatus: "running", latestRunId: "run-taken" },
      },
      suggestions: [suggestionFixture()],
    };
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines: [],
        onOpenThread: noop,
      }),
    );
    const needId = `${BOT_ID}:confirm-release`;
    for (const testId of [
      "bot-wait-answer-wait-pill-home",
      `bot-need-open-${needId}`,
      "bot-suggestion-start-suggestion-1",
    ]) {
      const tag = tagFor(html, testId);
      expect(tag).toContain('data-slot="button"');
      expect(tag).toContain("h-7 gap-1.5");
      expect(tag).toContain("sm:h-6");
      expect(tag).toContain("min-h-11 sm:min-h-0");
      expect(tag).toContain("sm:[&amp;_svg:not([class*=&#x27;size-&#x27;])]:size-3.5");
      expect(tag).not.toContain("w-full");
    }
    expect(html).toContain("lucide-play size-3.5");
    const needsStart = html.indexOf('data-testid="bot-home-needs-you"');
    const suggestionsStart = html.indexOf('data-testid="bot-home-suggestions"');
    expect(needsStart).toBeGreaterThan(-1);
    expect(html.slice(needsStart, suggestionsStart)).not.toContain("hover:bg-accent/50");

    expect(html).toContain("Worker · Taken over");
    const itemTag =
      /<button[^>]*data-testid="bot-home-item-item-active-home"[^>]*>[\s\S]*?<\/button>/.exec(
        html,
      )?.[0];
    expect(itemTag).toBeDefined();
    expect(itemTag).toContain("size-[22px]");
    expect(itemTag).toContain("lucide-list-todo");
    expect(itemTag!.indexOf("lucide-list-todo")).toBeLessThan(
      itemTag!.indexOf("Review the three open dependency PRs"),
    );
    const stopTag = tagFor(html, `bot-home-worker-stop-${takenThread}`);
    expect(stopTag).toContain('data-slot="button"');
    expect(stopTag).toContain('aria-label="Stop Check payment callback timeouts"');
    expect(stopTag).toContain("size-11 sm:size-7");
    expect(stopTag).toContain("border-transparent");
    expect(stopTag).toContain("text-muted-foreground");
  });

  it("UX-P1-3: moves worker status badges to the metadata line and omits Running when taken over", () => {
    const managedThread = ThreadId.make("thread-managed-list");
    const takenThread = ThreadId.make("thread-taken-list");
    const html = renderToStaticMarkup(
      createElement(BotWorkerList, {
        workers: [
          worker({
            threadId: managedThread,
            title: "Fix the login state regression",
            status: "running",
          }),
          worker({
            threadId: takenThread,
            title: "Check payment callback timeouts",
            controlState: "user_taken_over",
            status: "running",
          }),
        ],
        controls: [],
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
      }),
    );
    const rowFor = (threadId: ThreadId): string => {
      const start = html.indexOf(`data-testid="worker-row-${threadId}"`);
      expect(start).toBeGreaterThan(-1);
      return html.slice(start, html.indexOf("</li>", start));
    };
    const managedRow = rowFor(managedThread);
    const takenRow = rowFor(takenThread);
    expect(managedRow).toContain('data-testid="worker-run-status-thread-managed-list"');
    expect(managedRow).toContain("Running");
    expect(takenRow).toContain('data-testid="worker-control-state-thread-taken-list"');
    expect(takenRow).toContain("Taken over");
    expect(takenRow).not.toContain('data-testid="worker-run-status-thread-taken-list"');
    const titleLine = takenRow.slice(0, takenRow.indexOf("</div>"));
    expect(titleLine).not.toContain("worker-control-state-");
    expect(takenRow.indexOf("Taken over")).toBeGreaterThan(takenRow.indexOf("Mac Mini"));
  });

  it("UX-P1-5: shows pending sync instead of Saved when a Home write intent targets the active file", () => {
    const base = { loading: false, baseRevision: 2, dirty: false };
    expect(botMemoryEditorStatus({ ...base, pendingWriteForActiveFile: true })).toBe(
      "pending_sync",
    );
    expect(botMemoryEditorStatus({ ...base, pendingWriteForActiveFile: false })).toBe("saved");
    expect(botMemoryEditorStatus({ ...base, dirty: true, pendingWriteForActiveFile: true })).toBe(
      "unsaved",
    );
    expect(botMemoryEditorStatus({ ...base, loading: true, pendingWriteForActiveFile: true })).toBe(
      "loading",
    );
    expect(
      botMemoryEditorStatus({ ...base, baseRevision: null, pendingWriteForActiveFile: true }),
    ).toBe("needs_load");
    expect(
      renderToStaticMarkup(
        createElement(BotMemoryEditorStatusText, {
          path: "MEMORY.md" as BotHomeWriteIntentView["path"],
          status: "pending_sync",
        }),
      ),
    ).toContain("No unsaved edits · pending sync");
    expect(
      renderToStaticMarkup(
        createElement(BotMemoryEditorStatusText, {
          path: "MEMORY.md" as BotHomeWriteIntentView["path"],
          status: "saved",
        }),
      ),
    ).toContain("Saved");
  });

  it("UX-P1-1/4/9: stacks the recorded Home with its machine name, self-starts Save purpose, and shows one undelivered status", () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      coordinatorState: coordinatorStateFixture({
        recordedHomeMachineId: String(TARGET_ENVIRONMENT_ID),
        activeMachineId: String(ENVIRONMENT_ID),
      }),
      undeliveredResults: [
        {
          outcomeId: "outcome-1",
          consumerKind: "chat",
          resultState: "failed",
          deliveryState: "waiting_for_review",
          finalText: null,
          errorCode: "connector_send_failed",
          errorMessage: "Telegram rejected the reply.",
          settledAt: T0,
          updatedAt: T0,
        },
      ],
    };
    const html = renderWithSession(
      createElement(BotMachineAuthorityPanel, {
        controller,
        bot: botRecord(),
        environmentId: ENVIRONMENT_ID,
        machines: [
          {
            environmentId: TARGET_ENVIRONMENT_ID,
            label: "dev",
            connected: true,
            machine: "server",
          },
        ],
      }),
    );
    expect(html).toContain('data-testid="bot-home-authority-recorded"');
    expect(html).toContain("dev");
    expect(html).toContain("break-all");
    expect(html).toContain(String(TARGET_ENVIRONMENT_ID));
    expect(html).not.toContain('data-testid="bot-home-authority-expected"');
    expect(html).toContain('data-testid="bot-machine-home"');
    expect(html).toContain("Home: dev");
    expect(html).toContain('data-testid="bot-machine-advanced"');
    expect(html.match(/<code\b/g) ?? []).toHaveLength(1);
    expect(html).not.toContain('data-testid="bot-general-save"');
    expect(html).not.toContain('data-testid="bot-model-defaults-save"');
    expect(html).not.toContain("Save changes");
    expect(html).not.toContain(">Save purpose<");
    expect(html).not.toContain(">Save details<");
    expect(html).toContain('data-testid="bot-general-more"');
    expect(html).toContain('role="status"');

    const undeliveredStart = html.indexOf('data-testid="bot-undelivered-outcome-1"');
    expect(undeliveredStart).toBeGreaterThan(-1);
    const undeliveredRow = html.slice(undeliveredStart, html.indexOf("</li>", undeliveredStart));
    expect(undeliveredRow).toContain("Automatic delivery gave up; a review is needed");
    expect(undeliveredRow).not.toContain(">Failed<");
    expect(undeliveredRow.match(/data-slot="badge"/g) ?? []).toHaveLength(0);
    expect(undeliveredRow).toContain("text-destructive");
    expect(undeliveredRow).toContain("size-1.5");
    expect(undeliveredRow).toContain("rounded-full");
  });

  it("UX-P1-10/11: hides Memory Upkeep controls while off, keeps undo available, and keeps Delete visibly destructive", async () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord({ timeZone: "Asia/Shanghai" }),
      proactive: proactiveSettingsFixture({
        lookAround: { enabled: true, schedule: "0 9 * * *", focus: "release risks" },
        tidyUp: { enabled: false, schedule: "0 3 * * *" },
      }),
      automations: [automationFixture()],
    };
    const html = renderToStaticMarkup(
      createElement(AutomationsPanel, { controller, botId: BOT_ID }),
    );
    expect(html).not.toContain('data-testid="bot-proactive-tidy-schedule-wrap"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-schedule-preset-daily"');
    expect(html).not.toContain('data-testid="bot-proactive-tidy-now"');
    expect(html).toContain('data-testid="bot-proactive-tidy-toggle"');
    expect(html).toContain("memory tidy");
    expect(html).toContain('data-testid="bot-automation-more-auto-1"');
    expect(html).not.toContain('data-testid="bot-automation-delete-auto-1"');

    const undoWhileOffHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, {
        controller: { ...controller, lastTidyRevisionId: 7 },
        botId: BOT_ID,
      }),
    );
    expect(undoWhileOffHtml).toContain('data-testid="bot-proactive-undo-tidy"');
    expect(undoWhileOffHtml).not.toContain('data-testid="bot-proactive-tidy-now"');

    const enabledHtml = renderToStaticMarkup(
      createElement(AutomationsPanel, {
        controller: {
          ...controller,
          proactive: proactiveSettingsFixture({
            lookAround: { enabled: true, schedule: "0 9 * * *", focus: "release risks" },
            tidyUp: { enabled: true, schedule: "0 3 * * *" },
          }),
        },
        botId: BOT_ID,
      }),
    );
    expect(enabledHtml).toContain('data-testid="bot-proactive-tidy-schedule-wrap"');
    expect(enabledHtml).toContain('data-testid="bot-proactive-tidy-now"');
    expect(tagFor(enabledHtml, "bot-proactive-tidy-schedule-preset-daily")).not.toMatch(
      /\sdisabled(?:=|\s|>)/,
    );

    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        automationsList: async () => ({
          ok: true,
          value: { automations: [automationFixture()] },
        }),
        automationsListRuns: async () => ({ ok: true, value: { runs: [] } }),
        proactiveGet: async () => ({ ok: true, value: proactiveSettingsFixture() }),
      }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(createElement(AutomationsPanel, { controller, botId: BOT_ID }));
        await drain();
      });
      const more = container.querySelector<HTMLButtonElement>(
        '[data-testid="bot-automation-more-auto-1"]',
      );
      expect(more).not.toBeNull();
      await act(async () => {
        more?.click();
        await drain();
      });
      const deleteItem = document.querySelector<HTMLElement>(
        '[data-testid="bot-automation-delete-auto-1"]',
      );
      expect(deleteItem).not.toBeNull();
      expect(deleteItem?.getAttribute("data-variant")).toBe("destructive");
      expect(deleteItem?.className).toContain("text-destructive-foreground");
      expect(document.querySelector('[data-testid="bot-automation-run-auto-1"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="bot-automation-toggle-auto-1"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="bot-automation-edit-auto-1"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  it("UX-P2-2: renders Ceramic/Plush/Star-C as flat segmented choices, hides the picker hint while open, and pads the dialog body", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(
          createElement(
            OwnerWindowContext,
            { value: window },
            createElement(BotCreateDialog, {
              open: true,
              templates: [],
              machines: [],
              onOpenChange: noop,
              onSubmit: async () => ({ ok: true }),
            }),
          ),
        );
      });
      const panel = document.querySelector('[data-slot="dialog-panel"]');
      expect(panel?.querySelector(".pb-4")).not.toBeNull();
      expect(document.body.textContent).toContain(
        "Click the mascot to pick its material, shape and glaze.",
      );
      const toggle = document.querySelector<HTMLButtonElement>(
        '[data-testid="bot-create-mascot-toggle"]',
      );
      expect(toggle).not.toBeNull();
      await act(async () => {
        toggle?.click();
      });
      expect(document.querySelector('[data-testid="bot-create-mascot-picker"]')).not.toBeNull();
      expect(document.querySelector('[data-slot="toggle-group"]')).toBeNull();
      expect(document.querySelectorAll('[data-slot="toggle"]').length).toBe(0);
      const materialGroup = document.querySelector('[role="group"][aria-label="Official mascot"]');
      expect(materialGroup).not.toBeNull();
      expect(materialGroup?.getAttribute("data-slot")).toBeNull();
      expect(materialGroup?.classList.contains("inline-flex")).toBe(true);
      expect(materialGroup?.className).not.toContain("rounded-lg");
      expect(materialGroup?.className).not.toContain("bg-input/40");
      const materialButtons = [
        ...(materialGroup?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? []),
      ];
      expect(materialButtons.map((button) => button.dataset.testid)).toEqual([
        "bot-mascot-preset-star-c",
        "bot-create-mascot-material-ceramic",
        "bot-create-mascot-material-plush",
      ]);
      expect(
        materialButtons
          .filter((button) => button.getAttribute("aria-pressed") === "true")
          .map((button) => button.dataset.testid),
      ).toEqual(["bot-create-mascot-material-ceramic"]);
      expect(document.body.textContent).not.toContain(
        "Click the mascot to pick its material, shape and glaze.",
      );
    } catch (error) {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
      throw error;
    }
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });
});

describe("aggregated Bots across Chaos machines", () => {
  const noop = () => {};
  const TARGET_THREAD_ID = ThreadId.make("thread-target-home");
  const SOURCE_MACHINE = {
    environmentId: ENVIRONMENT_ID,
    label: "Chaos One",
    connected: true,
    machine: "server" as const,
  };
  const TARGET_MACHINE = {
    environmentId: TARGET_ENVIRONMENT_ID,
    label: "Chaos Two",
    connected: true,
    machine: "mac-mini" as const,
  };
  const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };

  const roots: Array<ReturnType<typeof createRoot>> = [];
  const containers: HTMLElement[] = [];
  const unmountAll = async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const container of containers.splice(0)) container.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  };
  afterEach(async () => {
    await unmountAll();
  });
  const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLElement> => {
    const container = document.createElement("div");
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => {
      root.render(element);
    });
    return container;
  };

  it("renders aggregated Bots from multiple machines with quiet attribution and no environment selector", () => {
    const entries: ReadonlyArray<AggregatedBotEntry> = [
      {
        environmentId: ENVIRONMENT_ID,
        machineLabel: "Chaos One",
        connected: true,
        bot: botSummary({ id: BOT_ID, name: "Alpha" }),
      },
      {
        environmentId: TARGET_ENVIRONMENT_ID,
        machineLabel: "Chaos Two",
        connected: true,
        bot: botSummary({ id: OTHER_BOT_ID, name: "Beta" }),
      },
    ];
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [botSummary({ id: BOT_ID, name: "Alpha" })],
        botEntries: entries,
        activeBotId: BOT_ID,
        globalNeedsYou: 0,
        machines: [SOURCE_MACHINE, TARGET_MACHINE],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    expect(html).not.toContain('data-testid="bots-machine-selector"');
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).toContain('data-testid="bot-chip-machine-bot-1"');
    expect(html).toContain('data-testid="bot-chip-machine-bot-2"');
    expect(html).toContain("Chaos One");
    expect(html).toContain("Chaos Two");

    const singleMachineHtml = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [botSummary({ id: BOT_ID, name: "Alpha" })],
        botEntries: [entries[0]!],
        activeBotId: BOT_ID,
        globalNeedsYou: 0,
        machines: [SOURCE_MACHINE],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    expect(singleMachineHtml).not.toContain('data-testid="bot-chip-machine-');
    expect(singleMachineHtml).not.toContain("Chaos One");

    const twoMachinesOneOwnerHtml = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [botSummary({ id: BOT_ID, name: "Alpha" })],
        botEntries: [entries[0]!],
        activeBotId: BOT_ID,
        globalNeedsYou: 0,
        machines: [SOURCE_MACHINE, TARGET_MACHINE],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    expect(twoMachinesOneOwnerHtml).not.toContain('data-testid="bot-chip-machine-');
    expect(twoMachinesOneOwnerHtml).not.toContain("Chaos One");
  });

  it("passes the entry environment when a Bot chip is selected", async () => {
    const selections: Array<[BotId, EnvironmentId | undefined]> = [];
    const container = await mount(
      createElement(BotTopBar, {
        bots: [botSummary({ id: BOT_ID, name: "Alpha" })],
        botEntries: [
          {
            environmentId: TARGET_ENVIRONMENT_ID,
            machineLabel: "Chaos Two",
            connected: true,
            bot: botSummary({ id: BOT_ID, name: "Alpha" }),
          },
        ],
        activeBotId: null,
        globalNeedsYou: 0,
        machines: [SOURCE_MACHINE, TARGET_MACHINE],
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        onSelectBot: (botId, environmentId) => {
          selections.push([botId, environmentId]);
        },
        onCreateBot: noop,
        onRetry: noop,
      }),
    );
    const chip = container.querySelector<HTMLButtonElement>('[data-testid="bot-chip-bot-1"]');
    expect(chip).not.toBeNull();
    await act(async () => {
      chip?.click();
    });
    expect(selections).toEqual([[BOT_ID, TARGET_ENVIRONMENT_ID]]);
  });

  it("hides the machine picker with one machine, shows it with two, and filters Focus projects by machine", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [],
          machines: [SOURCE_MACHINE],
          defaultEnvironmentId: ENVIRONMENT_ID,
          onOpenChange: noop,
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-create-machine"]')).toBeNull();
    expect(document.querySelector("#bot-create-machine")).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-model"]')).not.toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [],
          machines: [SOURCE_MACHINE, TARGET_MACHINE],
          defaultEnvironmentId: TARGET_ENVIRONMENT_ID,
          projects: [
            {
              projectId: ProjectId.make("project-one"),
              name: "Source Project",
              environmentId: ENVIRONMENT_ID,
            },
            {
              projectId: ProjectId.make("project-two"),
              name: "Target Project",
              environmentId: TARGET_ENVIRONMENT_ID,
            },
          ],
          onOpenChange: noop,
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-create-machine"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-create-project-project-one"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-project-project-two"]')).not.toBeNull();
  });

  it("aggregates Bots across connected Bot-capable machines and preserves cached entries on a transient failure", async () => {
    let failTarget = false;
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        summariesList: async () => {
          if (String(environmentId) === String(TARGET_ENVIRONMENT_ID)) {
            if (failTarget) {
              return {
                ok: false,
                error: { kind: "unavailable", message: "target unavailable" },
              };
            }
            return {
              ok: true,
              value: {
                summaries: [
                  { bot: botRecord({ botId: BOT_ID, name: "Target Bot" }), now: emptyNow },
                ],
              },
            };
          }
          return {
            ok: true,
            value: {
              summaries: [
                { bot: botRecord({ botId: OTHER_BOT_ID, name: "Source Bot" }), now: emptyNow },
              ],
            },
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID, TARGET_ENVIRONMENT_ID],
      machines: [SOURCE_MACHINE, TARGET_MACHINE],
    });
    await useBotsStore.getState().loadAggregatedBots();
    expect(useBotsStore.getState().aggregatedLoading).toBe(false);
    expect(
      useBotsStore
        .getState()
        .aggregatedBots.map((entry) => [
          String(entry.environmentId),
          entry.machineLabel,
          entry.bot.name,
        ]),
    ).toEqual([
      [String(ENVIRONMENT_ID), "Chaos One", "Source Bot"],
      [String(TARGET_ENVIRONMENT_ID), "Chaos Two", "Target Bot"],
    ]);

    expect(useBotsStore.getState().aggregatedErrors).toEqual({});
    failTarget = true;
    await useBotsStore.getState().loadAggregatedBots();
    expect(
      useBotsStore
        .getState()
        .aggregatedBots.some(
          (entry) =>
            String(entry.environmentId) === String(TARGET_ENVIRONMENT_ID) &&
            entry.bot.name === "Target Bot",
        ),
    ).toBe(true);
    expect(
      useBotsStore
        .getState()
        .aggregatedBots.some(
          (entry) =>
            String(entry.environmentId) === String(ENVIRONMENT_ID) &&
            entry.bot.name === "Source Bot",
        ),
    ).toBe(true);
    expect(useBotsStore.getState().aggregatedErrors).toEqual({
      [String(TARGET_ENVIRONMENT_ID)]: "target unavailable",
    });
    failTarget = false;
    await useBotsStore.getState().loadAggregatedBots();
    expect(useBotsStore.getState().aggregatedErrors).toEqual({});
  });

  it("selectBotInEnvironment switches machines without clearing aggregatedBots", async () => {
    const targetBot = botRecord({ botId: BOT_ID, name: "Target Bot" });
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot:
                  String(environmentId) === String(TARGET_ENVIRONMENT_ID)
                    ? targetBot
                    : botRecord({ botId: OTHER_BOT_ID, name: "Source Bot" }),
                now: emptyNow,
              },
            ],
          },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({
            bot: targetBot,
            homeChat: chatFixture({
              environmentId: TARGET_ENVIRONMENT_ID,
              threadId: TARGET_THREAD_ID,
              generation: 1,
              locationState: "ready",
            }),
            chats: [],
          }),
        }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID, TARGET_ENVIRONMENT_ID],
      machines: [SOURCE_MACHINE, TARGET_MACHINE],
      environmentId: ENVIRONMENT_ID,
      controller: reduceBotsControllerState(createInitialBotsControllerState(), {
        type: "environment-selected",
        environmentId: ENVIRONMENT_ID,
      }),
      aggregatedBots: [
        {
          environmentId: ENVIRONMENT_ID,
          machineLabel: "Chaos One",
          connected: true,
          bot: botSummary({ id: OTHER_BOT_ID, name: "Source Bot" }),
        },
        {
          environmentId: TARGET_ENVIRONMENT_ID,
          machineLabel: "Chaos Two",
          connected: true,
          bot: botSummary({ id: BOT_ID, name: "Target Bot" }),
        },
      ],
    });
    const opened = await useBotsStore
      .getState()
      .selectBotInEnvironment(TARGET_ENVIRONMENT_ID, BOT_ID);
    expect(opened).toEqual({
      kind: "ready",
      threadRef: { environmentId: TARGET_ENVIRONMENT_ID, threadId: TARGET_THREAD_ID },
    });
    expect(useBotsStore.getState().controller.environmentId).toBe(TARGET_ENVIRONMENT_ID);
    expect(useBotsStore.getState().environmentId).toBe(TARGET_ENVIRONMENT_ID);
    expect(
      useBotsStore
        .getState()
        .aggregatedBots.some((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID)),
    ).toBe(true);
    await drain();
    expect(
      useBotsStore
        .getState()
        .aggregatedBots.some((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID)),
    ).toBe(true);
    const unsupported = await useBotsStore
      .getState()
      .selectBotInEnvironment(EnvironmentId.make("environment:official"), BOT_ID);
    expect(unsupported.kind).toBe("error");
  });

  it("routes createBot to the machine named by defaultMachine and opens its Home there", async () => {
    const created: Array<{
      readonly env: string;
      readonly defaultMachine: string | null | undefined;
    }> = [];
    const targetBot = botRecord({ botId: BOT_ID, name: "Target Bot" });
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: targetBot, now: emptyNow }] },
        }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        create: async (input) => {
          created.push({
            env: String(environmentId),
            defaultMachine: input.defaultMachine,
          });
          return {
            ok: true,
            value: {
              bot: targetBot,
              homeChat: chatFixture({
                environmentId: TARGET_ENVIRONMENT_ID,
                threadId: TARGET_THREAD_ID,
                generation: 1,
                locationState: "ready",
              }),
              skills: [],
            },
          };
        },
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID, TARGET_ENVIRONMENT_ID],
      machines: [SOURCE_MACHINE, TARGET_MACHINE],
      environmentId: ENVIRONMENT_ID,
      controller: reduceBotsControllerState(createInitialBotsControllerState(), {
        type: "environment-selected",
        environmentId: ENVIRONMENT_ID,
      }),
    });
    const result = await useBotsStore.getState().createBot({
      name: "Target Bot",
      defaultMachine: String(TARGET_ENVIRONMENT_ID),
      clientRequestId: "route-create-1",
    });
    expect(result.ok).toBe(true);
    expect(created).toEqual([
      { env: String(TARGET_ENVIRONMENT_ID), defaultMachine: String(TARGET_ENVIRONMENT_ID) },
    ]);
    expect(useBotsStore.getState().controller.environmentId).toBe(TARGET_ENVIRONMENT_ID);
    const opened = await useBotsStore.getState().openBotHomeThread(BOT_ID);
    expect(opened).toEqual({
      kind: "ready",
      threadRef: { environmentId: TARGET_ENVIRONMENT_ID, threadId: TARGET_THREAD_ID },
    });
    await drain();
  });
});

describe("known Bot thread cache wiring", () => {
  it("caches workspace home and side threads and forgets them when the Bot is deleted", async () => {
    const sideThreadId = ThreadId.make("thread-side");
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({
            chats: [
              chatFixture({
                environmentId: ENVIRONMENT_ID,
                threadId: THREAD_ID,
                generation: 1,
                locationState: "ready",
              }),
              chatFixture({
                chatId: "chat-side",
                kind: "side",
                title: "Side chat",
                environmentId: ENVIRONMENT_ID,
                threadId: sideThreadId,
                generation: 1,
                locationState: "ready",
              }),
            ],
          }),
        }),
        remove: async (botId) => ({ ok: true, value: { botId, deleted: true } }),
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(THREAD_ID)),
    ).toBe(true);
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(sideThreadId)),
    ).toBe(true);

    await useBotsStore.getState().deleteBot(BOT_ID);
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(THREAD_ID)),
    ).toBe(false);
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(sideThreadId)),
    ).toBe(false);
  });

  it("eagerly hides group-backed execution threads and refreshes the cache after a group reply", async () => {
    const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };
    const groupThreadA = ThreadId.make("thread-group-a");
    const groupThreadB = ThreadId.make("thread-group-b");
    const chatInputs: unknown[] = [];
    let phase = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: { summaries: [{ bot: botRecord(), now: emptyNow }] },
        }),
        chatsList: async (input) => {
          chatInputs.push(input);
          phase += 1;
          return {
            ok: true,
            value: {
              chats: [
                chatFixture({
                  chatId: "chat-group",
                  botId: BOT_ID,
                  kind: "group",
                  title: "Group",
                  environmentId: ENVIRONMENT_ID,
                  threadId: phase === 1 ? groupThreadA : groupThreadB,
                  generation: 1,
                  locationState: "ready",
                }),
              ],
            },
          };
        },
        groupsMessageSend: async () => ({ ok: true, value: groupRouteFixture() }),
      }),
    );
    resetBotsStoreForTest();
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "server",
        },
      ],
      environmentId: ENVIRONMENT_ID,
      controller: reduceBotsControllerState(createInitialBotsControllerState(), {
        type: "environment-selected",
        environmentId: ENVIRONMENT_ID,
      }),
    });
    await useBotsStore.getState().loadAggregatedBots();
    await drain();
    expect(chatInputs[0]).toEqual({ botId: BOT_ID, kind: "group" });
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(groupThreadA)),
    ).toBe(true);
    expect(
      filterKnownBotThreads([
        { environmentId: String(ENVIRONMENT_ID), id: String(groupThreadA) },
        { environmentId: String(ENVIRONMENT_ID), id: "thread-normal" },
      ]).map((thread) => thread.id),
    ).toEqual(["thread-normal"]);

    await useBotsStore.getState().sendGroupMessage({
      groupId: "group-1",
      threadId: "group-thread-1",
      text: "Check the build",
    });
    await drain();
    expect(chatInputs).toHaveLength(2);
    expect(chatInputs[1]).toEqual({ botId: BOT_ID, kind: "group" });
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(groupThreadB)),
    ).toBe(true);
    expect(
      isKnownBotThread(getKnownBotThreadsSnapshot(), String(ENVIRONMENT_ID), String(groupThreadA)),
    ).toBe(false);
  });
});

describe("group chat route search", () => {
  it("normalizes validated group route parameters and drops incomplete identities", () => {
    expect(
      validateBotGroupRouteSearch({
        environmentId: " environment:one ",
        groupId: " group-1 ",
        topicId: " topic-1 ",
        create: "true",
      }),
    ).toEqual({
      environmentId: "environment:one",
      groupId: "group-1",
      topicId: "topic-1",
      create: true,
    });
    expect(
      validateBotGroupRouteSearch({ environmentId: "   ", groupId: "group-1", create: "0" }),
    ).toEqual({ groupId: "group-1" });
    expect(
      botGroupRouteSearch({
        environmentId: "environment:one",
        groupId: "group-1",
        topicId: "topic-1",
      }),
    ).toEqual({ environmentId: "environment:one", groupId: "group-1", topicId: "topic-1" });
    expect(botGroupRouteSearch({ groupId: "group-1", topicId: "topic-1" })).toEqual({});
    expect(botGroupRouteSearch({ environmentId: "environment:one", create: true })).toEqual({
      environmentId: "environment:one",
      create: true,
    });
    expect(
      botGroupRouteSearch({
        environmentId: "environment:one",
        groupId: "group-1",
        topicId: undefined,
      }),
    ).toEqual({ environmentId: "environment:one", groupId: "group-1" });
  });
});

describe("desktop Bot batch 2 UX flows", () => {
  const noop = () => {};
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const elements: HTMLElement[] = [];

  const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLElement> => {
    const container = document.createElement("div");
    document.body.append(container);
    elements.push(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(element);
    });
    return container;
  };

  const click = async (selector: string): Promise<HTMLButtonElement> => {
    const element = document.querySelector<HTMLButtonElement>(selector);
    expect(element).not.toBeNull();
    await act(async () => {
      element?.click();
    });
    return element!;
  };

  const setInputElement = async (
    input: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ): Promise<void> => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const blurElement = async (element: HTMLElement): Promise<void> => {
    await act(async () => {
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await drain();
    });
  };

  const clickDialogButton = async (label: "Cancel" | "Confirm"): Promise<void> => {
    const dialog = document.querySelector('[data-slot="alert-dialog-popup"]');
    expect(dialog).not.toBeNull();
    const button = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    expect(button).not.toBeUndefined();
    await act(async () => {
      button?.click();
      await drain();
    });
  };

  const baseHomeController = (
    overrides: Partial<BotsControllerState> = {},
  ): BotsControllerState => {
    const base = createInitialBotsControllerState();
    return {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      selectedHomeChat: chatFixture({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
        generation: 1,
        locationState: "ready",
      }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_ID,
          chatId: "chat-home",
          chatKind: "home",
          title: "Home",
        },
      },
      shell: { ...base.shell, bots: [botSummary()] },
      ...overrides,
    };
  };

  afterEach(async () => {
    clearBotProfileDraftDirty();
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const element of elements.splice(0)) element.remove();
  });

  it("keeps blank create separate from searchable template preview before explicit Use", async () => {
    const submissions: BotCreateSubmitInput[] = [];
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [
            template({
              id: "tpl-release",
              category: "releases",
              name: "Release manager",
              line: "Ships releases calmly",
              skills: ["release-notes", "smoke-check"],
              connectors: ["github", "telegram"],
              scheduleCount: 2,
              firstChat: "Ask me what shipped this week.",
              schedules: [
                { when: "Every Monday at 9:00 AM", what: "Draft release notes" },
                { when: "Friday at 4:00 PM", what: "Weekly wrap-up" },
              ],
              needsSetup: "Connect GitHub before the first run.",
            }),
            template({
              id: "tpl-old",
              name: "Old template",
              skills: [],
              connectors: [],
              scheduleCount: 3,
            }),
          ],
          machines: [],
          onOpenChange: noop,
          onSubmit: async (input) => {
            submissions.push(input);
            return { ok: true };
          },
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-create-template-tpl-release"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-submit"]')).not.toBeNull();

    await click('[data-testid="bot-create-mode-templates"]');
    expect(document.querySelector('[data-testid="bot-create-template-search"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-create-submit"]')).toBeNull();
    await click('[data-testid="bot-create-template-tpl-release"]');
    const preview =
      document.querySelector('[data-testid="bot-template-preview"]')?.textContent ?? "";
    expect(preview).toContain("Ask me what shipped this week.");
    expect(preview).toContain("release-notes");
    expect(preview).toContain("Draft release notes");
    expect(preview).toContain("Every Monday at 9:00 AM");
    const integrations =
      document.querySelector('[data-testid="bot-template-integrations"]')?.textContent ?? "";
    expect(integrations).toContain("GitHub");
    expect(integrations).toContain("Telegram");
    expect(integrations).not.toContain("github");
    expect(preview).toContain("Connect GitHub before the first run.");

    const search = document.querySelector<HTMLInputElement>(
      '[data-testid="bot-create-template-search"]',
    )!;
    await setInputElement(search, "old");
    expect(document.querySelector('[data-testid="bot-create-template-tpl-release"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-template-tpl-old"]')).not.toBeNull();
    await setInputElement(search, "missing");
    expect(document.body.textContent).toContain("No matching templates.");
    await setInputElement(search, "");
    await click('[data-testid="bot-create-template-tpl-old"]');
    const oldPreview =
      document.querySelector('[data-testid="bot-template-preview"]')?.textContent ?? "";
    expect(oldPreview).not.toContain("First chat");
    expect(oldPreview).toContain("3 paused schedules");
    await click('[data-testid="bot-create-template-tpl-release"]');
    await click('[data-testid="bot-create-use-template"]');
    expect(document.querySelector<HTMLInputElement>("#bot-create-name")?.value).toBe(
      "Release manager",
    );
    expect(document.querySelector('[data-testid="bot-create-selected-template"]')).not.toBeNull();
    await click('[data-testid="bot-create-submit"]');
    await act(async () => {
      await drain();
    });
    expect(submissions.at(-1)).toMatchObject({
      templateId: "tpl-release",
      name: "Release manager",
    });
  });

  it("saves avatar/name/purpose once with explicit partial and conflict recovery", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const writes: Array<Record<string, unknown>> = [];
    let failWrites = 1;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: "# Soul\n\n## Goal\nOld purpose",
            updatedAt: T0,
          },
        }),
        update: async (input) => {
          updates.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              bot: botRecord({ name: input.name ?? "Alpha", mascot: input.mascot ?? null }),
            },
          };
        },
        homeFileWrite: async (botId, input) => {
          writes.push(input as unknown as Record<string, unknown>);
          if (failWrites > 0) {
            failWrites -= 1;
            return {
              ok: false,
              error: { kind: "conflict", message: "SOUL.md changed elsewhere" },
            };
          }
          return {
            ok: true,
            value: {
              botId,
              path: "SOUL.md",
              revision: 2,
              content: input.content,
              createdAt: T1,
              replayed: false,
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    const controller: BotsControllerState = {
      ...base,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      shell: { ...base.shell, bots: [botSummary()] },
    };
    useBotsStore.setState({ controller });
    await mount(
      createElement(BotMachineAuthorityPanel, {
        controller,
        bot: botRecord(),
        environmentId: ENVIRONMENT_ID,
        machines: [],
        includeAuthority: false,
        includeDiagnostics: false,
        includeUndelivered: false,
      }),
    );
    await act(async () => {
      await drain();
    });
    expect(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")?.value).toBe(
      "Old purpose",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>("#bot-general-name")!,
      "Renamed",
    );
    await blurElement(document.querySelector<HTMLInputElement>("#bot-general-name")!);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ botId: BOT_ID, name: "Renamed" });
    expect(
      document
        .querySelector('label[for="bot-general-name"]')
        ?.parentElement?.querySelector('[role="status"]')?.textContent,
    ).toContain("Saved");

    await setInputElement(
      document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")!,
      "New purpose",
    );
    await blurElement(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")!);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ path: "SOUL.md", baseVersion: 1 });
    expect(String(writes[0]?.content)).toContain("New purpose");
    expect(
      document.querySelector('[data-testid="bot-general-purpose-conflict"]')?.textContent,
    ).toContain("SOUL.md changed elsewhere");
    expect(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")?.value).toBe(
      "New purpose",
    );

    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retry).not.toBeUndefined();
    await act(async () => {
      retry?.click();
      await drain();
    });
    expect(updates).toHaveLength(1);
    expect(writes).toHaveLength(2);
    expect(document.querySelector('[data-testid="bot-general-purpose-conflict"]')).toBeNull();
    expect(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")?.value).toBe(
      "New purpose",
    );
    expect(
      document
        .querySelector('label[for="bot-general-purpose"]')
        ?.parentElement?.querySelector('[role="status"]')?.textContent,
    ).toContain("Saved");
  });

  it("reloads the latest SOUL.md on conflict without overwriting the name draft", async () => {
    let reads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        homeFileRead: async (botId, path) => {
          reads += 1;
          return {
            ok: true,
            value: {
              botId,
              path,
              revision: reads,
              content:
                reads === 1
                  ? "# Soul\n\n## Goal\nOld purpose"
                  : "# Soul\n\n## Goal\nLatest server purpose",
              updatedAt: T0,
            },
          };
        },
        update: async (input) => ({
          ok: true,
          value: { bot: botRecord({ name: input.name ?? "Alpha" }) },
        }),
        homeFileWrite: async () => ({
          ok: false,
          error: { kind: "conflict", message: "version mismatch" },
        }),
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    const controller: BotsControllerState = {
      ...base,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      shell: { ...base.shell, bots: [botSummary()] },
    };
    useBotsStore.setState({ controller });
    await mount(
      createElement(BotMachineAuthorityPanel, {
        controller,
        bot: botRecord(),
        environmentId: ENVIRONMENT_ID,
        machines: [],
        includeAuthority: false,
        includeDiagnostics: false,
        includeUndelivered: false,
      }),
    );
    await act(async () => {
      await drain();
    });
    await setInputElement(
      document.querySelector<HTMLInputElement>("#bot-general-name")!,
      "Draft name",
    );
    await blurElement(document.querySelector<HTMLInputElement>("#bot-general-name")!);
    await setInputElement(
      document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")!,
      "My purpose",
    );
    await blurElement(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")!);
    expect(document.querySelector('[data-testid="bot-general-purpose-conflict"]')).not.toBeNull();
    await click('[data-testid="bot-general-purpose-reload"]');
    await act(async () => {
      await drain();
    });
    expect(reads).toBe(2);
    expect(document.querySelector<HTMLTextAreaElement>("#bot-general-purpose")?.value).toBe(
      "Latest server purpose",
    );
    expect(document.querySelector<HTMLInputElement>("#bot-general-name")?.value).toBe("Draft name");
    expect(document.querySelector('[data-testid="bot-general-purpose-conflict"]')).toBeNull();
  });

  it("opens settings and connectors in the centered modal and guards unsaved profile edits", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: "# Soul\n\n## Goal\nOld purpose",
            updatedAt: T0,
          },
        }),
      }),
    );
    seedSelectedBot();
    const controller = baseHomeController();
    useBotsStore.setState({ controller });
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
        createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        createElement(ConfirmDialogHost),
      ),
    );
    const modal = () => document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
    expect(panelRoot.querySelector('[data-testid="bot-home-settings"]')).not.toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-connectors"]')).not.toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-back"]')).not.toBeNull();

    await click('[data-testid="bot-home-settings"]');
    await act(async () => {
      await drain();
    });
    expect(modal()).not.toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-settings-modal"]')).toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-settings-sidebar"]')).not.toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-settings-body-general"]')).not.toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-settings-body-directory"]')).toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-settings-back"]')).toBeNull();
    expect(modal()?.querySelector('[role="tablist"]')).toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-settings-bot-identity"]')).not.toBeNull();
    for (const section of [
      "general",
      "organization",
      "machine",
      "memory",
      "automations",
      "connectors",
      "groups",
      "backup",
    ] as const) {
      expect(modal()?.querySelector(`[data-testid="bot-settings-nav-${section}"]`)).not.toBeNull();
    }
    await click('[data-testid="bot-settings-nav-connectors"]');
    await act(async () => {
      await drain();
    });
    expect(modal()?.querySelector('[data-testid="bot-settings-body-connectors"]')).not.toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    expect(modal()).toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-connectors"]')).not.toBeNull();

    await click('[data-testid="bot-home-connectors"]');
    await act(async () => {
      await drain();
    });
    expect(modal()?.querySelector('[data-testid="bot-settings-body-connectors"]')).not.toBeNull();
    expect(modal()?.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    expect(modal()).toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-connectors"]')).not.toBeNull();

    await click('[data-testid="bot-home-settings"]');
    await act(async () => {
      await drain();
    });
    expect(modal()?.querySelector('[data-testid="bot-settings-body-general"]')).not.toBeNull();
    await setInputElement(
      document.querySelector<HTMLInputElement>("#bot-general-name")!,
      "Unsaved",
    );
    expect(isBotProfileDraftDirty(String(BOT_ID))).toBe(true);
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-general"]')).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>("#bot-general-name")?.value).toBe("Unsaved");
    expect(isBotProfileDraftDirty(String(BOT_ID))).toBe(true);
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(modal()).toBeNull();
    expect(isBotProfileDraftDirty(String(BOT_ID))).toBe(false);
    await click('[data-testid="bot-home-connectors"]');
    await act(async () => {
      await drain();
    });
    expect(modal()?.querySelector('[data-testid="bot-settings-body-connectors"]')).not.toBeNull();
  });

  it("opens recovery review in the settings modal machine section", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: "# Soul\n\n## Goal\nOld purpose",
            updatedAt: T0,
          },
        }),
      }),
    );
    seedSelectedBot();
    const controller: BotsControllerState = {
      ...baseHomeController(),
      coordinatorState: coordinatorStateFixture({
        status: "recovering",
        activeMachineId: "machine-a",
        pendingSwitchId: "switch-1",
      }),
    };
    useBotsStore.setState({ controller });
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
        createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        createElement(ConfirmDialogHost),
      ),
    );
    const review = panelRoot.querySelector<HTMLButtonElement>(
      '[data-testid="bot-home-recovering-review"]',
    );
    expect(review).not.toBeNull();
    await act(async () => {
      review?.click();
      await drain();
    });
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(true);
    expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("machine");
    expect(document.querySelector('[data-testid="bot-settings-body-machine"]')).not.toBeNull();
  });

  it("guards unsaved memory drafts across sections and resets after explicit discard", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: path === "SOUL.md" ? "# Soul\n\n## Goal\nOld purpose" : "Server memory",
            updatedAt: T0,
          },
        }),
        memoryRevisionsList: async () => ({ ok: true, value: { revisions: [] } }),
      }),
    );
    seedSelectedBot();
    const controller = baseHomeController();
    useBotsStore.setState({ controller });
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
        createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        createElement(ConfirmDialogHost),
      ),
    );
    const modal = () => document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
    await click('[data-testid="bot-home-settings"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-settings-nav-memory"]');
    await act(async () => {
      await drain();
    });
    const memoryTextarea = () =>
      document.querySelector<HTMLTextAreaElement>('[data-testid="bot-memory-panel"] textarea');
    await vi.waitFor(() => expect(memoryTextarea()?.value).toBe("Server memory"));
    await setInputElement(memoryTextarea()!, "Draft memory");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-nav-general"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-memory"]')).not.toBeNull();
    expect(memoryTextarea()?.value).toBe("Draft memory");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-nav-general"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-general"]')).not.toBeNull();
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);

    await click('[data-testid="bot-settings-nav-memory"]');
    await act(async () => {
      await drain();
    });
    await vi.waitFor(() => expect(memoryTextarea()?.value).toBe("Server memory"));
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    expect(modal()).toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-connectors"]')).not.toBeNull();
  });

  it("guards staged automation edits on cancel, section switches and close", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
        foldersList: async () => ({ ok: true, value: { folders: [] } }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        automationsList: async () => ({ ok: true, value: { automations: [] } }),
        automationsListRuns: async () => ({ ok: true, value: { runs: [] } }),
        proactiveGet: async () => ({ ok: true, value: proactiveSettingsFixture() }),
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: path === "SOUL.md" ? "# Soul\n\n## Goal\nOld purpose" : "Server memory",
            updatedAt: T0,
          },
        }),
        memoryRevisionsList: async () => ({ ok: true, value: { revisions: [] } }),
      }),
    );
    seedSelectedBot();
    const controller = baseHomeController();
    useBotsStore.setState({ controller });
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(BotHomePanel, {
          threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          controller,
          machines: [],
          onOpenThread: noop,
        }),
        createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        createElement(ConfirmDialogHost),
      ),
    );
    const modal = () => document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
    await click('[data-testid="bot-home-settings"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-settings-nav-automations"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-automation-new"]');
    const automationTitle = () =>
      document.querySelector<HTMLInputElement>('[data-testid="bot-automation-title"]');
    const automationCancel = () =>
      [
        ...(document.querySelectorAll<HTMLButtonElement>(
          '[data-testid="bot-automation-editor"] button',
        ) ?? []),
      ].find((button) => button.textContent?.trim() === "Cancel");
    expect(automationTitle()).not.toBeNull();
    await setInputElement(automationTitle()!, "Draft automation");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await act(async () => {
      automationCancel()?.click();
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(modal()?.querySelector('[data-testid="bot-automation-editor"]')).not.toBeNull();
    expect(automationTitle()?.value).toBe("Draft automation");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await act(async () => {
      automationCancel()?.click();
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(modal()?.querySelector('[data-testid="bot-automation-editor"]')).toBeNull();
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);

    await click('[data-testid="bot-automation-new"]');
    expect(automationTitle()?.value).toBe("");
    await setInputElement(automationTitle()!, "Keep this draft");
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-automations"]')).not.toBeNull();
    expect(automationTitle()?.value).toBe("Keep this draft");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-nav-general"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-automations"]')).not.toBeNull();
    expect(automationTitle()?.value).toBe("Keep this draft");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-nav-general"]');
    await act(async () => {
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(modal()?.querySelector('[data-testid="bot-settings-body-general"]')).not.toBeNull();
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);
    await click('[data-testid="bot-settings-close"]');
    await act(async () => {
      await drain();
    });
    expect(modal()).toBeNull();
    expect(panelRoot.querySelector('[data-testid="bot-home-connectors"]')).not.toBeNull();

    await click('[data-testid="bot-home-settings"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-settings-nav-automations"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-automation-new"]');
    expect(automationTitle()?.value).toBe("");
  });

  it("clears connector secret drafts on explicit discard and Bot changes", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: {
          ...base.shell,
          bots: [botSummary(), botSummary({ id: OTHER_BOT_ID, name: "Beta" })],
        },
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, {
        controller,
        botId: controller.selectedBotId ?? BOT_ID,
      });
    };
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-telegram"]');
    await click('[data-testid="bot-telegram-continue"]');
    const token = () =>
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]');
    await setInputElement(token()!, "secret-token-1");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    let scopedConfirmation: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      scopedConfirmation = confirmDiscardBotDraft("Discard connector?", {
        environmentId: ENVIRONMENT_ID,
        botId: String(BOT_ID),
      });
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(await scopedConfirmation).toBe(true);
    expect(panelRoot.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();
    expect(panelRoot.textContent).not.toContain("secret-token-1");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);

    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-lark"]');
    expect(panelRoot.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    await click('[data-testid="bot-lark-qr-manual"]');
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-app-secret"]')!,
      "secret-token-2",
    );
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);
    await act(async () => {
      useBotsStore.setState((state) => ({
        controller: { ...state.controller, selectedBotId: OTHER_BOT_ID },
      }));
      await drain();
    });
    expect(panelRoot.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();
    expect(panelRoot.textContent).not.toContain("secret-token-2");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);
  });

  it("tracks drafts per environment and Bot and discards only the confirmed scope", async () => {
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        homeFileRead: async (botId, path) => ({
          ok: true,
          value: {
            botId,
            path,
            revision: 1,
            content: `Server ${String(environmentId)} ${path}`,
            updatedAt: T0,
          },
        }),
        memoryRevisionsList: async () => ({ ok: true, value: { revisions: [] } }),
      }),
    );
    const controller = baseHomeController();
    useBotsStore.setState({ controller });
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(MemoryPanel, {
          controller,
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
        }),
        createElement(MemoryPanel, {
          controller,
          botId: BOT_ID,
          environmentId: TARGET_ENVIRONMENT_ID,
        }),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    const textareas = panelRoot.querySelectorAll<HTMLTextAreaElement>(
      '[data-testid="bot-memory-panel"] textarea',
    );
    expect(textareas).toHaveLength(2);
    expect(textareas[0]?.value).toContain(String(ENVIRONMENT_ID));
    expect(textareas[1]?.value).toContain(String(TARGET_ENVIRONMENT_ID));
    await setInputElement(textareas[0]!, "Draft A");
    await setInputElement(textareas[1]!, "Draft B");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);
    expect(isBotProfileDraftDirty(String(BOT_ID), String(TARGET_ENVIRONMENT_ID))).toBe(true);
    expect(isBotProfileDraftDirty(String(BOT_ID))).toBe(true);

    let scopedConfirmation: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      scopedConfirmation = confirmDiscardBotDraft("Discard A?", {
        environmentId: ENVIRONMENT_ID,
        botId: String(BOT_ID),
      });
      await drain();
    });
    await clickDialogButton("Confirm");
    expect(await scopedConfirmation).toBe(true);
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);
    expect(isBotProfileDraftDirty(String(BOT_ID), String(TARGET_ENVIRONMENT_ID))).toBe(true);
    expect(textareas[0]?.value).toContain(String(ENVIRONMENT_ID));
    expect(textareas[1]?.value).toBe("Draft B");

    await act(async () => {
      expect(
        await confirmDiscardBotDraft("Discard A again?", {
          environmentId: ENVIRONMENT_ID,
          botId: String(BOT_ID),
        }),
      ).toBe(true);
    });
    expect(isBotProfileDraftDirty(String(BOT_ID), String(TARGET_ENVIRONMENT_ID))).toBe(true);
    expect(textareas[1]?.value).toBe("Draft B");
  });

  it("verifies the exact backup path before confirming restore", async () => {
    const verifyInputs: unknown[] = [];
    const restoreInputs: unknown[] = [];
    const manifest: BotBackupManifestView = {
      format: "t3-bot-backup",
      manifestVersion: 1,
      createdAt: T0,
      db: { path: "/tmp/backup-a/bots.db", sha256: "db-sha", bytes: 10, schemaVersion: 1 },
      blobs: [],
      manifestDigest: "manifest-a",
    };
    const verification: BotBackupVerificationView = {
      backupDir: "/tmp/backup-a",
      manifest,
      dbPath: "/tmp/backup-a/bots.db",
    };
    const restored: BotBackupRestoreView = {
      restored: true,
      backupId: "manifest-a",
      schemaVersion: 3,
      blobCount: 1,
      frozenOutboxCount: 0,
      rollbackBackupDir: "/tmp/bots/.pre-restore-1",
      requiresCoordinatorReconfirm: false,
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        backupVerify: async (input) => {
          verifyInputs.push(input);
          return { ok: true, value: verification };
        },
        backupRestore: async (input) => {
          restoreInputs.push(input);
          return { ok: true, value: restored };
        },
        list: async () => ({ ok: true, value: { bots: [botRecord()] } }),
        templatesList: async () => ({ ok: true, value: { templates: [] } }),
        nowGet: async () => ({
          ok: true,
          value: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
        }),
        workspaceGet: async () => ({ ok: true, value: workspaceSnapshotFixture() }),
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
      },
    });
    const LiveBackup = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(BotBackupImportPanel, { controller, botId: BOT_ID });
    };
    await mount(createElement(LiveBackup));
    const restoreDisclosure = document.querySelector<HTMLDetailsElement>(
      '[data-testid="bot-backup-restore-disclosure"]',
    );
    expect(restoreDisclosure?.tagName).toBe("DETAILS");
    expect(restoreDisclosure?.open).toBe(false);
    expect(restoreDisclosure?.textContent).toContain("Restore from backup");
    const importDisclosure = document.querySelector<HTMLDetailsElement>(
      '[data-testid="bot-backup-import-disclosure"]',
    );
    expect(importDisclosure?.tagName).toBe("DETAILS");
    expect(importDisclosure?.open).toBe(false);
    expect(importDisclosure?.textContent).toContain("Selective import");
    const dirInput = document.querySelector<HTMLInputElement>('[data-testid="bot-backup-dir"]')!;
    await setInputElement(dirInput, "/tmp/backup-a");
    await click('[data-testid="bot-backup-verify"]');
    await act(async () => {
      await drain();
    });
    expect(verifyInputs[0]).toEqual({ backupDir: "/tmp/backup-a" });
    expect(
      document.querySelector('[data-testid="bot-backup-verification"]')?.textContent,
    ).toContain("/tmp/backup-a");

    await setInputElement(dirInput, "/tmp/backup-b");
    expect(document.querySelector('[data-testid="bot-backup-verify-first"]')).not.toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="bot-backup-restore-open"]')
        ?.disabled,
    ).toBe(true);
    await setInputElement(dirInput, "/tmp/backup-a");
    await act(async () => {
      document.querySelector<HTMLElement>('[data-testid="bot-backup-restore-ack"]')?.click();
    });
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="bot-backup-restore-open"]')
        ?.disabled,
    ).toBe(false);
    await click('[data-testid="bot-backup-restore-open"]');
    expect(
      document.querySelector('[data-testid="bot-backup-restore-confirm"]')?.textContent,
    ).toContain("/tmp/backup-a");
    expect(restoreInputs).toHaveLength(0);
    await click('[data-testid="bot-backup-restore-confirm-button"]');
    await act(async () => {
      await drain();
    });
    expect(restoreInputs[0]).toEqual({
      backupDir: "/tmp/backup-a",
      confirmMaintenanceRestore: true,
    });
  });

  it("opens the automation editor on demand and adds GitHub PR watches from Automations", async () => {
    const upsertInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        automationsList: async () => ({
          ok: true,
          value: { automations: [automationFixture()] },
        }),
        automationsListRuns: async () => ({ ok: true, value: { runs: [] } }),
        proactiveGet: async () => ({ ok: true, value: proactiveSettingsFixture() }),
        automationsUpsert: async (input) => {
          upsertInputs.push(input);
          return {
            ok: true,
            value: {
              automation: automationFixture({ name: input.title, schedule: "event:github" }),
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        automations: [automationFixture()],
        proactive: proactiveSettingsFixture(),
      },
    });
    const LiveAutomations = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(AutomationsPanel, { controller, botId: BOT_ID });
    };
    await mount(createElement(LiveAutomations));
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-automation-editor"]')).toBeNull();
    await click('[data-testid="bot-automation-new"]');
    expect(document.querySelector('[data-testid="bot-automation-editor"]')).not.toBeNull();
    for (const kind of [
      "daily",
      "weekdays",
      "weekly",
      "monthly",
      "hourly",
      "event",
      "once",
      "custom",
    ]) {
      expect(
        document.querySelector(`[data-testid="bot-automation-schedule-preset-${kind}"]`),
      ).not.toBeNull();
    }
    expect(
      document.querySelector('[data-testid="bot-automation-schedule-timezone"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-automation-schedule-advanced"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("Monthly");
    expect(document.body.textContent).toContain("Cron");
    await click('[data-testid="bot-automation-more-auto-1"]');
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-automation-edit-auto-1"]');
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-automation-title"]')?.value,
    ).toBe("Daily triage");
    await click('[data-testid="bot-automation-submit"]');
    await act(async () => {
      await drain();
    });

    expect(document.querySelector('[data-testid="bot-pr-watch-add-form"]')).toBeNull();
    await click('[data-testid="bot-pr-watch-add-toggle"]');
    expect(document.querySelector('[data-testid="bot-pr-watch-add-form"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-pr-watch-add-cancel"]')).not.toBeNull();
    await click('[data-testid="bot-pr-watch-add-cancel"]');
    expect(document.querySelector('[data-testid="bot-pr-watch-add-form"]')).toBeNull();
    await click('[data-testid="bot-pr-watch-add-toggle"]');
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-pr-watch-repo"]')!,
      "owner/repo",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-pr-watch-branch"]')!,
      "main",
    );
    await click('[data-testid="bot-pr-watch-add"]');
    await act(async () => {
      await drain();
    });
    expect(upsertInputs.at(-1)).toMatchObject({
      title: "PR watch: owner/repo",
      prompt: "Watch owner/repo on main for pr.changed and report when something needs attention.",
      schedule: "event:github",
      timeZone: defaultAutomationTimeZone(),
      status: "active",
    });
  });

  it("lists supported connector apps first and opens an app-specific add flow", async () => {
    const connectInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({
          ok: true,
          value: { accounts: [connectorFixture()] },
        }),
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          return {
            ok: true,
            value: { account: connectorFixture({ accountId: "tg-2", platform: "telegram" }) },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        connectors: [connectorFixture()],
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-connectors-panel"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-acct-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-apps"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-pr-watches"]')).toBeNull();

    await click('[data-testid="bot-connectors-add"]');
    const catalog = document.querySelector('[data-testid="bot-app-catalog"]');
    expect(catalog).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-catalog-channels"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-telegram"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-lark"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-discord"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-mcp-catalog"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-custom-url"]')).not.toBeNull();
    for (const platform of ["telegram", "lark", "slack", "discord"]) {
      expect(
        document.querySelector(`[data-testid="bot-connector-add-${platform}"]`),
      ).not.toBeNull();
    }
    const channelsHtml =
      document.querySelector('[data-testid="bot-app-catalog-channels"]')?.innerHTML ?? "";
    expect(channelsHtml.indexOf("bot-connector-app-telegram")).toBeGreaterThan(-1);
    expect(channelsHtml.indexOf("bot-connector-app-telegram")).toBeLessThan(
      channelsHtml.indexOf("bot-connector-app-lark"),
    );
    expect(channelsHtml.indexOf("bot-connector-app-lark")).toBeLessThan(
      channelsHtml.indexOf("bot-connector-app-slack"),
    );
    expect(channelsHtml.indexOf("bot-connector-app-slack")).toBeLessThan(
      channelsHtml.indexOf("bot-connector-app-discord"),
    );
    expect(
      document.querySelector('[data-testid="bot-connector-app-slack"]')?.textContent,
    ).toContain("Slack Socket Mode");
    expect(
      document.querySelector('[data-testid="bot-connector-app-discord"]')?.textContent,
    ).toContain("Discord Gateway");
    expect(document.querySelector('[data-testid="bot-pr-watches"]')).toBeNull();

    await click('[data-testid="bot-connector-add-lark"]');
    expect(
      document
        .querySelector('[data-testid="bot-connector-add-flow"]')
        ?.getAttribute("data-platform"),
    ).toBe("lark");
    const connectorBackButtons = document.querySelectorAll('[data-testid="bot-connector-back"]');
    expect(connectorBackButtons).toHaveLength(1);
    expect(connectorBackButtons[0]?.textContent?.trim()).toBe("Connectors");
    expect(document.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    await click('[data-testid="bot-lark-qr-manual"]');
    expect(document.querySelector('[data-testid="bot-connector-lark-app-id"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-lark-app-secret"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-lark-verification"]')).toBeNull();
    await click('[data-testid="bot-lark-mode-webhook"]');
    expect(
      document.querySelector('[data-testid="bot-connector-lark-verification"]'),
    ).not.toBeNull();
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "lark-1",
    );
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-webhook-hint"]')?.value,
    ).toContain("/bot-connectors/lark/webhook/lark-1");
    await click('[data-testid="bot-connector-back"]');
    await clickDialogButton("Cancel");
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')?.value,
    ).toBe("lark-1");
    await click('[data-testid="bot-connector-back"]');
    await clickDialogButton("Confirm");
    expect(document.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();

    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-telegram"]');
    expect(document.querySelector('[data-testid="bot-telegram-walkthrough"]')).not.toBeNull();
    expect(document.body.textContent).toContain("@BotFather");
    expect(document.body.textContent).toContain("/newbot");
    expect(document.querySelector('[data-testid="bot-connector-token"]')).toBeNull();
    await click('[data-testid="bot-telegram-continue"]');
    const token = document.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]');
    expect(token?.type).toBe("password");
    expect(token?.autocomplete).toBe("off");
    expect(document.body.textContent).toContain("Create a bot with @BotFather");
    expect(document.querySelector('[data-testid="bot-connector-advanced"]')).not.toBeNull();
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "tg-2",
    );
    await setInputElement(token!, "write-only-secret-token");
    await click('[data-testid="bot-connector-reset"]');
    await clickDialogButton("Cancel");
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]')?.value,
    ).toBe("write-only-secret-token");
    await click('[data-testid="bot-connector-reset"]');
    await clickDialogButton("Confirm");
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]')?.value,
    ).toBe("");
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "tg-2",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]')!,
      "write-only-secret-token",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-pairing-code"]')!,
      "PAIR-1234",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-allowed-senders"]')!,
      "111, 222",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[0]).toMatchObject({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "tg-2",
      pairingCode: "PAIR-1234",
      allowedSenderIds: ["111", "222"],
      credentials: { botToken: "write-only-secret-token" },
    });
    expect(document.querySelector('[data-testid="bot-telegram-pairing"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Pair your Telegram account");
    expect(document.body.textContent).toContain("PAIR-1234");
    expect(document.body.textContent).toContain("111, 222");
    expect(document.body.textContent).toContain("first Telegram account");
    expect(document.body.textContent).not.toContain("write-only-secret-token");
    await click('[data-testid="bot-telegram-done"]');
    expect(document.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-connectors-panel"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
  });

  it("keeps chat connectors searchable while MCP apps and Custom URL open from the catalog", async () => {
    const openedConnectors: string[] = [];
    let customOpened = 0;
    let mcpCatalogOpened = 0;
    await mount(
      createElement(BotAppCatalogView, {
        accounts: [
          connectorFixture(),
          connectorFixture({
            accountId: "lark-1",
            platform: "lark",
            displayName: "Lark Bot",
            status: "disconnected",
          }),
        ],
        busy: null,
        scope: { kind: "environment", label: "Studio Mac" },
        mcpAvailable: true,
        onOpenConnector: (platform) => openedConnectors.push(platform),
        onAddCustomUrl: () => {
          customOpened += 1;
        },
        onOpenMcpCatalog: () => {
          mcpCatalogOpened += 1;
        },
      }),
    );
    const catalog = document.querySelector('[data-testid="bot-app-catalog"]');
    expect(catalog).not.toBeNull();
    expect(catalog?.textContent).not.toContain("every agent in Studio Mac gets this server");
    expect(catalog?.querySelector('[data-testid="bot-app-catalog-channels"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-telegram"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-connector-app-telegram"]')?.textContent,
    ).toContain("1 connected");
    expect(document.querySelector('[data-testid="bot-connector-app-lark"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-discord"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-mcp-catalog"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-custom-url"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-sentry"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-pr-watches"]')).toBeNull();

    const search = () =>
      document.querySelector<HTMLInputElement>('input[aria-label="Search apps"]');
    await setInputElement(search()!, "slack");
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-telegram"]')).toBeNull();

    const categoryButton = (label: string) =>
      [...(catalog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
        (button) => button.textContent?.trim() === label,
      );
    await act(async () => {
      categoryButton("Chat connectors")?.click();
    });
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-custom-url"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-app-mcp-catalog"]')).toBeNull();
    await setInputElement(search()!, "missing");
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-app-catalog-empty"]')?.textContent).toContain(
      "No matches",
    );
    await setInputElement(search()!, "");
    expect(document.querySelector('[data-testid="bot-connector-app-telegram"]')).not.toBeNull();

    await act(async () => {
      categoryButton("MCP apps")?.click();
    });
    expect(document.querySelector('[data-testid="bot-connector-app-telegram"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-app-mcp-catalog"]')?.textContent).toContain(
      "Browse",
    );
    expect(document.querySelector('[data-testid="bot-app-custom-url"]')?.textContent).toContain(
      "Set up",
    );

    await act(async () => {
      categoryButton("All")?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="bot-app-mcp-catalog"]')?.click();
    });
    expect(mcpCatalogOpened).toBe(1);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="bot-app-custom-url"]')?.click();
    });
    expect(customOpened).toBe(1);
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="bot-connector-add-telegram"]')
        ?.click();
    });
    expect(openedConnectors).toEqual(["telegram"]);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="bot-connector-add-lark"]')?.click();
    });
    expect(openedConnectors).toEqual(["telegram", "lark"]);
  });

  it("passes the Bot's environment scope to the native MCP server dialog", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    seedSelectedBot();
    useBotsStore.setState({
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "mac-mini",
        },
      ],
    });
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "Environment scope: every agent in Studio Mac gets this server.",
    );

    await click('[data-testid="bot-connectors-add"]');
    const botCatalog = document.querySelector('[data-testid="bot-app-catalog"]');
    expect(botCatalog).not.toBeNull();
    const botDialog = botCatalog?.closest<HTMLElement>('[data-slot="dialog-popup"]');
    expect(botDialog).not.toBeNull();
    const description = botDialog?.querySelector<HTMLElement>('[data-slot="dialog-description"]');
    expect(description?.textContent).toContain("Environment only");
    expect(description?.textContent).toContain("Shared sign-in");
    expect(description?.textContent).not.toContain("Environment scope:");
    expect(description?.textContent).not.toContain("Sign-ins are shared");
    expect(botDialog?.querySelector('button[aria-label="Shared sign-in"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-slack"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-app-discord"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-mcp-catalog"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-app-custom-url"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Scan QR");
    expect(document.querySelector('[data-testid="bot-pr-watches"]')).toBeNull();

    await click('[data-testid="bot-app-mcp-catalog"]');
    await act(async () => {
      await drain();
    });
    const dialog = [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-popup"]')].find(
      (candidate) => candidate.textContent?.includes("Add an MCP server"),
    );
    expect(dialog).not.toBeUndefined();
    expect(dialog?.textContent).toContain("Add an MCP server");
    expect(dialog?.textContent).toContain(
      "Environment scope: every agent in Studio Mac gets this server.",
    );
    expect(dialog?.textContent).toContain("shared by server name and address");
    expect(dialog?.textContent).toContain("Search channels and send messages");
    expect(dialog?.textContent).toContain("Linear");
    expect(dialog?.textContent).toContain("Vercel");
    expect(
      dialog?.querySelector<HTMLInputElement>('input[aria-label="Search MCP servers"]'),
    ).not.toBeNull();
  });

  it("creates a Bot once when first-chat preparation fails and retries only the chat", async () => {
    let createCalls = 0;
    let openCalls = 0;
    const createBot = async () => {
      createCalls += 1;
      return {
        ok: true as const,
        value: {
          bot: botRecord(),
          homeChat: chatFixture({ locationState: "failed" }),
          skills: [],
        },
      };
    };
    const first = await submitBotCreateOnce(
      { name: "Alpha" },
      {
        createdBotId: null,
        createBot,
        openBotHome: async () => {
          openCalls += 1;
          return { kind: "error", message: "chat failed" };
        },
        createdChatErrorMessage: (message) => `Bot created. ${message}`,
      },
    );
    expect(first).toEqual({ ok: false, botId: BOT_ID, message: "Bot created. chat failed" });
    expect(createCalls).toBe(1);
    expect(openCalls).toBe(1);

    const retry = await submitBotCreateOnce(
      { name: "Alpha" },
      {
        createdBotId: first.botId,
        createBot,
        openBotHome: async () => {
          openCalls += 1;
          return { kind: "ready", threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID) };
        },
        createdChatErrorMessage: (message) => `Bot created. ${message}`,
      },
    );
    expect(retry.ok).toBe(true);
    expect(createCalls).toBe(1);
    expect(openCalls).toBe(2);
  });

  it("wires Lark QR start, poll and cancel to the selected environment and cancels on scope change", async () => {
    const calls: Array<{ readonly method: string; readonly env: string; readonly input: unknown }> =
      [];
    let pollStatus: "pending" | "pending_enable" = "pending";
    const qrAccount = connectorFixture({
      accountId: "lark-qr",
      platform: "lark",
      externalAccountId: "cli_qr_1",
      displayName: "QR Lark",
      status: "paired",
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "disconnected",
        appEnabled: false,
        groupMsgStatus: "pending_admin",
        botName: "QR Lark",
      },
    });
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsLarkStartQr: async (input) => {
          calls.push({ method: "start", env: String(environmentId), input });
          return {
            ok: true,
            value: {
              sessionId: "session-1",
              verificationUriComplete:
                "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH",
              intervalSec: 1,
              expiresAt: 1_700_000_060_000,
              expiresInSec: 60,
              region: input.region,
            },
          };
        },
        connectorsLarkPollQr: async (input) => {
          calls.push({ method: "poll", env: String(environmentId), input });
          return pollStatus === "pending"
            ? {
                ok: true,
                value: { status: "pending", region: "feishu", nextIntervalSec: 1 },
              }
            : {
                ok: true,
                value: { status: "pending_enable", account: qrAccount },
              };
        },
        connectorsLarkCancelQr: async (input) => {
          calls.push({ method: "cancel", env: String(environmentId), input });
          return { ok: true, value: { cancelled: true } };
        },
      }),
    );
    seedSelectedBot();
    const started = await useBotsStore.getState().startLarkQr({
      botId: BOT_ID,
      region: "lark",
      accountId: "lark-1",
      displayName: "Team bot",
      botName: "Alpha",
      botDesc: "Ask Alpha",
    });
    expect(started).toMatchObject({ ok: true, value: { sessionId: "session-1", region: "lark" } });
    expect(calls[0]).toEqual({
      method: "start",
      env: String(ENVIRONMENT_ID),
      input: {
        botId: BOT_ID,
        region: "lark",
        accountId: "lark-1",
        displayName: "Team bot",
        botName: "Alpha",
        botDesc: "Ask Alpha",
      },
    });
    const pending = await useBotsStore.getState().pollLarkQr({ sessionId: "session-1" });
    expect(pending).toMatchObject({ ok: true, value: { status: "pending" } });
    pollStatus = "pending_enable";
    const settled = await useBotsStore.getState().pollLarkQr({ sessionId: "session-1" });
    expect(settled).toMatchObject({ ok: true, value: { status: "pending_enable" } });
    expect(useBotsStore.getState().controller.connectors).toContainEqual(
      expect.objectContaining({ accountId: "lark-qr", status: "paired" }),
    );

    // A scope change cancels the QR registration on the environment that owns it.
    const restarted = await useBotsStore.getState().startLarkQr({
      botId: BOT_ID,
      region: "feishu",
      botName: "Alpha",
    });
    expect(restarted).toMatchObject({ ok: true });
    await useBotsStore.getState().selectBot(OTHER_BOT_ID);
    expect(calls).toContainEqual({
      method: "cancel",
      env: String(ENVIRONMENT_ID),
      input: { sessionId: "session-1" },
    });
    // A late cancel from the dismissed QR surface is answered locally without a second RPC.
    const cancelCount = calls.filter((call) => call.method === "cancel").length;
    const lateCancel = await useBotsStore.getState().cancelLarkQr({ sessionId: "session-1" });
    expect(lateCancel).toEqual({ ok: true, value: { cancelled: false } });
    expect(calls.filter((call) => call.method === "cancel")).toHaveLength(cancelCount);

    // Capability loss wakes the same cancellation path.
    seedSelectedBot();
    const onCapableHost = await useBotsStore.getState().startLarkQr({
      botId: BOT_ID,
      region: "feishu",
      botName: "Alpha",
    });
    expect(onCapableHost).toMatchObject({ ok: true });
    useBotsStore.getState().setBotCapableEnvironments([]);
    expect(calls.filter((call) => call.method === "cancel")).toHaveLength(cancelCount + 1);
  });

  it("opens Lark QR by default and sends manual long-connection or legacy webhook payloads", async () => {
    const connectInputs: unknown[] = [];
    const startInputs: unknown[] = [];
    const cancelInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        connectorsLarkStartQr: async (input) => {
          startInputs.push(input);
          return {
            ok: true,
            value: {
              sessionId: "session-ui",
              verificationUriComplete:
                "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH",
              intervalSec: 1,
              expiresAt: 1_700_000_060_000,
              expiresInSec: 60,
              region: input.region,
            },
          };
        },
        connectorsLarkPollQr: async () => ({
          ok: true,
          value: { status: "pending", region: "feishu", nextIntervalSec: 1 },
        }),
        connectorsLarkCancelQr: async (input) => {
          cancelInputs.push(input);
          return { ok: true, value: { cancelled: true } };
        },
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          return {
            ok: true,
            value: {
              account: connectorFixture({
                accountId: input.accountId,
                platform: "lark",
                externalAccountId: "cli_lark",
              }),
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        connectors: [],
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });

    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-lark"]');
    expect(document.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    await click('[data-testid="bot-lark-qr-start"]');
    await act(async () => {
      await drain();
    });
    expect(startInputs[0]).toEqual({ botId: BOT_ID, region: "feishu", botName: "Alpha" });
    expect(document.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-lark-qr-open"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-lark-qr-copy"]')).not.toBeNull();
    await click('[data-testid="bot-lark-qr-manual"]');
    expect(cancelInputs[0]).toEqual({ sessionId: "session-ui" });

    // Manual long connection: region + app credentials, no legacy verification token.
    expect(document.querySelector('[data-testid="bot-connector-lark-verification"]')).toBeNull();
    await click('[data-testid="bot-lark-region-lark"]');
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "lark-long",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-app-id"]')!,
      "cli_lark_123",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-app-secret"]')!,
      "lark-app-secret",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[0]).toEqual({
      botId: BOT_ID,
      platform: "lark",
      accountId: "lark-long",
      region: "lark",
      connectionMode: "long_connection",
      credentials: { appId: "cli_lark_123", appSecret: "lark-app-secret" },
    });
    expect(document.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();

    // Legacy webhook retains verification token + signing secret and the webhook URL.
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-lark"]');
    await click('[data-testid="bot-lark-qr-manual"]');
    await click('[data-testid="bot-lark-mode-webhook"]');
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "lark-hook",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-app-id"]')!,
      "cli_hook_123",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-app-secret"]')!,
      "hook-secret",
    );
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-verification"]')!,
      "verify-token",
    );
    await act(async () => {
      document.querySelector<HTMLDetailsElement>('[data-testid="bot-connector-advanced"]')!.open =
        true;
    });
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-lark-signing"]')!,
      "signing-secret",
    );
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="bot-connector-webhook-hint"]')?.value,
    ).toContain("/bot-connectors/lark/webhook/lark-hook");
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[1]).toEqual({
      botId: BOT_ID,
      platform: "lark",
      accountId: "lark-hook",
      region: "feishu",
      connectionMode: "webhook",
      credentials: {
        appId: "cli_hook_123",
        appSecret: "hook-secret",
        verificationToken: "verify-token",
        signingSecret: "signing-secret",
      },
    });
  });

  it("falls back to legacy manual Lark webhook setup when QR is unknown on an older host", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        connectorsLarkStartQr: async () => ({
          ok: false,
          error: { kind: "unknown", message: "Unknown method: bots.connectors.lark.startQr" },
        }),
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        connectors: [],
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-lark"]');
    await click('[data-testid="bot-lark-qr-start"]');
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-lark-qr-error"]')).not.toBeNull();
    await click('[data-testid="bot-lark-qr-manual"]');
    expect(
      document.querySelector('[data-testid="bot-connector-lark-verification"]'),
    ).not.toBeNull();
  });

  it("presents pending Lark approval, live runtime state and Slack/Discord status without false connected labels", () => {
    const larkBase = connectorFixture({ platform: "lark", accountId: "lark-1" });
    expect(
      botConnectorAccountPresentation({
        ...larkBase,
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "connected",
          appEnabled: false,
          groupMsgStatus: "pending_admin",
        },
      }),
    ).toMatchObject({ kind: "pending_enable", label: "Admin must enable", connected: false });
    expect(
      botConnectorAccountPresentation({
        ...larkBase,
        lark: {
          region: "lark",
          connectionMode: "long_connection",
          wsState: "failed",
          wsFailureReason: "auth_error",
          appEnabled: true,
          groupMsgStatus: "pending_admin",
        },
      }),
    ).toMatchObject({ kind: "pending_admin", label: "Needs approval", connected: false });
    const failedLark = botConnectorAccountPresentation({
      ...larkBase,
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
    });
    expect(failedLark).toMatchObject({
      kind: "failed",
      label: "Needs attention",
      connected: false,
    });
    expect(failedLark.details.join(" ")).toContain("Feishu · Long connection");
    expect(failedLark.details.join(" ")).toContain("Live connection: Failed");
    expect(failedLark.details.join(" ")).toContain("Sign-in failed");
    expect(failedLark.details.join(" ")).toContain("Allowed senders: ou_1");
    expect(
      botConnectorAccountPresentation({
        ...larkBase,
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "connected",
          appEnabled: true,
          groupMsgStatus: "active",
          canSendReplies: true,
        },
      }),
    ).toMatchObject({ kind: "connected", label: "Connected", connected: true });
    expect(
      botConnectorAccountPresentation({
        ...larkBase,
        lark: {
          region: "feishu",
          connectionMode: "webhook",
          wsState: "disconnected",
        },
        status: "configured",
      }),
    ).toMatchObject({ kind: "configured", label: "Configured", connected: false });

    const slack = botConnectorAccountPresentation({
      ...connectorFixture({ platform: "slack", accountId: "slack-1" }),
      config: {
        ownerExternalId: "UOWNER",
        allowedSenderIds: ["U1"],
        allowedChannelIds: ["C1"],
      },
      slack: {
        state: "reconnecting",
        reconnectAttempts: 3,
        nextRetryDelayMs: 2_000,
        lastError: "socket closed",
        lastDisconnectReason: "network",
        appTokenConfigured: true,
        botTokenConfigured: true,
      },
    });
    expect(slack).toMatchObject({ kind: "reconnecting", label: "Reconnecting", connected: false });
    expect(slack.details.join(" ")).toContain("Reconnect attempts: 3");
    expect(slack.details.join(" ")).toContain("Next retry in 2s");
    expect(slack.details.join(" ")).toContain("Last error: socket closed");
    expect(slack.details.join(" ")).toContain("Owner paired: UOWNER");
    expect(slack.details.join(" ")).toContain("Allowed channels: C1");
    const discord = botConnectorAccountPresentation({
      ...connectorFixture({ platform: "discord", accountId: "discord-1" }),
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
        botUserId: "BOTUSER",
        botTokenConfigured: true,
      },
    });
    expect(discord).toMatchObject({ kind: "connected", label: "Connected", connected: true });
    expect(discord.details.join(" ")).toContain("Allowed guilds: G1");
    expect(discord.details.join(" ")).toContain("Direct messages disabled");
    expect(discord.details.join(" ")).toContain("Session resumable");
    // Older hosts omit runtime metadata: Slack/Discord are never treated as connected from a
    // bare paired status, while legacy Lark webhook accounts keep their fallback.
    expect(
      botConnectorAccountPresentation({
        ...connectorFixture({ platform: "slack", accountId: "old-slack" }),
        status: "paired",
      }),
    ).toMatchObject({ kind: "unavailable", connected: false });
    expect(
      botConnectorAccountPresentation({
        ...connectorFixture({ platform: "discord", accountId: "old-discord" }),
        status: "paired",
      }),
    ).toMatchObject({ kind: "unavailable", connected: false });
    expect(
      botConnectorAccountPresentation({
        ...connectorFixture({ platform: "lark", accountId: "old-lark" }),
        status: "paired",
      }),
    ).toMatchObject({ kind: "connected", connected: true });
    const html = renderToStaticMarkup(
      createElement(ConnectorsPanel, {
        controller: {
          ...createInitialBotsControllerState(),
          environmentId: ENVIRONMENT_ID,
          selectedBotId: BOT_ID,
          selectedBot: botRecord(),
          connectors: [
            {
              ...larkBase,
              accountId: "lark-pending",
              lark: {
                region: "feishu",
                connectionMode: "long_connection",
                wsState: "connected",
                appEnabled: false,
                groupMsgStatus: "pending_admin",
              },
            },
            {
              ...connectorFixture({ platform: "slack", accountId: "slack-retry" }),
              slack: {
                state: "reconnecting",
                reconnectAttempts: 2,
                nextRetryDelayMs: 4_000,
                lastError: "socket closed",
                appTokenConfigured: true,
                botTokenConfigured: true,
              },
            },
          ],
        },
        botId: BOT_ID,
      }),
    );
    expect(html).toContain("Admin must enable");
    expect(html).toContain("Reconnecting");
    expect(html).toContain("Reconnect attempts: 2");
    expect(html).toContain('data-testid="bot-connector-lark-pending"');
    expect(html).toContain('data-testid="bot-connector-slack-retry"');
    expect(html).not.toContain("1 connected");
  });

  it("adds guided Slack Socket Mode and Discord Gateway setup with write-only secrets cleared on discard", async () => {
    const connectInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          return {
            ok: true,
            value: {
              account: connectorFixture({
                accountId: input.accountId,
                platform: input.platform,
                externalAccountId: input.accountId,
              }),
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        connectors: [],
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(panelRoot.querySelector('[data-testid="bot-app-catalog"]')).toBeNull();
    await click('[data-testid="bot-connectors-add"]');
    const catalog = document.querySelector('[data-testid="bot-app-catalog"]');
    expect(catalog?.textContent).toContain("Slack Socket Mode");
    expect(catalog?.textContent).toContain("Discord Gateway");
    expect(catalog?.querySelector('[data-testid="bot-app-mcp-catalog"]')).not.toBeNull();

    await click('[data-testid="bot-connector-add-slack"]');
    const slackSetup = panelRoot.querySelector('[data-testid="bot-slack-setup"]');
    expect(slackSetup?.textContent).toContain("connections:write");
    expect(slackSetup?.textContent).toContain("app_mentions:read");
    expect(slackSetup?.textContent).toContain("message.im");
    expect(slackSetup?.textContent).toContain("Local Slack");
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      " slack-local ",
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-app-token"]')!,
      "xapp-write-only",
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-bot-token"]')!,
      "xoxb-write-only",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[0]).toEqual({
      botId: BOT_ID,
      platform: "slack",
      accountId: "slack-local",
      credentials: { appToken: "xapp-write-only", botToken: "xoxb-write-only" },
    });
    expect(panelRoot.textContent).not.toContain("xapp-write-only");
    expect(panelRoot.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();

    // Confirmed discard wipes a retyped Slack app token from memory.
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-slack"]');
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-app-token"]')!,
      "xapp-discard-secret",
    );
    await click('[data-testid="bot-connector-back"]');
    await clickDialogButton("Confirm");
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-slack"]');
    expect(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-app-token"]')
        ?.value,
    ).toBe("");
    await click('[data-testid="bot-connector-back"]');

    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-discord"]');
    const discordSetup = panelRoot.querySelector('[data-testid="bot-discord-setup"]');
    expect(discordSetup?.textContent).toContain("Message Content Intent");
    expect(discordSetup?.textContent).toContain("GUILDS");
    expect(discordSetup?.textContent).toContain("Send Messages in Threads");
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "discord-local",
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-discord-bot-token"]')!,
      "discord-write-only",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[1]).toEqual({
      botId: BOT_ID,
      platform: "discord",
      accountId: "discord-local",
      credentials: { botToken: "discord-write-only" },
    });
    expect(panelRoot.textContent).not.toContain("discord-write-only");
  });

  it("validates Telegram tokens, requires explicit webhook deletion opt-in and supports old-host fallback", async () => {
    const connectInputs: unknown[] = [];
    const setupInputs: unknown[] = [];
    let setupBehavior: "conflict" | "ready" = "conflict";
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        connectorsTelegramSetup: async (input) => {
          setupInputs.push(input);
          if (input.deleteExistingWebhook === true) setupBehavior = "ready";
          return setupBehavior === "conflict"
            ? {
                ok: true,
                value: {
                  status: "webhook_conflict",
                  bot: { id: "42", username: "my_telegram_bot", firstName: "My Bot" },
                  webhookUrl: "https://old.example.test/hook",
                },
              }
            : {
                ok: true,
                value: {
                  status: "ready",
                  bot: { id: "42", username: "my_telegram_bot", firstName: "My Bot" },
                  webhook: { url: "" },
                  deletedExistingWebhook: input.deleteExistingWebhook === true,
                },
              };
        },
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          return {
            ok: true,
            value: {
              account: connectorFixture({
                accountId: input.accountId,
                platform: "telegram",
                externalAccountId: input.accountId,
              }),
            },
          };
        },
      }),
    );
    seedSelectedBot();
    const base = useBotsStore.getState().controller;
    useBotsStore.setState({
      controller: {
        ...base,
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        connectors: [],
      },
    });
    const LiveConnectors = () => {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ConnectorsPanel, { controller, botId: BOT_ID });
    };
    const panelRoot = await mount(
      createElement(
        Fragment,
        null,
        createElement(LiveConnectors),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-telegram"]');
    await click('[data-testid="bot-telegram-continue"]');
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "tg-validate",
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]')!,
      "telegram-write-only-token",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(setupInputs[0]).toEqual({ botToken: "telegram-write-only-token" });
    expect(connectInputs).toHaveLength(0);
    expect(panelRoot.textContent).toContain("https://old.example.test/hook");
    const deleteButton = panelRoot.querySelector<HTMLButtonElement>(
      '[data-testid="bot-telegram-delete-webhook"]',
    )!;
    expect(deleteButton.disabled).toBe(true);
    await click('[data-testid="bot-telegram-webhook-optin"]');
    await click('[data-testid="bot-telegram-delete-webhook"]');
    await act(async () => {
      await drain();
    });
    expect(setupInputs[1]).toEqual({
      botToken: "telegram-write-only-token",
      deleteExistingWebhook: true,
    });
    expect(connectInputs[0]).toMatchObject({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "tg-validate",
      credentials: { botToken: "telegram-write-only-token" },
    });
    expect(panelRoot.querySelector('[data-testid="bot-telegram-pairing"]')).not.toBeNull();
    await click('[data-testid="bot-telegram-done"]');

    // Old host without the setup RPC falls back to the normal connect path, never deleting a webhook.
    await click('[data-testid="bot-connectors-add"]');
    await click('[data-testid="bot-connector-add-telegram"]');
    await click('[data-testid="bot-telegram-continue"]');
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({ connectors: [] }),
        }),
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        connectorsTelegramSetup: async () => ({
          ok: false,
          error: { kind: "unknown", message: "Unknown method: bots.connectors.telegram.setup" },
        }),
        connectorsConnect: async (input) => {
          connectInputs.push(input);
          return {
            ok: true,
            value: {
              account: connectorFixture({
                accountId: input.accountId,
                platform: "telegram",
                externalAccountId: input.accountId,
              }),
            },
          };
        },
      }),
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')!,
      "tg-old-host",
    );
    await setInputElement(
      panelRoot.querySelector<HTMLInputElement>('[data-testid="bot-connector-token"]')!,
      "old-host-token",
    );
    await click('[data-testid="bot-connector-submit"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs).toHaveLength(1);
    expect(
      panelRoot.querySelector('[data-testid="bot-telegram-validation-unavailable"]'),
    ).not.toBeNull();
    await click('[data-testid="bot-telegram-connect-without-validation"]');
    await act(async () => {
      await drain();
    });
    expect(connectInputs[1]).toMatchObject({
      botId: BOT_ID,
      platform: "telegram",
      accountId: "tg-old-host",
      credentials: { botToken: "old-host-token" },
    });
  });

  it("creates a group room at its initial topic, retries with the same intent id, and skips legacy thread.new", async () => {
    const createInputs: Array<Parameters<BotRpcInvoker["groupsCreate"]>[0]> = [];
    const threadInputs: Array<Record<string, unknown>> = [];
    const createdGroup = groupFixture({ id: "room-atomic", name: "Ops Room" });
    const createdThread = groupThreadFixture({
      groupId: "room-atomic",
      id: "thread-general",
      title: "General",
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot: botRecord(),
                now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
              },
            ],
          },
        }),
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        groupsCreate: async (input) => {
          createInputs.push(input);
          if (createInputs.length === 1) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return { ok: true, value: { group: createdGroup, initialThread: createdThread } };
        },
        groupsThreadNew: async (input) => {
          threadInputs.push({ ...input });
          return { ok: true, value: { thread: createdThread } };
        },
      }),
    );
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "server",
        },
      ],
      aggregatedBots: [],
    });
    const onOpenRoom = vi.fn();
    await mount(createElement(BotGroupsDirectoryPage, { initiallyCreate: true, onOpenRoom }));
    await act(async () => {
      await drain();
    });
    const nameInput = document.querySelector<HTMLInputElement>(
      '[data-testid="bot-group-name-input"]',
    )!;
    await setInputElement(nameInput, "Ops Room");
    const botOption = document.querySelector<HTMLButtonElement>(
      '[data-testid^="bot-group-bot-option-"]',
    );
    expect(botOption).not.toBeNull();
    await act(async () => {
      botOption?.click();
    });
    await click('[data-testid="bot-group-create-submit"]');
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-group-new-room-error"]')).not.toBeNull();
    expect(createInputs).toHaveLength(1);
    const firstIntentId = createInputs[0]?.id;
    expect(typeof firstIntentId).toBe("string");
    expect(createInputs[0]).toMatchObject({
      initialTopicTitle: "General",
      name: "Ops Room",
      members: [{ botId: String(BOT_ID), machineId: "local", handle: "Alpha" }],
    });
    await click('[data-testid="bot-group-create-submit"]');
    await act(async () => {
      await drain();
    });
    expect(createInputs).toHaveLength(2);
    expect(createInputs[1]?.id).toBe(firstIntentId);
    expect(createInputs[1]?.initialTopicTitle).toBe("General");
    expect(threadInputs).toEqual([]);
    expect(onOpenRoom).toHaveBeenCalledWith({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "room-atomic",
      topicId: "thread-general",
    });
  });

  it("falls back once to thread.new for an older server and keeps retrying only the General topic", async () => {
    const createInputs: Array<Parameters<BotRpcInvoker["groupsCreate"]>[0]> = [];
    const threadInputs: Array<Record<string, unknown>> = [];
    let attempts = 0;
    const createdGroup = groupFixture({ id: "legacy-room", name: "Legacy Room" });
    const createdThread = groupThreadFixture({
      groupId: "legacy-room",
      id: "thread-general",
      title: "General",
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot: botRecord(),
                now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
              },
            ],
          },
        }),
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        groupsCreate: async (input) => {
          createInputs.push(input);
          return { ok: true, value: { group: createdGroup } };
        },
        groupsThreadNew: async (input) => {
          threadInputs.push({ ...input });
          attempts += 1;
          if (attempts === 1) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return { ok: true, value: { thread: createdThread } };
        },
      }),
    );
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "server",
        },
      ],
      aggregatedBots: [],
    });
    const onOpenRoom = vi.fn();
    await mount(createElement(BotGroupsDirectoryPage, { initiallyCreate: true, onOpenRoom }));
    await act(async () => {
      await drain();
    });
    await setInputElement(
      document.querySelector<HTMLInputElement>('[data-testid="bot-group-name-input"]')!,
      "Legacy Room",
    );
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid^="bot-group-bot-option-"]')?.click();
    });
    await click('[data-testid="bot-group-create-submit"]');
    await act(async () => {
      await drain();
    });
    expect(createInputs).toHaveLength(1);
    expect(typeof createInputs[0]?.id).toBe("string");
    expect(createInputs[0]?.initialTopicTitle).toBe("General");
    expect(threadInputs).toEqual([{ groupId: "legacy-room", title: "General" }]);
    expect(document.querySelector('[data-testid="bot-group-topic-error"]')).not.toBeNull();
    expect(onOpenRoom).not.toHaveBeenCalled();
    await click('[data-testid="bot-group-retry-topic"]');
    await act(async () => {
      await drain();
    });
    expect(createInputs).toHaveLength(1);
    expect(threadInputs).toEqual([
      { groupId: "legacy-room", title: "General" },
      { groupId: "legacy-room", title: "General" },
    ]);
    expect(onOpenRoom).toHaveBeenCalledWith({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "legacy-room",
      topicId: "thread-general",
    });
  });
});

describe("group room composer and member mentions", () => {
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const containers: HTMLElement[] = [];
  const originalScrollIntoView = (
    Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }
  ).scrollIntoView;

  const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLElement> => {
    const container = document.createElement("div");
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(element);
    });
    return container;
  };

  const groupMembers = () => [
    {
      groupId: "group-1",
      botId: String(BOT_ID),
      machineId: "local",
      handle: "Alpha",
      sessionId: null,
      mentionKey: String(BOT_ID),
      active: true,
      joinedAt: T0,
      leftAt: null,
    },
    {
      groupId: "group-1",
      botId: String(OTHER_BOT_ID),
      machineId: "local",
      handle: "Beta",
      sessionId: null,
      mentionKey: String(OTHER_BOT_ID),
      active: true,
      joinedAt: T0,
      leftAt: null,
    },
    {
      groupId: "group-1",
      botId: String(BotId.make("bot-3")),
      machineId: "local",
      handle: "Release Bot",
      sessionId: null,
      mentionKey: "@release-bot",
      active: true,
      joinedAt: T0,
      leftAt: null,
    },
  ];

  const seedGroupStore = () => {
    seedBotsTestEnvironment();
    useBotsStore.setState({
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "server",
        },
      ],
      aggregatedBots: [
        {
          environmentId: ENVIRONMENT_ID,
          machineLabel: "Studio Mac",
          connected: true,
          bot: botSummary({ id: BOT_ID, name: "Alpha" }),
        },
        {
          environmentId: ENVIRONMENT_ID,
          machineLabel: "Studio Mac",
          connected: true,
          bot: botSummary({ id: OTHER_BOT_ID, name: "Beta" }),
        },
        {
          environmentId: ENVIRONMENT_ID,
          machineLabel: "Studio Mac",
          connected: true,
          bot: botSummary({ id: BotId.make("bot-3"), name: "Release Bot" }),
        },
      ],
    });
  };

  const emptyMessagesPage = (afterSequence: number) => ({
    ok: true as const,
    value: {
      messages: [],
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      nextAfterSequence: afterSequence,
      latestSequence: afterSequence,
    },
  });

  const typeInto = async (
    textarea: HTMLTextAreaElement,
    value: string,
    cursor = value.length,
  ): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(textarea, value);
      textarea.setSelectionRange(cursor, cursor);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const pressKey = async (textarea: HTMLTextAreaElement, key: string): Promise<void> => {
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      await drain();
    });
  };

  const mentionPicker = () => document.querySelector('[data-testid="bot-group-mention-picker"]');
  const mentionOptions = () => [
    ...document.querySelectorAll<HTMLElement>(
      '[data-testid="bot-group-mention-picker"] [role="option"]',
    ),
  ];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const container of containers.splice(0)) container.remove();
    if (originalScrollIntoView === undefined) {
      delete (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView;
    } else {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
    botGroupDrafts.clear({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "group-1",
      threadId: "group-thread-1",
    });
    botGroupDrafts.clear({
      environmentId: String(ENVIRONMENT_ID),
      groupId: "group-1",
      threadId: "group-thread-2",
    });
  });

  it("keeps the topic selector for multiple topics and shows Stop only while replies are pending", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threads = [
      groupThreadFixture({ id: "group-thread-1", title: "General" }),
      groupThreadFixture({ id: "group-thread-2", title: "Release" }),
    ];
    const pendingMessage = groupMessageFixture({
      id: "m1",
      sequence: 1,
      senderKind: "user",
      senderBotId: null,
      text: "Waiting for Beta",
      targets: [String(OTHER_BOT_ID)],
      turnGeneration: 0,
    });
    let stopCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads, nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) =>
          input.afterSequence === undefined
            ? {
                ok: true,
                value: {
                  messages: [pendingMessage],
                  hasMore: false,
                  hasMoreOlder: false,
                  hasMoreNewer: false,
                  nextAfterSequence: 1,
                  latestSequence: 1,
                },
              }
            : emptyMessagesPage(input.afterSequence),
        groupsRunStop: async () => {
          stopCalls += 1;
          return { ok: true, value: groupRunStopFixture({ turnGeneration: 1 }) };
        },
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotGroupRoomPage, {
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          topicId: "group-thread-1",
          onBack: () => {},
          onSelectTopic,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });

    const selector = document.querySelector('[data-testid="bot-group-topics"]');
    const topicButtons = [...(selector?.querySelectorAll("button") ?? [])];
    await act(async () => {
      topicButtons[1]?.click();
    });
    expect(onSelectTopic).toHaveBeenCalledWith("group-thread-2");

    const stopButton = document.querySelector<HTMLButtonElement>('[data-testid="bot-group-stop"]');
    await act(async () => {
      stopButton?.click();
      await drain();
    });
    expect(stopCalls).toBe(1);
    expect(document.querySelector('[data-testid="bot-group-stop"]')).toBeNull();
  });

  it("keyboard-selects a filtered @mention at the caret, preserves surrounding draft, and retries a failed send with the same draft", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const thread = groupThreadFixture({ title: "General" });
    const sendInputs: Array<{ readonly text: string; readonly clientRequestId?: string }> = [];
    let sendAttempts = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads: [thread], nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) =>
          input.afterSequence === undefined
            ? {
                ok: true,
                value: {
                  messages: [],
                  hasMore: false,
                  hasMoreOlder: false,
                  hasMoreNewer: false,
                  nextAfterSequence: 0,
                  latestSequence: 0,
                },
              }
            : emptyMessagesPage(input.afterSequence),
        groupsMessageSend: async (input) => {
          sendInputs.push({
            text: input.text,
            ...(input.clientRequestId === undefined
              ? {}
              : { clientRequestId: input.clientRequestId }),
          });
          sendAttempts += 1;
          if (sendAttempts === 1) {
            return { ok: false, error: { kind: "unavailable", message: "offline" } };
          }
          return {
            ok: true,
            value: groupRouteFixture({
              message: groupMessageFixture({
                id: "m-sent",
                sequence: 1,
                text: input.text,
                clientRequestId: input.clientRequestId ?? "request-1",
              }),
            }),
          };
        },
      }),
    );
    seedGroupStore();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotGroupRoomPage, {
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          topicId: thread.id,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView = () => {};
    const composerElement = document.querySelector<HTMLElement>(
      '[data-testid="bot-group-composer"]',
    )!;
    composerElement.getBoundingClientRect = () =>
      ({
        x: 100,
        y: 700,
        top: 700,
        left: 100,
        right: 700,
        bottom: 740,
        width: 600,
        height: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    const input = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="bot-group-message-input"]',
    )!;

    await typeInto(input, "Check  then", 6);
    await typeInto(input, "Check @ then", 7);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(3);
    await act(async () => {
      const composingEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(composingEnter, "isComposing", { value: true });
      input.dispatchEvent(composingEnter);
      await drain();
    });
    expect(input.value).toBe("Check @ then");
    expect(mentionPicker()).not.toBeNull();
    await typeInto(input, "Check @Be then", 9);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Beta");

    await pressKey(input, "Escape");
    expect(mentionPicker()).toBeNull();
    await typeInto(input, "Check  then", 6);
    await typeInto(input, "Check @Release B", 16);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Release Bot");
    await pressKey(input, "Enter");
    expect(input.value).toBe("Check @release-bot ");
    expect(mentionPicker()).toBeNull();

    await typeInto(input, "Check @Al", 9);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    await pressKey(input, "Enter");
    expect(input.value).toBe("Check @Alpha ");
    expect(input.selectionStart).toBe("Check @Alpha ".length);
    expect(mentionPicker()).toBeNull();
    // "Alpha bot-1" would match the selected member's name and id without commit protection.
    await typeInto(input, "Check @Alpha bot-1", "Check @Alpha bot-1".length);
    await act(async () => {
      await drain();
    });
    expect(mentionPicker()).toBeNull();
    await pressKey(input, "Enter");
    expect(input.value).toBe("Check @Alpha bot-1");
    expect(input.selectionStart).toBe("Check @Alpha bot-1".length);
    await typeInto(input, "Check @Alpha bot-1 @Be", "Check @Alpha bot-1 @Be".length);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Beta");
    await pressKey(input, "Escape");
    expect(mentionPicker()).toBeNull();

    await typeInto(input, "Check  then", 6);
    await typeInto(input, "Check @ then", 7);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(3);
    await pressKey(input, "ArrowDown");
    expect(mentionOptions()[1]?.getAttribute("aria-selected")).toBe("true");
    await pressKey(input, "Enter");
    expect(input.value).toBe("Check @Beta then");
    expect(input.selectionStart).toBe(12);
    expect(mentionPicker()).toBeNull();

    const sendButton = document.querySelector<HTMLButtonElement>('[data-testid="bot-group-send"]')!;
    await act(async () => {
      sendButton.click();
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-group-send-error"]')).not.toBeNull();
    expect(input.value).toBe("Check @Beta then");
    expect(sendInputs).toHaveLength(1);
    expect(sendInputs[0]?.text).toBe("Check @Beta then");
    const retryButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-group-retry-send"]',
    )!;
    expect(retryButton.disabled).toBe(false);
    await act(async () => {
      retryButton.click();
      await drain();
    });
    expect(sendInputs).toHaveLength(2);
    expect(sendInputs[1]?.text).toBe("Check @Beta then");
    expect(sendInputs[1]?.clientRequestId).toBe(sendInputs[0]?.clientRequestId);
    expect(input.value).toBe("");
    expect(document.querySelector('[data-testid="bot-group-send-error"]')).toBeNull();
  });

  it("restores committed mentions across topic switches and separates mid-draft punctuation while allowing fresh @", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threads = [
      groupThreadFixture({ id: "group-thread-1", title: "General" }),
      groupThreadFixture({ id: "group-thread-2", title: "Release" }),
    ];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({ ok: true, value: { threads, nextCursor: null } }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async () => ({
          ok: true,
          value: {
            messages: [],
            hasMore: false,
            hasMoreOlder: false,
            hasMoreNewer: false,
            nextAfterSequence: 0,
            latestSequence: 0,
          },
        }),
      }),
    );
    seedGroupStore();
    const room = (topicId: string) =>
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotGroupRoomPage, {
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          topicId,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      );
    await mount(room("group-thread-1"));
    await act(async () => {
      await drain();
    });
    const root = roots.at(-1)!;
    (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView = () => {};
    const patchComposerRect = () => {
      const composerElement = document.querySelector<HTMLElement>(
        '[data-testid="bot-group-composer"]',
      )!;
      composerElement.getBoundingClientRect = () =>
        ({
          x: 100,
          y: 700,
          top: 700,
          left: 100,
          right: 700,
          bottom: 740,
          width: 600,
          height: 40,
          toJSON: () => ({}),
        }) as DOMRect;
    };
    patchComposerRect();
    const currentInput = () =>
      document.querySelector<HTMLTextAreaElement>('[data-testid="bot-group-message-input"]')!;
    const input = currentInput();
    await typeInto(input, "@Al");
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    await pressKey(input, "Enter");
    expect(input.value).toBe("@Alpha ");
    await typeInto(input, "@Alpha bot-1");
    await act(async () => {
      await drain();
    });
    expect(input.value).toBe("@Alpha bot-1");
    expect(mentionPicker()).toBeNull();

    await act(async () => {
      root.render(room("group-thread-2"));
      await drain();
    });
    patchComposerRect();
    const secondTopicInput = currentInput();
    expect(secondTopicInput.value).toBe("");
    await typeInto(secondTopicInput, "Other topic draft");
    await act(async () => {
      await drain();
    });

    await act(async () => {
      root.render(room("group-thread-1"));
      await drain();
    });
    patchComposerRect();
    const restoredInput = currentInput();
    expect(restoredInput.value).toBe("@Alpha bot-1");
    expect(mentionPicker()).toBeNull();
    await typeInto(restoredInput, "@Alpha bot-1 @");
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(3);

    await typeInto(restoredInput, "Ping @Be(ops)", 8);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Beta");
    await pressKey(restoredInput, "Enter");
    expect(restoredInput.value).toBe("Ping @Beta (ops)");
    expect(restoredInput.selectionStart).toBe("Ping @Beta ".length);
    expect(mentionPicker()).toBeNull();

    await typeInto(restoredInput, 'Ping @Al"quoted"', 8);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Alpha");
    await pressKey(restoredInput, "Enter");
    expect(restoredInput.value).toBe('Ping @Alpha "quoted"');
    expect(restoredInput.selectionStart).toBe("Ping @Alpha ".length);

    await typeInto(restoredInput, "请@Be(ops)", 4);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Beta");
    await pressKey(restoredInput, "Enter");
    expect(restoredInput.value).toBe("请 @Beta (ops)");
    expect(restoredInput.selectionStart).toBe("请 @Beta ".length);

    await typeInto(restoredInput, "é@Al then", 4);
    await act(async () => {
      await drain();
    });
    expect(mentionOptions()).toHaveLength(1);
    expect(mentionOptions()[0]?.getAttribute("aria-label")).toBe("Mention Alpha");
    await pressKey(restoredInput, "Enter");
    expect(restoredInput.value).toBe("é @Alpha then");
    expect(restoredInput.selectionStart).toBe("é @Alpha ".length);
  });

  it("keeps a later draft edit when the sent text clears and joins a double send", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const thread = groupThreadFixture({ title: "General" });
    const deferred = Promise.withResolvers<BotGroupRouteView>();
    let sendCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads: [thread], nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async () => ({
          ok: true,
          value: {
            messages: [],
            hasMore: false,
            hasMoreOlder: false,
            hasMoreNewer: false,
            nextAfterSequence: 0,
            latestSequence: 0,
          },
        }),
        groupsMessageSend: async () => {
          sendCalls += 1;
          return { ok: true, value: await deferred.promise };
        },
      }),
    );
    seedGroupStore();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotGroupRoomPage, {
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          topicId: thread.id,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    const input = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="bot-group-message-input"]',
    )!;
    await typeInto(input, "Initial draft");
    const sendButton = document.querySelector<HTMLButtonElement>('[data-testid="bot-group-send"]')!;
    await act(async () => {
      sendButton.click();
      sendButton.click();
    });
    expect(sendCalls).toBe(1);
    botGroupDrafts.setText(
      { environmentId: String(ENVIRONMENT_ID), groupId: "group-1", threadId: "group-thread-1" },
      "Later edit",
    );
    await act(async () => {
      deferred.resolve(
        groupRouteFixture({
          message: groupMessageFixture({ text: "Initial draft", clientRequestId: "group-msg-1" }),
        }),
      );
      await drain();
    });
    expect(input.value).toBe("Later edit");
  });

  it("clears the send lock and drops a stale failure after switching topics", async () => {
    const group = groupFixture();
    const threadOne = groupThreadFixture({ id: "group-thread-1", title: "Topic One" });
    const threadTwo = groupThreadFixture({ id: "group-thread-2", title: "Topic Two" });
    const deferredOne = Promise.withResolvers<BotRpcResult<BotGroupRouteView>>();
    const sentThreads: string[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads: [threadOne, threadTwo], nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: [] } }),
        groupsMessagesList: async () => ({
          ok: true,
          value: {
            messages: [],
            hasMore: false,
            hasMoreOlder: false,
            hasMoreNewer: false,
            nextAfterSequence: 0,
            latestSequence: 0,
          },
        }),
        groupsMessageSend: async (input) => {
          sentThreads.push(input.threadId);
          if (input.threadId === threadOne.id) {
            return deferredOne.promise;
          }
          return {
            ok: true,
            value: groupRouteFixture({
              message: groupMessageFixture({
                id: "topic-2-msg",
                threadId: threadTwo.id,
                text: input.text,
              }),
            }),
          };
        },
      }),
    );
    seedGroupStore();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotGroupRoomPage, {
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          topicId: threadOne.id,
          onBack: () => {},
          onSelectTopic: () => {},
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    const input = () =>
      document.querySelector<HTMLTextAreaElement>('[data-testid="bot-group-message-input"]')!;
    const sendButton = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="bot-group-send"]')!;
    await typeInto(input(), "Topic one send");
    await act(async () => {
      sendButton().click();
      await drain();
    });
    expect(sentThreads).toEqual([threadOne.id]);

    await act(async () => {
      roots.at(-1)?.render(
        createElement(
          OwnerWindowContext,
          { value: window },
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: threadTwo.id,
            onBack: () => {},
            onSelectTopic: () => {},
          }),
        ),
      );
      await drain();
    });
    await typeInto(input(), "Topic two send");
    await act(async () => {
      sendButton().click();
      await drain();
    });
    expect(sentThreads).toEqual([threadOne.id, threadTwo.id]);

    await act(async () => {
      deferredOne.resolve({
        ok: false,
        error: { kind: "unavailable", message: "Topic one failed" },
      });
      await drain();
    });
    expect(document.body.textContent).not.toContain("Topic one failed");
  });

  const clickButton = async (selector: string): Promise<void> => {
    const target = document.querySelector<HTMLButtonElement>(selector);
    expect(target).not.toBeNull();
    await act(async () => {
      target?.click();
      await drain();
    });
  };

  const clickConfirmDialogButton = async (label: "Cancel" | "Confirm"): Promise<void> => {
    const dialog = document.querySelector('[data-slot="alert-dialog-popup"]');
    expect(dialog).not.toBeNull();
    const button = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    expect(button).not.toBeUndefined();
    await act(async () => {
      button?.click();
      await drain();
    });
  };

  it("confirms, cancels and deletes a non-active topic without changing the active topic", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threads = [
      groupThreadFixture({ id: "group-thread-1", title: "General" }),
      groupThreadFixture({ id: "group-thread-2", title: "Release" }),
    ];
    const deleteInputs: Array<{ readonly groupId: string; readonly threadId: string }> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({ ok: true, value: { threads, nextCursor: null } }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async (input) => {
          deleteInputs.push({ groupId: input.groupId, threadId: input.threadId });
          return {
            ok: true,
            value: { groupId: input.groupId, threadId: input.threadId, deleted: true },
          };
        },
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: "group-thread-1",
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    expect(document.querySelector('[data-testid="bot-group-manage-sheet"]')).not.toBeNull();
    const deleteButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-group-topic-delete-group-thread-2"]',
    );
    expect(deleteButton).not.toBeNull();
    expect(deleteButton?.getAttribute("aria-label")).toBe("Delete topic Release");
    expect(deleteButton?.querySelector("svg")).not.toBeNull();

    await clickButton('[data-testid="bot-group-topic-delete-group-thread-2"]');
    const dialogText =
      document.querySelector('[data-slot="alert-dialog-popup"]')?.textContent ?? "";
    expect(dialogText).toContain('Delete the topic "Release"?');
    expect(dialogText).toContain("messages will be deleted");
    expect(dialogText).toContain("active replies will be stopped");
    await clickConfirmDialogButton("Cancel");
    expect(deleteInputs).toEqual([]);
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-2"]'),
    ).not.toBeNull();

    await clickButton('[data-testid="bot-group-topic-delete-group-thread-2"]');
    await clickConfirmDialogButton("Confirm");
    expect(deleteInputs).toEqual([{ groupId: group.id, threadId: "group-thread-2" }]);
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-2"]'),
    ).toBeNull();
    expect(document.querySelector('[data-testid="bot-group-room-topic"]')?.textContent).toContain(
      "General",
    );
  });

  it("deleting the active topic falls back to the first remaining topic without topic not found", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threads = [
      groupThreadFixture({ id: "group-thread-1", title: "General" }),
      groupThreadFixture({ id: "group-thread-2", title: "Release" }),
      groupThreadFixture({ id: "group-thread-3", title: "Archive" }),
    ];
    const deleteInputs: Array<{ readonly groupId: string; readonly threadId: string }> = [];
    const messageThreadIds: Array<string> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({ ok: true, value: { threads, nextCursor: null } }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => {
          if (input.afterSequence === undefined) messageThreadIds.push(input.threadId);
          return emptyMessagesPage(input.afterSequence ?? 0);
        },
        groupsThreadDelete: async (input) => {
          deleteInputs.push({ groupId: input.groupId, threadId: input.threadId });
          return {
            ok: true,
            value: { groupId: input.groupId, threadId: input.threadId, deleted: true },
          };
        },
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: "group-thread-2",
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(document.body.textContent).toContain("Release");
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-2"]');
    await clickConfirmDialogButton("Confirm");

    expect(deleteInputs).toEqual([{ groupId: group.id, threadId: "group-thread-2" }]);
    expect(onSelectTopic).toHaveBeenCalledWith("group-thread-1");
    expect(document.body.textContent).not.toContain("Topic not found");
    const topicButtons = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="bot-group-topics"] button'),
    ];
    expect(topicButtons.map((button) => button.textContent?.trim())).toEqual([
      "General",
      "Archive",
    ]);
    expect(
      topicButtons
        .find((button) => button.textContent?.trim() === "General")
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.querySelector('[data-testid="bot-group-room-topic"]')?.textContent).toContain(
      "General",
    );
    expect(messageThreadIds).toContain("group-thread-1");
  });

  it("deleting the last remaining topic clears the active topic without topic not found", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const thread = groupThreadFixture({ id: "group-thread-1", title: "General" });
    const deleteInputs: Array<{ readonly groupId: string; readonly threadId: string }> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads: [thread], nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async (input) => {
          deleteInputs.push({ groupId: input.groupId, threadId: input.threadId });
          return {
            ok: true,
            value: { groupId: input.groupId, threadId: input.threadId, deleted: true },
          };
        },
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: thread.id,
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");

    expect(deleteInputs).toEqual([{ groupId: group.id, threadId: "group-thread-1" }]);
    expect(onSelectTopic).toHaveBeenCalledWith(undefined);
    expect(document.body.textContent).not.toContain("Topic not found");
    expect(document.body.textContent).toContain("No topics yet");
    expect(document.querySelector('[data-testid="bot-group-start-topic"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-1"]'),
    ).toBeNull();
  });

  it("keeps the topic when the delete RPC fails and shows its error", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threads = [
      groupThreadFixture({ id: "group-thread-1", title: "General" }),
      groupThreadFixture({ id: "group-thread-2", title: "Release" }),
    ];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({ ok: true, value: { threads, nextCursor: null } }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async () => ({
          ok: false,
          error: { kind: "unavailable", message: "Topic delete failed" },
        }),
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: "group-thread-1",
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");

    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="bot-group-topic-error"]')?.textContent).toContain(
      "Topic delete failed",
    );
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-1"]'),
    ).not.toBeNull();
  });

  it("refetches page one after deleting the last loaded topic while more topics exist", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threadOne = groupThreadFixture({ id: "group-thread-1", title: "General" });
    const threadTwo = groupThreadFixture({ id: "group-thread-2", title: "Release" });
    let threadsCalls = 0;
    const deleteInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => {
          threadsCalls += 1;
          return threadsCalls === 1
            ? { ok: true, value: { threads: [threadOne], nextCursor: "next-page" } }
            : { ok: true, value: { threads: [threadTwo], nextCursor: "next-page" } };
        },
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async (input) => {
          deleteInputs.push(input);
          return {
            ok: true,
            value: { groupId: input.groupId, threadId: input.threadId, deleted: true },
          };
        },
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: threadOne.id,
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");

    expect(deleteInputs).toEqual([{ groupId: group.id, threadId: threadOne.id }]);
    expect(threadsCalls).toBe(2);
    expect(onSelectTopic).toHaveBeenCalledWith(threadTwo.id);
    expect(document.body.textContent).not.toContain("No topics yet");
    expect(document.body.textContent).toContain("Release");
    expect(document.body.textContent).toContain("More topics");
  });

  it("shows a retry state instead of the empty room when the delete refetch fails", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threadOne = groupThreadFixture({ id: "group-thread-1", title: "General" });
    const threadTwo = groupThreadFixture({ id: "group-thread-2", title: "Release" });
    let threadsCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => {
          threadsCalls += 1;
          if (threadsCalls === 1) {
            return { ok: true, value: { threads: [threadOne], nextCursor: "next-page" } };
          }
          if (threadsCalls === 2) {
            return {
              ok: false,
              error: { kind: "unavailable", message: "Topics temporarily unavailable" },
            };
          }
          return { ok: true, value: { threads: [threadTwo], nextCursor: null } };
        },
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async (input) => ({
          ok: true,
          value: { groupId: input.groupId, threadId: input.threadId, deleted: true },
        }),
      }),
    );
    seedGroupStore();
    const onSelectTopic = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: threadOne.id,
            onBack: () => {},
            onSelectTopic,
          }),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");

    expect(threadsCalls).toBe(2);
    const errorBanner = document.querySelector('[data-testid="bot-group-topics-error"]');
    expect(errorBanner?.textContent).toContain("Topics temporarily unavailable");
    expect(document.querySelector('[data-testid="bot-group-start-topic"]')).toBeNull();
    expect(onSelectTopic).not.toHaveBeenCalled();
    const retry = errorBanner?.querySelector<HTMLButtonElement>("button");
    await act(async () => {
      retry?.click();
      await drain();
    });
    expect(document.body.textContent).toContain("Release");
    expect(document.body.textContent).not.toContain("Topics temporarily unavailable");
  });

  it("refreshes topics, clears stale messages, and preserves the draft when another client deletes the topic", async () => {
    vi.useFakeTimers();
    try {
      const group = groupFixture({ name: "Ops Room" });
      const threadOne = groupThreadFixture({ id: "group-thread-1", title: "General" });
      const threadTwo = groupThreadFixture({ id: "group-thread-2", title: "Release" });
      let deleted = false;
      let threadsCalls = 0;
      const sendCalls: unknown[] = [];
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          groupsList: async () => ({ ok: true, value: { groups: [group] } }),
          groupsThreadsList: async () => {
            threadsCalls += 1;
            return deleted
              ? { ok: true, value: { threads: [threadTwo], nextCursor: null } }
              : { ok: true, value: { threads: [threadOne, threadTwo], nextCursor: null } };
          },
          groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
          groupsMessagesList: async (input) =>
            input.afterSequence === undefined
              ? {
                  ok: true,
                  value: {
                    messages: [
                      groupMessageFixture({
                        id: "stale-message",
                        threadId: threadOne.id,
                        text: "Stale message",
                      }),
                    ],
                    hasMore: false,
                    hasMoreOlder: false,
                    hasMoreNewer: false,
                    nextAfterSequence: 1,
                    latestSequence: 1,
                  },
                }
              : deleted
                ? {
                    ok: false,
                    error: {
                      kind: "not_found",
                      message: "Bot group thread group-thread-1 was not found in group group-1.",
                    },
                  }
                : emptyMessagesPage(input.afterSequence),
          groupsMessageSend: async (input) => {
            sendCalls.push(input);
            return { ok: true, value: groupRouteFixture({}) };
          },
        }),
      );
      seedGroupStore();
      const onSelectTopic = vi.fn();
      await mount(
        createElement(
          OwnerWindowContext,
          { value: window },
          createElement(BotGroupRoomPage, {
            environmentId: String(ENVIRONMENT_ID),
            groupId: group.id,
            topicId: threadOne.id,
            onBack: () => {},
            onSelectTopic,
          }),
        ),
      );
      await act(async () => {
        await drain();
      });
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="bot-group-message-input"]',
      );
      await typeInto(input as HTMLTextAreaElement, "Keep this draft");
      expect(document.body.textContent).toContain("Stale message");
      deleted = true;
      const threadsBefore = threadsCalls;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
        await drain();
      });
      expect(threadsCalls).toBeGreaterThan(threadsBefore);
      expect(document.body.textContent).not.toContain("Stale message");
      expect(document.body.textContent).toContain("Topic not found");
      expect(document.body.textContent).toContain("Open Release");
      expect(onSelectTopic).not.toHaveBeenCalled();
      expect(sendCalls).toHaveLength(0);
      expect(
        botGroupDrafts.getDraft({
          environmentId: String(ENVIRONMENT_ID),
          groupId: group.id,
          threadId: threadOne.id,
        }).text,
      ).toBe("Keep this draft");
      const openButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Open Release"),
      );
      expect(openButton).toBeDefined();
      await act(async () => {
        openButton?.click();
        await drain();
      });
      expect(onSelectTopic).toHaveBeenCalledWith(threadTwo.id);
      expect(sendCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates the room list when another topic is selected during an in-flight delete", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const threadOne = groupThreadFixture({ id: "group-thread-1", title: "General" });
    const threadTwo = groupThreadFixture({ id: "group-thread-2", title: "Release" });
    const deleteGate =
      Promise.withResolvers<
        BotRpcResult<{ groupId: string; threadId: string; deleted: boolean }>
      >();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => ({ ok: true, value: { groups: [group] } }),
        groupsThreadsList: async () => ({
          ok: true,
          value: { threads: [threadOne, threadTwo], nextCursor: null },
        }),
        groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
        groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
        groupsThreadDelete: async () => deleteGate.promise,
      }),
    );
    seedGroupStore();
    const selectCalls: Array<string | undefined> = [];
    let setTopicExternal: (id: string) => void = () => {};
    function SwitchingRoom() {
      const [topicId, setTopicId] = useState<string | undefined>(threadOne.id);
      setTopicExternal = (id) => setTopicId(id);
      return createElement(BotGroupRoomPage, {
        environmentId: String(ENVIRONMENT_ID),
        groupId: group.id,
        topicId,
        onBack: () => {},
        onSelectTopic: (id) => {
          selectCalls.push(id);
          setTopicId(id);
        },
      });
    }
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(SwitchingRoom),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");
    await act(async () => {
      setTopicExternal(threadTwo.id);
      await drain();
    });
    await act(async () => {
      deleteGate.resolve({
        ok: true,
        value: { groupId: group.id, threadId: threadOne.id, deleted: true },
      });
      await drain();
    });
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-1"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="bot-group-topic-delete-group-thread-2"]'),
    ).not.toBeNull();
    expect(selectCalls).toEqual([]);
    expect(document.body.textContent).not.toContain("Topic not found");
    expect(document.body.textContent).toContain("Release");
  });

  it("drops a stale delete result after the room switches to another environment", async () => {
    const group = groupFixture({ name: "Ops Room" });
    const otherGroup = groupFixture({ name: "Other Room" });
    const threadOne = groupThreadFixture({ id: "group-thread-1", title: "General" });
    const otherEnvironmentThread = groupThreadFixture({
      id: "group-thread-1",
      title: "Other General",
    });
    const OTHER_ENV = EnvironmentId.make("environment:other");
    const deleteGate =
      Promise.withResolvers<
        BotRpcResult<{ groupId: string; threadId: string; deleted: boolean }>
      >();
    setBotRpcInvokerFactoryForTest((environmentId) =>
      String(environmentId) === String(OTHER_ENV)
        ? mockInvoker({
            groupsList: async () => ({ ok: true, value: { groups: [otherGroup] } }),
            groupsThreadsList: async () => ({
              ok: true,
              value: { threads: [otherEnvironmentThread], nextCursor: null },
            }),
            groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
            groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
          })
        : mockInvoker({
            groupsList: async () => ({ ok: true, value: { groups: [group] } }),
            groupsThreadsList: async () => ({
              ok: true,
              value: { threads: [threadOne], nextCursor: null },
            }),
            groupsMembersList: async () => ({ ok: true, value: { members: groupMembers() } }),
            groupsMessagesList: async (input) => emptyMessagesPage(input.afterSequence ?? 0),
            groupsThreadDelete: async () => deleteGate.promise,
          }),
    );
    seedGroupStore();
    const selectCalls: Array<string | undefined> = [];
    let setEnvExternal: (env: EnvironmentId) => void = () => {};
    function SwitchingEnvironmentRoom() {
      const [environmentId, setEnvironmentId] = useState<EnvironmentId>(ENVIRONMENT_ID);
      setEnvExternal = (env) => setEnvironmentId(env);
      return createElement(BotGroupRoomPage, {
        environmentId: String(environmentId),
        groupId: group.id,
        topicId: threadOne.id,
        onBack: () => {},
        onSelectTopic: (id) => {
          selectCalls.push(id);
        },
      });
    }
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          Fragment,
          null,
          createElement(SwitchingEnvironmentRoom),
          createElement(ConfirmDialogHost),
        ),
      ),
    );
    await act(async () => {
      await drain();
    });
    await clickButton('[data-testid="bot-group-manage-room"]');
    await clickButton('[data-testid="bot-group-topic-delete-group-thread-1"]');
    await clickConfirmDialogButton("Confirm");
    await act(async () => {
      setEnvExternal(OTHER_ENV);
      await drain();
    });
    expect(document.body.textContent).toContain("Other Room");
    expect(document.body.textContent).toContain("Other General");
    await act(async () => {
      deleteGate.resolve({
        ok: true,
        value: { groupId: group.id, threadId: threadOne.id, deleted: true },
      });
      await drain();
    });
    expect(selectCalls).toEqual([]);
    expect(document.body.textContent).toContain("Other Room");
    expect(document.body.textContent).toContain("Other General");
    expect(document.body.textContent).not.toContain("No topics yet");
    expect(document.body.textContent).not.toContain("Topic not found");
  });
});

describe("Bot offer shared change invalidation and model defaults", () => {
  const OFFER_ID = BotOfferId.make("bot-offer:web-offer-1");
  const OTHER_OFFER_ID = BotOfferId.make("bot-offer:web-offer-2");

  function offerFixture(overrides: Record<string, unknown> = {}): BotOfferView {
    return {
      offerId: OFFER_ID,
      proposer: {
        botId: BOT_ID,
        botName: "Triage Bot",
        chatId: "chat-1",
        threadId: String(THREAD_ID),
      },
      state: "open",
      proposal: {
        name: "Inbox Helper",
        purpose: "Triage incoming issues every morning.",
        templateId: "inbox",
      },
      destination: { environmentId: ENVIRONMENT_ID, label: "Mac Studio" },
      createdAt: T0,
      updatedAt: T0,
      createdBotId: null,
      createdBotExists: false,
      resolvedAt: null,
      ...overrides,
    } as unknown as BotOfferView;
  }

  function previewFixture(overrides: Record<string, unknown> = {}): BotOfferPreviewView {
    return {
      offerId: OFFER_ID,
      state: "open",
      proposal: {
        name: "Inbox Helper",
        purpose: "Triage incoming issues every morning.",
        templateId: "inbox",
      },
      template: null,
      destination: { environmentId: ENVIRONMENT_ID, label: "Mac Studio" },
      issues: [],
      previewDigest: "digest-1",
      canConfirm: true,
      ...overrides,
    } as unknown as BotOfferPreviewView;
  }

  it("feeds bot_offer changes into only the matching shared offer controller without unrelated fetches", async () => {
    const offerGetCalls: Array<{ readonly environmentId: string; readonly offerId: string }> = [];
    let summariesCalls = 0;
    let workspaceCalls = 0;
    let matchingState: "open" | "dismissed" = "open";
    const changes: ReadonlyArray<BotResourceChangeView> = [
      {
        seq: 1,
        resourceKind: "bot_offer",
        resourceId: String(OFFER_ID),
        botId: BOT_ID,
        version: 1,
        deleted: false,
        createdAt: T0,
      },
    ];
    setBotRpcInvokerFactoryForTest((environmentId) =>
      mockInvoker({
        summariesList: async () => {
          summariesCalls += 1;
          return { ok: true, value: { summaries: [] } };
        },
        workspaceGet: async () => {
          workspaceCalls += 1;
          return { ok: true, value: workspaceSnapshotFixture() };
        },
        changesList: async (input) => ({
          ok: true,
          value: {
            latestSeq: 1,
            changes: input.sinceSeq >= 1 ? [] : changes,
            resetRequired: false,
          },
        }),
        botOffersGet: async (input) => {
          offerGetCalls.push({
            environmentId: String(environmentId),
            offerId: String(input.offerId),
          });
          const isMatching =
            String(environmentId) === String(ENVIRONMENT_ID) &&
            String(input.offerId) === String(OFFER_ID);
          const state = isMatching ? matchingState : "open";
          return {
            ok: true,
            value: {
              offer: offerFixture({
                offerId: input.offerId,
                state,
                destination: { environmentId, label: "Mac Studio" },
                ...(state === "dismissed" ? { resolvedAt: T0 } : {}),
              }),
            },
          };
        },
        botOffersPreview: async (input) => ({
          ok: true,
          value: {
            preview: previewFixture({
              offerId: input.offerId,
              proposal: {
                name: input.name ?? "Inbox Helper",
                purpose: input.purpose ?? "Triage incoming issues every morning.",
                templateId: "inbox",
              },
            }),
          },
        }),
        botOffersConfirm: async () => ({
          ok: false,
          error: { kind: "unknown", message: "unused" },
        }),
        botOffersDismiss: async () => ({
          ok: false,
          error: { kind: "unknown", message: "unused" },
        }),
      }),
    );
    seedBotsTestEnvironment();
    const offerStore = getBotOfferStore();
    const matching = offerStore.controller(ENVIRONMENT_ID, OFFER_ID);
    const otherOffer = offerStore.controller(ENVIRONMENT_ID, OTHER_OFFER_ID);
    const otherEnvironment = offerStore.controller(TARGET_ENVIRONMENT_ID, OFFER_ID);
    for (const controller of [matching, otherOffer, otherEnvironment]) {
      controller.setAccess({ canRead: true, canOperate: true });
      await controller.refresh();
      await drain();
    }
    expect(matching.getSnapshot().phase).toBe("open");
    offerGetCalls.length = 0;
    summariesCalls = 0;
    workspaceCalls = 0;
    matchingState = "dismissed";
    const result = await useBotsStore.getState().pollBotChanges();
    await drain();
    expect(result.error).toBeUndefined();
    expect(offerGetCalls).toEqual([
      { environmentId: String(ENVIRONMENT_ID), offerId: String(OFFER_ID) },
    ]);
    expect(matching.getSnapshot().phase).toBe("dismissed");
    expect(otherOffer.getSnapshot().phase).toBe("open");
    expect(otherEnvironment.getSnapshot().phase).toBe("open");
    expect(summariesCalls).toBe(0);
    expect(workspaceCalls).toBe(0);
  });

  it("keeps saved top-level model defaults on Web BotRecord and forwards bots.update fields", async () => {
    const botSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const workerSelection = { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" };
    let updateInput: Record<string, unknown> | undefined;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture({
            bot: botRecord({
              botDefaultModelSelection: botSelection,
              workerDefaultModelSelection: workerSelection,
            }),
          }),
        }),
        update: async (input) => {
          updateInput = input as unknown as Record<string, unknown>;
          return {
            ok: true,
            value: {
              bot: botRecord({
                botDefaultModelSelection: input.botDefaultModelSelection ?? null,
                workerDefaultModelSelection: input.workerDefaultModelSelection ?? null,
              }),
            },
          };
        },
      }),
    );
    seedSelectedBot(BOT_ID);
    await useBotsStore.getState().selectBot(BOT_ID);
    expect(useBotsStore.getState().controller.selectedBot?.botDefaultModelSelection).toEqual(
      botSelection,
    );
    expect(useBotsStore.getState().controller.selectedBot?.workerDefaultModelSelection).toEqual(
      workerSelection,
    );
    const result = await useBotsStore.getState().updateBot({
      botId: BOT_ID,
      botDefaultModelSelection: botSelection,
      workerDefaultModelSelection: workerSelection,
    });
    expect(result.ok).toBe(true);
    expect(updateInput).toMatchObject({
      botId: BOT_ID,
      botDefaultModelSelection: botSelection,
      workerDefaultModelSelection: workerSelection,
    });
    expect(useBotsStore.getState().controller.selectedBot?.botDefaultModelSelection).toEqual(
      botSelection,
    );
    expect(useBotsStore.getState().controller.selectedBot?.workerDefaultModelSelection).toEqual(
      workerSelection,
    );
  });
});

describe("Bot remote failure UI states", () => {
  const noop = () => {};
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const containers: HTMLElement[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const container of containers.splice(0)) container.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLElement> => {
    const container = document.createElement("div");
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => {
      root.render(element);
      for (let hop = 0; hop < 10; hop += 1) await Promise.resolve();
    });
    return container;
  };

  const machines = [
    {
      environmentId: ENVIRONMENT_ID,
      label: "Chaos One",
      connected: true,
      machine: "server" as const,
    },
    {
      environmentId: TARGET_ENVIRONMENT_ID,
      label: "Chaos Two",
      connected: true,
      machine: "mac-mini" as const,
    },
  ];

  it("shows worker error with Retry and hides the No workers empty state", () => {
    const html = renderToStaticMarkup(
      createElement(BotWorkerList, {
        workers: [],
        controls: [],
        bots: [botSummary()],
        query: "",
        status: "ready",
        disabled: false,
        error: null,
        scanning: false,
        workerError: "SocketOpenError: DPoP replay",
        busy: false,
        onQueryChange: noop,
        onRetry: noop,
        onScan: noop,
        onTakeOver: noop,
        onHandBack: noop,
        onOpenThread: noop,
      }),
    );
    expect(html).toContain('data-testid="bot-worker-error"');
    expect(html).toContain("Could not load workers");
    expect(html).toContain("SocketOpenError: DPoP replay");
    expect(html).toContain("Retry");
    expect(html).not.toContain("No workers");
  });

  it("shows group chat error with Retry and hides the No group chats empty state", () => {
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      groupsError: "SocketOpenError: DPoP replay",
    };
    const html = renderToStaticMarkup(createElement(BotGroupChatPanel, { controller }));
    expect(html).toContain('data-testid="bot-groups-error"');
    expect(html).toContain("Could not load group chats");
    expect(html).toContain("Retry");
    expect(html).not.toContain("No group chats");
  });

  it("shows per-machine aggregated errors with Retry without duplicating the active banner", () => {
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [],
        botEntries: [],
        activeBotId: null,
        globalNeedsYou: 0,
        machines,
        environmentId: ENVIRONMENT_ID,
        status: "error",
        disabled: false,
        error: "active environment unavailable",
        aggregatedErrors: {
          [String(ENVIRONMENT_ID)]: "active environment unavailable",
          [String(TARGET_ENVIRONMENT_ID)]: "SocketOpenError",
        },
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
        onRetryAggregated: noop,
      }),
    );
    expect(html).toContain('data-testid="bots-unavailable-banner"');
    expect(html).toContain('data-testid="bots-aggregated-error"');
    expect(html).toContain("Could not load bots");
    expect(html).toContain("Chaos Two: SocketOpenError");
    expect(html).not.toContain("Chaos One: active environment unavailable");
    expect(html).toContain("Retry");
  });

  it("hides the No bots empty state while another machine failed to load", () => {
    const html = renderToStaticMarkup(
      createElement(BotTopBar, {
        bots: [],
        botEntries: [],
        activeBotId: null,
        globalNeedsYou: 0,
        machines,
        environmentId: ENVIRONMENT_ID,
        status: "ready",
        disabled: false,
        error: null,
        aggregatedErrors: { [String(TARGET_ENVIRONMENT_ID)]: "SocketOpenError" },
        busy: false,
        onSelectBot: noop,
        onCreateBot: noop,
        onRetry: noop,
        onRetryAggregated: noop,
      }),
    );
    expect(html).toContain('data-testid="bots-aggregated-error"');
    expect(html).toContain("Chaos Two: SocketOpenError");
    expect(html).not.toContain("No bots");
  });

  it("reports SSH Bot route rejection as unavailable instead of a disabled runtime", () => {
    const failure = classifyBotRpcFailure({
      _tag: "BotRuntimeError",
      message: "SSH environments cannot send bot requests from this device.",
    });
    expect(failure.kind).toBe("unavailable");
    expect(failure.message).toBe("SSH environments cannot send bot requests from this device.");
  });

  it("surfaces worker load failures and clears them on Retry", async () => {
    let fail = true;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workersList: async () =>
          fail
            ? {
                ok: false,
                error: { kind: "unavailable", message: "SocketOpenError: DPoP replay" },
              }
            : { ok: true, value: { workers: [workerViewFixture()] } },
      }),
    );
    seedSelectedBot();
    setWorkerScanThreadsForTest([]);
    await useBotsStore.getState().scanWorkers("scan-failure");
    expect(useBotsStore.getState().controller.workerError).toBe("SocketOpenError: DPoP replay");
    expect(useBotsStore.getState().controller.workerScanning).toBe(false);
    fail = false;
    await useBotsStore.getState().scanWorkers("scan-retry");
    expect(useBotsStore.getState().controller.workerError).toBeNull();
    expect(useBotsStore.getState().controller.shell.workers).toHaveLength(1);
  });

  it("surfaces group chat load failures and clears them on Retry", async () => {
    let fail = true;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () =>
          fail
            ? {
                ok: false,
                error: { kind: "unavailable", message: "SocketOpenError: DPoP replay" },
              }
            : { ok: true, value: { groups: [groupFixture()] } },
      }),
    );
    seedSelectedBot();
    await useBotsStore.getState().loadGroups();
    expect(useBotsStore.getState().controller.groupsError).toBe("SocketOpenError: DPoP replay");
    expect(useBotsStore.getState().controller.groups).toEqual([]);
    fail = false;
    await useBotsStore.getState().loadGroups();
    expect(useBotsStore.getState().controller.groupsError).toBeNull();
    expect(useBotsStore.getState().controller.groups).toHaveLength(1);
  });

  it("wires each failure Retry button to its callback or loader", async () => {
    let groupLoads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        groupsList: async () => {
          groupLoads += 1;
          return {
            ok: false,
            error: { kind: "unavailable", message: "SocketOpenError: DPoP replay" },
          };
        },
      }),
    );
    seedSelectedBot();
    const scan = vi.fn();
    const retryAggregated = vi.fn();
    const failedController: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: botRecord(),
      groupsError: "SocketOpenError: DPoP replay",
    };
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          "div",
          null,
          createElement(BotWorkerList, {
            workers: [],
            controls: [],
            bots: [botSummary()],
            query: "",
            status: "ready",
            disabled: false,
            error: null,
            scanning: false,
            workerError: "SocketOpenError: DPoP replay",
            busy: false,
            onQueryChange: noop,
            onRetry: noop,
            onScan: scan,
            onTakeOver: noop,
            onHandBack: noop,
            onOpenThread: noop,
          }),
          createElement(BotGroupChatPanel, { controller: failedController }),
          createElement(BotTopBar, {
            bots: [],
            botEntries: [],
            activeBotId: null,
            globalNeedsYou: 0,
            machines,
            environmentId: ENVIRONMENT_ID,
            status: "ready",
            disabled: false,
            error: null,
            aggregatedErrors: { [String(TARGET_ENVIRONMENT_ID)]: "SocketOpenError" },
            busy: false,
            onSelectBot: noop,
            onCreateBot: noop,
            onRetry: noop,
            onRetryAggregated: retryAggregated,
          }),
        ),
      ),
    );
    const loadsAfterMount = groupLoads;
    expect(loadsAfterMount).toBeGreaterThanOrEqual(1);
    const workerRetry = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-worker-error"] button',
    );
    const groupRetry = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-groups-error"] button',
    );
    const aggregatedRetry = document.querySelector<HTMLButtonElement>(
      '[data-testid="bots-aggregated-error"] button',
    );
    expect(workerRetry).not.toBeNull();
    expect(groupRetry).not.toBeNull();
    expect(aggregatedRetry).not.toBeNull();
    await act(async () => {
      workerRetry?.click();
      groupRetry?.click();
      aggregatedRetry?.click();
      for (let hop = 0; hop < 10; hop += 1) await Promise.resolve();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(groupLoads).toBe(loadsAfterMount + 1);
    expect(retryAggregated).toHaveBeenCalledTimes(1);
  });
});
