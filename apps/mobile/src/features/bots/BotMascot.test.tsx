/* oxlint-disable t3code/no-mock-soup-in-tests -- BotMascot is an SVG component; this harness renders react-native-svg host elements directly to inspect mask and overlay placement */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ colorScheme: "light" as "light" | "dark" }));

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: mocks.colorScheme, colors: {} }),
}));

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const domProps = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (
        key === "children" ||
        key === "accessible" ||
        key === "accessibilityRole" ||
        key === "accessibilityLabel" ||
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
    Rect: slot("rect"),
    Stop: slot("stop"),
  };
});

import { BotMascot } from "./BotMascot";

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
});
