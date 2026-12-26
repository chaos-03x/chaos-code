import { describe, expect, it } from "vite-plus/test";

import {
  BOT_MASCOT_FACE_ORIGIN,
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_GLAZE_IDS,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_SHAPE_IDS,
  BOT_MASCOT_STATES,
  BOT_MASCOT_VIEWBOX,
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  defaultBotMascotAppearance,
  environmentSupportsBots,
  filterBotCapableEnvironments,
  getBotMascotGlaze,
  getBotMascotShape,
  parseBotMascot,
  resolveBotMascotFrame,
  resolveBotMascotState,
  serializeBotMascot,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotEyeKind,
  type BotMascotState,
} from "./index.ts";

const APPEARANCE: BotMascotAppearance = {
  kind: "ceramic",
  shape: "cube",
  glaze: "ivory",
};

describe("Matte Ceramic mascot shapes and glazes", () => {
  it("exposes all six Ceramic silhouettes with exact viewBox and glaze paths", () => {
    expect(BOT_MASCOT_SHAPE_IDS).toEqual(["cube", "dumpling", "cloud", "drop", "onigiri", "bear"]);
    expect(BOT_MASCOT_SHAPES).toHaveLength(6);
    expect(BOT_MASCOT_SHAPES.map((shape) => shape.id)).toEqual([...BOT_MASCOT_SHAPE_IDS]);

    const bodyPaths = new Set<string>();
    for (const shape of BOT_MASCOT_SHAPES) {
      expect(shape.viewBox).toBe(BOT_MASCOT_VIEWBOX);
      expect(shape.viewBox).toBe("0 0 128 128");
      expect(shape.bodyPath.length).toBeGreaterThan(0);
      bodyPaths.add(shape.bodyPath);
      expect(shape.highlightPath.length).toBeGreaterThan(0);
      expect(shape.highlightOpacity).toBeGreaterThan(0);
      expect(shape.innerShadowPath.length).toBeGreaterThan(0);
      expect(shape.innerShadowOpacity).toBeGreaterThan(0);
      expect(shape.specularPath.length).toBeGreaterThan(0);
      expect(shape.groundShadow.cx).toBe(64);
      expect(shape.groundShadow.rx).toBeGreaterThan(shape.groundShadow.ry);
      expect(shape.groundShadow.ry).toBeGreaterThan(0);
      expect(shape.eyeGap / shape.eyeW).toBeGreaterThanOrEqual(1.0);
      expect(shape.eyeGap / shape.eyeW).toBeLessThanOrEqual(1.04);
      expect(shape.eyeY / 128).toBeGreaterThanOrEqual(0.59);
      expect(shape.eyeY / 128).toBeLessThanOrEqual(0.6);
      expect(shape.pip.x).toBeGreaterThan(0);
      expect(shape.pip.x).toBeLessThan(128);
      expect(shape.pip.y).toBeGreaterThan(0);
      expect(shape.pip.y).toBeLessThan(128);
      expect(getBotMascotShape(shape.id)).toBe(shape);
    }
    expect(bodyPaths.size).toBe(6);
  });

  it("keeps every status pip clear of the eyes, including the bear silhouette", () => {
    for (const shape of BOT_MASCOT_SHAPES) {
      const pipDistance = Math.hypot(
        shape.pip.x - BOT_MASCOT_FACE_ORIGIN.x,
        shape.pip.y - shape.eyeY,
      );
      expect(pipDistance).toBeGreaterThan(shape.eyeGap);
      const farEyeDistance = Math.hypot(
        shape.pip.x - (BOT_MASCOT_FACE_ORIGIN.x + shape.eyeGap),
        shape.pip.y - shape.eyeY,
      );
      expect(farEyeDistance).toBeGreaterThan(shape.eyeH / 2 + 3.5);
    }
    const bear = getBotMascotShape("bear");
    expect(bear.pip.x).toBeGreaterThan(BOT_MASCOT_FACE_ORIGIN.x + bear.eyeGap);
    expect(bear.pip.y).toBeLessThan(bear.eyeY);
  });

  it("gives only the bear silhouette ear paths", () => {
    for (const shape of BOT_MASCOT_SHAPES) {
      if (shape.id === "bear") {
        expect(shape.earPaths).toHaveLength(2);
      } else {
        expect(shape.earPaths).toBeUndefined();
      }
    }
  });

  it("exposes all eight stoneware glazes with gradient stops and glaze-bound eye colors", () => {
    expect(BOT_MASCOT_GLAZE_IDS).toEqual([
      "ivory",
      "celadon",
      "apricot",
      "sky",
      "lavender",
      "peach",
      "tangerine",
      "obsidian",
    ]);
    expect(BOT_MASCOT_GLAZES).toHaveLength(8);
    expect(BOT_MASCOT_GLAZES.map((glaze) => glaze.id)).toEqual([...BOT_MASCOT_GLAZE_IDS]);

    const expectedHex: Record<string, string> = {
      ivory: "#f5f1e8",
      celadon: "#9fdcc3",
      apricot: "#ffb074",
      sky: "#7ec3ff",
      lavender: "#b9a8ff",
      peach: "#ff8ea3",
      tangerine: "#ff793b",
      obsidian: "#232732",
    };
    for (const glaze of BOT_MASCOT_GLAZES) {
      expect(glaze.hex).toBe(expectedHex[glaze.id]);
      expect(glaze.mid).toBe(glaze.hex);
      expect(glaze.light).toMatch(/^#[0-9a-f]{6}$/);
      expect(glaze.mid).toMatch(/^#[0-9a-f]{6}$/);
      expect(glaze.shadow).toMatch(/^#[0-9a-f]{6}$/);
      expect(glaze.dark.light).toMatch(/^#[0-9a-f]{6}$/);
      expect(glaze.dark.mid).toMatch(/^#[0-9a-f]{6}$/);
      expect(glaze.dark.shadow).toMatch(/^#[0-9a-f]{6}$/);
      if (glaze.id === "obsidian") {
        expect(glaze.eye).toBe("#fbf9f5");
        expect(glaze.eyeIsDark).toBe(false);
      } else {
        expect(glaze.eye).toBe("#1b1e26");
        expect(glaze.eyeIsDark).toBe(true);
      }
      expect(getBotMascotGlaze(glaze.id)).toBe(glaze);
    }
  });
});

describe("defaultBotMascotAppearance", () => {
  it("hashes the bot id deterministically into a Ceramic look", () => {
    const first = defaultBotMascotAppearance("bot_alpha");
    expect(first).toEqual(defaultBotMascotAppearance("bot_alpha"));
    expect(first.kind).toBe("ceramic");
    expect(BOT_MASCOT_SHAPE_IDS).toContain(first.shape);
    expect(BOT_MASCOT_GLAZE_IDS).toContain(first.glaze);
    expect(first.customEmoji).toBeUndefined();
    expect(defaultBotMascotAppearance("bot_beta")).toEqual(defaultBotMascotAppearance("bot_beta"));
    expect(serializeBotMascot(first)).toBe(`ceramic:${first.shape}:${first.glaze}`);
  });

  it("spreads ids across every silhouette and glaze", () => {
    const looks = Array.from({ length: 256 }, (_, index) =>
      defaultBotMascotAppearance(`bot_${index}`),
    );
    expect(new Set(looks.map((look) => look.shape))).toEqual(new Set(BOT_MASCOT_SHAPE_IDS));
    expect(new Set(looks.map((look) => look.glaze))).toEqual(new Set(BOT_MASCOT_GLAZE_IDS));
  });
});

describe("serializeBotMascot and parseBotMascot", () => {
  it("roundtrips every shape and glaze combination", () => {
    for (const shape of BOT_MASCOT_SHAPE_IDS) {
      for (const glaze of BOT_MASCOT_GLAZE_IDS) {
        const appearance: BotMascotAppearance = { kind: "ceramic", shape, glaze };
        const serialized = serializeBotMascot(appearance);
        expect(serialized).toBe(`ceramic:${shape}:${glaze}`);
        expect(parseBotMascot(serialized, "bot_ignored")).toEqual(appearance);
      }
    }
  });

  it("maps legacy and empty values to the deterministic ceramic look", () => {
    const botId = "bot_legacy";
    const fallback = defaultBotMascotAppearance(botId);
    for (const raw of [
      null,
      undefined,
      "",
      "   ",
      "B1",
      "fox",
      "A1",
      "ceramic:",
      "ceramic:cube",
      "ceramic:cube:ivory:extra",
      "ceramic:unknown:ivory",
      "ceramic:cube:unknown",
    ]) {
      expect(parseBotMascot(raw, botId)).toEqual(fallback);
    }
  });

  it("preserves an explicit user emoji as optional customEmoji", () => {
    const botId = "bot_emoji";
    const fallback = defaultBotMascotAppearance(botId);
    expect(parseBotMascot("🦊", botId)).toEqual({ ...fallback, customEmoji: "🦊" });
    expect(parseBotMascot("  🦊  ", botId)).toEqual({ ...fallback, customEmoji: "🦊" });
    expect(parseBotMascot("👩🏽‍💻", botId)).toEqual({ ...fallback, customEmoji: "👩🏽‍💻" });
  });

  it("normalizes whitespace and casing in serialized Ceramic strings", () => {
    expect(parseBotMascot("  ceramic:cube:ivory  ", "bot_x")).toEqual({
      kind: "ceramic",
      shape: "cube",
      glaze: "ivory",
    });
    expect(parseBotMascot("ceramic: Bear : Obsidian ", "bot_x")).toEqual({
      kind: "ceramic",
      shape: "bear",
      glaze: "obsidian",
    });
  });
});

describe("resolveBotMascotState", () => {
  const allTrue = {
    paused: true,
    failed: true,
    needsYou: true,
    working: true,
    waiting: true,
    done: true,
    greeting: true,
  };

  it("enforces strict priority paused > failed > needs-you > working > waiting > done > greeting > idle", () => {
    expect(resolveBotMascotState(allTrue)).toBe("paused");
    expect(resolveBotMascotState({ ...allTrue, paused: false })).toBe("failed");
    expect(resolveBotMascotState({ ...allTrue, paused: false, failed: false })).toBe("needs-you");
    expect(
      resolveBotMascotState({ ...allTrue, paused: false, failed: false, needsYou: false }),
    ).toBe("working");
    expect(
      resolveBotMascotState({
        ...allTrue,
        paused: false,
        failed: false,
        needsYou: false,
        working: false,
      }),
    ).toBe("waiting");
    expect(
      resolveBotMascotState({
        ...allTrue,
        paused: false,
        failed: false,
        needsYou: false,
        working: false,
        waiting: false,
      }),
    ).toBe("done");
    expect(
      resolveBotMascotState({
        ...allTrue,
        paused: false,
        failed: false,
        needsYou: false,
        working: false,
        waiting: false,
        done: false,
      }),
    ).toBe("greeting");
    expect(
      resolveBotMascotState({
        ...allTrue,
        paused: false,
        failed: false,
        needsYou: false,
        working: false,
        waiting: false,
        done: false,
        greeting: false,
      }),
    ).toBe("idle");
  });

  it("defaults to idle for empty, null, and undefined input", () => {
    expect(resolveBotMascotState({})).toBe("idle");
    expect(resolveBotMascotState({ paused: false, failed: null, needsYou: undefined })).toBe(
      "idle",
    );
    expect(resolveBotMascotState(null)).toBe("idle");
    expect(resolveBotMascotState(undefined)).toBe("idle");
  });
});

describe("resolveBotMascotFrame", () => {
  it("maps every state to its eye kind, badge tone, and eye transform", () => {
    const expectedKinds: Readonly<Record<BotMascotState, BotMascotEyeKind>> = {
      idle: "capsule",
      greeting: "arc-up",
      working: "focused",
      waiting: "half-lid",
      "needs-you": "alert-round",
      done: "caret",
      failed: "chevron-x",
      paused: "dash",
    };
    const expectedBadges: Readonly<Record<BotMascotState, BotMascotBadgeTone>> = {
      idle: "none",
      greeting: "none",
      working: "working",
      waiting: "attention",
      "needs-you": "attention",
      done: "none",
      failed: "failed",
      paused: "paused",
    };
    for (const state of BOT_MASCOT_STATES) {
      const frame = resolveBotMascotFrame({ appearance: APPEARANCE, state, size: 34 });
      expect(frame.eyeKind).toBe(expectedKinds[state]);
      expect(frame.nearEye.kind).toBe(expectedKinds[state]);
      expect(frame.farEye.kind).toBe(expectedKinds[state]);
      expect(frame.badgeTone).toBe(expectedBadges[state]);
    }
  });

  it("computes near and far eye anchors for every silhouette", () => {
    for (const shape of BOT_MASCOT_SHAPES) {
      const frame = resolveBotMascotFrame({
        appearance: { kind: "ceramic", shape: shape.id, glaze: "ivory" },
        state: "idle",
        size: 72,
      });
      expect(frame.nearEye.side).toBe("near");
      expect(frame.farEye.side).toBe("far");
      expect(frame.nearEye.x).toBe(BOT_MASCOT_FACE_ORIGIN.x - shape.eyeGap);
      expect(frame.farEye.x).toBe(BOT_MASCOT_FACE_ORIGIN.x + shape.eyeGap);
      expect(frame.nearEye.y).toBe(shape.eyeY);
      expect(frame.farEye.y).toBe(shape.eyeY);
      expect(frame.shape).toBe(shape);
    }
  });

  it("foreshortens the far eye around ~0.78 and clamps gaze yaw", () => {
    const defaultFrame = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
    });
    expect(defaultFrame.yaw).toBe(DEFAULT_BOT_MASCOT_YAW);
    expect(defaultFrame.pitch).toBe(DEFAULT_BOT_MASCOT_PITCH);
    expect(defaultFrame.farScaleX).toBeCloseTo(0.78, 1);
    expect(defaultFrame.farScaleX).toBeCloseTo(0.8 - 0.18 * DEFAULT_BOT_MASCOT_YAW, 6);
    expect(defaultFrame.nearScaleX).toBeCloseTo(0.98 + 0.02 * DEFAULT_BOT_MASCOT_YAW, 6);
    expect(defaultFrame.farEye.scaleX).toBe(defaultFrame.farScaleX);
    expect(defaultFrame.nearEye.scaleX).toBe(defaultFrame.nearScaleX);

    const right = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
      yaw: 1,
    });
    expect(right.farScaleX).toBeCloseTo(0.62, 6);
    expect(right.nearScaleX).toBeCloseTo(1, 6);

    const left = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
      yaw: -1,
    });
    expect(left.farScaleX).toBeCloseTo(0.9, 6);
    expect(left.nearScaleX).toBeCloseTo(0.96, 6);

    const clamped = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
      yaw: 4,
      pitch: -3,
    });
    expect(clamped.yaw).toBe(1);
    expect(clamped.pitch).toBe(-1);
  });

  it("locks eyes to neutral foreshortening when paused", () => {
    const frame = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "paused",
      size: 72,
      yaw: 0.8,
      pitch: 0.4,
    });
    expect(frame.farScaleX).toBe(0.86);
    expect(frame.nearScaleX).toBe(1);
    expect(frame.farEye.scaleX).toBe(0.86);
    expect(frame.nearEye.scaleX).toBe(1);
    expect(frame.bodyTiltDeg).toBe(0);
    expect(frame.faceOffsetX).toBe(0);
    expect(frame.faceOffsetY).toBe(0);
    expect(frame.faceTiltDeg).toBe(0);
  });

  it("computes Ceramic body tilt and face pose per state", () => {
    const working = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "working",
      size: 72,
      yaw: 0.5,
      pitch: 0.2,
    });
    expect(working.bodyTiltDeg).toBeCloseTo(2.4 * 0.5 - 3, 6);
    expect(working.bodyOffsetY).toBe(2);
    expect(working.faceOffsetX).toBeCloseTo(0.5 * 7 - 1.4, 6);
    expect(working.faceOffsetY).toBeCloseTo(0.2 * 5 + 2.8, 6);
    expect(working.faceTiltDeg).toBeCloseTo(0.5 * 6 - 2 - 1.4, 6);

    const failed = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "failed",
      size: 72,
      yaw: 0.5,
    });
    expect(failed.bodyTiltDeg).toBe(-2);
    expect(failed.bodyOffsetY).toBe(2);

    const idle = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
      yaw: 0.1,
    });
    expect(idle.bodyTiltDeg).toBeCloseTo(1.4, 6);

    for (const state of BOT_MASCOT_STATES) {
      const frame = resolveBotMascotFrame({ appearance: APPEARANCE, state, size: 72 });
      expect(Number.isFinite(frame.bodyTiltDeg)).toBe(true);
      expect(Number.isFinite(frame.faceOffsetX)).toBe(true);
      expect(Number.isFinite(frame.faceOffsetY)).toBe(true);
      expect(Number.isFinite(frame.faceTiltDeg)).toBe(true);
    }
  });

  it("enforces the size <= 24 and reducedMotion hard stillness gates", () => {
    const compact = resolveBotMascotFrame({ appearance: APPEARANCE, state: "idle", size: 24 });
    expect(compact.allowBlink).toBe(false);
    expect(compact.allowMotion).toBe(false);
    expect(compact.allowPointerGaze).toBe(false);
    expect(compact.showGlint).toBe(false);

    const small = resolveBotMascotFrame({ appearance: APPEARANCE, state: "idle", size: 25 });
    expect(small.allowBlink).toBe(true);
    expect(small.allowMotion).toBe(true);
    expect(small.allowPointerGaze).toBe(false);
    expect(small.showGlint).toBe(false);

    const reduced = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "working",
      size: 72,
      reducedMotion: true,
    });
    expect(reduced.allowBlink).toBe(false);
    expect(reduced.allowMotion).toBe(false);
    expect(reduced.allowPointerGaze).toBe(false);
    expect(reduced.reducedMotion).toBe(true);

    const largeIdle = resolveBotMascotFrame({ appearance: APPEARANCE, state: "idle", size: 56 });
    expect(largeIdle.allowBlink).toBe(true);
    expect(largeIdle.allowMotion).toBe(true);
    expect(largeIdle.allowPointerGaze).toBe(true);

    const working = resolveBotMascotFrame({ appearance: APPEARANCE, state: "working", size: 72 });
    expect(working.allowBlink).toBe(false);
    expect(working.allowMotion).toBe(true);
    expect(working.allowPointerGaze).toBe(true);

    const paused = resolveBotMascotFrame({ appearance: APPEARANCE, state: "paused", size: 72 });
    expect(paused.allowBlink).toBe(false);
    expect(paused.allowMotion).toBe(false);
    expect(paused.allowPointerGaze).toBe(false);
  });

  it("gates the eye glint at size >= 56 and only on dark-eyed glazes", () => {
    const inkSmall = resolveBotMascotFrame({ appearance: APPEARANCE, state: "idle", size: 55 });
    expect(inkSmall.eyeIsDark).toBe(true);
    expect(inkSmall.showGlint).toBe(false);

    const inkLarge = resolveBotMascotFrame({ appearance: APPEARANCE, state: "idle", size: 56 });
    expect(inkLarge.eyeIsDark).toBe(true);
    expect(inkLarge.showGlint).toBe(true);

    const obsidian = resolveBotMascotFrame({
      appearance: { kind: "ceramic", shape: "bear", glaze: "obsidian" },
      state: "idle",
      size: 72,
    });
    expect(obsidian.glaze.eye).toBe("#fbf9f5");
    expect(obsidian.eyeIsDark).toBe(false);
    expect(obsidian.showGlint).toBe(false);
  });
});

describe("bot capabilities helpers", () => {
  it("reads capabilities.bots strictly from true", () => {
    expect(environmentSupportsBots({ bots: true })).toBe(true);
    expect(environmentSupportsBots({ bots: false })).toBe(false);
    expect(environmentSupportsBots({})).toBe(false);
    expect(environmentSupportsBots(undefined)).toBe(false);
    expect(environmentSupportsBots(null)).toBe(false);
  });

  it("filters bot-capable environments while preserving input order and identity", () => {
    type TestEnvironment = {
      readonly id: string;
      readonly capabilities?: { readonly bots?: boolean } | null | undefined;
    };
    const environments: readonly TestEnvironment[] = [
      { id: "alpha", capabilities: { bots: true } },
      { id: "beta", capabilities: { bots: false } },
      { id: "gamma", capabilities: {} },
      { id: "delta", capabilities: null },
      { id: "epsilon" },
      { id: "zeta", capabilities: { bots: true } },
    ];
    const filtered = filterBotCapableEnvironments(environments);
    expect(filtered.map((env) => env.id)).toEqual(["alpha", "zeta"]);
    expect(filtered[0]).toBe(environments[0]);
    expect(filtered[1]).toBe(environments[5]);
    expect(filterBotCapableEnvironments([])).toEqual([]);
  });
});
