// oxlint-disable t3code/no-dom-test-environment -- the overhaul suite exercises interactive settings panels and modals in jsdom
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom roots are explicitly disposed after each test
// oxlint-disable effecttsgo/node-builtin-import -- scans the touched Bot component sources for forbidden classes and raw controls
// @vitest-environment jsdom
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { BotId } from "@t3tools/contracts/botMcp";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { SidebarProvider } from "../ui/sidebar";
import { isBotProfileDraftDirty } from "./botDraftGuard";
import { BotHomePanel } from "./BotHomePanel";
import { BotSettingsModal } from "./settings/BotSettingsModal";
import {
  BotConnectorsPanel,
  larkWebhookUrl,
  resolveWebhookOrigin,
} from "./settings/BotConnectorsPanel";
import { BotMachineAuthorityPanel } from "./settings/BotMachineAuthorityPanel";
import { BotModelDefaultsEditor } from "./settings/BotModelDefaultsEditor";
import {
  createInitialBotsControllerState,
  makeDefaultBotRpcInvoker,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  useBotsStore,
  type BotConnectorAccountView,
  type BotRecord,
  type BotRpcInvoker,
  type BotsControllerState,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:settings-overhaul");
const BOT_ID = BotId.make("bot-1");
const THREAD_ID = ThreadId.make("thread-1");
const T0 = "2026-12-30T00:00:00.000Z";

const roots: Root[] = [];
const containers: HTMLElement[] = [];

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 30; hop += 1) await Promise.resolve();
};

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  await act(async () => {
    root.render(element);
    await drain();
  });
  return container;
}

async function unmountAll(): Promise<void> {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
}

async function click(selector: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(selector);
  if (target === null) throw new Error(`Missing element: ${selector}`);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await drain();
  });
}

async function setTextareaValue(textarea: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await drain();
  });
}

async function blurInput(input: HTMLElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await drain();
  });
}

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

function mockInvoker(overrides: Partial<BotRpcInvoker>): BotRpcInvoker {
  const base = { ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID) };
  delete base.summariesList;
  delete base.botThreadResolve;
  return { ...base, ...overrides };
}

function generalController(overrides: Partial<BotsControllerState> = {}): BotsControllerState {
  const base = createInitialBotsControllerState();
  const selectedBot = botRecord();
  return {
    ...base,
    environmentId: ENVIRONMENT_ID,
    selectedBotId: BOT_ID,
    selectedBot,
    shell: { ...base.shell, bots: [botSummary()] },
    ...overrides,
  };
}

function seedBotStore(controller: BotsControllerState): void {
  useBotsStore.setState({
    environmentId: ENVIRONMENT_ID,
    botCapableEnvironmentIds: [ENVIRONMENT_ID],
    controller,
  });
}

const savedModelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  resetBotsStoreForTest();
  setBotRpcInvokerFactoryForTest(null);
  if (typeof window.matchMedia !== "function") {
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

afterEach(async () => {
  await unmountAll();
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("Bot settings overhaul", () => {
  it("3A: renders no primary Save buttons and puts inline SaveMark status beside each field", async () => {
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
      }),
    );
    const controller = generalController();
    seedBotStore(controller);

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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

    expect(document.querySelector('[data-testid="bot-general-save"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-model-defaults-save"]')).toBeNull();
    const saveButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => /^Save (changes|model defaults)$/.test(button.textContent?.trim() ?? ""),
    );
    expect(saveButtons).toHaveLength(0);

    for (const fieldId of ["bot-general-name", "bot-general-purpose"]) {
      const label = document.querySelector(`label[for="${fieldId}"]`);
      expect(label, fieldId).not.toBeNull();
      expect(label?.parentElement?.querySelector('[role="status"]'), fieldId).not.toBeNull();
      const input = document.getElementById(fieldId);
      expect(input, fieldId).not.toBeNull();
    }
    const avatarLabel = [...document.querySelectorAll("span")].find(
      (span) => span.textContent?.trim() === "Avatar",
    );
    expect(avatarLabel?.parentElement?.querySelector('[role="status"]')).not.toBeNull();

    await click('[data-testid="bot-general-more"]');
    const menuLabels = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent?.trim() ?? "",
    );
    expect(menuLabels.some((label) => label.includes("Pause"))).toBe(true);
    expect(menuLabels.some((label) => label.includes("Copy"))).toBe(true);
    expect(menuLabels.some((label) => label.includes("Delete"))).toBe(true);
    await unmountAll();

    const onSave = vi.fn(async () => true);
    await mount(
      createElement(BotModelDefaultsEditor, {
        botDefaultModelSelection: savedModelSelection,
        workerDefaultModelSelection: null,
        instanceEntries: [],
        modelOptionsByInstance: new Map(),
        editable: true,
        saving: false,
        onSave,
      }),
    );
    for (const field of ["bot", "worker"]) {
      const row = document.querySelector(`[data-testid="bot-model-defaults-${field}-row"]`);
      expect(row, field).not.toBeNull();
      expect(row?.querySelector('[role="status"]'), field).not.toBeNull();
    }
    expect(
      [...document.querySelectorAll<HTMLButtonElement>("button")].some(
        (button) => button.textContent?.trim() === "Save model defaults",
      ),
    ).toBe(false);
  });

  it("3A: auto-saves on blur and change, skips no-ops, and retries failures", async () => {
    const updates: Array<Record<string, unknown>> = [];
    let failUpdate = false;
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
          updates.push({ ...input });
          if (failUpdate) {
            return { ok: false, error: { kind: "unavailable", message: "Offline" } };
          }
          return {
            ok: true,
            value: {
              bot: botRecord({
                name: input.name ?? "Alpha",
                mascot: input.mascot ?? null,
              }),
            },
          };
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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

    const nameInput = document.getElementById("bot-general-name") as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    if (nameInput === null) return;
    await setInputValue(nameInput, "Renamed Alpha");
    expect(updates).toHaveLength(0);
    await blurInput(nameInput);
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toMatchObject({ botId: BOT_ID, name: "Renamed Alpha" });
    const nameStatus = document
      .querySelector('label[for="bot-general-name"]')
      ?.parentElement?.querySelector('[role="status"]');
    await vi.waitFor(() => expect(nameStatus?.textContent).toContain("Saved"));

    await blurInput(nameInput);
    await act(async () => {
      await drain();
    });
    expect(updates).toHaveLength(1);

    await click('[data-testid="bot-general-mascot-material-plush"]');
    await vi.waitFor(() => expect(updates).toHaveLength(2));
    expect(String(updates[1]?.mascot)).toContain("plush");

    failUpdate = true;
    await setInputValue(nameInput, "Renamed Beta");
    await blurInput(nameInput);
    await vi.waitFor(() => expect(updates).toHaveLength(3));
    await vi.waitFor(() => expect(nameStatus?.textContent).toContain("Not saved"));
    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retry).not.toBeUndefined();

    failUpdate = false;
    await act(async () => {
      retry?.click();
      await drain();
    });
    await vi.waitFor(() => expect(updates).toHaveLength(4));
    await vi.waitFor(() => expect(nameStatus?.textContent).toContain("Saved"));
  });

  it("3A: auto-saves model defaults and retries failed saves with Not saved + Try again", async () => {
    const onSave = vi.fn(async () => true);
    onSave.mockResolvedValueOnce(false);
    onSave.mockResolvedValueOnce(true);
    await mount(
      createElement(BotModelDefaultsEditor, {
        botDefaultModelSelection: savedModelSelection,
        workerDefaultModelSelection: null,
        instanceEntries: [],
        modelOptionsByInstance: new Map(),
        editable: true,
        saving: false,
        onSave,
      }),
    );

    const row = document.querySelector('[data-testid="bot-model-defaults-bot-row"]');
    expect(row).not.toBeNull();
    await click('[data-testid="bot-model-defaults-bot-clear"]');
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ botDefaultModelSelection: null });
    await vi.waitFor(() =>
      expect(row?.querySelector('[role="status"]')?.textContent).toContain("Not saved"),
    );
    const retryButton = [...(row?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retryButton).not.toBeUndefined();

    await act(async () => {
      retryButton?.click();
      await drain();
    });
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(row?.querySelector('[role="status"]')?.textContent).toContain("Saved"),
    );
  });

  it("2A: lists only connected/pending accounts and opens the app catalog dialog", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    const pendingLark = connectorFixture({
      accountId: "lark-pending",
      platform: "lark",
      displayName: "Lark Bot",
      externalAccountId: "lark-pending",
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "connected",
        appEnabled: false,
        groupMsgStatus: "pending_admin",
      },
    });
    const controller = generalController({
      connectors: [
        connectorFixture({
          accountId: "tg-connected",
          externalAccountId: "tg-connected",
          displayName: "Telegram Bot",
        }),
        pendingLark,
        connectorFixture({
          accountId: "slack-old",
          platform: "slack",
          status: "revoked",
          displayName: "Old Slack",
        }),
      ],
    });
    seedBotStore(controller);

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotConnectorsPanel, {
          controller,
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });

    const accountsGroup = document.querySelector('[data-testid="bot-connector-accounts"]');
    expect(accountsGroup).not.toBeNull();
    expect(document.querySelector('[data-slot="settings-group"]')).toBeNull();
    expect(accountsGroup?.getAttribute("data-slot")).toBeNull();
    expect(accountsGroup?.classList.contains("divide-y")).toBe(true);
    expect(accountsGroup?.className).toContain("divide-border/50");
    expect(accountsGroup?.querySelector('[data-slot="settings-row"]')).not.toBeNull();
    expect(accountsGroup?.querySelector('[role="switch"]')).not.toBeNull();
    expect(
      accountsGroup?.querySelector('[data-testid="bot-connector-tg-connected"]'),
    ).not.toBeNull();
    expect(
      accountsGroup?.querySelector('[data-testid="bot-connector-lark-pending"]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-slack-old"]')).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/No .* account connected yet/i);

    await click('[data-testid="bot-connectors-add"]');
    const catalog = document.querySelector('[data-testid="bot-app-catalog"]');
    expect(catalog).not.toBeNull();
    for (const platform of ["telegram", "lark", "slack", "discord"]) {
      expect(
        catalog?.querySelector(`[data-testid="bot-connector-app-${platform}"]`),
        platform,
      ).not.toBeNull();
    }
    const chatHeading = [...(catalog?.querySelectorAll("h3") ?? [])].find(
      (heading) => heading.textContent?.trim() === "Chat connectors",
    );
    const mcpHeading = [...(catalog?.querySelectorAll("h3") ?? [])].find(
      (heading) => heading.textContent?.trim() === "MCP apps",
    );
    expect(chatHeading).not.toBeUndefined();
    expect(mcpHeading).not.toBeUndefined();
    if (chatHeading !== undefined && mcpHeading !== undefined) {
      expect(chatHeading.compareDocumentPosition(mcpHeading)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }

    const search = catalog?.querySelector<HTMLInputElement>('input[aria-label="Search apps"]');
    expect(search?.closest('[data-slot="input-group"]')).not.toBeNull();
    expect(
      search
        ?.closest('[data-slot="input-group"]')
        ?.querySelector('[data-slot="input-group-addon"] svg'),
    ).not.toBeNull();
    expect(catalog?.querySelector('[data-slot="toggle-group"]')).toBeNull();
    const categoryGroup = catalog?.querySelector('[role="group"][aria-label="Category"]');
    expect(categoryGroup).not.toBeNull();
    expect(categoryGroup?.getAttribute("data-slot")).toBeNull();
    expect(categoryGroup?.classList.contains("flex-nowrap")).toBe(true);
    expect(categoryGroup?.classList.contains("rounded-lg")).toBe(false);
    expect(categoryGroup?.parentElement?.classList.contains("overflow-x-auto")).toBe(true);
    const categoryButtons = [
      ...(categoryGroup?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ];
    expect(categoryButtons).toHaveLength(3);
    expect(
      categoryButtons.filter((button) => button.getAttribute("aria-pressed") === "true"),
    ).toHaveLength(1);
    expect(categoryButtons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(catalog?.querySelector('[data-testid="bot-app-mcp-catalog"]')).not.toBeNull();
  });

  it("never builds a Lark webhook URL from an opaque null origin", () => {
    expect(resolveWebhookOrigin("https://env.example.com/", "null")).toBe(
      "https://env.example.com",
    );
    expect(resolveWebhookOrigin(null, "http://localhost:5173")).toBe("http://localhost:5173");
    expect(resolveWebhookOrigin("null", "null")).toBe("");
    expect(resolveWebhookOrigin(null, "about:blank")).toBe("");
    expect(larkWebhookUrl("acct", resolveWebhookOrigin("null", "null"))).toBe(
      "/bot-connectors/lark/webhook/acct",
    );
    expect(larkWebhookUrl("acct", resolveWebhookOrigin(null, "null"))).not.toContain("null");
  });

  it("keeps env B's controller and A's aggregated cache unpolluted by a late env A save", async () => {
    const envB = EnvironmentId.make("environment:settings-overhaul-b");
    const botBId = BotId.make("bot-b");
    const updateDeferred = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
    const updateCalls: Array<Record<string, unknown>> = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        update: async (input) => {
          updateCalls.push(input as unknown as Record<string, unknown>);
          return updateDeferred.promise;
        },
      }),
    );
    const base = createInitialBotsControllerState();
    const recordA = botRecord();
    const recordB = botRecord({ botId: botBId, name: "Beta" });
    const summaryA = botSummary({ name: "Alpha" });
    const summaryB = botSummary({ id: botBId, name: "Beta" });
    useBotsStore.setState({
      environmentId: ENVIRONMENT_ID,
      botCapableEnvironmentIds: [ENVIRONMENT_ID, envB],
      controller: {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        selectedBot: recordA,
        shell: { ...base.shell, bots: [summaryA] },
      },
      aggregatedBots: [
        { environmentId: ENVIRONMENT_ID, machineLabel: "A Mac", connected: true, bot: summaryA },
        { environmentId: envB, machineLabel: "B Mac", connected: true, bot: summaryB },
      ],
    });

    const pending = useBotsStore.getState().updateBot({ botId: BOT_ID, name: "Alpha Renamed" });
    expect(updateCalls).toHaveLength(1);

    useBotsStore.setState({
      environmentId: envB,
      controller: {
        ...base,
        environmentId: envB,
        selectedBotId: botBId,
        selectedBot: recordB,
        shell: { ...base.shell, bots: [summaryB] },
      },
    });

    updateDeferred.resolve({
      ok: true,
      value: { bot: botRecord({ name: "Alpha Renamed" }) },
    });
    const result = await pending;
    expect(result.ok).toBe(false);

    const state = useBotsStore.getState();
    expect(state.controller.environmentId).toBe(envB);
    expect(state.controller.selectedBotId).toBe(botBId);
    expect(state.controller.selectedBot?.name).toBe("Beta");
    expect(state.controller.shell.bots.map((bot) => bot.name)).toEqual(["Beta"]);
    expect(state.controller.notice).toBeNull();
    expect(
      state.aggregatedBots.find((entry) => String(entry.environmentId) === String(ENVIRONMENT_ID))
        ?.bot.name,
    ).toBe("Alpha");
    expect(
      state.aggregatedBots.find((entry) => String(entry.environmentId) === String(envB))?.bot.name,
    ).toBe("Beta");
  });

  it("blocks Purpose auto-save before a reliable SOUL.md baseline and preserves drafts across retry reads", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const initialRead = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["homeFileRead"]>>>();
    const retryRead = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["homeFileRead"]>>>();
    let reads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async () => {
          reads += 1;
          if (reads === 1) return initialRead.promise;
          return retryRead.promise;
        },
        homeFileWrite: async (_botId, input) => {
          writes.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              path: "SOUL.md",
              revision: 2,
              content: input.content,
              createdAt: T0,
              replayed: false,
            },
          };
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
          environmentId: ENVIRONMENT_ID,
          machines: [],
          includeAuthority: false,
          includeDiagnostics: false,
          includeUndelivered: false,
        }),
      ),
    );
    const purposeInput = () => document.querySelector<HTMLTextAreaElement>("#bot-general-purpose");
    expect(purposeInput()?.disabled).toBe(true);
    await blurInput(purposeInput()!);
    expect(writes).toHaveLength(0);

    await act(async () => {
      initialRead.resolve({
        ok: true,
        value: {
          botId: BOT_ID,
          path: "SOUL.md",
          revision: 1,
          content: "# Soul\n\n## Goal\nServer purpose",
          updatedAt: T0,
        },
      });
      await drain();
    });
    expect(purposeInput()?.disabled).toBe(false);
    expect(purposeInput()?.value).toBe("Server purpose");

    await unmountAll();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async () => ({
          ok: false,
          error: { kind: "unavailable", message: "SOUL read failed" },
        }),
        homeFileWrite: async (_botId, input) => {
          writes.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              path: "SOUL.md",
              revision: 3,
              content: input.content,
              createdAt: T0,
              replayed: false,
            },
          };
        },
      }),
    );
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    expect(document.querySelector('[data-testid="bot-general-purpose-load-error"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-general-purpose-retry-read"]')).not.toBeNull();
    expect(purposeInput()?.disabled).toBe(false);
    await setTextareaValue(purposeInput()!, "Draft purpose");
    await blurInput(purposeInput()!);
    expect(writes).toHaveLength(0);

    await unmountAll();
    reads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        homeFileRead: async () => {
          reads += 1;
          if (reads === 1) {
            return { ok: false, error: { kind: "unavailable", message: "SOUL read failed" } };
          }
          return retryRead.promise;
        },
        homeFileWrite: async (_botId, input) => {
          writes.push(input as unknown as Record<string, unknown>);
          return {
            ok: true,
            value: {
              botId: BOT_ID,
              path: "SOUL.md",
              revision: 4,
              content: input.content,
              createdAt: T0,
              replayed: false,
            },
          };
        },
      }),
    );
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    await setTextareaValue(purposeInput()!, "Draft purpose");
    await blurInput(purposeInput()!);
    expect(writes).toHaveLength(0);
    await click('[data-testid="bot-general-purpose-retry-read"]');
    await act(async () => {
      retryRead.resolve({
        ok: true,
        value: {
          botId: BOT_ID,
          path: "SOUL.md",
          revision: 3,
          content: "# Soul\n\n## Goal\nLatest server purpose",
          updatedAt: T0,
        },
      });
      await drain();
    });
    expect(purposeInput()?.value).toBe("Draft purpose");
    await blurInput(purposeInput()!);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ path: "SOUL.md", baseVersion: 3 });
    expect(String(writes[0]?.content)).toContain("Draft purpose");
  });

  it("queues A -> B -> A edits while B is in flight and settles the baseline on A", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const pendingUpdates: Array<
      ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>>
    > = [];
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
        update: (input) => {
          updates.push(input as unknown as Record<string, unknown>);
          const deferred = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
          pendingUpdates.push(deferred);
          return deferred.promise;
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    const nameInput = document.getElementById("bot-general-name") as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    if (nameInput === null) return;
    await setInputValue(nameInput, "Beta");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);

    await setInputValue(nameInput, "Alpha");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);

    await act(async () => {
      pendingUpdates[0]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Beta" }) },
      });
      await drain();
    });
    await vi.waitFor(() => expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Alpha"]));
    const nameStatus = document
      .querySelector('label[for="bot-general-name"]')
      ?.parentElement?.querySelector('[role="status"]');
    expect(nameStatus?.textContent ?? "").not.toContain("Saved");

    await act(async () => {
      pendingUpdates[1]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Alpha" }) },
      });
      await drain();
    });
    await vi.waitFor(() => expect(nameStatus?.textContent).toContain("Saved"));
    expect(nameInput.value).toBe("Alpha");
    await blurInput(nameInput);
    await act(async () => {
      await drain();
    });
    expect(updates).toHaveLength(2);
  });

  it("keeps dirty and retryable when B commits while A is queued and A then fails", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const pendingUpdates: Array<
      ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>>
    > = [];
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
        update: (input) => {
          updates.push(input as unknown as Record<string, unknown>);
          const deferred = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
          pendingUpdates.push(deferred);
          return deferred.promise;
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    const nameInput = document.getElementById("bot-general-name") as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    if (nameInput === null) return;
    const nameStatus = () =>
      document
        .querySelector('label[for="bot-general-name"]')
        ?.parentElement?.querySelector('[role="status"]');

    await setInputValue(nameInput, "Beta");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);
    await setInputValue(nameInput, "Alpha");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true),
    );

    await act(async () => {
      pendingUpdates[0]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Beta" }) },
      });
      await drain();
    });
    await vi.waitFor(() => expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Alpha"]));
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true),
    );

    await act(async () => {
      pendingUpdates[1]?.resolve({
        ok: false,
        error: { kind: "unavailable", message: "Offline" },
      });
      await drain();
    });
    await vi.waitFor(() => expect(nameStatus()?.textContent).toContain("Not saved"));
    expect(nameStatus()?.textContent).not.toContain("Saved");
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);
    expect(nameInput.value).toBe("Alpha");
    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retry).not.toBeUndefined();
    await act(async () => {
      retry?.click();
      await drain();
    });
    await vi.waitFor(() =>
      expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Alpha", "Alpha"]),
    );
    await act(async () => {
      pendingUpdates[2]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Alpha" }) },
      });
      await drain();
    });
    await vi.waitFor(() => expect(nameStatus()?.textContent).toContain("Saved"));
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false),
    );
  });

  it("keeps dirty and retryable when B fails and the compensating A also fails", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const pendingUpdates: Array<
      ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>>
    > = [];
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
        update: (input) => {
          updates.push(input as unknown as Record<string, unknown>);
          const deferred = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
          pendingUpdates.push(deferred);
          return deferred.promise;
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    const nameInput = document.getElementById("bot-general-name") as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    if (nameInput === null) return;
    const nameStatus = () =>
      document
        .querySelector('label[for="bot-general-name"]')
        ?.parentElement?.querySelector('[role="status"]');

    await setInputValue(nameInput, "Beta");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);
    await setInputValue(nameInput, "Alpha");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);

    await act(async () => {
      pendingUpdates[0]?.resolve({
        ok: false,
        error: { kind: "unavailable", message: "Offline" },
      });
      await drain();
    });
    await vi.waitFor(() => expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Alpha"]));
    await act(async () => {
      pendingUpdates[1]?.resolve({
        ok: false,
        error: { kind: "unavailable", message: "Offline" },
      });
      await drain();
    });
    await vi.waitFor(() => expect(nameStatus()?.textContent).toContain("Not saved"));
    expect(nameStatus()?.textContent).not.toContain("Saved");
    expect(nameInput.value).toBe("Alpha");
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true),
    );
    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retry).not.toBeUndefined();
    await act(async () => {
      retry?.click();
      await drain();
    });
    await vi.waitFor(() =>
      expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Alpha", "Alpha"]),
    );
    await act(async () => {
      pendingUpdates[2]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Alpha" }) },
      });
      await drain();
    });
    await vi.waitFor(() => expect(nameStatus()?.textContent).toContain("Saved"));
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false),
    );
  });

  it("does not show Saved beside a newer draft when an earlier name save commits", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const pendingUpdates: Array<
      ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>>
    > = [];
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
        update: (input) => {
          updates.push(input as unknown as Record<string, unknown>);
          const deferred = Promise.withResolvers<Awaited<ReturnType<BotRpcInvoker["update"]>>>();
          pendingUpdates.push(deferred);
          return deferred.promise;
        },
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotMachineAuthorityPanel, {
          controller,
          bot: controller.selectedBot ?? botRecord(),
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
    const nameInput = document.getElementById("bot-general-name") as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    if (nameInput === null) return;
    const nameStatus = () =>
      document
        .querySelector('label[for="bot-general-name"]')
        ?.parentElement?.querySelector('[role="status"]');

    await setInputValue(nameInput, "Beta");
    await blurInput(nameInput);
    expect(updates.map((entry) => entry.name)).toEqual(["Beta"]);
    await setInputValue(nameInput, "Gamma");

    await act(async () => {
      pendingUpdates[0]?.resolve({
        ok: true,
        value: { bot: botRecord({ name: "Beta" }) },
      });
      await drain();
    });
    expect(nameInput.value).toBe("Gamma");
    expect(nameStatus()?.textContent ?? "").not.toContain("Saved");
    await vi.waitFor(() =>
      expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true),
    );

    await blurInput(nameInput);
    await vi.waitFor(() => expect(updates.map((entry) => entry.name)).toEqual(["Beta", "Gamma"]));
  });

  it("opens connector Edit and Enable prefilled for the selected account identity", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    const slackOne = connectorFixture({
      accountId: "slack-one",
      platform: "slack",
      displayName: "Slack One",
      externalAccountId: "slack-one",
      config: {},
      slack: {
        state: "connected",
        reconnectAttempts: 0,
        appTokenConfigured: true,
        botTokenConfigured: true,
      },
    });
    const slackTwo = connectorFixture({
      accountId: "slack-two",
      platform: "slack",
      displayName: "Slack Bot Two",
      externalAccountId: "slack-two",
      status: "disconnected",
      config: { allowedSenderIds: ["U-1", "U-2"] },
      slack: {
        state: "stopped",
        reconnectAttempts: 0,
        appTokenConfigured: true,
        botTokenConfigured: true,
      },
    });
    const controller = generalController({ connectors: [slackOne, slackTwo] });
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotConnectorsPanel, {
          controller,
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });

    const rowTwo = () => document.querySelector('[data-testid="bot-connector-slack-two"]');
    expect(rowTwo()).not.toBeNull();
    const moreButton = rowTwo()?.querySelector<HTMLButtonElement>(
      'button[aria-label="More actions for Slack Bot Two"]',
    );
    expect(moreButton).not.toBeUndefined();
    await act(async () => {
      moreButton?.click();
      await drain();
    });
    const editItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Edit",
    );
    expect(editItem).not.toBeUndefined();
    await act(async () => {
      editItem?.click();
      await drain();
    });

    const assertPrefilled = () => {
      const addFlow = document.querySelector('[data-testid="bot-connector-add-flow"]');
      expect(addFlow?.getAttribute("data-platform")).toBe("slack");
      expect(addFlow?.getAttribute("data-editing-account")).toBe("slack-two");
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="bot-connector-account-id"]')?.value,
      ).toBe("slack-two");
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="bot-connector-display-name"]')
          ?.value,
      ).toBe("Slack Bot Two");
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="bot-connector-allowed-senders"]')
          ?.value,
      ).toBe("U-1, U-2");
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-app-token"]')
          ?.value,
      ).toBe("");
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="bot-connector-slack-bot-token"]')
          ?.value,
      ).toBe("");
    };
    assertPrefilled();

    await click('[data-testid="bot-connector-back"]');
    expect(document.querySelector('[data-testid="bot-connector-add-flow"]')).toBeNull();
    expect(rowTwo()).not.toBeNull();

    const enableSwitch = rowTwo()?.querySelector<HTMLElement>('[role="switch"]');
    expect(enableSwitch).not.toBeUndefined();
    await act(async () => {
      enableSwitch?.click();
      await drain();
    });
    assertPrefilled();
  });

  it("keeps paired Slack and Discord connectors visible when their runtime is stopped or disconnected", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    const slackStopped = connectorFixture({
      accountId: "slack-stopped",
      platform: "slack",
      displayName: "Slack Bot",
      slack: {
        state: "stopped",
        reconnectAttempts: 0,
        appTokenConfigured: true,
        botTokenConfigured: true,
      },
    });
    const discordDisconnected = connectorFixture({
      accountId: "discord-disconnected",
      platform: "discord",
      displayName: "Discord Bot",
      discord: {
        state: "disconnected",
        reconnectAttempts: 0,
        hasSession: false,
        resumeAvailable: false,
        botTokenConfigured: true,
      },
    });
    const controller = generalController({
      connectors: [
        slackStopped,
        discordDisconnected,
        connectorFixture({
          accountId: "revoked-one",
          platform: "slack",
          status: "revoked",
          displayName: "Old Slack",
        }),
      ],
    });
    seedBotStore(controller);
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotConnectorsPanel, {
          controller,
          botId: BOT_ID,
          environmentId: ENVIRONMENT_ID,
        }),
      ),
    );
    await act(async () => {
      await drain();
    });
    expect(document.querySelector('[data-testid="bot-connector-slack-stopped"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-connector-discord-disconnected"]'),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-connector-revoked-one"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="bot-connector-status-badge-slack-stopped"]')
        ?.textContent,
    ).toContain("Stopped");
    expect(
      document.querySelector('[data-testid="bot-connector-status-badge-discord-disconnected"]')
        ?.textContent,
    ).toContain("Disconnected");
  });

  it("keeps BotHomePanel onCloseTab wired and renders no CompactActionPill", async () => {
    const controller = generalController({
      selectedBotId: null,
      selectedBot: null,
      threadBindings: {},
    });
    seedBotStore(controller);
    const onCloseTab = vi.fn();
    await mount(
      createElement(BotHomePanel, {
        threadRef: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        controller,
        onCloseTab,
      }),
    );
    await act(async () => {
      await drain();
    });

    const closeTab = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-home-close-tab"]',
    );
    expect(closeTab).not.toBeNull();
    await act(async () => {
      closeTab?.click();
      await drain();
    });
    expect(onCloseTab).toHaveBeenCalledTimes(1);
    expect(document.body.innerHTML).not.toContain("CompactActionPill");
  });

  it("has zero border-dashed classes, raw inputs, and Save buttons across touched components", () => {
    const botsDirectory = import.meta.dirname;
    const settingsDirectory = NodePath.join(botsDirectory, "settings");
    const settingsFiles = NodeFS.readdirSync(settingsDirectory)
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .map((file) => NodePath.join("settings", file));
    const touchedFiles = [
      "BotHomePanel.tsx",
      "BotWorkspaceView.tsx",
      "BotMachineSwitcher.tsx",
      ...settingsFiles,
    ];
    for (const file of touchedFiles) {
      const source = NodeFS.readFileSync(NodePath.join(botsDirectory, file), "utf8");
      expect(source, file).not.toContain("border-dashed");
      expect(source, file).not.toMatch(/<input\b/);
      expect(source, file).not.toMatch(/<textarea\b/);
      expect(source, file).not.toContain("CompactActionPill");
      expect(source, file).not.toContain("bot-general-save");
      expect(source, file).not.toContain("bot-model-defaults-save");
      expect(source, file).not.toContain("<SettingsGroup");
      expect(source, file).not.toContain("SETTINGS_PICKER_TRIGGER_CLASSNAME");
      expect(source, file).not.toMatch(/variant=["']outline["']/);
      expect(source, file).not.toMatch(/<Badge[^>]*variant=["']outline["']/);
      expect(source, file).not.toContain('data-slot="settings-group"');
    }
  });
});

describe("Bot settings modal", () => {
  const OTHER_BOT_ID = BotId.make("bot-2");

  function chatView(botId: BotId) {
    return {
      chatId: "chat-home",
      botId,
      kind: "home" as const,
      title: "Home",
      status: "open" as const,
      parentChatId: null,
      createdEpoch: 1,
      createdAt: T0,
      updatedAt: T0,
      archivedAt: null,
      closedAt: null,
    };
  }

  function snapshotFor(bot: BotRecord) {
    return {
      bot,
      homeChat: chatView(bot.botId),
      chats: [chatView(bot.botId)],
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
    };
  }

  function multiBotController(): BotsControllerState {
    const base = createInitialBotsControllerState();
    const alpha = botRecord();
    const beta = botRecord({ botId: OTHER_BOT_ID, name: "Beta" });
    return {
      ...base,
      environmentId: ENVIRONMENT_ID,
      selectedBotId: BOT_ID,
      selectedBot: alpha,
      botRecords: [alpha, beta],
      shell: {
        ...base.shell,
        bots: [botSummary(), botSummary({ id: OTHER_BOT_ID, name: "Beta" })],
      },
    };
  }

  function modalElement(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-testid="bot-settings-modal"]');
  }

  async function clickDialogButton(label: "Cancel" | "Confirm"): Promise<void> {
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
  }

  it("opens at the active section, switches sections via sidebar, shows single-Bot identity, and closes via button and Escape", async () => {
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
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
      }),
    );
    const controller = generalController();
    seedBotStore(controller);
    useBotsStore.setState({
      ui: {
        ...useBotsStore.getState().ui,
        settingsDrawerOpen: true,
        settingsDrawerTab: "general",
      },
    });
    await mount(createElement(SidebarProvider, null, createElement(BotSettingsModal)));
    await act(async () => {
      await drain();
    });

    expect(modalElement()).not.toBeNull();
    expect(modalElement()?.getAttribute("aria-label")).toBe("Alpha settings");
    expect(modalElement()?.querySelector('[data-testid="bot-settings-sidebar"]')).not.toBeNull();
    expect(modalElement()?.querySelector('nav[aria-label="Bot settings sections"]')).not.toBeNull();
    expect(
      modalElement()
        ?.querySelector('[data-testid="bot-settings-nav-general"]')
        ?.getAttribute("aria-current"),
    ).toBe("page");
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-general"]'),
    ).not.toBeNull();
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-bot-identity"]')?.textContent,
    ).toContain("Alpha");
    expect(modalElement()?.querySelector('[data-testid="bot-settings-bot-switcher"]')).toBeNull();

    await click('[data-testid="bot-settings-nav-connectors"]');
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-connectors"]'),
    ).not.toBeNull();
    expect(
      modalElement()
        ?.querySelector('[data-testid="bot-settings-nav-connectors"]')
        ?.getAttribute("aria-current"),
    ).toBe("page");
    expect(modalElement()?.querySelector('[data-testid="bot-connectors-add"]')).not.toBeNull();
    expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("connectors");

    await click('[data-testid="bot-settings-close"]');
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(false);
    expect(modalElement()).toBeNull();

    await act(async () => {
      useBotsStore.getState().openSettingsDrawer("machine");
      await drain();
    });
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-machine"]'),
    ).not.toBeNull();
    const reopened = modalElement();
    expect(reopened).not.toBeNull();
    await act(async () => {
      reopened?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await drain();
    });
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(false);
    expect(modalElement()).toBeNull();
  });

  it("switches between Bots through the modal switcher without closing the modal", async () => {
    const controller = multiBotController();
    const beta =
      controller.botRecords.find((record) => record.botId === OTHER_BOT_ID) ?? botRecord();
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
        workspaceGet: async ({ botId }) => ({
          ok: true,
          value: snapshotFor(botId === OTHER_BOT_ID ? beta : botRecord()),
        }),
      }),
    );
    seedBotStore(controller);
    useBotsStore.setState({
      ui: {
        ...useBotsStore.getState().ui,
        settingsDrawerOpen: true,
        settingsDrawerTab: "general",
      },
    });
    await mount(createElement(SidebarProvider, null, createElement(BotSettingsModal)));
    await act(async () => {
      await drain();
    });

    const trigger = modalElement()?.querySelector<HTMLButtonElement>(
      '[data-testid="bot-settings-bot-switcher"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("Alpha");
    await click('[data-testid="bot-settings-bot-switcher"]');
    expect(document.querySelector('[data-testid="bot-settings-bot-switcher-menu"]')).not.toBeNull();
    const betaItem = document.querySelector<HTMLElement>(
      `[data-testid="bot-settings-bot-switcher-item-${String(OTHER_BOT_ID)}"]`,
    );
    expect(betaItem).not.toBeNull();
    await act(async () => {
      betaItem?.click();
      await drain();
    });
    await vi.waitFor(() =>
      expect(useBotsStore.getState().controller.selectedBotId).toBe(OTHER_BOT_ID),
    );
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(true);
    expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("general");
    expect(modalElement()).not.toBeNull();
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-general"]'),
    ).not.toBeNull();
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-bot-switcher"]')?.textContent,
    ).toContain("Beta");
  });

  it("blocks close, section switch, and Bot switch when the discard prompt is declined", async () => {
    const controller = multiBotController();
    const beta =
      controller.botRecords.find((record) => record.botId === OTHER_BOT_ID) ?? botRecord();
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
        connectorsList: async () => ({ ok: true, value: { accounts: [] } }),
        workspaceGet: async ({ botId }) => ({
          ok: true,
          value: snapshotFor(botId === OTHER_BOT_ID ? beta : botRecord()),
        }),
      }),
    );
    seedBotStore(controller);
    useBotsStore.setState({
      ui: {
        ...useBotsStore.getState().ui,
        settingsDrawerOpen: true,
        settingsDrawerTab: "general",
      },
    });
    await mount(
      createElement(
        Fragment,
        null,
        createElement(SidebarProvider, null, createElement(BotSettingsModal)),
        createElement(ConfirmDialogHost),
      ),
    );
    await act(async () => {
      await drain();
    });

    const nameInput = document.querySelector<HTMLInputElement>("#bot-general-name");
    expect(nameInput).not.toBeNull();
    await setInputValue(nameInput!, "Dirty Alpha");
    await act(async () => {
      await drain();
    });
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-close"]');
    await clickDialogButton("Cancel");
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(true);
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-general"]'),
    ).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>("#bot-general-name")?.value).toBe(
      "Dirty Alpha",
    );

    await click('[data-testid="bot-settings-nav-connectors"]');
    await clickDialogButton("Cancel");
    expect(useBotsStore.getState().ui.settingsDrawerTab).toBe("general");
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-general"]'),
    ).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>("#bot-general-name")?.value).toBe(
      "Dirty Alpha",
    );

    await click('[data-testid="bot-settings-bot-switcher"]');
    const betaItem = document.querySelector<HTMLElement>(
      `[data-testid="bot-settings-bot-switcher-item-${String(OTHER_BOT_ID)}"]`,
    );
    expect(betaItem).not.toBeNull();
    await act(async () => {
      betaItem?.click();
      await drain();
    });
    await clickDialogButton("Cancel");
    expect(useBotsStore.getState().controller.selectedBotId).toBe(BOT_ID);
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(true);
    expect(
      modalElement()?.querySelector('[data-testid="bot-settings-body-general"]'),
    ).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>("#bot-general-name")?.value).toBe(
      "Dirty Alpha",
    );
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(true);

    await click('[data-testid="bot-settings-close"]');
    await clickDialogButton("Confirm");
    expect(useBotsStore.getState().ui.settingsDrawerOpen).toBe(false);
    expect(modalElement()).toBeNull();
    expect(isBotProfileDraftDirty(String(BOT_ID), String(ENVIRONMENT_ID))).toBe(false);
  });
});
