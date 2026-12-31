// oxlint-disable t3code/no-dom-test-environment -- focused jsdom interaction tests for generic webhook controls
// oxlint-disable t3code/require-disposable-render -- managed React roots exercise interactive webhook controls and store updates
// @vitest-environment jsdom
import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary, BotWebhookView } from "@t3tools/contracts/bots";
import type { BotProactiveSettingsView, BotWorkspaceSnapshotView } from "@t3tools/contracts/rpc";
import { GTProvider } from "gt-react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { AutomationsPanel } from "./settings/BotAutomationsPanel";
import {
  createInitialBotsControllerState,
  makeDefaultBotRpcInvoker,
  reduceBotsControllerState,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  useBotsSelector,
  useBotsStore,
  type BotAutomationView,
  type BotRecord,
  type BotRpcInvoker,
  type BotRpcResult,
  type BotsControllerState,
  botWebhookStateKey,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:webhook-test");
const BOT_ID = BotId.make("bot-webhook");
const OTHER_BOT_ID = BotId.make("bot-other");
const THREAD_ID = ThreadId.make("thread-webhook");
const AUTOMATION_ID = "auto-webhook";
const T0 = "2026-12-31T00:00:00.000Z";
const T1 = "2026-12-31T01:00:00.000Z";

const roots: Root[] = [];
const containers: HTMLElement[] = [];
let writeText: ReturnType<typeof vi.fn>;

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 30; hop += 1) await Promise.resolve();
};

function botRecord(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    botId: BOT_ID,
    name: "Webhook Bot",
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

function botSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_ID,
    name: "Webhook Bot",
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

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
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    generation: 1,
    locationState: "ready",
    ...overrides,
  };
}

function automationFixture(overrides: Partial<BotAutomationView> = {}): BotAutomationView {
  return {
    automationId: AUTOMATION_ID,
    botId: BOT_ID,
    chatId: null,
    kind: "event",
    name: "Incoming webhook",
    description: null,
    schedule: "event:webhook",
    timeZone: "UTC",
    enabled: true,
    status: "active",
    eventSource: "webhook",
    eventName: null,
    config: { prompt: "Handle the webhook payload." },
    nextRunAt: null,
    lastRunAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function webhookFixture(overrides: Partial<BotWebhookView> = {}): BotWebhookView {
  return {
    hookId: "bwh_1",
    botId: BOT_ID,
    automationId: AUTOMATION_ID,
    chatId: null,
    enabled: true,
    url: "https://relay.example.test/api/hooks/bwh_1/token-1",
    localPath: "/api/hooks/bwh_1/token-1",
    reachability: "relay",
    reachabilityNote: "External services can deliver to the relay URL.",
    hmacEnabled: false,
    createdAt: T0,
    updatedAt: T0,
    rotatedAt: null,
    ...overrides,
  };
}

function proactiveSettingsFixture(): BotProactiveSettingsView {
  return {
    botId: BOT_ID,
    lookAround: { enabled: false, schedule: "0 9 * * *", focus: "" },
    tidyUp: { enabled: false, schedule: "0 3 * * *" },
    updatedAt: T0,
  };
}

function workspaceSnapshotFixture(
  overrides: Partial<BotWorkspaceSnapshotView> = {},
): BotWorkspaceSnapshotView {
  const homeChat = chatFixture();
  return {
    bot: botRecord(),
    homeChat,
    chats: [homeChat],
    items: [],
    itemCommentsByItemId: {},
    waits: [],
    workers: [],
    now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
    automations: [automationFixture()],
    connectors: [],
    groups: [],
    switchStatus: null,
    changeSeq: 0,
    ...overrides,
  };
}

function mockInvoker(overrides: Partial<BotRpcInvoker>): BotRpcInvoker {
  return {
    ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID),
    workspaceGet: async () => ({
      ok: true as const,
      value: workspaceSnapshotFixture(),
    }),
    automationsListRuns: async () => ({ ok: true as const, value: { runs: [] } }),
    proactiveGet: async () => ({ ok: true as const, value: proactiveSettingsFixture() }),
    ...overrides,
  };
}

function seedWebhookBot(
  automations: ReadonlyArray<BotAutomationView> = [automationFixture()],
): void {
  resetBotsStoreForTest();
  const base = createInitialBotsControllerState();
  const controller: BotsControllerState = {
    ...base,
    environmentId: ENVIRONMENT_ID,
    selectedBotId: BOT_ID,
    selectedBot: botRecord(),
    shell: { ...base.shell, bots: [botSummary()] },
    automations: [...automations],
  };
  useBotsStore.setState({
    environmentId: ENVIRONMENT_ID,
    botCapableEnvironmentIds: [ENVIRONMENT_ID],
    controller,
  });
}

function ConnectedAutomationsPanel({ botId }: { readonly botId: BotId }) {
  const controller = useBotsSelector((state) => state.controller);
  return <AutomationsPanel controller={controller} botId={botId} environmentId={ENVIRONMENT_ID} />;
}

async function mountPanel(locale: "en" | "zh" = "en"): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  await act(async () => {
    root.render(
      <GTProvider locale={locale}>
        <ConnectedAutomationsPanel botId={BOT_ID} />
      </GTProvider>,
    );
    await drain();
  });
  return container;
}

async function unmountPanel(container: HTMLElement): Promise<void> {
  const index = containers.indexOf(container);
  if (index === -1) return;
  const [root] = roots.splice(index, 1);
  containers.splice(index, 1);
  await act(async () => {
    root?.unmount();
  });
  container.remove();
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.querySelector<T>(`[data-testid="${id}"]`);
  if (element === null) throw new Error(`Missing element: ${id}`);
  return element;
}

async function clickTestId(id: string): Promise<void> {
  await act(async () => {
    byTestId(id).click();
    await drain();
  });
}

async function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  await act(async () => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await drain();
  });
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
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
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("generic Bot webhooks", () => {
  it("auto-loads, creates, copies and explains a local-only webhook", async () => {
    const calls: {
      getWebhook?: unknown;
      createWebhook?: unknown;
    } = {};
    const localWebhook = webhookFixture({
      url: null,
      localPath: "/api/hooks/bwh_1/local-token",
      reachability: "local_only",
      reachabilityNote: "No relay hook address is configured.",
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async (input) => {
          calls.getWebhook = input;
          return { ok: true, value: { webhook: null } };
        },
        createWebhook: async (input) => {
          calls.createWebhook = input;
          return { ok: true, value: { webhook: localWebhook } };
        },
      }),
    );
    seedWebhookBot();
    await mountPanel();

    expect(calls.getWebhook).toEqual({ botId: BOT_ID, automationId: AUTOMATION_ID });
    expect(byTestId(`bot-webhook-create-${AUTOMATION_ID}`)).not.toBeNull();

    await clickTestId(`bot-webhook-create-${AUTOMATION_ID}`);
    expect(calls.createWebhook).toEqual({ botId: BOT_ID, automationId: AUTOMATION_ID });
    expect(byTestId<HTMLInputElement>(`bot-webhook-url-${AUTOMATION_ID}`).value).toBe(
      "/api/hooks/bwh_1/local-token",
    );
    expect(byTestId(`bot-webhook-reachability-${AUTOMATION_ID}`).textContent).toContain(
      "Local network only",
    );
    expect(byTestId(`bot-webhook-local-note-${AUTOMATION_ID}`).textContent).toContain(
      "No relay address is configured for this environment.",
    );

    await clickTestId(`bot-webhook-copy-url-${AUTOMATION_ID}`);
    expect(writeText).toHaveBeenCalledWith("/api/hooks/bwh_1/local-token");
    expect(byTestId(`bot-webhook-copy-url-${AUTOMATION_ID}`).textContent).toContain("Copied");
  });

  it("rotates the webhook URL after an inline confirmation and refreshes it immediately", async () => {
    const rotateInputs: unknown[] = [];
    const rotatedWebhook = webhookFixture({
      url: "https://relay.example.test/api/hooks/bwh_1/token-2",
      localPath: "/api/hooks/bwh_1/token-2",
      rotatedAt: T1,
      updatedAt: T1,
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => ({ ok: true, value: { webhook: webhookFixture() } }),
        rotateWebhook: async (input) => {
          rotateInputs.push(input);
          return { ok: true, value: { webhook: rotatedWebhook } };
        },
      }),
    );
    seedWebhookBot();
    await mountPanel();

    expect(byTestId(`bot-webhook-reachability-${AUTOMATION_ID}`).textContent).toContain(
      "Reachable through relay",
    );
    expect(byTestId<HTMLInputElement>(`bot-webhook-url-${AUTOMATION_ID}`).value).toContain(
      "token-1",
    );
    expect(
      document.querySelector(`[data-testid="bot-webhook-rotate-confirm-${AUTOMATION_ID}"]`),
    ).toBeNull();

    await clickTestId(`bot-webhook-rotate-${AUTOMATION_ID}`);
    expect(rotateInputs).toEqual([]);
    expect(byTestId(`bot-webhook-rotate-confirm-${AUTOMATION_ID}`).textContent).toContain(
      "The current URL stops working immediately.",
    );

    await clickTestId(`bot-webhook-rotate-confirm-button-${AUTOMATION_ID}`);
    expect(rotateInputs).toEqual([{ botId: BOT_ID, automationId: AUTOMATION_ID }]);
    expect(byTestId<HTMLInputElement>(`bot-webhook-url-${AUTOMATION_ID}`).value).toBe(
      "https://relay.example.test/api/hooks/bwh_1/token-2",
    );
    expect(
      document.querySelector(`[data-testid="bot-webhook-rotate-confirm-${AUTOMATION_ID}"]`),
    ).toBeNull();
  });

  it("enables, rotates and disables HMAC signing while showing the one-time secret only until dismissed", async () => {
    const signatureInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => ({ ok: true, value: { webhook: webhookFixture() } }),
        updateWebhookSignature: async (input) => {
          signatureInputs.push(input);
          if (!input.hmacEnabled) {
            return {
              ok: true,
              value: { webhook: webhookFixture({ hmacEnabled: false, updatedAt: T1 }) },
            };
          }
          if (input.rotateSecret === true) {
            return {
              ok: true,
              value: {
                webhook: webhookFixture({ hmacEnabled: true, updatedAt: T1 }),
                hmacSecret: "secret-two",
              },
            };
          }
          return {
            ok: true,
            value: {
              webhook: webhookFixture({ hmacEnabled: true, updatedAt: T1 }),
              hmacSecret: "secret-one",
            },
          };
        },
      }),
    );
    seedWebhookBot();
    await mountPanel();

    expect(document.body.textContent).toContain("No signature check");
    await clickTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`);
    expect(signatureInputs[0]).toEqual({
      botId: BOT_ID,
      automationId: AUTOMATION_ID,
      hmacEnabled: true,
    });
    expect(byTestId(`bot-webhook-secret-${AUTOMATION_ID}`).textContent).toContain("shown once");
    expect(byTestId<HTMLInputElement>(`bot-webhook-secret-value-${AUTOMATION_ID}`).value).toBe(
      "secret-one",
    );
    expect(document.body.textContent).toContain("HMAC-SHA256 signing enabled");

    await clickTestId(`bot-webhook-secret-copy-${AUTOMATION_ID}`);
    expect(writeText).toHaveBeenCalledWith("secret-one");

    await clickTestId(`bot-webhook-hmac-rotate-${AUTOMATION_ID}`);
    expect(signatureInputs[1]).toEqual({
      botId: BOT_ID,
      automationId: AUTOMATION_ID,
      hmacEnabled: true,
      rotateSecret: true,
    });
    expect(byTestId<HTMLInputElement>(`bot-webhook-secret-value-${AUTOMATION_ID}`).value).toBe(
      "secret-two",
    );
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index) ?? "";
      expect(window.localStorage.getItem(key) ?? "").not.toContain("secret-two");
    }

    await clickTestId(`bot-webhook-secret-dismiss-${AUTOMATION_ID}`);
    expect(
      document.querySelector(`[data-testid="bot-webhook-secret-${AUTOMATION_ID}"]`),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("secret-two");

    await clickTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`);
    expect(signatureInputs[2]).toEqual({
      botId: BOT_ID,
      automationId: AUTOMATION_ID,
      hmacEnabled: false,
    });
    expect(document.body.textContent).toContain("No signature check");
    expect(
      document.querySelector(`[data-testid="bot-webhook-hmac-rotate-${AUTOMATION_ID}"]`),
    ).toBeNull();
  });

  it("deletes a webhook after confirmation and returns to the create state", async () => {
    const deleteInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => ({ ok: true, value: { webhook: webhookFixture() } }),
        deleteWebhook: async (input) => {
          deleteInputs.push(input);
          return { ok: true, value: { automationId: input.automationId, deleted: true } };
        },
      }),
    );
    seedWebhookBot();
    await mountPanel();

    expect(byTestId<HTMLInputElement>(`bot-webhook-url-${AUTOMATION_ID}`).value).toContain(
      "token-1",
    );
    await clickTestId(`bot-webhook-delete-${AUTOMATION_ID}`);
    expect(deleteInputs).toEqual([]);
    expect(byTestId(`bot-webhook-delete-confirm-${AUTOMATION_ID}`).textContent).toContain(
      "Delete this webhook?",
    );

    await clickTestId(`bot-webhook-delete-confirm-button-${AUTOMATION_ID}`);
    expect(deleteInputs).toEqual([{ botId: BOT_ID, automationId: AUTOMATION_ID }]);
    expect(document.querySelector(`[data-testid="bot-webhook-url-${AUTOMATION_ID}"]`)).toBeNull();
    expect(byTestId(`bot-webhook-create-${AUTOMATION_ID}`)).not.toBeNull();
  });

  it("drops stale webhook reads and mutations after a newer request or bot selection change", async () => {
    const firstRead =
      Promise.withResolvers<BotRpcResult<{ readonly webhook: BotWebhookView | null }>>();
    const secondRead =
      Promise.withResolvers<BotRpcResult<{ readonly webhook: BotWebhookView | null }>>();
    let reads = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => {
          reads += 1;
          return reads === 1 ? firstRead.promise : secondRead.promise;
        },
      }),
    );
    seedWebhookBot();
    const store = useBotsStore.getState();
    const staleRead = store.getWebhook({ botId: BOT_ID, automationId: AUTOMATION_ID });
    const freshRead = store.getWebhook({ botId: BOT_ID, automationId: AUTOMATION_ID });
    const freshWebhook = webhookFixture({
      url: "https://relay.example.test/api/hooks/bwh_1/fresh",
    });
    secondRead.resolve({ ok: true, value: { webhook: freshWebhook } });
    await freshRead;
    expect(
      useBotsStore.getState().controller.webhooks[botWebhookStateKey(BOT_ID, AUTOMATION_ID)],
    ).toEqual(freshWebhook);

    firstRead.resolve({ ok: true, value: { webhook: webhookFixture() } });
    await staleRead;
    expect(
      useBotsStore.getState().controller.webhooks[botWebhookStateKey(BOT_ID, AUTOMATION_ID)],
    ).toEqual(freshWebhook);

    const rotateRead =
      Promise.withResolvers<
        BotRpcResult<{ readonly webhook: BotWebhookView; readonly hmacSecret?: string }>
      >();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        rotateWebhook: async () => rotateRead.promise,
      }),
    );
    const staleRotate = useBotsStore
      .getState()
      .rotateWebhook({ botId: BOT_ID, automationId: AUTOMATION_ID });
    await drain();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        selectedBotId: OTHER_BOT_ID,
        selectedBot: botRecord({ botId: OTHER_BOT_ID, name: "Other Bot" }),
      },
    }));
    rotateRead.resolve({ ok: true, value: { webhook: webhookFixture({ rotatedAt: T1 }) } });
    await staleRotate;
    expect(
      useBotsStore.getState().controller.webhooks[botWebhookStateKey(BOT_ID, AUTOMATION_ID)],
    ).toEqual(freshWebhook);
  });

  it("keeps an in-flight HMAC enable responsive when gt changes before the mutation resolves", async () => {
    let reads = 0;
    const signature =
      Promise.withResolvers<
        BotRpcResult<{ readonly webhook: BotWebhookView; readonly hmacSecret?: string }>
      >();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => {
          reads += 1;
          return { ok: true, value: { webhook: webhookFixture() } };
        },
        updateWebhookSignature: async () => signature.promise,
      }),
    );
    seedWebhookBot();
    await mountPanel("en");
    expect(reads).toBe(1);

    await clickTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`);
    expect(reads).toBe(1);
    expect(isDisabled(byTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`))).toBe(true);

    await act(async () => {
      roots.at(-1)?.render(
        <GTProvider locale="zh">
          <ConnectedAutomationsPanel botId={BOT_ID} />
        </GTProvider>,
      );
      await drain();
    });
    expect(reads).toBe(1);
    expect(isDisabled(byTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`))).toBe(true);

    await act(async () => {
      signature.resolve({
        ok: true,
        value: {
          webhook: webhookFixture({ hmacEnabled: true }),
          hmacSecret: "secret-after-gt-change",
        },
      });
      await drain();
    });

    expect(byTestId<HTMLInputElement>(`bot-webhook-secret-value-${AUTOMATION_ID}`).value).toBe(
      "secret-after-gt-change",
    );
    expect(isDisabled(byTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`))).toBe(false);
    expect(reads).toBe(1);
  });

  it("keeps a revealed HMAC secret across unmount and remount until dismissed or the bot changes", async () => {
    let hmacEnabled = false;
    const signature =
      Promise.withResolvers<
        BotRpcResult<{ readonly webhook: BotWebhookView; readonly hmacSecret?: string }>
      >();
    let signatureCalls = 0;
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => ({
          ok: true,
          value: { webhook: webhookFixture({ hmacEnabled }) },
        }),
        updateWebhookSignature: async (input) => {
          if (input.rotateSecret === true) {
            return {
              ok: true,
              value: {
                webhook: webhookFixture({ hmacEnabled: true, updatedAt: T1 }),
                hmacSecret: "secret-rotated",
              },
            };
          }
          signatureCalls += 1;
          return signature.promise;
        },
      }),
    );
    seedWebhookBot();
    const firstContainer = await mountPanel();

    await clickTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`);
    await unmountPanel(firstContainer);
    expect(
      document.querySelector(`[data-testid="bot-webhook-hmac-toggle-${AUTOMATION_ID}"]`),
    ).toBeNull();

    await mountPanel();
    expect(isDisabled(byTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`))).toBe(false);

    await act(async () => {
      hmacEnabled = true;
      signature.resolve({
        ok: true,
        value: {
          webhook: webhookFixture({ hmacEnabled: true, updatedAt: T1 }),
          hmacSecret: "secret-survives-unmount",
        },
      });
      await drain();
    });
    expect(signatureCalls).toBe(1);
    expect(byTestId<HTMLInputElement>(`bot-webhook-secret-value-${AUTOMATION_ID}`).value).toBe(
      "secret-survives-unmount",
    );
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? "";
        expect(storage.getItem(key) ?? "").not.toContain("secret-survives-unmount");
      }
    }

    await clickTestId(`bot-webhook-secret-dismiss-${AUTOMATION_ID}`);
    expect(
      document.querySelector(`[data-testid="bot-webhook-secret-${AUTOMATION_ID}"]`),
    ).toBeNull();
    expect(useBotsStore.getState().controller.revealedHmacSecrets).toEqual({});

    await clickTestId(`bot-webhook-hmac-rotate-${AUTOMATION_ID}`);
    expect(byTestId<HTMLInputElement>(`bot-webhook-secret-value-${AUTOMATION_ID}`).value).toBe(
      "secret-rotated",
    );

    await act(async () => {
      await useBotsStore.getState().selectBot(OTHER_BOT_ID);
      await drain();
    });
    expect(useBotsStore.getState().controller.revealedHmacSecrets).toEqual({});
    expect(
      document.querySelector(`[data-testid="bot-webhook-secret-${AUTOMATION_ID}"]`),
    ).toBeNull();
  });

  it("cleans webhook state when deleting an automation and discards late webhook reads", async () => {
    const key = botWebhookStateKey(BOT_ID, AUTOMATION_ID);
    const otherKey = botWebhookStateKey(BOT_ID, "auto-other");
    const base = createInitialBotsControllerState();
    const cleaned = reduceBotsControllerState(
      {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: BOT_ID,
        automations: [automationFixture()],
        webhooks: {
          [key]: webhookFixture(),
          [otherKey]: webhookFixture({ automationId: "auto-other" }),
        },
        revealedHmacSecrets: {
          [key]: "secret-one",
          [otherKey]: "secret-two",
        },
      },
      { type: "automation-deleted", automationId: AUTOMATION_ID },
    );
    expect(cleaned.webhooks[key]).toBeUndefined();
    expect(cleaned.webhooks[otherKey]).toEqual(webhookFixture({ automationId: "auto-other" }));
    expect(cleaned.revealedHmacSecrets[key]).toBeUndefined();
    expect(cleaned.revealedHmacSecrets[otherKey]).toBe("secret-two");

    const cleanedWithoutBot = reduceBotsControllerState(
      {
        ...base,
        environmentId: ENVIRONMENT_ID,
        selectedBotId: null,
        webhooks: { [key]: webhookFixture() },
        revealedHmacSecrets: { [key]: "secret-one" },
      },
      { type: "automation-deleted", automationId: AUTOMATION_ID },
    );
    expect(cleanedWithoutBot.webhooks).toEqual({});
    expect(cleanedWithoutBot.revealedHmacSecrets).toEqual({});

    const lateRead =
      Promise.withResolvers<BotRpcResult<{ readonly webhook: BotWebhookView | null }>>();
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        getWebhook: async () => lateRead.promise,
        automationsDelete: async (input) => ({
          ok: true,
          value: { automationId: input.automationId, deleted: true },
        }),
      }),
    );
    seedWebhookBot();
    useBotsStore.setState((state) => ({
      controller: {
        ...state.controller,
        webhooks: { [key]: webhookFixture() },
        revealedHmacSecrets: { [key]: "secret-one" },
      },
    }));
    const pendingRead = useBotsStore
      .getState()
      .getWebhook({ botId: BOT_ID, automationId: AUTOMATION_ID });
    await drain();
    const deleted = await useBotsStore.getState().deleteAutomation(AUTOMATION_ID);
    expect(deleted).toEqual({ ok: true, value: true });
    expect(useBotsStore.getState().controller.automations).toEqual([]);
    expect(useBotsStore.getState().controller.webhooks[key]).toBeUndefined();
    expect(useBotsStore.getState().controller.revealedHmacSecrets[key]).toBeUndefined();

    lateRead.resolve({ ok: true, value: { webhook: webhookFixture() } });
    await pendingRead;
    expect(useBotsStore.getState().controller.webhooks[key]).toBeUndefined();
    expect(useBotsStore.getState().controller.webhooks).toEqual({});
  });

  it("shows an inline error notice when copying the URL or secret to the clipboard fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      setBotRpcInvokerFactoryForTest(() =>
        mockInvoker({
          getWebhook: async () => ({ ok: true, value: { webhook: webhookFixture() } }),
          updateWebhookSignature: async () => ({
            ok: true,
            value: {
              webhook: webhookFixture({ hmacEnabled: true, updatedAt: T1 }),
              hmacSecret: "secret-copy-fail",
            },
          }),
        }),
      );
      seedWebhookBot();
      await mountPanel();

      writeText.mockRejectedValueOnce(new Error("clipboard denied"));
      await clickTestId(`bot-webhook-copy-url-${AUTOMATION_ID}`);
      expect(byTestId(`bot-webhook-copy-error-${AUTOMATION_ID}`).textContent).toContain(
        "Failed to copy webhook URL to the clipboard.",
      );

      await clickTestId(`bot-webhook-hmac-toggle-${AUTOMATION_ID}`);
      writeText.mockRejectedValueOnce(new Error("clipboard denied"));
      await clickTestId(`bot-webhook-secret-copy-${AUTOMATION_ID}`);
      expect(byTestId(`bot-webhook-copy-error-${AUTOMATION_ID}`).textContent).toContain(
        "Failed to copy text to the clipboard.",
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("offers Webhook as an event source when creating and editing event automations", async () => {
    const upsertInputs: unknown[] = [];
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true as const,
          value: workspaceSnapshotFixture({ automations: [] }),
        }),
        automationsUpsert: async (input) => {
          upsertInputs.push(input);
          return {
            ok: true,
            value: {
              automation: automationFixture({
                automationId: input.automationId ?? AUTOMATION_ID,
                name: input.title,
                schedule: input.schedule,
                eventSource: "webhook",
                config: { prompt: input.prompt },
              }),
            },
          };
        },
      }),
    );
    seedWebhookBot([]);
    await mountPanel();

    await clickTestId("bot-automation-new");
    await clickTestId("bot-automation-schedule-preset-event");
    expect(byTestId("bot-automation-event-webhook")).not.toBeNull();
    await clickTestId("bot-automation-event-webhook");
    await setInputValue(byTestId<HTMLInputElement>("bot-automation-title"), "Payload listener");
    await setInputValue(
      byTestId<HTMLTextAreaElement>("bot-automation-prompt"),
      "Summarize the payload.",
    );
    expect(byTestId<HTMLInputElement>("bot-automation-title").value).toBe("Payload listener");
    expect(byTestId<HTMLTextAreaElement>("bot-automation-prompt").value).toBe(
      "Summarize the payload.",
    );
    expect(byTestId<HTMLButtonElement>("bot-automation-submit").disabled).toBe(false);
    await clickTestId("bot-automation-submit");
    expect(upsertInputs[0]).toMatchObject({
      botId: BOT_ID,
      title: "Payload listener",
      prompt: "Summarize the payload.",
      schedule: "event:webhook",
    });

    const existing = automationFixture({
      automationId: "auto-existing",
      name: "Existing event",
      schedule: "event:pr.changed",
      eventSource: "pr.changed",
    });
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        workspaceGet: async () => ({
          ok: true as const,
          value: workspaceSnapshotFixture({ automations: [existing] }),
        }),
        automationsUpsert: async (input) => {
          upsertInputs.push(input);
          return {
            ok: true,
            value: {
              automation: automationFixture({
                automationId: input.automationId ?? "auto-existing",
                name: input.title,
                schedule: input.schedule,
                eventSource: "webhook",
                config: { prompt: input.prompt },
              }),
            },
          };
        },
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
        selectedBotId: BOT_ID,
        selectedBot: botRecord(),
        shell: { ...base.shell, bots: [botSummary()] },
        automations: [existing],
      },
    });
    await mountPanel();

    await clickTestId("bot-automation-more-auto-existing");
    await clickTestId("bot-automation-edit-auto-existing");
    expect(byTestId("bot-automation-event-webhook").getAttribute("aria-pressed")).toBe("false");
    await clickTestId("bot-automation-event-webhook");
    expect(byTestId("bot-automation-event-webhook").getAttribute("aria-pressed")).toBe("true");
    await clickTestId("bot-automation-submit");
    expect(upsertInputs[1]).toMatchObject({
      botId: BOT_ID,
      automationId: "auto-existing",
      schedule: "event:webhook",
    });
  });
});
