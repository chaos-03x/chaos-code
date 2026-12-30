// oxlint-disable t3code/no-dom-test-environment -- standalone QR setup renders interactive state in jsdom because the task whitelist has no browser test file slot
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom root is disposed in afterEach while tests drive async QR actions
// @vitest-environment jsdom
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botMcp";
import type {
  BotConnectorsLarkCancelQrInput,
  BotConnectorsLarkCancelQrResult,
  BotConnectorsLarkPollQrInput,
  BotConnectorsLarkPollQrResult,
  BotConnectorsLarkStartQrInput,
  BotConnectorsLarkStartQrResult,
} from "@t3tools/contracts/rpc";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  LarkQrAccountResolved,
  LarkQrAccountView,
  LarkQrResult,
} from "@t3tools/client-runtime/bots";
import { BotLarkQrSetup, type BotLarkQrSetupProps } from "./BotLarkQrSetup.tsx";

const BOT_ID = BotId.make("bot-1");
const OTHER_BOT_ID = BotId.make("bot-2");
const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment-2");
const NOW = 1_700_000_000_000;
const FEISHU_URL =
  "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH&from=sdk";
const LARK_URL = "https://open.larksuite.com/page/launcher?user_code=LARK-1234";

const ok = <T,>(value: T): LarkQrResult<T> => ({ ok: true, value });

function startFixture(
  overrides: Partial<BotConnectorsLarkStartQrResult> = {},
): BotConnectorsLarkStartQrResult {
  return {
    sessionId: "session-1",
    verificationUriComplete: FEISHU_URL,
    intervalSec: 1,
    expiresAt: NOW + 60_000,
    expiresInSec: 60,
    region: "feishu",
    ...overrides,
  };
}

function accountFixture(overrides: Partial<LarkQrAccountView> = {}): LarkQrAccountView {
  return {
    accountId: "lark-acct-1",
    botId: BOT_ID,
    platform: "lark",
    externalAccountId: "cli_lark_1",
    displayName: "Support Bot",
    status: "paired",
    config: {},
    lark: {
      region: "feishu",
      connectionMode: "long_connection",
      wsState: "connected",
      botName: "Support Bot",
      tenantName: "Acme",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    revokedAt: null,
    ...overrides,
  };
}

const roots: Root[] = [];
const elements: HTMLElement[] = [];
let clipboardWrite: ReturnType<typeof vi.fn>;

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 16; hop += 1) await Promise.resolve();
};

async function click(container: HTMLElement, testId: string): Promise<void> {
  const target = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (target === null) throw new Error(`Missing element: ${testId}`);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await drain();
  });
}

async function renderSetup(overrides: Partial<BotLarkQrSetupProps> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  elements.push(container);
  const defaults: BotLarkQrSetupProps = {
    botId: BOT_ID,
    environmentId: ENVIRONMENT_ID,
    startQr: async () => ok(startFixture()),
    pollQr: async () => ok({ status: "pending", region: "feishu", nextIntervalSec: 1 }),
    cancelQr: async () => ok({ cancelled: true }),
    onManualSetup: () => {},
  };
  let currentProps: BotLarkQrSetupProps = { ...defaults, ...overrides };
  const renderElement = () => createElement(BotLarkQrSetup, currentProps);
  await act(async () => {
    root.render(renderElement());
  });
  return {
    container,
    root,
    rerender: async (next: Partial<BotLarkQrSetupProps>) => {
      currentProps = { ...currentProps, ...next };
      await act(async () => {
        root.render(renderElement());
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      const index = roots.indexOf(root);
      if (index >= 0) roots.splice(index, 1);
      container.remove();
    },
  };
}

const phaseOf = (container: HTMLElement) =>
  container.querySelector('[data-testid="bot-lark-qr-setup"]')?.getAttribute("data-phase");

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  clipboardWrite = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWrite },
  });
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const element of elements.splice(0)) element.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("BotLarkQrSetup web surface", () => {
  it("starts Feishu QR setup, renders the server QR and link, opens and copies it, then cancels for manual setup", async () => {
    const startQr = vi.fn(
      async (
        _input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> => ok(startFixture()),
    );
    const cancelQr = vi.fn(
      async (
        _input: BotConnectorsLarkCancelQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>> => ok({ cancelled: true }),
    );
    const onManualSetup = vi.fn();
    const { container } = await renderSetup({
      botName: "Alpha",
      startQr,
      cancelQr,
      onManualSetup,
    });

    expect(phaseOf(container)).toBe("idle");
    expect(container.textContent).toContain("Set up manually");
    await click(container, "bot-lark-qr-start");

    expect(startQr).toHaveBeenCalledTimes(1);
    expect(startQr.mock.calls[0]?.[0]).toEqual({
      botId: BOT_ID,
      region: "feishu",
      botName: "Alpha",
    });
    expect(startQr.mock.calls[0]?.[0]).not.toHaveProperty("credentials");
    expect(startQr.mock.calls[0]?.[0]).not.toHaveProperty("appSecret");
    expect(phaseOf(container)).toBe("waiting");
    expect(container.querySelector('[data-testid="bot-lark-qr-code"] svg')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="bot-lark-qr-code"] svg')?.getAttribute("aria-label"),
    ).toContain("Feishu");
    const link = container.querySelector<HTMLInputElement>('[data-testid="bot-lark-qr-link"]');
    expect(link?.value).toBe(FEISHU_URL);
    const open = container.querySelector<HTMLAnchorElement>('[data-testid="bot-lark-qr-open"]');
    expect(open?.getAttribute("href")).toBe(FEISHU_URL);
    expect(open?.getAttribute("target")).toBe("_blank");
    expect(open?.getAttribute("rel")).toContain("noopener");
    expect(open?.getAttribute("rel")).toContain("noreferrer");

    await click(container, "bot-lark-qr-copy");
    expect(clipboardWrite).toHaveBeenCalledWith(FEISHU_URL);
    expect(container.textContent).toContain("Copied");

    await click(container, "bot-lark-qr-manual");
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(onManualSetup).toHaveBeenCalledTimes(1);
    expect(phaseOf(container)).toBe("idle");
    expect(container.textContent).not.toContain(FEISHU_URL);
  });

  it("switches between Feishu and Lark before starting and requests the selected region", async () => {
    const startQr = vi.fn(
      async (
        input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> =>
        ok(
          input.region === "lark"
            ? startFixture({
                sessionId: "session-lark",
                region: "lark",
                verificationUriComplete: LARK_URL,
              })
            : startFixture(),
        ),
    );
    const { container } = await renderSetup({ startQr });
    expect(
      container.querySelector('[data-testid="bot-lark-qr-setup"]')?.getAttribute("data-region"),
    ).toBe("feishu");
    await click(container, "bot-lark-qr-region-lark");
    expect(
      container.querySelector('[data-testid="bot-lark-qr-setup"]')?.getAttribute("data-region"),
    ).toBe("lark");
    expect(container.textContent).toContain("Sign in with Lark.");
    await click(container, "bot-lark-qr-start");
    expect(startQr.mock.calls[0]?.[0]).toEqual({ botId: BOT_ID, region: "lark" });
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="bot-lark-qr-link"]')?.value,
    ).toBe(LARK_URL);
  });

  it.each([
    [
      "pending_enable",
      accountFixture({
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "disconnected",
          appEnabled: false,
          groupMsgStatus: "pending_admin",
        },
      }),
      "Admin must enable",
      "needs to enable",
    ],
    [
      "pending_admin",
      accountFixture({
        lark: {
          region: "feishu",
          connectionMode: "long_connection",
          wsState: "failed",
          wsFailureReason: "auth_error",
          appEnabled: true,
          groupMsgStatus: "pending_admin",
        },
      }),
      "Needs approval",
      "needs to approve",
    ],
  ] as const)(
    "shows %s as waiting for admin rather than connected",
    async (status, account, title, note) => {
      const pollQr = vi.fn(
        async (
          _input: BotConnectorsLarkPollQrInput,
        ): Promise<LarkQrResult<BotConnectorsLarkPollQrResult>> => ok({ status, account }),
      );
      const cancelQr = vi.fn(async () => ok({ cancelled: true }));
      const onAccountResolved = vi.fn<LarkQrAccountResolved>();
      const { container, unmount } = await renderSetup({
        pollQr,
        cancelQr,
        onAccountResolved,
      });
      await click(container, "bot-lark-qr-start");
      await advance(1_000);

      expect(pollQr).toHaveBeenCalledWith({ sessionId: "session-1" });
      expect(phaseOf(container)).toBe(status);
      expect(container.textContent).toContain(title);
      expect(container.textContent).not.toContain("Connected");
      expect(container.textContent).toContain(note);
      expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
      expect(container.querySelector('[data-testid="bot-lark-qr-link"]')).toBeNull();
      expect(onAccountResolved).toHaveBeenCalledWith(account, status);
      await unmount();
      expect(cancelQr).not.toHaveBeenCalled();
    },
  );

  it("shows connected only after the server confirms it and reports the account once", async () => {
    const account = accountFixture({
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "connected",
        botName: "Support Bot",
        tenantName: "Acme",
      },
    });
    const pollQr = vi.fn(
      async (
        _input: BotConnectorsLarkPollQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkPollQrResult>> =>
        ok({ status: "connected", account }),
    );
    const cancelQr = vi.fn(async () => ok({ cancelled: true }));
    const onAccountResolved = vi.fn<LarkQrAccountResolved>();
    const { container, unmount } = await renderSetup({
      pollQr,
      cancelQr,
      onAccountResolved,
    });
    await click(container, "bot-lark-qr-start");
    await advance(1_000);
    expect(phaseOf(container)).toBe("connected");
    expect(container.textContent).toContain("Connected");
    expect(container.textContent).toContain("Support Bot");
    expect(container.textContent).toContain("Acme");
    expect(container.textContent).toContain("Feishu");
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    expect(onAccountResolved).toHaveBeenCalledTimes(1);
    expect(onAccountResolved).toHaveBeenCalledWith(account, "connected");
    await unmount();
    expect(cancelQr).not.toHaveBeenCalled();
  });

  it("counts down, expires at the server deadline, and starts a fresh QR code", async () => {
    let startCount = 0;
    const startQr = vi.fn(
      async (
        _input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> => {
        startCount += 1;
        return ok(
          startFixture({
            sessionId: `session-${startCount}`,
            expiresInSec: 2,
            expiresAt: NOW + 2_000,
          }),
        );
      },
    );
    const { container } = await renderSetup({ startQr });
    await click(container, "bot-lark-qr-start");
    expect(container.textContent).toContain("Expires in 0:02.");
    await advance(1_000);
    expect(container.textContent).toContain("Expires in 0:01.");
    await advance(1_000);
    expect(phaseOf(container)).toBe("expired");
    expect(container.textContent).toContain("This QR code expired");
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    await click(container, "bot-lark-qr-new");
    expect(startQr).toHaveBeenCalledTimes(2);
    expect(phaseOf(container)).toBe("waiting");
    expect(container.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();
  });

  it("renders domain-switch and retrying feedback while continuing to poll", async () => {
    let pollCount = 0;
    const pollQr = vi.fn(
      async (
        _input: BotConnectorsLarkPollQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkPollQrResult>> => {
        pollCount += 1;
        if (pollCount === 1) {
          return ok({ status: "domain_switched", region: "lark", nextIntervalSec: 1 });
        }
        if (pollCount === 2) return { ok: false, error: { message: "temporary offline" } };
        return ok({ status: "pending", region: "lark", nextIntervalSec: 1 });
      },
    );
    const { container } = await renderSetup({ pollQr });
    await click(container, "bot-lark-qr-start");
    await advance(1_000);
    expect(container.querySelector('[data-testid="bot-lark-qr-domain-switch"]')).not.toBeNull();
    expect(container.textContent).toContain("switched this sign-in to Lark");
    expect(container.querySelector('[data-testid="bot-lark-qr-link"]')).not.toBeNull();
    await advance(1_000);
    expect(container.querySelector('[data-testid="bot-lark-qr-retrying"]')).not.toBeNull();
    await advance(2_000);
    expect(container.querySelector('[data-testid="bot-lark-qr-retrying"]')).toBeNull();
    expect(phaseOf(container)).toBe("waiting");
  });

  it("cancels the active session and ignores stale poll results when the bot or environment changes", async () => {
    let resolvePoll!: (result: LarkQrResult<BotConnectorsLarkPollQrResult>) => void;
    const pendingPoll = new Promise<LarkQrResult<BotConnectorsLarkPollQrResult>>((resolve) => {
      resolvePoll = resolve;
    });
    let startCount = 0;
    const startQr = vi.fn(
      async (
        input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> => {
        startCount += 1;
        return ok(
          startFixture({
            sessionId: input.botId === OTHER_BOT_ID ? "session-2" : "session-1",
          }),
        );
      },
    );
    const pollQr = vi.fn(
      (
        _input: BotConnectorsLarkPollQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkPollQrResult>> => pendingPoll,
    );
    const cancelQr = vi.fn(
      async (
        _input: BotConnectorsLarkCancelQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>> => ok({ cancelled: true }),
    );
    const onAccountResolved = vi.fn<LarkQrAccountResolved>();
    const { container, rerender, unmount } = await renderSetup({
      startQr,
      pollQr,
      cancelQr,
      onAccountResolved,
    });
    await click(container, "bot-lark-qr-start");
    await advance(1_000);
    expect(pollQr).toHaveBeenCalledTimes(1);
    expect(phaseOf(container)).toBe("waiting");

    await rerender({ botId: OTHER_BOT_ID, environmentId: OTHER_ENVIRONMENT_ID });
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(phaseOf(container)).toBe("idle");
    expect(container.textContent).not.toContain(FEISHU_URL);

    await act(async () => {
      resolvePoll(ok({ status: "connected", account: accountFixture() }));
      await drain();
    });
    expect(onAccountResolved).not.toHaveBeenCalled();
    expect(phaseOf(container)).toBe("idle");

    await click(container, "bot-lark-qr-start");
    expect(startQr).toHaveBeenCalledTimes(2);
    expect(startQr.mock.calls[1]?.[0]).toEqual({ botId: OTHER_BOT_ID, region: "feishu" });
    expect(startCount).toBe(2);
    await unmount();
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-2" });
  });

  it("cancels a late start response after scope change and stays idle in the new scope", async () => {
    let resolveStart!: (result: LarkQrResult<BotConnectorsLarkStartQrResult>) => void;
    const pendingStart = new Promise<LarkQrResult<BotConnectorsLarkStartQrResult>>((resolve) => {
      resolveStart = resolve;
    });
    const startQr = vi.fn(() => pendingStart);
    const cancelQr = vi.fn(
      async (
        _input: BotConnectorsLarkCancelQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>> => ok({ cancelled: true }),
    );
    const { container, rerender } = await renderSetup({ startQr, cancelQr });
    await click(container, "bot-lark-qr-start");
    expect(phaseOf(container)).toBe("starting");
    await rerender({ botId: OTHER_BOT_ID });
    expect(phaseOf(container)).toBe("idle");
    await act(async () => {
      resolveStart(ok(startFixture({ sessionId: "late-session" })));
      await drain();
    });
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "late-session" });
    expect(phaseOf(container)).toBe("idle");
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
  });

  it("shows retryable errors and refuses invalid official links without rendering a QR code", async () => {
    const startQr = vi.fn(
      async (
        _input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> => ({
        ok: false,
        error: { message: "network offline" },
      }),
    );
    const { container } = await renderSetup({ startQr });
    await click(container, "bot-lark-qr-start");
    expect(phaseOf(container)).toBe("error");
    expect(container.textContent).toContain("Could not connect to Feishu");
    expect(container.textContent).toContain("network offline");
    expect(container.querySelector('[data-testid="bot-lark-qr-retry"]')).not.toBeNull();
    await click(container, "bot-lark-qr-retry");
    expect(startQr).toHaveBeenCalledTimes(2);

    const cancelQr = vi.fn(
      async (
        _input: BotConnectorsLarkCancelQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>> => ok({ cancelled: true }),
    );
    const invalid = await renderSetup({
      startQr: async () =>
        ok(
          startFixture({
            sessionId: "bad-session",
            verificationUriComplete: "javascript:alert(1)",
          }),
        ),
      cancelQr,
    });
    await click(invalid.container, "bot-lark-qr-start");
    expect(phaseOf(invalid.container)).toBe("error");
    expect(invalid.container.textContent).toContain("Invalid sign-in link");
    expect(invalid.container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "bad-session" });
  });
});
