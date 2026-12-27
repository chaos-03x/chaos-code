/* oxlint-disable t3code/no-mock-soup-in-tests -- BotMascot is an SVG component; this harness renders react-native-svg host elements directly to inspect mask and overlay placement */
import {
  CHAOS_BRAND_MASCOT_SPARK,
  botMascotAvatarKey,
  brandStarCMascotAppearance,
  type BotMascotEvent,
  type BotMascotEventSnapshot,
  type BotMascotHandoffHint,
  type BotMascotStarTransfer,
} from "@t3tools/client-runtime/bots";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  colorScheme: "light" as "light" | "dark",
  reduceMotion: false,
  springCalls: [] as Array<{ readonly toValue: number; readonly useNativeDriver: boolean }>,
  appState: "active",
  appStateListeners: [] as Array<(state: string) => void>,
  windowRects: {} as Record<
    string,
    { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  >,
  layoutRects: {} as Record<
    string,
    { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  >,
  timings: [] as Array<{
    finish: ((result?: { readonly finished?: boolean }) => void) | null;
    readonly duration: number;
  }>,
}));

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: mocks.colorScheme, colors: {} }),
}));

vi.mock("./botMascotPlushAssets", () => ({
  getBotMascotPlushAssetSource: (shape: string, glaze: string) => ({
    uri: `plush:${shape}:${glaze}`,
  }),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const AnimatedValue = class {
    public value: number;
    constructor(initial: number) {
      this.value = initial;
    }
    setValue(next: number) {
      this.value = next;
    }
    stopAnimation() {}
    interpolate() {
      return 0;
    }
  };
  type AnimatedValueInstance = InstanceType<typeof AnimatedValue>;
  const domProps = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    if (props.testID !== undefined) next["data-testid"] = props.testID;
    if (props.pointerEvents !== undefined) next["data-pointer-events"] = props.pointerEvents;
    if (props.accessibilityElementsHidden === true) next["aria-hidden"] = "true";
    if (props.importantForAccessibility !== undefined) {
      next["data-important-for-accessibility"] = props.importantForAccessibility;
    }
    return next;
  };
  const createSlot = (tag: string) =>
    React.forwardRef(
      (
        props: {
          readonly children?: ReactNode;
          readonly testID?: string;
          readonly onLayout?: (event: {
            readonly nativeEvent: {
              readonly layout: {
                readonly x: number;
                readonly y: number;
                readonly width: number;
                readonly height: number;
              };
            };
          }) => void;
          readonly pointerEvents?: string;
          readonly accessibilityElementsHidden?: boolean;
          readonly importantForAccessibility?: string;
        },
        ref: React.Ref<unknown>,
      ) => {
        React.useImperativeHandle(
          ref,
          () => ({
            measureInWindow: (
              callback: (x: number, y: number, width: number, height: number) => void,
            ) => {
              const rect = props.testID === undefined ? undefined : mocks.windowRects[props.testID];
              if (rect === undefined) {
                callback(0, 0, 0, 0);
                return;
              }
              callback(rect.x, rect.y, rect.width, rect.height);
            },
            measureLayout: (
              _relativeTo: unknown,
              onSuccess: (x: number, y: number, width: number, height: number) => void,
              onFail?: () => void,
            ) => {
              const rect = props.testID === undefined ? undefined : mocks.windowRects[props.testID];
              if (rect === undefined) {
                onFail?.();
                return;
              }
              onSuccess(rect.x, rect.y, rect.width, rect.height);
            },
          }),
          [props.testID],
        );
        React.useEffect(() => {
          if (props.onLayout === undefined || props.testID === undefined) return;
          const layout = mocks.layoutRects[props.testID];
          if (layout === undefined) return;
          props.onLayout({ nativeEvent: { layout } });
        }, [props.onLayout, props.testID]);
        return React.createElement(
          tag,
          { ...domProps(props as Record<string, unknown>) },
          props.children,
        );
      },
    );
  const Slot = createSlot("div");
  const AnimatedView = createSlot("div");
  const Pressable = (props: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly onPress?: () => void;
    readonly onPressIn?: () => void;
    readonly onPressOut?: () => void;
    readonly testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "aria-label": props.accessibilityLabel,
        "data-testid": props.testID,
        onMouseDown: props.onPressIn,
        onMouseUp: props.onPressOut,
        onClick: props.onPress,
      },
      props.children,
    );
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => mocks.reduceMotion,
      addEventListener: () => ({ remove() {} }),
    },
    Animated: {
      Value: AnimatedValue,
      View: AnimatedView,
      timing: (
        value: AnimatedValueInstance,
        config: {
          readonly toValue: number;
          readonly duration: number;
          readonly useNativeDriver: boolean;
        },
      ) => {
        const record = {
          finish: null as ((result?: { readonly finished?: boolean }) => void) | null,
          duration: config.duration,
        };
        mocks.timings.push(record);
        return {
          start: (callback?: (result?: { readonly finished?: boolean }) => void) => {
            record.finish = callback ?? null;
          },
          stop: () => {},
        };
      },
      spring: (
        value: AnimatedValueInstance,
        config: { readonly toValue: number; readonly useNativeDriver: boolean },
      ) => {
        mocks.springCalls.push({
          toValue: config.toValue,
          useNativeDriver: config.useNativeDriver,
        });
        return {
          start: (callback?: (result: { readonly finished: boolean }) => void) => {
            value.setValue(config.toValue);
            callback?.({ finished: true });
          },
        };
      },
    },
    AppState: {
      get currentState() {
        return mocks.appState;
      },
      addEventListener: (_event: string, listener: (state: string) => void) => {
        mocks.appStateListeners.push(listener);
        return {
          remove: () => {
            const index = mocks.appStateListeners.indexOf(listener);
            if (index >= 0) mocks.appStateListeners.splice(index, 1);
          },
        };
      },
    },
    Image: (props: {
      readonly source: unknown;
      readonly testID?: string;
      readonly accessible?: boolean;
    }) =>
      React.createElement("img", {
        alt: "",
        "data-testid": props.testID,
        "data-source": JSON.stringify(props.source),
        "aria-hidden": props.accessible === false ? "true" : undefined,
      }),
    Pressable,
    Text: ({ children }: { readonly children?: ReactNode }) =>
      React.createElement("span", null, children),
    View: Slot,
  };
});

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const domProps = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        key === "children" ||
        key === "accessible" ||
        key === "accessibilityRole" ||
        key === "accessibilityElementsHidden" ||
        key === "importantForAccessibility" ||
        typeof value === "function" ||
        value === undefined
      ) {
        continue;
      }
      if (key === "testID") {
        next["data-testid"] = value;
        continue;
      }
      if (key === "accessibilityLabel") {
        next["aria-label"] = value;
        continue;
      }
      next[key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)] = value;
    }
    return next;
  };
  const slot = (tag: string) => {
    const Component = ({ children, ...props }: { readonly children?: ReactNode }) =>
      React.createElement(tag, domProps(props), children);
    return Component;
  };
  return {
    default: slot("svg"),
    Svg: slot("svg"),
    Circle: slot("circle"),
    ClipPath: slot("clipPath"),
    Defs: slot("defs"),
    Ellipse: slot("ellipse"),
    G: slot("g"),
    LinearGradient: slot("linearGradient"),
    Mask: slot("mask"),
    Path: slot("path"),
    RadialGradient: slot("radialGradient"),
    Rect: slot("rect"),
    Stop: slot("stop"),
  };
});

import {
  BotMascot,
  BotMascotTransferHost,
  notifyBotMascotScrollActivity,
  useBotMascotEventCoordinator,
  type BotMascotCoordinatorFeed,
} from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";

function renderMascot(props: Partial<Parameters<typeof BotMascot>[0]> = {}) {
  document.body.innerHTML = renderToStaticMarkup(
    createElement(BotMascot, {
      appearance: { kind: "ceramic", shape: "cube", glaze: "ivory" },
      size: 36,
      accessibilityLabel: "Bot",
      ...props,
    }),
  );
  const svg = document.querySelector("svg");
  expect(svg).not.toBeNull();
  return svg!;
}

function renderBrand(props: Partial<Parameters<typeof ChaosBrandMascot>[0]> = {}) {
  document.body.innerHTML = renderToStaticMarkup(createElement(ChaosBrandMascot, props));
  const svg = document.querySelector("svg");
  expect(svg).not.toBeNull();
  return svg!;
}

async function withClientRoot(
  run: (host: HTMLElement, root: ReturnType<typeof createRoot>) => Promise<void>,
) {
  const reactGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  const previous = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await run(host, root);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
  }
}

afterEach(() => {
  mocks.colorScheme = "light";
  mocks.reduceMotion = false;
  mocks.springCalls = [];
  mocks.appState = "active";
  mocks.appStateListeners = [];
  mocks.windowRects = {};
  mocks.layoutRects = {};
  mocks.timings = [];
});

describe("BotMascot", () => {
  it("renders pip and badge overlays outside the masked artwork group", () => {
    mocks.colorScheme = "light";
    const svg = renderMascot({ state: "needs-you", size: 36, badge: true });
    const artwork = svg.querySelector('[data-testid="mascot-artwork"]');
    const pip = svg.querySelector('[data-testid="mascot-pip"]');
    const badge = svg.querySelector('[data-testid="mascot-badge"]');

    expect(artwork).not.toBeNull();
    expect(artwork?.getAttribute("mask")).toBeTruthy();
    expect(pip).not.toBeNull();
    expect(badge).not.toBeNull();
    expect(artwork?.contains(pip)).toBe(false);
    expect(artwork?.contains(badge)).toBe(false);
    expect(svg.contains(pip)).toBe(true);
    expect(svg.contains(badge)).toBe(true);

    const badgeRadius = Math.max(13, (8 * 128) / (2 * 36));
    const cutout = (2 * 128) / 36;
    expect(Number(badge?.querySelector("circle")?.getAttribute("r"))).toBeCloseTo(badgeRadius, 3);
    const cutouts = [...svg.querySelectorAll('mask circle[fill="#000000"]')].map((circle) =>
      Number(circle.getAttribute("r")),
    );
    expect(cutouts).toHaveLength(2);
    expect(cutouts[0]).toBeCloseTo(5.7 + cutout, 3);
    expect(cutouts[1]).toBeCloseTo(badgeRadius + cutout, 3);
  });

  it("renders plush artwork beneath the SVG eyes and keeps pip and badge unmasked", () => {
    const svg = renderMascot({
      appearance: { kind: "plush", shape: "cube", glaze: "celadon" },
      state: "needs-you",
      size: 36,
      badge: true,
    });
    const image = document.querySelector('[data-testid="mascot-plush-image"]');
    expect(image).not.toBeNull();
    expect(image?.getAttribute("data-source")).toBe(JSON.stringify({ uri: "plush:cube:celadon" }));
    expect(svg.querySelector('[data-testid="mascot-eye-near"]')).not.toBeNull();
    expect(svg.querySelector('[data-testid="mascot-eye-far"]')).not.toBeNull();
    const pip = svg.querySelector('[data-testid="mascot-pip"]');
    const badge = svg.querySelector('[data-testid="mascot-badge"]');
    expect(pip).not.toBeNull();
    expect(badge).not.toBeNull();
    expect(svg.querySelector('[data-testid="mascot-plush-eyes"]')?.contains(pip)).toBe(false);
    expect(svg.querySelector('[data-testid="mascot-plush-eyes"]')?.contains(badge)).toBe(false);
    expect(svg.querySelector("mask")).toBeNull();
    expect(Boolean(image!.compareDocumentPosition(svg) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
  });

  it("uses the dark glaze palette from the control theme unless dark is overridden", () => {
    mocks.colorScheme = "dark";
    const darkStops = [...renderMascot().querySelectorAll("stop")].map((stop) =>
      stop.getAttribute("stop-color"),
    );
    expect(darkStops).toEqual(["#ffffff", "#f3eee4", "#cfc4b1"]);

    const forcedLight = [...renderMascot({ dark: false }).querySelectorAll("stop")].map((stop) =>
      stop.getAttribute("stop-color"),
    );
    expect(forcedLight).toEqual(["#fffefb", "#f5f1e8", "#d6ccba"]);

    mocks.colorScheme = "light";
    const forcedDark = [...renderMascot({ dark: true }).querySelectorAll("stop")].map((stop) =>
      stop.getAttribute("stop-color"),
    );
    expect(forcedDark).toEqual(["#ffffff", "#f3eee4", "#cfc4b1"]);
  });

  it("applies activity only while working and derives personality tilt from botId", () => {
    const focus = renderMascot({ state: "working", activity: "focus", size: 72, botId: "bot_a" });
    const editing = renderMascot({
      state: "working",
      activity: "editing",
      size: 72,
      botId: "bot_a",
    });
    expect(
      editing.querySelector('[data-testid="mascot-face"]')?.getAttribute("transform"),
    ).not.toBe(focus.querySelector('[data-testid="mascot-face"]')?.getAttribute("transform"));

    const waitingFocus = renderMascot({ state: "waiting", activity: "focus", size: 72 });
    const waitingEditing = renderMascot({ state: "waiting", activity: "editing", size: 72 });
    expect(
      waitingEditing.querySelector('[data-testid="mascot-face"]')?.getAttribute("transform"),
    ).toBe(waitingFocus.querySelector('[data-testid="mascot-face"]')?.getAttribute("transform"));

    const botA = renderMascot({ state: "idle", size: 72, botId: "bot_alpha" });
    const botB = renderMascot({ state: "idle", size: 72, botId: "bot_beta" });
    expect(botA.querySelector('[data-testid="mascot-body"]')?.getAttribute("transform")).not.toBe(
      botB.querySelector('[data-testid="mascot-body"]')?.getAttribute("transform"),
    );
  });

  it("renders no permanent ceramic blush and only opt-in transient blush on done or greeting", () => {
    expect(
      renderMascot({ state: "idle", size: 72 }).querySelector('[data-testid="mascot-blush"]'),
    ).toBeNull();
    expect(
      renderMascot({ state: "done", size: 72, allowBlush: false }).querySelector(
        '[data-testid="mascot-blush"]',
      ),
    ).toBeNull();
    expect(
      renderMascot({ state: "done", size: 72, allowBlush: true }).querySelector(
        '[data-testid="mascot-blush"]',
      ),
    ).not.toBeNull();
    expect(
      renderMascot({ state: "greeting", size: 72, allowBlush: true }).querySelector(
        '[data-testid="mascot-blush"]',
      ),
    ).not.toBeNull();
    expect(
      renderMascot({ state: "working", size: 72, allowBlush: true }).querySelector(
        '[data-testid="mascot-blush"]',
      ),
    ).toBeNull();
  });

  it("stays static under reduce motion and uses a UI-thread press spring otherwise", async () => {
    mocks.reduceMotion = true;
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    await withClientRoot(async (host, root) => {
      await act(async () => {
        root.render(
          createElement(BotMascot, {
            appearance: { kind: "ceramic", shape: "cube", glaze: "ivory" },
            state: "idle",
            size: 72,
            onPress: () => {},
            testID: "bot-press",
            accessibilityLabel: "Bot",
          }),
        );
        await Promise.resolve();
      });
      expect(intervalSpy).not.toHaveBeenCalled();
      const button = host.querySelector("button");
      expect(button).not.toBeNull();
      await act(async () => {
        button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      expect(mocks.springCalls).toHaveLength(0);
    });
    intervalSpy.mockRestore();

    mocks.reduceMotion = false;
    await withClientRoot(async (host, root) => {
      await act(async () => {
        root.render(
          createElement(BotMascot, {
            appearance: { kind: "ceramic", shape: "cube", glaze: "ivory" },
            state: "idle",
            size: 72,
            onPress: () => {},
            testID: "bot-press",
            accessibilityLabel: "Bot",
          }),
        );
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      const button = host.querySelector("button");
      await act(async () => {
        button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      expect(
        mocks.springCalls.some((call) => call.toValue < 1 && call.useNativeDriver === true),
      ).toBe(true);
    });
  });
});

describe("BotMascot brand Star-C", () => {
  const handoff: BotMascotHandoffHint = {
    refId: "delegation:star-c",
    mode: "transfer",
    direction: "to-worker",
    role: "sender",
    startedAtMs: 100,
    durationMs: 900,
    progress: 0.25,
    partnerVisible: true,
    starVisible: true,
    reactionDelayMs: 0,
  };
  const starTransfer: BotMascotStarTransfer = {
    id: "delegation:star-c",
    environmentId: "environment:test",
    fromBotId: "bot_alpha",
    toBotId: "bot_beta",
    direction: "to-worker",
    startedAtMs: 100,
    durationMs: 900,
    progress: 0.25,
  };

  it("routes mascot brand:star-c through the live layered brand renderer", () => {
    const svg = renderMascot({
      appearance: null,
      mascot: "brand:star-c",
      botId: "bot_alpha",
      size: 64,
      state: "idle",
      testID: "brand-bot",
    });
    expect(svg.getAttribute("data-testid")).toBe("brand-bot");
    expect(
      svg.querySelector('[data-testid="chaos-brand-mascot-body"]')?.getAttribute("fill"),
    ).toMatch(/^url\(#/);
    expect(svg.querySelectorAll("radialGradient stop")).toHaveLength(4);
    expect(svg.querySelector('[data-testid="mascot-plush-image"]')).toBeNull();
    expect(svg.querySelector('[data-testid="mascot-artwork"]')).toBeNull();
    expect(document.querySelector("mask")).toBeNull();
  });

  it("drives live eyes, blush, star offset, and unmasked overlays from the mascot frame", async () => {
    await withClientRoot(async (host, root) => {
      const render = async (props: Partial<Parameters<typeof BotMascot>[0]>) => {
        await act(async () => {
          root.render(
            createElement(BotMascot, {
              appearance: brandStarCMascotAppearance("bot_alpha"),
              botId: "bot_alpha",
              size: 72,
              accessibilityLabel: "Brand bot",
              ...props,
            }),
          );
          await Promise.resolve();
        });
        await act(async () => {
          await Promise.resolve();
        });
      };
      const eyesTransform = () =>
        host.querySelector('[data-testid="chaos-brand-mascot-eyes"]')?.getAttribute("transform");

      await render({ state: "idle" });
      const idleEyes = eyesTransform();
      await render({ state: "greeting", allowBlush: true });
      expect(eyesTransform()).not.toBe(idleEyes);
      expect(host.querySelector('[data-testid="chaos-brand-mascot-eye-near"] path')).not.toBeNull();
      const blush = host.querySelector('[data-testid="chaos-brand-mascot-blush"]');
      expect(blush).not.toBeNull();
      expect(Number(blush?.getAttribute("opacity"))).toBeCloseTo(0.14, 3);
      expect(blush?.querySelectorAll("ellipse")).toHaveLength(2);

      await render({ state: "greeting", allowBlush: false });
      expect(host.querySelector('[data-testid="chaos-brand-mascot-blush"]')).toBeNull();

      await render({ state: "working", activity: "focus" });
      const workingFocus = eyesTransform();
      await render({ state: "working", activity: "editing" });
      expect(eyesTransform()).not.toBe(workingFocus);

      await render({ state: "paused" });
      expect(host.querySelector('[data-testid="chaos-brand-mascot-eye-near"] ellipse')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-eye-near"] path')).not.toBeNull();

      await render({ state: "needs-you", testID: "brand-needs" });
      const overlays = host.querySelector('[data-testid="brand-needs-overlays"]');
      expect(overlays).not.toBeNull();
      expect(overlays?.querySelector('[data-testid="mascot-pip"]')).not.toBeNull();
      expect(overlays?.querySelector('[data-testid="mascot-badge"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="mascot-badge"]')?.closest("mask")).toBeNull();
      expect(host.querySelector("mask")).toBeNull();
      const spark = host.querySelector('[data-testid="chaos-brand-mascot-spark"]');
      expect(spark?.getAttribute("transform")).not.toBe("translate(66.5 52.5) scale(0.76)");
    });
  });

  it("hides the in-place star during transfer handoff and restores it under reduced motion", async () => {
    await withClientRoot(async (host, root) => {
      const render = async (props: Partial<Parameters<typeof BotMascot>[0]>) => {
        await act(async () => {
          root.render(
            createElement(BotMascot, {
              appearance: brandStarCMascotAppearance("bot_alpha"),
              botId: "bot_alpha",
              size: 72,
              state: "working",
              accessibilityLabel: "Brand bot",
              ...props,
            }),
          );
          await Promise.resolve();
        });
        await act(async () => {
          await Promise.resolve();
        });
      };
      const spark = () => host.querySelector('[data-testid="chaos-brand-mascot-spark"]');

      await render({ handoff, starTransfer });
      expect(spark()).toBeNull();
      await render({ handoff, starTransfer, reducedMotion: true });
      expect(spark()).not.toBeNull();
      await render({});
      expect(spark()).not.toBeNull();
    });
  });

  it("keeps the <=32px optical master and stays still under reduced motion", async () => {
    const small = renderMascot({
      appearance: brandStarCMascotAppearance("bot_alpha"),
      botId: "bot_alpha",
      size: 28,
      state: "idle",
    });
    expect(small.querySelector("radialGradient")).toBeNull();
    expect(
      small.querySelector('[data-testid="chaos-brand-mascot-body"]')?.getAttribute("fill"),
    ).toBe("#8be6d1");
    expect(
      small.querySelector('[data-testid="chaos-brand-mascot-eye-near"]')?.getAttribute("width"),
    ).toBe("10");
    expect(
      small.querySelector('[data-testid="chaos-brand-mascot-spark"]')?.getAttribute("transform"),
    ).toContain("0.84");

    const smallGreeting = renderMascot({
      appearance: brandStarCMascotAppearance("bot_alpha"),
      botId: "bot_alpha",
      size: 28,
      state: "greeting",
      allowBlush: true,
    });
    expect(
      smallGreeting
        .querySelector('[data-testid="chaos-brand-mascot-eye-near"]')
        ?.tagName.toLowerCase(),
    ).toBe("path");
    expect(smallGreeting.querySelector('[data-testid="chaos-brand-mascot-blush"]')).not.toBeNull();

    mocks.reduceMotion = true;
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    await withClientRoot(async (host, root) => {
      await act(async () => {
        root.render(
          createElement(BotMascot, {
            appearance: brandStarCMascotAppearance("bot_alpha"),
            botId: "bot_alpha",
            state: "idle",
            size: 72,
            onPress: () => {},
            testID: "brand-press",
            accessibilityLabel: "Brand bot",
          }),
        );
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(intervalSpy).not.toHaveBeenCalled();
      const brandSvg = host.querySelector('[data-testid="brand-press"]');
      expect(
        brandSvg
          ?.querySelector('[data-testid="chaos-brand-mascot-spark"]')
          ?.getAttribute("transform"),
      ).toBe("translate(66.5 52.5) scale(0.76)");
      const button = host.querySelector("button");
      expect(button).not.toBeNull();
      await act(async () => {
        button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      expect(mocks.springCalls).toHaveLength(0);
    });
    intervalSpy.mockRestore();
  });
});

describe("BotMascotTransferHost", () => {
  const STAR_C_APPEARANCE = brandStarCMascotAppearance("bot_main");
  const WORKER_APPEARANCE = { kind: "ceramic", shape: "cube", glaze: "ivory" } as const;

  function transferSnapshot(
    overrides: Partial<BotMascotStarTransfer> = {},
    reducedMotion = false,
  ): BotMascotEventSnapshot {
    return {
      atMs: 100,
      initialized: true,
      static: false,
      reducedMotion,
      bots: {},
      starTransfer: {
        id: "delegation:transfer-1",
        environmentId: "environment:test",
        fromBotId: "bot_main",
        toBotId: "worker:worker-a",
        direction: "to-worker",
        startedAtMs: 100,
        durationMs: 900,
        progress: 0.12,
        ...overrides,
      },
    };
  }

  function configureHostRects() {
    mocks.windowRects["bot-mascot-transfer-host"] = { x: 0, y: 0, width: 360, height: 640 };
    mocks.windowRects["main-star-c-anchor"] = { x: 16, y: 80, width: 44, height: 44 };
    mocks.windowRects["worker-a-anchor"] = { x: 250, y: 420, width: 30, height: 30 };
    mocks.windowRects["worker-b-anchor"] = { x: 120, y: 520, width: 30, height: 30 };
  }

  function mainStarC() {
    return createElement(BotMascot, {
      appearance: STAR_C_APPEARANCE,
      botId: "bot_main",
      avatarId: "bot_main",
      size: 44,
      state: "working",
      accessibilityLabel: "Star C",
      testID: "main-star-c",
    });
  }

  function workerAvatar(avatarId = "worker:worker-a", testID = "worker-a") {
    return createElement(BotMascot, {
      appearance: WORKER_APPEARANCE,
      botId: "bot_main",
      avatarId,
      size: 30,
      state: "working",
      accessibilityLabel: "Worker",
      testID,
    });
  }

  async function renderInRoot(
    root: ReturnType<typeof createRoot>,
    element: ReturnType<typeof createElement>,
  ) {
    await act(async () => {
      root.render(element);
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("renders one star flight between measured Star-C and Worker avatars and restores the spark on landing", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot() },
          mainStarC(),
          workerAvatar(),
        ),
      );
      const flight = host.querySelector('[data-testid="bot-star-transfer-flight"]');
      expect(flight).not.toBeNull();
      expect(flight?.getAttribute("data-pointer-events")).toBe("none");
      expect(flight?.getAttribute("aria-hidden")).toBe("true");
      expect(flight?.getAttribute("data-important-for-accessibility")).toBe("no-hide-descendants");
      const star = flight?.querySelector("path");
      expect(star?.getAttribute("fill")).toBe("#ffda63");
      expect(star?.getAttribute("d")).toBe(CHAOS_BRAND_MASCOT_SPARK.path);
      expect(mocks.timings.at(-1)?.duration).toBe(900);
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).toBeNull();

      await act(async () => {
        mocks.timings.at(-1)?.finish?.({ finished: true });
      });
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });
  });

  it("renders the Worker -> Star-C return flight and restores the in-place star after landing", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          {
            snapshot: transferSnapshot({
              fromBotId: "worker:worker-a",
              toBotId: "bot_main",
              direction: "to-main",
            }),
          },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).toBeNull();
      await act(async () => {
        mocks.timings.at(-1)?.finish?.({ finished: true });
      });
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });
  });

  it("aborts immediately on scroll and restores the in-place star", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot() },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).toBeNull();
      await act(async () => {
        notifyBotMascotScrollActivity();
      });
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });
  });

  it("aborts on backgrounding and does not replay on return", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot() },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).not.toBeNull();
      await act(async () => {
        mocks.appState = "background";
        for (const listener of mocks.appStateListeners) listener("background");
      });
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
      await act(async () => {
        mocks.appState = "active";
        for (const listener of mocks.appStateListeners) listener("active");
      });
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });
  });

  it("aborts when a participating endpoint unmounts and restores the in-place star", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot() },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).not.toBeNull();
      await renderInRoot(
        root,
        createElement(BotMascotTransferHost, { snapshot: transferSnapshot() }, mainStarC()),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });
  });

  it("degrades to a one-sided local gaze hint when only one endpoint is visible", async () => {
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(BotMascotTransferHost, { snapshot: null }, mainStarC()),
      );
      const baselineFace = host
        .querySelector('[data-testid="chaos-brand-mascot-eyes"]')
        ?.getAttribute("transform");
      expect(baselineFace).toBeTruthy();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();

      await renderInRoot(
        root,
        createElement(BotMascotTransferHost, { snapshot: transferSnapshot() }, mainStarC()),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
      const hintedFace = host
        .querySelector('[data-testid="chaos-brand-mascot-eyes"]')
        ?.getAttribute("transform");
      expect(hintedFace).toBeTruthy();
      expect(hintedFace).not.toBe(baselineFace);
    });
  });

  it("treats an offscreen partner as single-sided and stays static under reducedMotion", async () => {
    configureHostRects();
    mocks.windowRects["worker-a-anchor"] = { x: 250, y: 700, width: 30, height: 30 };
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot() },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
    });

    mocks.reduceMotion = true;
    configureHostRects();
    await withClientRoot(async (host, root) => {
      await renderInRoot(
        root,
        createElement(BotMascotTransferHost, { snapshot: null }, mainStarC(), workerAvatar()),
      );
      const baselineFace = host
        .querySelector('[data-testid="chaos-brand-mascot-eyes"]')
        ?.getAttribute("transform");
      await renderInRoot(
        root,
        createElement(
          BotMascotTransferHost,
          { snapshot: transferSnapshot({}, true) },
          mainStarC(),
          workerAvatar(),
        ),
      );
      expect(host.querySelector('[data-testid="bot-star-transfer-flight"]')).toBeNull();
      expect(host.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();
      expect(
        host.querySelector('[data-testid="chaos-brand-mascot-eyes"]')?.getAttribute("transform"),
      ).toBe(baselineFace);
    });
  });
});

describe("ChaosBrandMascot", () => {
  it("renders the optical small mode at 32px and below without the glaze gradient", () => {
    const svg = renderBrand({
      size: 24,
      accessibilityLabel: "Chaos",
      testID: "chaos-brand",
    });
    expect(svg.getAttribute("data-testid")).toBe("chaos-brand");
    expect(svg.getAttribute("aria-label")).toBe("Chaos");
    expect(svg.querySelector("radialGradient")).toBeNull();
    expect(svg.querySelector('[data-testid="chaos-brand-mascot-body"]')?.getAttribute("fill")).toBe(
      "#8be6d1",
    );
    expect(
      svg.querySelector('[data-testid="chaos-brand-mascot-eye-near"]')?.getAttribute("width"),
    ).toBe("10");
    expect(
      svg.querySelector('[data-testid="chaos-brand-mascot-spark"]')?.getAttribute("transform"),
    ).toContain("0.84");
  });

  it("renders the full celadon glaze gradient above 32px and honours starAway", () => {
    const svg = renderBrand({ size: 64, reducedMotion: true });
    expect(svg.querySelector("radialGradient")).not.toBeNull();
    expect(svg.querySelectorAll("radialGradient stop")).toHaveLength(4);
    expect(
      svg.querySelector('[data-testid="chaos-brand-mascot-body"]')?.getAttribute("fill"),
    ).toMatch(/^url\(#/);
    expect(svg.querySelector('[data-testid="chaos-brand-mascot-highlight"]')).not.toBeNull();
    expect(svg.querySelector('[data-testid="chaos-brand-mascot-eye-near"] ellipse')).not.toBeNull();
    expect(svg.querySelector('[data-testid="chaos-brand-mascot-spark"]')).not.toBeNull();

    const starAway = renderBrand({ size: 64, starAway: true });
    expect(starAway.querySelector('[data-testid="chaos-brand-mascot-spark"]')).toBeNull();
  });

  it("supports live eye offsets, scale, moods, blush, and star offsets", () => {
    const live = renderBrand({
      size: 64,
      eyeOffsetX: 2.5,
      eyeOffsetY: -1.5,
      eyeScaleY: 0.5,
      blushOpacity: 0.2,
      starOffsetX: 1.5,
      starOffsetY: -0.5,
    });
    expect(
      live.querySelector('[data-testid="chaos-brand-mascot-eyes"]')?.getAttribute("transform"),
    ).toBe("translate(38.5 50.5) scale(1 0.5)");
    const blush = live.querySelector('[data-testid="chaos-brand-mascot-blush"]');
    expect(blush?.getAttribute("opacity")).toBe("0.2");
    expect(blush?.querySelectorAll("ellipse")).toHaveLength(2);
    expect(
      live.querySelector('[data-testid="chaos-brand-mascot-spark"]')?.getAttribute("transform"),
    ).toBe("translate(68 52) scale(0.76)");

    const normal = renderBrand({ size: 64, eyeMood: "normal" });
    expect(normal.querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')).not.toBeNull();
    const happy = renderBrand({ size: 64, eyeMood: "happy" });
    expect(happy.querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')).toBeNull();
    const happyPath = happy.querySelector('[data-testid="chaos-brand-mascot-eye-near"] path');
    expect(happyPath).not.toBeNull();
    const sad = renderBrand({ size: 64, eyeMood: "sad" });
    const sadPath = sad.querySelector('[data-testid="chaos-brand-mascot-eye-near"] path');
    expect(sadPath).not.toBeNull();
    expect(sadPath?.getAttribute("d")).not.toBe(happyPath?.getAttribute("d"));

    const wide = renderBrand({ size: 64, eyeMood: "wide" });
    expect(
      wide.querySelector('[data-testid="chaos-brand-mascot-eye-near"] ellipse'),
    ).not.toBeNull();
    expect(wide.querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')).toBeNull();
    expect(
      wide.querySelector('[data-testid="chaos-brand-mascot-eyes"]')?.getAttribute("transform"),
    ).toBe("translate(36 52)");

    const sleepy = renderBrand({ size: 64, eyeMood: "sleepy" });
    expect(
      sleepy.querySelectorAll('[data-testid="chaos-brand-mascot-eye-near"] path'),
    ).toHaveLength(2);
    const squint = renderBrand({ size: 64, eyeMood: "squint" });
    expect(
      Number(
        squint
          .querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')
          ?.getAttribute("height"),
      ),
    ).toBeLessThan(
      Number(
        normal
          .querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')
          ?.getAttribute("height"),
      ),
    );
    const paused = renderBrand({ size: 64, eyeMood: "paused" });
    expect(paused.querySelector('[data-testid="chaos-brand-mascot-eye-near"] ellipse')).toBeNull();
    expect(paused.querySelector('[data-testid="chaos-brand-mascot-eye-near"] path')).not.toBeNull();
    const blink = renderBrand({ size: 64, eyeMood: "blink" });
    expect(
      Number(
        blink
          .querySelector('[data-testid="chaos-brand-mascot-eye-near"] rect')
          ?.getAttribute("height"),
      ),
    ).toBeLessThan(4);
    expect(blink.querySelector('[data-testid="chaos-brand-mascot-eye-near"] ellipse')).toBeNull();
  });
});

describe("useBotMascotEventCoordinator", () => {
  const ENVIRONMENT_ID = "environment:test";
  const MAIN_BOT_ID = "bot_main";
  const WORKER_BOT_ID = "worker:worker-a";

  function CoordinatorProbe(props: {
    readonly feed: BotMascotCoordinatorFeed;
    readonly onSnapshot: (snapshot: BotMascotEventSnapshot) => void;
  }) {
    const snapshot = useBotMascotEventCoordinator(props.feed);
    props.onSnapshot(snapshot);
    return null;
  }

  it("syncs needs-you to idle and allows the next dispatch flight without rehydrating", async () => {
    const bots = (mainState: "needs-you" | "idle") => [
      {
        environmentId: ENVIRONMENT_ID,
        botId: MAIN_BOT_ID,
        state: mainState,
        activity: "focus" as const,
      },
      {
        environmentId: ENVIRONMENT_ID,
        botId: WORKER_BOT_ID,
        state: "working" as const,
        activity: "focus" as const,
      },
    ];
    const dispatchEvent = (refId: string): BotMascotEvent => ({
      kind: "dispatch",
      environmentId: ENVIRONMENT_ID,
      botId: MAIN_BOT_ID,
      refId,
      status: "accepted",
      partnerBotId: WORKER_BOT_ID,
      atMs: 0,
    });
    let latest: BotMascotEventSnapshot | null = null;
    const onSnapshot = (snapshot: BotMascotEventSnapshot) => {
      latest = snapshot;
    };
    await withClientRoot(async (_host, root) => {
      const render = async (feed: BotMascotCoordinatorFeed) => {
        await act(async () => {
          root.render(createElement(CoordinatorProbe, { feed, onSnapshot }));
          await Promise.resolve();
        });
        await act(async () => {
          await Promise.resolve();
        });
      };

      await render({
        environmentId: ENVIRONMENT_ID,
        bots: bots("needs-you"),
        events: [],
      });
      expect(latest!.bots[botMascotAvatarKey(ENVIRONMENT_ID, MAIN_BOT_ID)]?.state).toBe(
        "needs-you",
      );

      const blockedDispatch = dispatchEvent("d_blocked");
      await render({
        environmentId: ENVIRONMENT_ID,
        bots: bots("needs-you"),
        events: [blockedDispatch],
      });
      expect(latest!.starTransfer).toBeNull();
      expect(latest!.bots[botMascotAvatarKey(ENVIRONMENT_ID, MAIN_BOT_ID)]?.state).toBe(
        "needs-you",
      );

      const nextDispatch = dispatchEvent("d_after_needs");
      await render({
        environmentId: ENVIRONMENT_ID,
        bots: bots("idle"),
        events: [blockedDispatch, nextDispatch],
      });
      const main = latest!.bots[botMascotAvatarKey(ENVIRONMENT_ID, MAIN_BOT_ID)];
      expect(main?.state).toBe("working");
      expect(latest!.starTransfer?.id).toBe(`${ENVIRONMENT_ID}:${MAIN_BOT_ID}:d_after_needs`);
      expect(latest!.starTransfer?.direction).toBe("to-worker");
      expect(latest!.starTransfer?.toBotId).toBe(WORKER_BOT_ID);
    });
  });
});
