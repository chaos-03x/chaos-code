// oxlint-disable t3code/no-dom-test-environment -- focused jsdom interaction tests for the item reassignment popover
// oxlint-disable t3code/require-disposable-render -- managed React roots exercise the portaled selector and store updates
// @vitest-environment jsdom
import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BotItemAssignmentEvent,
  BotItemLegacyAlias,
  BotSummary,
} from "@t3tools/contracts/bots";
import type { BotWorkspaceSnapshotView } from "@t3tools/contracts/rpc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { PortalContainerContext } from "../ui/portal-container";
import { BotHomePanel } from "./BotHomePanel";
import {
  botItemAssignmentEventText,
  botItemAssigneeLabel,
  botItemHandoffStatusPresentation,
  botItemReassignCandidateBots,
  botItemReassignErrorMessage,
  ItemsPanel,
} from "./settings/BotAutomationsPanel";
import {
  botItemSummaryFromView,
  classifyBotRpcFailure,
  createInitialBotsControllerState,
  makeDefaultBotRpcInvoker,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  useBotsStore,
  type BotItemView,
  type BotRecord,
  type BotRpcInvoker,
  type BotsControllerState,
  type BotWaitView,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const BOT_A = BotId.make("bot-a");
const BOT_B = BotId.make("bot-b");
const BOT_PAUSED = BotId.make("bot-paused");
const BOT_ARCHIVED = BotId.make("bot-archived");
const HOME_CHAT_A = "chat-a-home";
const HOME_CHAT_B = "chat-b-home";
const SIDE_CHAT_B = "chat-b-side";
const THREAD_ID = ThreadId.make("thread-1");
const T0 = "2026-12-31T00:00:00.000Z";
const T1 = "2026-12-31T01:00:00.000Z";

const emptyNow = { needsYou: 0, working: 0, needs: [], passiveWaits: [] };

function botSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_A,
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
    botId: BOT_A,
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

function itemFixture(overrides: Partial<BotItemView> = {}): BotItemView {
  return {
    itemId: "item-1",
    botId: BOT_A,
    chatId: HOME_CHAT_A,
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
    assigneeKind: "bot",
    assignmentVersion: 0,
    handoffStatus: "none",
    handoffError: null,
    legacyAliases: [],
    assignmentEvents: [],
    ...overrides,
  };
}

function assignmentEventFixture(
  overrides: Partial<BotItemAssignmentEvent> = {},
): BotItemAssignmentEvent {
  return {
    eventId: "event-1",
    itemId: "item-1",
    versionAfter: 2,
    fromBotId: BOT_B,
    fromBotName: "Beta",
    fromAssigneeKind: "bot",
    fromChatId: SIDE_CHAT_B,
    fromNumber: 7,
    toBotId: BOT_A,
    toBotName: "Alpha",
    toAssigneeKind: "owner",
    toChatId: HOME_CHAT_A,
    toNumber: 1,
    actorKind: "owner",
    actorId: "owner-1",
    note: "Please take over",
    createdAt: T1,
    ...overrides,
  };
}

function chatFixture(
  overrides: Partial<BotWorkspaceSnapshotView["homeChat"]> = {},
): BotWorkspaceSnapshotView["homeChat"] {
  return {
    chatId: HOME_CHAT_A,
    botId: BOT_A,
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

function workspaceSnapshotFixture(
  bot: BotRecord,
  overrides: Partial<BotWorkspaceSnapshotView> = {},
): BotWorkspaceSnapshotView {
  const homeChat = chatFixture({
    chatId: bot.botId === BOT_B ? HOME_CHAT_B : HOME_CHAT_A,
    botId: bot.botId,
  });
  return {
    bot,
    homeChat,
    chats: [homeChat],
    items: [],
    itemCommentsByItemId: {},
    waits: [],
    workers: [],
    now: emptyNow,
    automations: [],
    connectors: [],
    groups: [],
    switchStatus: null,
    changeSeq: 0,
    ...overrides,
  };
}

function botsForController(): {
  readonly botRecords: ReadonlyArray<BotRecord>;
  readonly bots: ReadonlyArray<BotSummary>;
} {
  const botRecords = [
    botRecord({ botId: BOT_A, name: "Alpha" }),
    botRecord({ botId: BOT_B, name: "Beta" }),
    botRecord({ botId: BOT_PAUSED, name: "Paused Bot", status: "paused" }),
    botRecord({ botId: BOT_ARCHIVED, name: "Archived Bot", status: "archived" }),
  ];
  return {
    botRecords,
    bots: [
      botSummary({ id: BOT_A, name: "Alpha" }),
      botSummary({ id: BOT_B, name: "Beta" }),
      botSummary({ id: BOT_PAUSED, name: "Paused Bot", status: "paused" }),
      botSummary({ id: BOT_ARCHIVED, name: "Archived Bot", status: "archived" }),
    ],
  };
}

function seedSelectedBot(
  overrides: {
    readonly controller?: Partial<BotsControllerState>;
    readonly items?: ReadonlyArray<BotItemView>;
  } = {},
): void {
  resetBotsStoreForTest();
  const base = createInitialBotsControllerState();
  const fixtures = botsForController();
  const controller: BotsControllerState = {
    ...base,
    environmentId: ENVIRONMENT_ID,
    botRecords: fixtures.botRecords,
    selectedBotId: BOT_A,
    selectedBot: botRecord({ botId: BOT_A, name: "Alpha" }),
    shell: {
      ...base.shell,
      bots: fixtures.bots,
      items: (overrides.items ?? [itemFixture()]).map(botItemSummaryFromView),
    },
    ...overrides.controller,
  };
  useBotsStore.setState({
    environmentId: ENVIRONMENT_ID,
    botCapableEnvironmentIds: [ENVIRONMENT_ID],
    controller,
  });
}

function mockInvoker(overrides: Partial<BotRpcInvoker>): BotRpcInvoker {
  const base = { ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID) };
  return { ...base, ...overrides };
}

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
};

function fakeGt(): Parameters<typeof botItemReassignErrorMessage>[1] {
  const translate = (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>): string =>
    strings.reduce((acc, part, index) => {
      if (index >= values.length) return `${acc}${part}`;
      const value = values[index];
      const rendered =
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? Object.values(value as Record<string, unknown>)
              .map((entry) => String(entry))
              .join(" ")
          : String(value);
      return `${acc}${part}${rendered}`;
    }, "");
  return translate as unknown as Parameters<typeof botItemReassignErrorMessage>[1];
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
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
  resetBotsStoreForTest();
});

describe("Bot item reassignment controller wiring", () => {
  it("propagates assignment fields onto item summaries", () => {
    const alias: BotItemLegacyAlias = { botId: BOT_B, botName: "Beta", number: 7 };
    const event = assignmentEventFixture();
    const summary = botItemSummaryFromView(
      itemFixture({
        assigneeKind: "owner",
        assignmentVersion: 3,
        handoffStatus: "notified",
        handoffError: null,
        legacyAliases: [alias],
        assignmentEvents: [event],
      }),
    );
    expect(summary.assigneeKind).toBe("owner");
    expect(summary.assignmentVersion).toBe(3);
    expect(summary.handoffStatus).toBe("notified");
    expect(summary.handoffError).toBeNull();
    expect(summary.legacyAliases).toEqual([alias]);
    expect(summary.assignmentEvents).toEqual([event]);
  });

  it("reassigns A -> Me, keeps the item under A, reuses the request id on retry, and refreshes summaries and workspace", async () => {
    const reassignInputs: Array<Record<string, unknown>> = [];
    const workspaceCalls: string[] = [];
    let summaryCalls = 0;
    let attempt = 0;
    const event = assignmentEventFixture({
      fromBotId: BOT_A,
      fromBotName: "Alpha",
      fromNumber: 1,
      toBotId: BOT_A,
      toBotName: "Alpha",
      toAssigneeKind: "owner",
      toChatId: HOME_CHAT_A,
      toNumber: 1,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        itemReassign: async (input) => {
          reassignInputs.push(input as unknown as Record<string, unknown>);
          attempt += 1;
          if (attempt === 1) {
            return {
              ok: false,
              error: {
                kind: "conflict",
                code: "version_conflict",
                message: "Item item-1 expected version 1, but is at version 2.",
                expectedVersion: 1,
                actualVersion: 2,
              },
            };
          }
          return {
            ok: true,
            value: {
              item: itemFixture({
                version: 2,
                assigneeKind: "owner",
                assignmentVersion: 2,
                handoffStatus: "none",
                handoffError: null,
                assignmentEvents: [event],
              }),
              event,
              unchanged: false,
              replayed: false,
              handoffStatus: "none",
              handoffError: null,
            },
          };
        },
        workspaceGet: async (input) => {
          workspaceCalls.push(String(input.botId));
          return {
            ok: true,
            value: workspaceSnapshotFixture(botRecord({ botId: BOT_A, name: "Alpha" }), {
              items: [
                itemFixture({
                  version: 2,
                  assigneeKind: "owner",
                  assignmentVersion: 2,
                  handoffStatus: "none",
                  handoffError: null,
                  assignmentEvents: [event],
                }),
              ],
            }),
          };
        },
        summariesList: async () => {
          summaryCalls += 1;
          return {
            ok: true,
            value: {
              summaries: [
                { bot: botRecord({ botId: BOT_A, name: "Alpha" }), now: emptyNow },
                { bot: botRecord({ botId: BOT_B, name: "Beta" }), now: emptyNow },
              ],
            },
          };
        },
        chatsList: async () => ({ ok: true, value: { chats: [] } }),
      }),
    );
    seedSelectedBot();

    const first = await useBotsStore.getState().reassignItem({
      itemId: "item-1",
      expectedVersion: 1,
      target: { kind: "owner" },
      note: "Take over",
    });
    expect(first.ok).toBe(false);
    const second = await useBotsStore.getState().reassignItem({
      itemId: "item-1",
      expectedVersion: 1,
      target: { kind: "owner" },
      note: "Take over",
    });
    expect(second.ok).toBe(true);
    expect(reassignInputs).toHaveLength(2);
    expect(reassignInputs[0]).toEqual(reassignInputs[1]);
    expect(reassignInputs[0]).toMatchObject({
      itemId: "item-1",
      expectedVersion: 1,
      target: { kind: "owner" },
      note: "Take over",
      clientRequestId: expect.any(String),
    });
    expect(workspaceCalls).toContain(String(BOT_A));
    expect(summaryCalls).toBeGreaterThan(0);

    const item = useBotsStore.getState().controller.shell.items.find((row) => row.id === "item-1");
    expect(item?.botId).toBe(BOT_A);
    expect(item?.assigneeKind).toBe("owner");
    expect(item?.version).toBe(2);
    expect(item?.assignmentEvents).toEqual([event]);
  });

  it("reassigns Me -> B with a target chat and note, removes the item from A, and shows it under B", async () => {
    const reassignInputs: Array<Record<string, unknown>> = [];
    const workspaceCalls: string[] = [];
    const event = assignmentEventFixture({
      fromBotId: BOT_A,
      fromBotName: "Alpha",
      fromAssigneeKind: "owner",
      fromNumber: 1,
      toBotId: BOT_B,
      toBotName: "Beta",
      toAssigneeKind: "bot",
      toChatId: SIDE_CHAT_B,
      toNumber: 4,
    });
    const movedItem = itemFixture({
      botId: BOT_B,
      chatId: SIDE_CHAT_B,
      number: 4,
      version: 3,
      assigneeKind: "bot",
      assignmentVersion: 3,
      handoffStatus: "waiting_to_notify",
      handoffError: null,
      legacyAliases: [{ botId: BOT_A, botName: "Alpha", number: 1 }],
      assignmentEvents: [event],
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        itemReassign: async (input) => {
          reassignInputs.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              item: movedItem,
              event,
              unchanged: false,
              replayed: false,
              handoffStatus: "waiting_to_notify",
              handoffError: null,
            },
          };
        },
        workspaceGet: async (input) => {
          workspaceCalls.push(String(input.botId));
          const bot =
            input.botId === BOT_B
              ? botRecord({ botId: BOT_B, name: "Beta" })
              : botRecord({ botId: BOT_A, name: "Alpha" });
          return {
            ok: true,
            value: workspaceSnapshotFixture(bot, {
              items: input.botId === BOT_B ? [movedItem] : [],
            }),
          };
        },
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              { bot: botRecord({ botId: BOT_A, name: "Alpha" }), now: emptyNow },
              { bot: botRecord({ botId: BOT_B, name: "Beta" }), now: emptyNow },
            ],
          },
        }),
        chatsList: async () => ({ ok: true, value: { chats: [] } }),
      }),
    );
    seedSelectedBot({
      items: [itemFixture({ version: 2, assigneeKind: "owner" })],
    });

    const result = await useBotsStore.getState().reassignItem({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot", botId: BOT_B, chatId: SIDE_CHAT_B },
      note: "Please investigate",
    });
    expect(result.ok).toBe(true);
    expect(reassignInputs[0]).toMatchObject({
      itemId: "item-1",
      expectedVersion: 2,
      target: { kind: "bot", botId: BOT_B, chatId: SIDE_CHAT_B },
      note: "Please investigate",
    });
    expect(workspaceCalls).toContain(String(BOT_A));
    expect(useBotsStore.getState().controller.shell.items.some((row) => row.id === "item-1")).toBe(
      false,
    );

    await useBotsStore.getState().selectBot(BOT_B);
    const targetItems = useBotsStore.getState().controller.shell.items;
    expect(targetItems.map((row) => row.id)).toEqual(["item-1"]);
    expect(targetItems[0]?.botId).toBe(BOT_B);
    expect(targetItems[0]?.assigneeKind).toBe("bot");
    expect(targetItems[0]?.handoffStatus).toBe("waiting_to_notify");
    expect(targetItems[0]?.legacyAliases).toEqual([{ botId: BOT_A, botName: "Alpha", number: 1 }]);
  });

  it("reassigns A -> B into a selected target Bot list and refreshes the target workspace", async () => {
    const workspaceCalls: string[] = [];
    const event = assignmentEventFixture({
      fromBotId: BOT_A,
      fromBotName: "Alpha",
      fromNumber: 1,
      toBotId: BOT_B,
      toBotName: "Beta",
      toAssigneeKind: "bot",
      toChatId: HOME_CHAT_B,
      toNumber: 5,
    });
    const movedItem = itemFixture({
      botId: BOT_B,
      chatId: HOME_CHAT_B,
      number: 5,
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 2,
      handoffStatus: "notified",
      handoffError: null,
      legacyAliases: [{ botId: BOT_A, botName: "Alpha", number: 1 }],
      assignmentEvents: [event],
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        itemReassign: async () => ({
          ok: true,
          value: {
            item: movedItem,
            event,
            unchanged: false,
            replayed: false,
            handoffStatus: "notified",
            handoffError: null,
          },
        }),
        workspaceGet: async (input) => {
          workspaceCalls.push(String(input.botId));
          return {
            ok: true,
            value: workspaceSnapshotFixture(botRecord({ botId: BOT_B, name: "Beta" }), {
              items: [movedItem],
            }),
          };
        },
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              { bot: botRecord({ botId: BOT_A, name: "Alpha" }), now: emptyNow },
              { bot: botRecord({ botId: BOT_B, name: "Beta" }), now: emptyNow },
            ],
          },
        }),
        chatsList: async () => ({ ok: true, value: { chats: [] } }),
      }),
    );
    resetBotsStoreForTest();
    const base = createInitialBotsControllerState();
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        botRecords: [botRecord({ botId: BOT_A }), botRecord({ botId: BOT_B, name: "Beta" })],
        selectedBotId: BOT_B,
        selectedBot: botRecord({ botId: BOT_B, name: "Beta" }),
        shell: {
          ...base.shell,
          bots: [botSummary({ id: BOT_A, name: "Alpha" }), botSummary({ id: BOT_B, name: "Beta" })],
          items: [],
        },
      },
    });

    const result = await useBotsStore.getState().reassignItem({
      itemId: "item-1",
      expectedVersion: 1,
      target: { kind: "bot", botId: BOT_B },
      sourceBotId: BOT_A,
    });
    expect(result.ok).toBe(true);
    expect(workspaceCalls).toContain(String(BOT_B));
    const items = useBotsStore.getState().controller.shell.items;
    expect(items.map((row) => row.id)).toEqual(["item-1"]);
    expect(items[0]?.assigneeKind).toBe("bot");
    expect(items[0]?.legacyAliases?.map((alias) => alias.number)).toEqual([1]);
  });

  it("loads item detail with assignment events, legacy aliases and handoff fields through getItem", async () => {
    const event = assignmentEventFixture({ note: "Loaded note" });
    const getInputs: Array<Record<string, unknown>> = [];
    const itemWithoutEvents: BotItemView = {
      itemId: "item-1",
      botId: BOT_A,
      chatId: HOME_CHAT_A,
      number: 1,
      title: "Ship fix",
      description: null,
      doneMeans: null,
      status: "planned",
      version: 2,
      snoozedUntil: null,
      closeNote: null,
      lastActivityAt: T1,
      createdAt: T0,
      updatedAt: T1,
      closedAt: null,
      assigneeKind: "bot",
      assignmentVersion: 2,
      handoffStatus: "notified",
      handoffError: null,
      legacyAliases: [],
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        itemGet: async (input) => {
          getInputs.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              item: itemWithoutEvents,
              movedFrom: { botId: BOT_B, botName: "Beta", number: 7 },
              assignmentEvents: [event],
            },
          };
        },
      }),
    );
    seedSelectedBot();

    const result = await useBotsStore.getState().getItem({ botId: BOT_A, number: 1 });
    expect(result.ok).toBe(true);
    expect(getInputs).toEqual([{ botId: BOT_A, number: 1 }]);
    const item = useBotsStore.getState().controller.shell.items.find((row) => row.id === "item-1");
    expect(item?.assignmentEvents).toEqual([event]);
    expect(item?.legacyAliases).toEqual([{ botId: BOT_B, botName: "Beta", number: 7 }]);
    expect(item?.assignmentVersion).toBe(2);
    expect(item?.handoffStatus).toBe("notified");
  });

  it("surfaces delete_blocked blocker details on Bot deletion failures", async () => {
    const message =
      "Bot bot-a cannot be deleted until these dependencies are migrated or ended: owner item #1 (item-1, planned).";
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        remove: async () => ({
          ok: false,
          error: { kind: "conflict", code: "delete_blocked", message, botId: BOT_A },
        }),
      }),
    );
    seedSelectedBot();

    const result = await useBotsStore.getState().deleteBot(BOT_A);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("delete_blocked");
      expect(result.error.message).toBe(message);
    }
    expect(useBotsStore.getState().controller.notice).toBe(message);

    const classified = classifyBotRpcFailure({
      _tag: "BotConflictError",
      code: "delete_blocked",
      message,
    });
    expect(classified.kind).toBe("conflict");
    expect(classified.code).toBe("delete_blocked");
    expect(classified.message).toBe(message);
  });
});

describe("Bot item reassignment UI", () => {
  it("lists only active same-Home Bot candidates", () => {
    const fixtures = botsForController();
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      botRecords: fixtures.botRecords,
      shell: { ...createInitialBotsControllerState().shell, bots: fixtures.bots },
    };
    expect(botItemReassignCandidateBots(controller)).toEqual([
      { botId: BOT_A, name: "Alpha" },
      { botId: BOT_B, name: "Beta" },
    ]);
  });

  it("renders Assigned to me, Bot names, legacy aliases, and quiet handoff status labels", () => {
    const gt = fakeGt();
    const fixtures = botsForController();
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      botRecords: fixtures.botRecords,
      selectedBotId: BOT_A,
      selectedBot: botRecord({ botId: BOT_A }),
      shell: {
        ...createInitialBotsControllerState().shell,
        bots: fixtures.bots,
        items: [],
      },
    };
    expect(botItemAssigneeLabel(controller, { botId: BOT_A, assigneeKind: "owner" }, gt)).toBe(
      "Assigned to me",
    );
    expect(botItemAssigneeLabel(controller, { botId: BOT_B }, gt)).toBe("Beta");
    expect(botItemHandoffStatusPresentation("waiting_to_notify", gt)).toEqual({
      label: "Reassigned, waiting to notify",
      tone: "warning",
    });
    expect(botItemHandoffStatusPresentation("notified", gt)).toEqual({
      label: "Notified",
      tone: "success",
    });
    expect(botItemHandoffStatusPresentation("pending_delivery", gt)).toEqual({
      label: "Notification pending",
      tone: "warning",
    });
    expect(botItemHandoffStatusPresentation("none", gt)).toBeNull();

    const ownerHtml = renderToStaticMarkup(
      createElement(ItemsPanel, {
        controller: {
          ...controller,
          shell: {
            ...controller.shell,
            items: [botItemSummaryFromView(itemFixture({ assigneeKind: "owner" }))],
          },
        },
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      }),
    );
    expect(ownerHtml).toContain('data-testid="bot-item-item-1-assignee"');
    expect(ownerHtml).toContain("Assigned to me");
    expect(ownerHtml).toContain("Assignee");
    expect(ownerHtml).not.toContain(">Paused Bot<");

    const movedItem = botItemSummaryFromView(
      itemFixture({
        assigneeKind: "bot",
        handoffStatus: "waiting_to_notify",
        handoffError: "Connector offline",
        legacyAliases: [{ botId: BOT_B, botName: "Beta", number: 7 }],
      }),
    );
    const movedHtml = renderToStaticMarkup(
      createElement(ItemsPanel, {
        controller: {
          ...controller,
          shell: { ...controller.shell, items: [movedItem] },
        },
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      }),
    );
    expect(movedHtml).toContain("Alpha");
    expect(movedHtml).toContain("From Beta#7");
    expect(movedHtml).toContain("Reassigned, waiting to notify");
    expect(movedHtml).toContain("Connector offline");
    expect(movedHtml).toContain("text-warning-foreground");

    const notifiedHtml = renderToStaticMarkup(
      createElement(ItemsPanel, {
        controller: {
          ...controller,
          shell: {
            ...controller.shell,
            items: [
              botItemSummaryFromView(
                itemFixture({ handoffStatus: "notified", handoffError: null }),
              ),
            ],
          },
        },
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      }),
    );
    expect(notifiedHtml).toContain("Notified");
    expect(notifiedHtml).not.toContain("Connector offline");

    const pendingHtml = renderToStaticMarkup(
      createElement(ItemsPanel, {
        controller: {
          ...controller,
          shell: {
            ...controller.shell,
            items: [
              botItemSummaryFromView(
                itemFixture({ handoffStatus: "pending_delivery", handoffError: "Delivery failed" }),
              ),
            ],
          },
        },
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      }),
    );
    expect(pendingHtml).toContain("Notification pending");
    expect(pendingHtml).toContain("Delivery failed");
  });

  it("renders the Assignee control on BotHomePanel active items", () => {
    const fixtures = botsForController();
    const event = assignmentEventFixture();
    const base = createInitialBotsControllerState();
    const controller: BotsControllerState = {
      ...base,
      environmentId: ENVIRONMENT_ID,
      botRecords: fixtures.botRecords,
      selectedBotId: BOT_A,
      selectedBot: botRecord({ botId: BOT_A }),
      selectedHomeChat: chatFixture(),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${THREAD_ID}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
          botId: BOT_A,
          chatId: HOME_CHAT_A,
          chatKind: "home",
          title: "Home",
        },
      },
      shell: {
        ...base.shell,
        bots: fixtures.bots,
        items: [
          botItemSummaryFromView(
            itemFixture({
              assigneeKind: "owner",
              handoffStatus: "notified",
              legacyAliases: [{ botId: BOT_B, botName: "Beta", number: 7 }],
              assignmentEvents: [event],
            }),
          ),
        ],
      },
    };
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller,
    });
    const html = renderToStaticMarkup(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        machines: [],
        onOpenThread: () => {},
      }),
    );
    expect(html).toContain('data-testid="bot-home-item-item-1"');
    expect(html).toContain('data-testid="bot-home-item-item-1-assignee"');
    expect(html).toContain("Assigned to me");
    expect(html).toContain("From Beta#7");
    expect(html).toContain("Notified");
  });

  it("formats assignment events as quiet system lines and client errors with actionable copy", () => {
    const gt = fakeGt();
    const fixtures = botsForController();
    const controller: BotsControllerState = {
      ...createInitialBotsControllerState(),
      environmentId: ENVIRONMENT_ID,
      botRecords: fixtures.botRecords,
      shell: { ...createInitialBotsControllerState().shell, bots: fixtures.bots },
    };
    const event = assignmentEventFixture();
    expect(botItemAssignmentEventText(event, controller, gt)).toBe("Reassigned from Beta to Me");
    const readableEvent = assignmentEventFixture({
      fromAssigneeKind: "bot",
      fromBotName: null,
      fromBotId: BOT_B,
      toBotId: BOT_A,
      toBotName: "Alpha",
      toAssigneeKind: "owner",
    });
    expect(botItemAssignmentEventText(readableEvent, controller, gt)).toBe(
      "Reassigned from Beta to Me",
    );
    expect(
      botItemReassignErrorMessage(
        {
          kind: "conflict",
          code: "item_closed",
          message: "Item item-1 is done; reopen it before reassigning.",
        },
        gt,
      ),
    ).toContain("Reopen it before reassigning");
    expect(
      botItemReassignErrorMessage(
        {
          kind: "conflict",
          code: "target_bot_paused",
          message: "Target bot bot-b is paused.",
        },
        gt,
      ),
    ).toContain("paused");
    expect(
      botItemReassignErrorMessage(
        {
          kind: "conflict",
          code: "version_conflict",
          message: "Item item-1 expected version 1, but is at version 2.",
        },
        gt,
      ),
    ).toContain("changed");
    expect(
      botItemReassignErrorMessage(
        {
          kind: "conflict",
          code: "delete_blocked",
          message: "Bot bot-a cannot be deleted until owner item #1 is migrated.",
        },
        gt,
      ),
    ).toContain("owner item #1");
  });

  it("opens the Assignee popover, filters targets and chats, sends note + chat, and updates the source list", async () => {
    const reassignInputs: Array<Record<string, unknown>> = [];
    const chatCalls: Array<{ readonly botId: string; readonly kind?: string }> = [];
    const workspaceCalls: string[] = [];
    const event = assignmentEventFixture({
      fromBotId: BOT_A,
      fromBotName: "Alpha",
      fromAssigneeKind: "bot",
      fromNumber: 1,
      toBotId: BOT_B,
      toBotName: "Beta",
      toAssigneeKind: "bot",
      toChatId: SIDE_CHAT_B,
      toNumber: 4,
    });
    const movedItem = itemFixture({
      botId: BOT_B,
      chatId: SIDE_CHAT_B,
      number: 4,
      version: 2,
      assigneeKind: "bot",
      assignmentVersion: 2,
      handoffStatus: "waiting_to_notify",
      handoffError: null,
      legacyAliases: [{ botId: BOT_A, botName: "Alpha", number: 1 }],
      assignmentEvents: [event],
    });
    const chats: ReadonlyArray<BotWorkspaceSnapshotView["homeChat"]> = [
      chatFixture({ chatId: HOME_CHAT_B, botId: BOT_B, kind: "home", title: "Home" }),
      chatFixture({
        chatId: SIDE_CHAT_B,
        botId: BOT_B,
        kind: "side",
        title: "Investigate side chat",
      }),
      chatFixture({
        chatId: "chat-b-automation",
        botId: BOT_B,
        kind: "automation",
        title: "Automation chat",
      }),
      chatFixture({
        chatId: "chat-b-group",
        botId: BOT_B,
        kind: "group",
        title: "Group chat",
      }),
      chatFixture({
        chatId: "chat-b-external",
        botId: BOT_B,
        kind: "external",
        title: "External chat",
      }),
      chatFixture({
        chatId: "chat-b-archived",
        botId: BOT_B,
        kind: "side",
        status: "archived",
        title: "Archived side",
      }),
      chatFixture({
        chatId: "chat-b-closed",
        botId: BOT_B,
        kind: "side",
        status: "closed",
        title: "Closed side",
      }),
    ];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        chatsList: async (input) => {
          chatCalls.push({
            botId: String(input.botId),
            ...(input.kind === undefined ? {} : { kind: input.kind }),
          });
          return {
            ok: true,
            value: {
              chats: String(input.botId) === String(BOT_B) ? chats : [],
            },
          };
        },
        itemReassign: async (input) => {
          reassignInputs.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              item: movedItem,
              event,
              unchanged: false,
              replayed: false,
              handoffStatus: "waiting_to_notify",
              handoffError: null,
            },
          };
        },
        workspaceGet: async (input) => {
          workspaceCalls.push(String(input.botId));
          const bot =
            input.botId === BOT_B
              ? botRecord({ botId: BOT_B, name: "Beta" })
              : botRecord({ botId: BOT_A, name: "Alpha" });
          return {
            ok: true,
            value: workspaceSnapshotFixture(bot, {
              items: input.botId === BOT_B ? [movedItem] : [],
            }),
          };
        },
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              { bot: botRecord({ botId: BOT_A, name: "Alpha" }), now: emptyNow },
              { bot: botRecord({ botId: BOT_B, name: "Beta" }), now: emptyNow },
            ],
          },
        }),
      }),
    );
    seedSelectedBot();

    const harnessRoot = document.createElement("div");
    document.body.append(harnessRoot);
    const portalRoot = document.createElement("div");
    document.body.append(portalRoot);
    const root = createRoot(harnessRoot);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    function Harness() {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ItemsPanel, {
        controller,
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      });
    }
    const nextHarness = createElement(
      PortalContainerContext,
      { value: portalRoot },
      createElement(Harness),
    );
    await act(async () => {
      root.render(nextHarness);
    });
    try {
      const trigger = harnessRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-item-item-1-assignee"]',
      );
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger?.click();
      });
      await act(async () => {
        await drain();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-popover"]'),
      ).not.toBeNull();
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-option-owner"]')
          ?.textContent,
      ).toContain("Me");
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-option-bot-b"]')
          ?.textContent,
      ).toContain("Beta");
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-option-bot-a"]')
          ?.textContent,
      ).toContain("Alpha");
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-option-bot-paused"]'),
      ).toBeNull();
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-option-bot-archived"]'),
      ).toBeNull();

      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-1-assignee-option-bot-b"]')
          ?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-1-advanced-toggle"]')
          ?.click();
        await drain();
      });
      expect(
        chatCalls.some((call) => call.botId === String(BOT_B) && call.kind === undefined),
      ).toBe(true);
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-target-chat-chat-b-home"]'),
      ).not.toBeNull();
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-target-chat-chat-b-side"]')
          ?.textContent,
      ).toContain("Investigate side chat");
      for (const excluded of [
        "chat-b-automation",
        "chat-b-group",
        "chat-b-external",
        "chat-b-archived",
        "chat-b-closed",
      ]) {
        expect(
          portalRoot.querySelector(`[data-testid="bot-item-item-1-target-chat-${excluded}"]`),
        ).toBeNull();
      }
      const note = portalRoot.querySelector<HTMLTextAreaElement>(
        '[data-testid="bot-item-item-1-handoff-note"]',
      );
      expect(note).not.toBeNull();
      await act(async () => {
        if (note !== null) setTextareaValue(note, "Please inspect the failure");
        portalRoot
          .querySelector<HTMLButtonElement>(
            '[data-testid="bot-item-item-1-target-chat-chat-b-side"]',
          )
          ?.click();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-1-reassign-submit"]')
          ?.click();
        await drain();
      });
      expect(reassignInputs).toHaveLength(1);
      expect(reassignInputs[0]).toMatchObject({
        itemId: "item-1",
        expectedVersion: 1,
        target: { kind: "bot", botId: BOT_B, chatId: SIDE_CHAT_B },
        note: "Please inspect the failure",
      });
      expect(workspaceCalls).toContain(String(BOT_A));
      expect(
        useBotsStore.getState().controller.shell.items.some((row) => row.id === "item-1"),
      ).toBe(false);
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-assignee-popover"]'),
      ).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      harnessRoot.remove();
      portalRoot.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  it("shows closed-item, rejected-reassign and detail activity states inline", async () => {
    const detailsEvent = assignmentEventFixture({ note: "Loaded handoff note" });
    const getItemCalls: Array<Record<string, unknown>> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        itemGet: async (input) => {
          getItemCalls.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              item: itemFixture({
                assignmentEvents: [detailsEvent],
              }),
              movedFrom: null,
              assignmentEvents: [detailsEvent],
            },
          };
        },
        itemReassign: async () => ({
          ok: false,
          error: {
            kind: "conflict",
            code: "target_bot_paused",
            message: "Target bot bot-b is paused; resume it before assigning work to it.",
          },
        }),
      }),
    );
    seedSelectedBot({
      items: [
        itemFixture({ status: "done", closedAt: T1 }),
        itemFixture({ itemId: "item-2", number: 2, title: "Open item" }),
      ],
    });
    const harnessRoot = document.createElement("div");
    document.body.append(harnessRoot);
    const portalRoot = document.createElement("div");
    document.body.append(portalRoot);
    const root = createRoot(harnessRoot);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    function Harness() {
      const controller = useBotsStore((state) => state.controller);
      return createElement(ItemsPanel, {
        controller,
        botId: BOT_A,
        homeChatId: HOME_CHAT_A,
      });
    }
    await act(async () => {
      root.render(
        createElement(PortalContainerContext, { value: portalRoot }, createElement(Harness)),
      );
    });
    try {
      await act(async () => {
        harnessRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-1-assignee"]')
          ?.click();
      });
      await act(async () => {
        await drain();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-1-closed-notice"]')?.textContent,
      ).toContain("Reopen it before reassigning");
      expect(
        portalRoot.querySelector<HTMLButtonElement>(
          '[data-testid="bot-item-item-1-reassign-submit"]',
        )?.disabled,
      ).toBe(true);
      await act(async () => {
        harnessRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-1-details"]')
          ?.click();
        await drain();
      });
      expect(getItemCalls).toEqual([{ itemId: "item-1" }]);
      expect(
        harnessRoot.querySelector('[data-testid="bot-item-item-1-events"]')?.textContent,
      ).toContain("Reassigned from Beta to Me");
      expect(
        harnessRoot.querySelector('[data-testid="bot-item-item-1-events"]')?.textContent,
      ).toContain("Loaded handoff note");
      expect(
        harnessRoot.querySelectorAll('[data-testid^="bot-item-item-1-assignment-event-"]').length,
      ).toBe(1);

      await act(async () => {
        harnessRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-2-assignee"]')
          ?.click();
      });
      await act(async () => {
        await drain();
      });
      await act(async () => {
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-2-assignee-option-bot-b"]')
          ?.click();
        portalRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-item-item-2-reassign-submit"]')
          ?.click();
        await drain();
      });
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-2-reassign-error"]')?.textContent,
      ).toContain("paused");
      expect(
        portalRoot.querySelector('[data-testid="bot-item-item-2-assignee-popover"]'),
      ).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      harnessRoot.remove();
      portalRoot.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  it("answers a projected moved wait on the new host and opens its item chat instead of the old chat", async () => {
    const SIDE_THREAD_B = ThreadId.make("thread-b-side");
    const answerInputs: Array<Parameters<BotRpcInvoker["waitsAnswer"]>[0]> = [];
    const openedThreads: Array<ScopedThreadRef> = [];
    let openedSettings = 0;
    const movedItem = itemFixture({
      itemId: "item-1",
      botId: BOT_B,
      chatId: SIDE_CHAT_B,
      number: 1,
      title: "Moved work",
    });
    const projectedWait: BotWaitView = {
      waitId: "wait-moved",
      botId: BOT_A,
      chatId: HOME_CHAT_A,
      itemId: "item-1",
      kind: "decision",
      reason: "Approve the moved work?",
      status: "active",
      dueAt: null,
      resolution: null,
      createdAt: T0,
      updatedAt: T0,
      resolvedAt: null,
    };
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        waitsAnswer: async (input) => {
          answerInputs.push(input);
          return {
            ok: true,
            value: {
              outcome: "applied" as const,
              wait: {
                waitId: "wait-moved",
                botId: BOT_A,
                kind: "decision",
                status: "resolved" as const,
                version: 2,
                resolution: input.decision.kind,
                resolvedAt: T1,
                decision: {
                  kind: input.decision.kind,
                  ...(input.decision.text === undefined ? {} : { text: input.decision.text }),
                },
              },
              deliveryActionId: null,
              deliveryDeferredReason: null,
            },
          };
        },
        workspaceGet: async () => ({
          ok: true,
          value: workspaceSnapshotFixture(botRecord({ botId: BOT_B, name: "Beta" }), {
            homeChat: chatFixture({ chatId: HOME_CHAT_B, botId: BOT_B }),
            chats: [
              chatFixture({ chatId: HOME_CHAT_B, botId: BOT_B }),
              chatFixture({
                chatId: SIDE_CHAT_B,
                botId: BOT_B,
                kind: "side",
                title: "Moved work",
              }),
            ],
            items: [movedItem],
          }),
        }),
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
        suggestionsList: async () => ({ ok: true, value: { suggestions: [] } }),
      }),
    );
    resetBotsStoreForTest();
    const base = createInitialBotsControllerState();
    const fixtures = botsForController();
    const controller: BotsControllerState = {
      ...base,
      environmentId: ENVIRONMENT_ID,
      botRecords: fixtures.botRecords,
      selectedBotId: BOT_B,
      selectedBot: botRecord({ botId: BOT_B, name: "Beta" }),
      selectedHomeChat: chatFixture({ chatId: HOME_CHAT_B, botId: BOT_B }),
      threadBindings: {
        [`${ENVIRONMENT_ID}:${SIDE_THREAD_B}`]: {
          environmentId: ENVIRONMENT_ID,
          threadId: SIDE_THREAD_B,
          botId: BOT_B,
          chatId: SIDE_CHAT_B,
          chatKind: "side",
          title: "Moved work",
          homeEnvironmentId: ENVIRONMENT_ID,
        },
      },
      shell: {
        ...base.shell,
        bots: fixtures.bots,
        items: [botItemSummaryFromView(movedItem)],
      },
      waits: [projectedWait],
    };
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      controller,
    });

    const harnessRoot = document.createElement("div");
    document.body.append(harnessRoot);
    const root = createRoot(harnessRoot);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(
          createElement(BotHomePanel, {
            threadRef: scopeThreadRef(ENVIRONMENT_ID, SIDE_THREAD_B),
            machines: [],
            onOpenThread: (ref) => openedThreads.push(ref),
            onOpenSettings: () => {
              openedSettings += 1;
            },
          }),
        );
        await drain();
      });
      const openButton = harnessRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-wait-open-wait-moved"]',
      );
      expect(openButton).not.toBeNull();
      const answerButton = harnessRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-wait-answer-wait-moved"]',
      );
      expect(answerButton).not.toBeNull();

      await act(async () => {
        openButton?.click();
      });
      expect(openedThreads).toEqual([{ environmentId: ENVIRONMENT_ID, threadId: SIDE_THREAD_B }]);
      expect(openedSettings).toBe(0);

      await act(async () => {
        answerButton?.click();
      });
      const answerInput = harnessRoot.querySelector<HTMLInputElement>(
        '[data-testid="bot-need-wait-moved"] input',
      );
      expect(answerInput).not.toBeNull();
      await act(async () => {
        if (answerInput !== null) setInputValue(answerInput, "Ship it");
      });
      await act(async () => {
        harnessRoot
          .querySelector<HTMLButtonElement>('[data-testid="bot-wait-answer-submit-wait-moved"]')
          ?.click();
        await drain();
      });
      expect(answerInputs).toHaveLength(1);
      expect(answerInputs[0]).toMatchObject({
        botId: BOT_B,
        waitId: "wait-moved",
        decision: { kind: "answer", text: "Ship it" },
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      harnessRoot.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    }
  });
});
