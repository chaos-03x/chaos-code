/* oxlint-disable t3code/no-mock-soup-in-tests -- BotMascot is an SVG component; this harness renders react-native-svg host elements directly to inspect mask and overlay placement */
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  colorScheme: "light" as "light" | "dark",
  reduceMotion: false,
  springCalls: [] as Array<{ readonly toValue: number; readonly useNativeDriver: boolean }>,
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
  const Slot = ({ children }: { readonly children?: ReactNode }) =>
    React.createElement("div", null, children);
  class AnimatedValue {
    public value: number;
    constructor(initial: number) {
      this.value = initial;
    }
    setValue(next: number) {
      this.value = next;
    }
    stopAnimation() {}
  }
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
      View: Slot,
      spring: (
        value: AnimatedValue,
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

import { BotMascot } from "./BotMascot";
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
});
