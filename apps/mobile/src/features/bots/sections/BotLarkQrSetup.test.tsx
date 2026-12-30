// oxlint-disable t3code/no-dom-test-environment -- the standalone mobile QR surface is exercised in jsdom because the mobile reactTests list is outside this task whitelist
// oxlint-disable t3code/no-mock-soup-in-tests -- React Native, Expo and SVG modules have no Node implementation; these harnesses map them to DOM elements and record native calls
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
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  LarkQrAccountResolved,
  LarkQrAccountView,
  LarkQrResult,
} from "@t3tools/client-runtime/bots";
import { BotLarkQrSetup, type BotLarkQrSetupProps } from "./BotLarkQrSetup.tsx";

const mocks = vi.hoisted(() => ({
  platformOS: "ios" as "ios" | "android",
  openURL: vi.fn(async (_url: string) => undefined),
  share: vi.fn(async (_content: unknown) => ({ action: "sharedAction" })),
  setClipboard: vi.fn(async (_value: string) => true),
}));

vi.mock("uniwind", () => ({
  useResolveClassNames: () => ({}),
  withUniwind: (component: unknown) => component,
}));

vi.mock("react-native-gesture-handler", async () => {
  const React = await import("react");
  const Slot = (props: { readonly children?: ReactNode }) =>
    React.createElement(React.Fragment, null, props.children);
  const gesture = {
    manualActivation: () => gesture,
    enabled: () => gesture,
    cancelsTouchesInView: () => gesture,
    runOnJS: () => gesture,
    onBegin: () => gesture,
    onFinalize: () => gesture,
  };
  return {
    GestureDetector: Slot,
    Gesture: { Hover: () => gesture, Pan: () => gesture, Native: () => gesture },
    PointerType: { MOUSE: "mouse", STYLUS: "stylus", TOUCH: "touch" },
    useNativeGesture: () => gesture,
    usePanGesture: () => gesture,
  };
});

vi.mock("react-native", async () => {
  const React = await import("react");
  const View = (props: {
    readonly children?: ReactNode;
    readonly testID?: string;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityLiveRegion?: string;
    readonly accessible?: boolean;
  }) =>
    React.createElement(
      "div",
      {
        "data-testid": props.testID,
        "aria-label": props.accessibilityLabel,
        role: props.accessibilityRole,
        "aria-live": props.accessibilityLiveRegion,
        "data-accessible": props.accessible === true ? "true" : undefined,
      },
      props.children,
    );
  const Pressable = (props: {
    readonly children?: ReactNode;
    readonly testID?: string;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: {
      readonly selected?: boolean;
      readonly disabled?: boolean;
    };
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": props.testID,
        "aria-label": props.accessibilityLabel,
        role: props.accessibilityRole,
        "aria-selected":
          props.accessibilityState?.selected === undefined
            ? undefined
            : String(props.accessibilityState.selected),
        "aria-disabled": props.disabled === true ? "true" : undefined,
        disabled: props.disabled === true,
        onClick: props.disabled === true ? undefined : props.onPress,
      },
      props.children,
    );
  return {
    View,
    Pressable,
    Text: (props: { readonly children?: ReactNode }) =>
      React.createElement("span", null, props.children),
    Platform: {
      get OS() {
        return mocks.platformOS;
      },
    },
    Linking: {
      openURL: (url: string) => mocks.openURL(url),
    },
    Share: {
      share: (content: unknown) => mocks.share(content),
    },
    ActivityIndicator: () => null,
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: <T,>(style: T) => style,
    },
    AccessibilityInfo: { announceForAccessibility() {} },
  };
});

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const Svg = (props: {
    readonly children?: ReactNode;
    readonly viewBox?: string;
    readonly width?: number;
    readonly height?: number;
  }) =>
    React.createElement(
      "svg",
      { viewBox: props.viewBox, width: props.width, height: props.height },
      props.children,
    );
  const Rect = (props: {
    readonly width?: number;
    readonly height?: number;
    readonly fill?: string;
  }) => React.createElement("rect", props);
  const Path = (props: { readonly d?: string; readonly fill?: string }) =>
    React.createElement("path", props);
  return { default: Svg, Svg, Path, Rect };
});

vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));

vi.mock("../../../components/ui/Notice", async () => {
  const React = await import("react");
  return {
    Notice: (props: { readonly title?: string; readonly message: string }) =>
      React.createElement(
        "div",
        { role: "alert" },
        props.title === undefined ? props.message : `${props.title} ${props.message}`,
      ),
  };
});

vi.mock("../../../components/ui/AppText", () => ({
  PLAIN_INPUT_CLASS_NAME: "",
  PLAIN_INPUT_LINE_STYLE: undefined,
  AppTextInput: () => null,
  AppText: (props: {
    readonly children?: ReactNode;
    readonly accessibilityRole?: string;
    readonly accessibilityLiveRegion?: string;
    readonly testID?: string;
    readonly selectable?: boolean;
  }) =>
    createElement(
      "span",
      {
        role: props.accessibilityRole,
        "aria-live": props.accessibilityLiveRegion,
        "data-testid": props.testID,
        "data-selectable": props.selectable === true ? "true" : undefined,
      },
      props.children,
    ),
}));

vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    readonly label: string;
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly loading?: boolean;
    readonly onPress: () => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-label": props.accessibilityLabel ?? props.label,
        disabled: Boolean(props.disabled || props.loading),
        onClick: props.onPress,
      },
      props.label,
    ),
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: (value: string) => mocks.setClipboard(value),
}));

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

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 16; hop += 1) await Promise.resolve();
};

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const target = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
  );
  if (target === undefined) throw new Error(`Missing button: ${label}`);
  return target;
}

async function press(container: HTMLElement, label: string): Promise<void> {
  const target = buttonByLabel(container, label);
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

const reactGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

beforeEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  mocks.platformOS = "ios";
  mocks.openURL.mockClear();
  mocks.share.mockClear();
  mocks.setClipboard.mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const element of elements.splice(0)) element.remove();
  vi.useRealTimers();
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("BotLarkQrSetup mobile surface", () => {
  it("shows QR setup, opens, copies and shares the server link on device, then cancels for manual setup", async () => {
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

    expect(container.querySelector('[data-testid="bot-lark-qr-setup"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();
    await press(container, "Show QR code");

    expect(startQr).toHaveBeenCalledTimes(1);
    expect(startQr.mock.calls[0]?.[0]).toEqual({
      botId: BOT_ID,
      region: "feishu",
      botName: "Alpha",
    });
    expect(startQr.mock.calls[0]?.[0]).not.toHaveProperty("credentials");
    expect(startQr.mock.calls[0]?.[0]).not.toHaveProperty("appSecret");
    expect(container.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();
    const qr = container.querySelector('[data-testid="bot-lark-qr-code"]');
    expect(qr?.getAttribute("aria-label")).toContain("Feishu");
    expect(qr?.querySelector("path")?.getAttribute("d")?.length).toBeGreaterThan(0);
    expect(container.textContent).toContain(FEISHU_URL);
    expect(container.textContent).toContain("Expires in 1:00.");

    await press(container, "Open in Feishu");
    expect(mocks.openURL).toHaveBeenCalledWith(FEISHU_URL);
    await press(container, "Copy link");
    expect(mocks.setClipboard).toHaveBeenCalledWith(FEISHU_URL);
    expect(buttonByLabel(container, "Copied")).toBeTruthy();
    await press(container, "Share link");
    expect(mocks.share).toHaveBeenCalledWith({ message: FEISHU_URL });

    await press(container, "Set up manually");
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(onManualSetup).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();
    expect(container.textContent).not.toContain(FEISHU_URL);
  });

  it("shares a message payload on Android", async () => {
    mocks.platformOS = "android";
    const { container } = await renderSetup();
    await press(container, "Show QR code");
    await press(container, "Share link");
    expect(mocks.share).toHaveBeenCalledWith({ message: FEISHU_URL });
  });

  it("switches to Lark before starting and requests the selected region", async () => {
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
    await press(container, "Lark");
    expect(container.textContent).toContain("Sign in with Lark.");
    await press(container, "Show QR code");
    expect(startQr.mock.calls[0]?.[0]).toEqual({ botId: BOT_ID, region: "lark" });
    expect(container.textContent).toContain(LARK_URL);
    expect(buttonByLabel(container, "Open in Lark")).toBeTruthy();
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
      "not active",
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
      "not fully available",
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
      await press(container, "Show QR code");
      await advance(1_000);

      expect(pollQr).toHaveBeenCalledWith({ sessionId: "session-1" });
      expect(
        container.querySelector(
          `[data-testid="bot-lark-qr-${status === "pending_enable" ? "pending-enable" : "pending-admin"}"]`,
        ),
      ).not.toBeNull();
      expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
      expect(container.textContent).toContain(title);
      expect(container.textContent).not.toContain("Connected");
      expect(container.textContent).toContain(note);
      expect(onAccountResolved).toHaveBeenCalledWith(account, status);
      await unmount();
      expect(cancelQr).not.toHaveBeenCalled();
    },
  );

  it("shows connected only after server confirmation and reports the account once", async () => {
    const account = accountFixture();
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
    await press(container, "Show QR code");
    await advance(1_000);
    expect(container.querySelector('[data-testid="bot-lark-qr-connected"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    expect(container.textContent).toContain("Connected");
    expect(container.textContent).toContain("Support Bot");
    expect(container.textContent).toContain("Acme");
    expect(container.textContent).toContain("Feishu");
    expect(onAccountResolved).toHaveBeenCalledTimes(1);
    expect(onAccountResolved).toHaveBeenCalledWith(account, "connected");
    await unmount();
    expect(cancelQr).not.toHaveBeenCalled();
  });

  it("counts down, expires at the deadline, and recovers with a fresh QR code", async () => {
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
    await press(container, "Show QR code");
    expect(container.textContent).toContain("Expires in 0:02.");
    await advance(1_000);
    expect(container.textContent).toContain("Expires in 0:01.");
    await advance(1_000);
    expect(container.querySelector('[data-testid="bot-lark-qr-expired"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    await press(container, "Get a new code");
    expect(startQr).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).not.toBeNull();
  });

  it("cancels polling and the active session on unmount, bot or environment change, and inactive screens", async () => {
    let resolvePoll!: (result: LarkQrResult<BotConnectorsLarkPollQrResult>) => void;
    const pendingPoll = new Promise<LarkQrResult<BotConnectorsLarkPollQrResult>>((resolve) => {
      resolvePoll = resolve;
    });
    const startQr = vi.fn(
      async (
        input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> =>
        ok(
          startFixture({
            sessionId: input.botId === OTHER_BOT_ID ? "session-2" : "session-1",
          }),
        ),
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
    await press(container, "Show QR code");
    await advance(1_000);
    expect(pollQr).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="bot-lark-qr-waiting"]')).not.toBeNull();

    await rerender({ botId: OTHER_BOT_ID, environmentId: OTHER_ENVIRONMENT_ID });
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();
    expect(container.textContent).not.toContain(FEISHU_URL);

    await act(async () => {
      resolvePoll(ok({ status: "connected", account: accountFixture() }));
      await drain();
    });
    expect(onAccountResolved).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();

    await press(container, "Show QR code");
    expect(startQr.mock.calls[1]?.[0]).toEqual({ botId: OTHER_BOT_ID, region: "feishu" });
    await rerender({ active: false });
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-2" });
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();

    await rerender({ active: true });
    await press(container, "Show QR code");
    expect(startQr.mock.calls[2]?.[0]).toEqual({ botId: OTHER_BOT_ID, region: "feishu" });
    await unmount();
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "session-2" });
  });

  it("cancels a late start response after scope change without touching the new scope", async () => {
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
    await press(container, "Show QR code");
    expect(container.querySelector('[data-testid="bot-lark-qr-starting"]')).not.toBeNull();
    await rerender({ botId: OTHER_BOT_ID });
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();
    await act(async () => {
      resolveStart(ok(startFixture({ sessionId: "late-session" })));
      await drain();
    });
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "late-session" });
    expect(container.querySelector('[data-testid="bot-lark-qr-idle"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
  });

  it("shows retryable errors and rejects invalid server links without rendering a QR code", async () => {
    const startQr = vi.fn(
      async (
        _input: BotConnectorsLarkStartQrInput,
      ): Promise<LarkQrResult<BotConnectorsLarkStartQrResult>> => ({
        ok: false,
        error: { message: "network offline" },
      }),
    );
    const { container } = await renderSetup({ startQr });
    await press(container, "Show QR code");
    expect(container.querySelector('[data-testid="bot-lark-qr-error"]')).not.toBeNull();
    expect(container.textContent).toContain("Could not connect to Feishu");
    expect(container.textContent).toContain("network offline");
    await press(container, "Try again");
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
            verificationUriComplete: "https://accounts.larksuite.com/qr?user_code=WRONG-REGION",
          }),
        ),
      cancelQr,
    });
    await press(invalid.container, "Show QR code");
    expect(invalid.container.querySelector('[data-testid="bot-lark-qr-error"]')).not.toBeNull();
    expect(invalid.container.textContent).toContain("Invalid sign-in link");
    expect(invalid.container.querySelector('[data-testid="bot-lark-qr-code"]')).toBeNull();
    expect(cancelQr).toHaveBeenCalledWith({ sessionId: "bad-session" });
  });
});
