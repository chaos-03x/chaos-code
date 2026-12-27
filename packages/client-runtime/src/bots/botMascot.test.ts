import { describe, expect, it } from "vite-plus/test";

import {
  BOT_MASCOT_ACTIVITIES,
  BOT_MASCOT_BRAND_PRESETS,
  BOT_MASCOT_FACE_ORIGIN,
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_GLAZE_IDS,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_SHAPE_IDS,
  BOT_MASCOT_STAR_C_TOKEN,
  BOT_MASCOT_STATES,
  BOT_MASCOT_VIEWBOX,
  BotMascotEventCoordinator,
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  botMascotAvatarKey,
  botMascotEventKey,
  brandStarCMascotAppearance,
  buildBotMascotObservedEvents,
  defaultBotMascotAppearance,
  environmentSupportsBots,
  filterBotCapableEnvironments,
  getBotMascotGlaze,
  getBotMascotShape,
  isBotMascotActivity,
  isBotMascotBrandPreset,
  isBotMascotMaterial,
  isBrandStarCMascot,
  parseBotMascot,
  resolveBotMascotActivityFromTurnItem,
  resolveBotMascotFrame,
  resolveBotMascotPersonality,
  resolveBotMascotState,
  serializeBotMascot,
  shouldHideBrandInPlaceStar,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotEvent,
  type BotMascotEyeKind,
  type BotMascotHandoffHint,
  type BotMascotMaterial,
  type BotMascotObservedAction,
  type BotMascotObservedEventsInput,
  type BotMascotObservedItem,
  type BotMascotObservedWorker,
  type BotMascotStarTransfer,
  type BotMascotState,
} from "./index.ts";

const APPEARANCE: BotMascotAppearance = {
  kind: "ceramic",
  shape: "cube",
  glaze: "ivory",
};

describe("Matte Ceramic mascot shapes and glazes", () => {
  it("exposes all seven Ceramic silhouettes with exact viewBox and glaze paths", () => {
    expect(BOT_MASCOT_SHAPE_IDS).toEqual([
      "cube",
      "dumpling",
      "cloud",
      "drop",
      "onigiri",
      "bear",
      "poop",
    ]);
    expect(BOT_MASCOT_SHAPES).toHaveLength(7);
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
    expect(bodyPaths.size).toBe(7);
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
    expect(new Set(looks.map((look) => look.shape))).toEqual(
      new Set(["cube", "dumpling", "cloud", "drop", "onigiri", "bear"]),
    );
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

describe("Honey Plush material compatibility", () => {
  it("keeps the production material list, shape order, and glaze order", () => {
    expect(BOT_MASCOT_MATERIALS).toEqual(["ceramic", "plush"]);
    expect(BOT_MASCOT_SHAPE_IDS).toEqual([
      "cube",
      "dumpling",
      "cloud",
      "drop",
      "onigiri",
      "bear",
      "poop",
    ]);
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
    expect(isBotMascotMaterial("ceramic")).toBe(true);
    expect(isBotMascotMaterial("plush")).toBe(true);
    expect(isBotMascotMaterial("silk")).toBe(false);
    expect(defaultBotMascotAppearance("bot_plush_default").kind).toBe("ceramic");
  });

  it("roundtrips every shape and glaze for both Ceramic and Plush", () => {
    for (const material of BOT_MASCOT_MATERIALS) {
      for (const shape of BOT_MASCOT_SHAPE_IDS) {
        for (const glaze of BOT_MASCOT_GLAZE_IDS) {
          const appearance: BotMascotAppearance = { kind: material, shape, glaze };
          const serialized = serializeBotMascot(appearance);
          expect(serialized).toBe(`${material}:${shape}:${glaze}`);
          expect(parseBotMascot(serialized, "bot_ignored")).toEqual(appearance);
        }
      }
    }
  });

  it("falls back to deterministic Ceramic for unknown materials and invalid Plush values", () => {
    const botId = "bot_plush_fallback";
    const fallback = defaultBotMascotAppearance(botId);
    for (const raw of [
      "rubber:cube:ivory",
      "silk:bear:obsidian",
      "plush:",
      "plush:cube",
      "plush:cube:ivory:extra",
      "plush:unknown:ivory",
      "plush:cube:unknown",
      "plush:cube:",
    ]) {
      expect(parseBotMascot(raw, botId)).toEqual(fallback);
      expect(parseBotMascot(raw, botId).kind).toBe("ceramic");
    }
    expect(parseBotMascot("  plush: Bear : Tangerine  ", "bot_x")).toEqual({
      kind: "plush",
      shape: "bear",
      glaze: "tangerine",
    });
    expect(parseBotMascot("🦊", botId)).toEqual({ ...fallback, customEmoji: "🦊" });
  });

  it("exposes Plush material and personality traits in resolved frames", () => {
    const ceramic = resolveBotMascotFrame({
      appearance: { kind: "ceramic", shape: "cube", glaze: "ivory" },
      state: "idle",
      size: 72,
    });
    expect(ceramic.material).toBe("ceramic");
    expect(ceramic.settleBounceFactor).toBe(1);

    const plush = resolveBotMascotFrame({
      appearance: { kind: "plush", shape: "cube", glaze: "tangerine" },
      state: "working",
      size: 72,
      botId: "bot_plush_a",
      activity: "editing",
    });
    expect(plush.material).toBe("plush");
    expect(plush.activity).toBe("editing");
    expect(plush.settleBounceFactor).toBe(plush.personality.plushSettleBounceFactor);
    expect(plush.settleBounceFactor).toBeGreaterThan(1);

    const overridden = resolveBotMascotFrame({
      appearance: { kind: "plush", shape: "bear", glaze: "apricot" },
      material: "ceramic",
      state: "idle",
      size: 72,
    });
    expect(overridden.material).toBe("ceramic");
    expect(overridden.settleBounceFactor).toBe(1);

    const invalidMaterial = resolveBotMascotFrame({
      appearance: { kind: "plush", shape: "bear", glaze: "apricot" },
      material: "silk" as BotMascotMaterial,
      state: "idle",
      size: 72,
    });
    expect(invalidMaterial.material).toBe("ceramic");
  });

  it("keeps Ceramic free of permanent blush and only allows opt-in transient blush", () => {
    const appearance: BotMascotAppearance = { kind: "ceramic", shape: "cube", glaze: "peach" };
    for (const state of BOT_MASCOT_STATES) {
      const frame = resolveBotMascotFrame({ appearance, state, size: 72 });
      expect(frame.blushOpacity).toBe(0);
    }
    const workingBlush = resolveBotMascotFrame({
      appearance,
      state: "working",
      size: 72,
      allowBlush: true,
    });
    expect(workingBlush.blushOpacity).toBe(0);
    const doneBlush = resolveBotMascotFrame({
      appearance,
      state: "done",
      size: 72,
      allowBlush: true,
    });
    expect(doneBlush.blushOpacity).toBeGreaterThan(0);
    expect(doneBlush.blushOpacity).toBeLessThanOrEqual(0.25);
    const greetingBlush = resolveBotMascotFrame({
      appearance,
      state: "greeting",
      size: 72,
      allowBlush: true,
    });
    expect(greetingBlush.blushOpacity).toBeGreaterThan(0);
    expect(greetingBlush.blushOpacity).toBeLessThanOrEqual(0.25);
  });
});

describe("resolveBotMascotActivityFromTurnItem", () => {
  it("maps only structured turn item kinds", () => {
    expect(resolveBotMascotActivityFromTurnItem({ type: "file_search" })).toBe("searching");
    expect(resolveBotMascotActivityFromTurnItem({ type: "web_search" })).toBe("searching");
    expect(resolveBotMascotActivityFromTurnItem({ type: "file_change" })).toBe("editing");
    expect(resolveBotMascotActivityFromTurnItem({ type: "command_execution" })).toBe("running");
    expect(resolveBotMascotActivityFromTurnItem({ type: "image_view" })).toBe("reading");
    expect(resolveBotMascotActivityFromTurnItem({ type: "dynamic_tool", toolName: "Read" })).toBe(
      "reading",
    );
    expect(
      resolveBotMascotActivityFromTurnItem({ type: "dynamic_tool", toolName: "read_file" }),
    ).toBe("reading");
    expect(
      resolveBotMascotActivityFromTurnItem({ type: "mcp_tool_call", toolName: "read_file" }),
    ).toBe("reading");
    expect(resolveBotMascotActivityFromTurnItem({ type: "dynamic_tool", kind: "file-read" })).toBe(
      "reading",
    );
    expect(resolveBotMascotActivityFromTurnItem({ type: "tool_call", kind: "read" })).toBe(
      "reading",
    );
    expect(resolveBotMascotActivityFromTurnItem({ requestKind: "file-read" })).toBe("reading");
    expect(resolveBotMascotActivityFromTurnItem({ type: "dynamic_tool", toolName: "grep" })).toBe(
      "focus",
    );
  });

  it("never infers activity from prose, command text, or unread counts", () => {
    expect(resolveBotMascotActivityFromTurnItem(null)).toBe("focus");
    expect(resolveBotMascotActivityFromTurnItem(undefined)).toBe("focus");
    expect(resolveBotMascotActivityFromTurnItem({})).toBe("focus");
    expect(resolveBotMascotActivityFromTurnItem({ type: "unknown_kind" })).toBe("focus");
    expect(isBotMascotActivity("searching")).toBe(true);
    expect(isBotMascotActivity("dancing")).toBe(false);
    expect(
      resolveBotMascotActivityFromTurnItem({ type: "assistant_message", title: "read" } as never),
    ).toBe("focus");
    expect(
      resolveBotMascotActivityFromTurnItem({
        type: "assistant_message",
        title: "Searching files and reading edits",
        text: "file_search command_execution file_change",
        command: "cat README.md",
        unreadCount: 12,
        toolName: "Read",
      } as never),
    ).toBe("focus");
    expect(
      resolveBotMascotActivityFromTurnItem({
        type: "command_execution",
        command: "cat README.md",
        description: "read file",
        title: "Read",
      } as never),
    ).toBe("running");
    expect(
      resolveBotMascotActivityFromTurnItem({
        type: "dynamic_tool",
        toolName: "custom_tool",
        title: "Read a file",
        input: { file_path: "README.md" },
      } as never),
    ).toBe("focus");
  });
});

describe("resolveBotMascotPersonality", () => {
  it("derives deterministic per-bot traits within the expected ranges", () => {
    const first = resolveBotMascotPersonality("bot_alpha");
    expect(resolveBotMascotPersonality("bot_alpha")).toEqual(first);
    const personalities = Array.from({ length: 64 }, (_, index) =>
      resolveBotMascotPersonality(`bot_${index}`),
    );
    for (const personality of personalities) {
      expect(personality.blinkIntervalMs).toBeGreaterThanOrEqual(3200);
      expect(personality.blinkIntervalMs).toBeLessThanOrEqual(5800);
      expect(personality.tiltBiasDeg).toBeGreaterThanOrEqual(-1.5);
      expect(personality.tiltBiasDeg).toBeLessThanOrEqual(1.5);
      expect(personality.gazeLeadMs).toBeGreaterThanOrEqual(72);
      expect(personality.gazeLeadMs).toBeLessThanOrEqual(88);
      expect(personality.plushSettleBounceFactor).toBeGreaterThanOrEqual(1.16);
      expect(personality.plushSettleBounceFactor).toBeLessThanOrEqual(1.32);
    }
    expect(new Set(personalities.map((item) => item.blinkIntervalMs)).size).toBeGreaterThan(1);
    expect(new Set(personalities.map((item) => item.tiltBiasDeg)).size).toBeGreaterThan(1);
  });

  it("stays neutral for missing bot ids and applies tilt bias only to active bots", () => {
    const neutral = resolveBotMascotPersonality(undefined);
    expect(neutral.tiltBiasDeg).toBe(0);
    expect(neutral.gazeLeadMs).toBe(80);
    expect(resolveBotMascotPersonality("   ")).toEqual(neutral);
    const botId = "bot_tilt";
    const personality = resolveBotMascotPersonality(botId);
    const idle = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "idle",
      size: 72,
      botId,
    });
    expect(idle.bodyTiltDeg).toBeCloseTo(1.4 + personality.tiltBiasDeg, 6);
    expect(idle.blinkIntervalMs).toBe(personality.blinkIntervalMs);
    expect(idle.gazeLeadMs).toBe(personality.gazeLeadMs);
    const paused = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "paused",
      size: 72,
      botId,
    });
    expect(paused.bodyTiltDeg).toBe(0);
  });
});

describe("resolveBotMascotFrame activity targets", () => {
  const activities = BOT_MASCOT_ACTIVITIES.filter((activity) => activity !== "focus");

  it("differentiates every activity target while defaulting unknown activity to focus", () => {
    const focus = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "working",
      size: 72,
    });
    expect(focus.activity).toBe("focus");
    for (const activity of activities) {
      const frame = resolveBotMascotFrame({
        appearance: APPEARANCE,
        state: "working",
        size: 72,
        activity,
      });
      expect(frame.activity).toBe(activity);
      const changed =
        frame.bodyTiltDeg !== focus.bodyTiltDeg ||
        frame.bodyOffsetX !== focus.bodyOffsetX ||
        frame.bodyOffsetY !== focus.bodyOffsetY ||
        frame.faceOffsetX !== focus.faceOffsetX ||
        frame.faceOffsetY !== focus.faceOffsetY ||
        frame.faceTiltDeg !== focus.faceTiltDeg ||
        frame.nearEye.x !== focus.nearEye.x ||
        frame.nearEye.y !== focus.nearEye.y ||
        frame.farEye.x !== focus.farEye.x ||
        frame.farEye.y !== focus.farEye.y;
      expect(changed).toBe(true);
    }
    const unknown = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "working",
      size: 72,
      activity: "dancing" as BotMascotActivity,
    });
    expect(unknown.activity).toBe("focus");
    expect(unknown.faceOffsetX).toBe(focus.faceOffsetX);
    expect(unknown.bodyTiltDeg).toBe(focus.bodyTiltDeg);
    expect(unknown.nearEye).toEqual(focus.nearEye);
  });

  it("immediately preempts activity under failed, needs-you, and paused states", () => {
    for (const state of ["failed", "needs-you", "paused"] as const) {
      const plain = resolveBotMascotFrame({ appearance: APPEARANCE, state, size: 72 });
      const withActivity = resolveBotMascotFrame({
        appearance: APPEARANCE,
        state,
        size: 72,
        activity: "dispatching",
      });
      expect(withActivity.activity).toBe("focus");
      expect(withActivity.bodyTiltDeg).toBe(plain.bodyTiltDeg);
      expect(withActivity.faceOffsetX).toBe(plain.faceOffsetX);
      expect(withActivity.faceOffsetY).toBe(plain.faceOffsetY);
      expect(withActivity.nearEye).toEqual(plain.nearEye);
      expect(withActivity.farEye).toEqual(plain.farEye);
    }
    for (const state of ["idle", "greeting", "waiting", "done"] as const) {
      const frame = resolveBotMascotFrame({
        appearance: APPEARANCE,
        state,
        size: 72,
        activity: "reading",
      });
      expect(frame.activity).toBe("focus");
    }
  });
});

const COORDINATOR_ENV = "env_1";
const COORDINATOR_MAIN = "bot_main";
const COORDINATOR_WORKER = "bot_worker";

function makeCoordinator(
  options: ConstructorParameters<typeof BotMascotEventCoordinator>[0] = {},
  snapshot: {
    readonly visibleAvatars?: readonly string[];
    readonly mainState?: BotMascotState;
    readonly workerState?: BotMascotState;
  } = {},
): BotMascotEventCoordinator {
  const coordinator = new BotMascotEventCoordinator(options);
  coordinator.hydrate({
    atMs: 0,
    bots: [
      {
        environmentId: COORDINATOR_ENV,
        botId: COORDINATOR_MAIN,
        state: snapshot.mainState ?? "working",
        activity: "focus",
      },
      {
        environmentId: COORDINATOR_ENV,
        botId: COORDINATOR_WORKER,
        state: snapshot.workerState ?? "working",
        activity: "focus",
      },
    ],
    ...(snapshot.visibleAvatars !== undefined ? { visibleAvatars: snapshot.visibleAvatars } : {}),
  });
  return coordinator;
}

function activityEvent(
  refId: string,
  activity: BotMascotActivity,
  atMs: number,
  botId: string = COORDINATOR_MAIN,
): BotMascotEvent {
  return {
    kind: "activity",
    environmentId: COORDINATOR_ENV,
    botId,
    refId,
    activity,
    atMs,
  };
}

function dispatchEvent(
  refId: string,
  atMs: number,
  status: NonNullable<Extract<BotMascotEvent, { kind: "dispatch" }>["status"]> = "accepted",
  partnerBotId: string | null = COORDINATOR_WORKER,
): BotMascotEvent {
  return {
    kind: "dispatch",
    environmentId: COORDINATOR_ENV,
    botId: COORDINATOR_MAIN,
    refId,
    status,
    partnerBotId,
    atMs,
  };
}

function reportEvent(
  refId: string,
  atMs: number,
  outcome: NonNullable<Extract<BotMascotEvent, { kind: "report" }>["outcome"]> = "success",
  confirmed = true,
  partnerBotId: string | null = COORDINATOR_WORKER,
): BotMascotEvent {
  return {
    kind: "report",
    environmentId: COORDINATOR_ENV,
    botId: COORDINATOR_MAIN,
    refId,
    outcome,
    confirmed,
    partnerBotId,
    atMs,
  };
}

function successEvent(
  refId: string,
  atMs: number,
  botId: string = COORDINATOR_MAIN,
): BotMascotEvent {
  return {
    kind: "success",
    environmentId: COORDINATOR_ENV,
    botId,
    refId,
    atMs,
  };
}

function preemptEvent(
  kind: "paused" | "failed" | "needs-you" | "cancelled" | "taken-over" | "unknown-outcome",
  refId: string,
  atMs: number,
  botId: string = COORDINATOR_MAIN,
): BotMascotEvent {
  return {
    kind,
    environmentId: COORDINATOR_ENV,
    botId,
    refId,
    atMs,
  };
}

describe("BotMascotEventCoordinator", () => {
  it("renders the initial snapshot statically and never replays history", () => {
    const coordinator = new BotMascotEventCoordinator();
    const historySuccess = successEvent("old_success", 10);
    const historyDispatch = dispatchEvent("old_dispatch", 20);
    const historyReport = reportEvent("old_dispatch", 30);
    const initial = coordinator.hydrate({
      atMs: 100,
      bots: [
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_MAIN,
          state: "done",
          activity: "editing",
        },
      ],
      history: [historySuccess, historyDispatch, historyReport],
    });
    expect(initial.initialized).toBe(true);
    expect(initial.static).toBe(true);
    expect(initial.starTransfer).toBeNull();
    const main = initial.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(main?.celebration).toBeNull();
    expect(main?.handoff).toBeNull();
    expect(main?.activity).toBe("editing");
    expect(main?.static).toBe(true);

    coordinator.dispatch(successEvent("old_success", 100));
    coordinator.dispatch(dispatchEvent("old_dispatch", 100));
    coordinator.dispatch(reportEvent("old_dispatch", 100));
    const stillStatic = coordinator.snapshot(100);
    expect(stillStatic.starTransfer).toBeNull();
    expect(
      stillStatic.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();

    coordinator.dispatch(successEvent("live_success", 200));
    const live = coordinator.snapshot(200);
    expect(
      live.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration?.refId,
    ).toBe("live_success");
    expect(live.static).toBe(false);
  });

  it("ignores events older than the hydrated snapshot and deduplicates by event key", () => {
    const coordinator = makeCoordinator();
    coordinator.hydrate({ atMs: 1000, bots: [] });
    coordinator.dispatch(successEvent("stale_ref", 500));
    coordinator.dispatch(successEvent("stale_ref", 1100));
    expect(Object.keys(coordinator.snapshot(1100).bots)).toHaveLength(0);

    const fresh = makeCoordinator();
    const dispatch = dispatchEvent("d1", 100);
    expect(botMascotEventKey(dispatch)).toBe(`${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d1:dispatch`);
    expect(botMascotEventKey(activityEvent("a1", "reading", 100))).toBe(
      `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:a1:activity`,
    );
    expect(botMascotEventKey(reportEvent("d1", 200))).toBe(
      `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d1:report`,
    );
    expect(botMascotEventKey(successEvent("s1", 100))).toBe(
      `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:s1:success`,
    );
    fresh.dispatch(dispatch);
    fresh.dispatch(dispatchEvent("d1", 300));
    const afterDup = fresh.snapshot(300);
    expect(afterDup.starTransfer?.id).toBe(`${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d1`);
    expect(afterDup.starTransfer?.startedAtMs).toBe(100);
    expect(afterDup.starTransfer?.progress).toBeCloseTo(200 / 900, 6);

    fresh.dispatch(activityEvent("a1", "reading", 400));
    fresh.dispatch(activityEvent("a1", "reading", 500));
    const afterActivityDup = fresh.snapshot(500);
    const main = afterActivityDup.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(main?.baseActivity).toBe("reading");
    expect(main?.pendingActivity).toBeNull();
  });

  it("enforces a ~1400ms activity dwell, coalesces bursts, and preempts immediately", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(activityEvent("a1", "searching", 100));
    expect(
      coordinator.snapshot(100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.activity,
    ).toBe("searching");

    coordinator.dispatch(activityEvent("a2", "reading", 500));
    const queued =
      coordinator.snapshot(500).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(queued?.activity).toBe("searching");
    expect(queued?.pendingActivity).toBe("reading");
    expect(queued?.dwellRemainingMs).toBe(1000);

    coordinator.dispatch(activityEvent("a3", "searching", 600));
    coordinator.dispatch(activityEvent("a4", "editing", 700));
    coordinator.dispatch(activityEvent("a5", "running", 800));
    const burst =
      coordinator.snapshot(800).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(burst?.activity).toBe("searching");
    expect(burst?.pendingActivity).toBe("running");
    expect(burst?.dwellRemainingMs).toBe(700);

    expect(
      coordinator.snapshot(1499).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.activity,
    ).toBe("searching");
    const settled =
      coordinator.snapshot(1500).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(settled?.activity).toBe("running");
    expect(settled?.pendingActivity).toBeNull();
    expect(settled?.dwellRemainingMs).toBe(0);

    coordinator.dispatch(activityEvent("a6", "reading", 1600));
    coordinator.dispatch(preemptEvent("paused", "p1", 1700));
    const preempted =
      coordinator.snapshot(1700).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(preempted?.activity).toBe("focus");
    expect(preempted?.pendingActivity).toBeNull();
    expect(preempted?.preempted).toBe(true);
    expect(preempted?.preemptedReason).toBe("paused");
    expect(preempted?.state).toBe("paused");
    expect(
      coordinator.snapshot(5000).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.activity,
    ).toBe("focus");
  });

  it("immediately preempts activity for failed, needs-you, and cancel events", () => {
    for (const reason of ["failed", "needs-you", "cancelled"] as const) {
      const coordinator = makeCoordinator();
      coordinator.dispatch(activityEvent("a1", "reading", 100));
      coordinator.dispatch(activityEvent("a2", "editing", 200));
      coordinator.dispatch(preemptEvent(reason, "p1", 300));
      const snapshot =
        coordinator.snapshot(300).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
      expect(snapshot?.activity).toBe("focus");
      expect(snapshot?.pendingActivity).toBeNull();
      expect(snapshot?.preempted).toBe(true);
      expect(snapshot?.preemptedReason).toBe(reason);
      if (reason === "failed") expect(snapshot?.state).toBe("failed");
      if (reason === "needs-you") expect(snapshot?.state).toBe("needs-you");
      expect(
        coordinator.snapshot(3000).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
          ?.activity,
      ).toBe("focus");
    }
    const recovery = makeCoordinator();
    recovery.dispatch(preemptEvent("failed", "f1", 100));
    recovery.dispatch(activityEvent("a1", "searching", 200));
    const resumed =
      recovery.snapshot(200).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(resumed?.activity).toBe("searching");
    expect(resumed?.preempted).toBe(false);
    expect(resumed?.state).toBe("working");
  });

  it("transfers the star on accepted dispatch and returns it on a valid confirmed report", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(dispatchEvent("d1", 100));
    const outbound = coordinator.snapshot(100);
    expect(outbound.starTransfer).toEqual({
      id: `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d1`,
      environmentId: COORDINATOR_ENV,
      fromBotId: COORDINATOR_MAIN,
      toBotId: COORDINATOR_WORKER,
      direction: "to-worker",
      startedAtMs: 100,
      durationMs: 900,
      progress: 0,
    });
    const mainOutbound = outbound.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    const workerOutbound = outbound.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_WORKER)];
    expect(mainOutbound?.activity).toBe("dispatching");
    expect(mainOutbound?.handoff?.mode).toBe("transfer");
    expect(mainOutbound?.handoff?.role).toBe("sender");
    expect(mainOutbound?.handoff?.starVisible).toBe(true);
    expect(mainOutbound?.handoff?.reactionDelayMs).toBe(0);
    expect(mainOutbound?.star).toBe("sending");
    expect(workerOutbound?.handoff?.role).toBe("receiver");
    expect(workerOutbound?.handoff?.reactionDelayMs).toBe(140);
    expect(workerOutbound?.star).toBe("receiving");

    const expired = coordinator.snapshot(1000);
    expect(expired.starTransfer).toBeNull();
    expect(expired.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.handoff).toBeNull();

    coordinator.dispatch(reportEvent("d1", 1200));
    const returning = coordinator.snapshot(1200);
    expect(returning.starTransfer?.direction).toBe("to-main");
    expect(returning.starTransfer?.fromBotId).toBe(COORDINATOR_WORKER);
    expect(returning.starTransfer?.toBotId).toBe(COORDINATOR_MAIN);
    const mainReturning = returning.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    const workerReturning = returning.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_WORKER)];
    expect(mainReturning?.activity).toBe("reporting");
    expect(mainReturning?.handoff?.role).toBe("receiver");
    expect(mainReturning?.handoff?.reactionDelayMs).toBe(140);
    expect(mainReturning?.star).toBe("catching");
    expect(mainReturning?.celebration?.refId).toBe("d1");
    expect(mainReturning?.celebration?.progress).toBe(0);
    expect(mainReturning?.state).toBe("done");
    expect(workerReturning?.handoff?.role).toBe("sender");
    expect(workerReturning?.star).toBe("returning");

    const done = coordinator.snapshot(2100);
    expect(done.starTransfer).toBeNull();
    expect(
      done.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
  });

  it("accepts launched dispatch and returns the star for confirmed quiet reports without celebration", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(dispatchEvent("d_launch", 100, "launched"));
    expect(coordinator.snapshot(100).starTransfer?.direction).toBe("to-worker");
    coordinator.dispatch(reportEvent("d_launch", 1200, "quiet"));
    const returning = coordinator.snapshot(1200);
    expect(returning.starTransfer?.direction).toBe("to-main");
    const main = returning.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(main?.celebration).toBeNull();
    expect(main?.handoff?.mode).toBe("transfer");
  });

  it("never celebrates cancelled, failed, taken-over, unknown, planned, or unconfirmed outcomes", () => {
    for (const status of [
      "cancelled",
      "failed",
      "user_taken_over",
      "unknown_outcome",
      "planned",
    ] as const) {
      const coordinator = makeCoordinator();
      coordinator.dispatch(dispatchEvent("bad_dispatch", 100, status));
      const snapshot = coordinator.snapshot(100);
      const main = snapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
      expect(snapshot.starTransfer).toBeNull();
      expect(main?.celebration).toBeNull();
      if (status === "planned") {
        expect(main?.preempted).toBe(false);
      } else {
        expect(main?.preempted).toBe(true);
        expect(main?.activity).toBe("focus");
      }
    }

    const missingStatus = makeCoordinator();
    missingStatus.dispatch({
      kind: "dispatch",
      environmentId: COORDINATOR_ENV,
      botId: COORDINATOR_MAIN,
      refId: "missing",
      partnerBotId: COORDINATOR_WORKER,
      atMs: 100,
    });
    const missingSnapshot = missingStatus.snapshot(100);
    expect(missingSnapshot.starTransfer).toBeNull();
    expect(
      missingSnapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.preempted,
    ).toBe(true);

    for (const outcome of [
      "failed",
      "interrupted",
      "cancelled",
      "taken-over",
      "unknown",
    ] as const) {
      const coordinator = makeCoordinator();
      coordinator.dispatch(dispatchEvent("d_report", 100));
      coordinator.dispatch(reportEvent("d_report", 200, outcome, true));
      const invalidReport = coordinator.snapshot(200);
      const main = invalidReport.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
      expect(invalidReport.starTransfer).toBeNull();
      expect(main?.celebration).toBeNull();
      expect(main?.preempted).toBe(true);
      coordinator.dispatch(reportEvent("d_report", 1500, "success", true));
      const late = coordinator.snapshot(1500);
      expect(late.starTransfer).toBeNull();
      expect(
        late.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
      ).toBeNull();
    }

    const unconfirmed = makeCoordinator();
    unconfirmed.dispatch(dispatchEvent("d_unconfirmed", 100));
    unconfirmed.dispatch(reportEvent("d_unconfirmed", 200, "success", false));
    const pendingSnapshot = unconfirmed.snapshot(200);
    expect(pendingSnapshot.starTransfer?.direction).toBe("to-worker");
    expect(
      pendingSnapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
    unconfirmed.dispatch(reportEvent("d_unconfirmed", 1200, "success", true));
    const confirmedSnapshot = unconfirmed.snapshot(1200);
    expect(confirmedSnapshot.starTransfer?.direction).toBe("to-main");
    expect(
      confirmedSnapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration
        ?.refId,
    ).toBe("d_unconfirmed");

    const unrelated = makeCoordinator();
    unrelated.dispatch(reportEvent("unrelated_report", 100, "success", true));
    const unrelatedSnapshot = unrelated.snapshot(100);
    expect(unrelatedSnapshot.starTransfer).toBeNull();
    expect(
      unrelatedSnapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
  });

  it("cancels an active handoff and blocks later reports after cancel or takeover", () => {
    for (const kind of ["cancelled", "taken-over", "unknown-outcome"] as const) {
      const coordinator = makeCoordinator();
      coordinator.dispatch(dispatchEvent("d_cancel", 100));
      expect(coordinator.snapshot(100).starTransfer).not.toBeNull();
      coordinator.dispatch(preemptEvent(kind, "d_cancel", 200));
      expect(coordinator.snapshot(200).starTransfer).toBeNull();
      coordinator.dispatch(reportEvent("d_cancel", 1200, "success", true));
      const after = coordinator.snapshot(1200);
      expect(after.starTransfer).toBeNull();
      expect(
        after.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
      ).toBeNull();
    }
  });

  it("shows one celebration at a time, coalesces bursts, and blocks success after preemption", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(successEvent("s1", 100));
    coordinator.dispatch(successEvent("s2", 200));
    const burst =
      coordinator.snapshot(200).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(burst?.celebration?.refId).toBe("s1");
    expect(burst?.celebration?.startedAtMs).toBe(100);
    expect(burst?.celebration?.progress).toBeCloseTo(100 / 900, 6);
    expect(
      coordinator.snapshot(1000).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.celebration,
    ).toBeNull();
    coordinator.dispatch(successEvent("s3", 1100));
    expect(
      coordinator.snapshot(1100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.celebration?.refId,
    ).toBe("s3");

    for (const kind of [
      "paused",
      "failed",
      "needs-you",
      "cancelled",
      "taken-over",
      "unknown-outcome",
    ] as const) {
      const blocked = makeCoordinator();
      blocked.dispatch(preemptEvent(kind, "preempt", 100));
      blocked.dispatch(successEvent("s_after", 200));
      blocked.dispatch(successEvent("s_older", 50));
      expect(
        blocked.snapshot(200).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
          ?.celebration,
      ).toBeNull();
    }
  });

  it("allows at most one active star transfer per screen and coalesces bursts", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(dispatchEvent("d1", 100, "accepted", COORDINATOR_WORKER));
    coordinator.dispatch(dispatchEvent("d2", 200, "accepted", "bot_worker_2"));
    const first = coordinator.snapshot(200);
    expect(first.starTransfer?.id).toBe(`${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d1`);
    expect(first.starTransfer?.toBotId).toBe(COORDINATOR_WORKER);
    expect(
      Object.values(first.bots).filter((bot) => bot.handoff?.starVisible === true),
    ).toHaveLength(2);
    expect(coordinator.snapshot(1000).starTransfer).toBeNull();
    coordinator.dispatch(dispatchEvent("d3", 1100));
    expect(coordinator.snapshot(1100).starTransfer?.id).toBe(
      `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d3`,
    );
  });

  it("degrades to a local gaze hint when the partner avatar is not visible", () => {
    const coordinator = makeCoordinator({}, { visibleAvatars: [COORDINATOR_MAIN] });
    coordinator.dispatch(dispatchEvent("d_local", 100));
    const outbound = coordinator.snapshot(100);
    expect(outbound.starTransfer).toBeNull();
    const main = outbound.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(main?.handoff?.mode).toBe("local-hint");
    expect(main?.handoff?.direction).toBe("to-worker");
    expect(main?.handoff?.role).toBe("local");
    expect(main?.handoff?.partnerVisible).toBe(false);
    expect(main?.handoff?.starVisible).toBe(false);
    expect(main?.handoff?.reactionDelayMs).toBe(0);
    expect(main?.activity).toBe("dispatching");
    expect(main?.star).toBe("none");
    expect(
      coordinator.snapshot(1000).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.handoff,
    ).toBeNull();

    coordinator.dispatch(reportEvent("d_local", 1200));
    const returning = coordinator.snapshot(1200);
    expect(returning.starTransfer).toBeNull();
    const mainReturning = returning.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(mainReturning?.handoff?.mode).toBe("local-hint");
    expect(mainReturning?.handoff?.direction).toBe("to-main");
    expect(mainReturning?.activity).toBe("reporting");
    expect(mainReturning?.celebration?.refId).toBe("d_local");
  });

  it("supports reduced motion with static snapshots and no transient star or celebration", () => {
    const coordinator = makeCoordinator({ reducedMotion: true });
    coordinator.dispatch(dispatchEvent("d_reduced", 100));
    coordinator.dispatch(activityEvent("a1", "reading", 200));
    coordinator.dispatch(activityEvent("a2", "editing", 250));
    const active = coordinator.snapshot(250);
    expect(active.static).toBe(true);
    expect(active.reducedMotion).toBe(true);
    expect(active.starTransfer).toBeNull();
    const main = active.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(main?.handoff).toBeNull();
    expect(main?.celebration).toBeNull();
    expect(main?.activity).toBe("editing");
    expect(main?.pendingActivity).toBeNull();
    coordinator.dispatch(reportEvent("d_reduced", 1200));
    const done = coordinator.snapshot(1200);
    expect(done.starTransfer).toBeNull();
    expect(
      done.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
    expect(done.static).toBe(true);
  });

  it("handles reconnect, dedup persistence, and out-of-order events deterministically", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(successEvent("s_before_reconnect", 100));
    expect(
      coordinator.snapshot(100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.celebration?.refId,
    ).toBe("s_before_reconnect");
    const reconnected = coordinator.hydrate({
      atMs: 5000,
      bots: [
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_MAIN,
          state: "working",
          activity: "focus",
        },
      ],
    });
    expect(reconnected.static).toBe(true);
    expect(reconnected.starTransfer).toBeNull();
    expect(
      reconnected.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
    coordinator.dispatch(successEvent("s_before_reconnect", 5100));
    expect(
      coordinator.snapshot(5100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.celebration,
    ).toBeNull();
    coordinator.dispatch(successEvent("s_historical_new_ref", 4000));
    expect(
      coordinator.snapshot(5100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]
        ?.celebration,
    ).toBeNull();

    const ordered = makeCoordinator();
    ordered.dispatch(dispatchEvent("d_order", 1000));
    ordered.dispatch(reportEvent("d_order", 900, "success", true));
    expect(ordered.snapshot(1000).starTransfer?.direction).toBe("to-worker");
    ordered.dispatch(activityEvent("a_late", "searching", 500));
    ordered.dispatch(activityEvent("a_new", "reading", 1100));
    const orderedMain =
      ordered.snapshot(1100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(orderedMain?.baseActivity).toBe("reading");
    expect(orderedMain?.activity).toBe("dispatching");
    ordered.dispatch(reportEvent("d_order", 2000, "success", true));
    expect(ordered.snapshot(2000).starTransfer?.direction).toBe("to-main");
  });

  it("produces consistent semantics for duplicate reports and late reports after completion", () => {
    const coordinator = makeCoordinator();
    coordinator.dispatch(dispatchEvent("d_dup_report", 100));
    coordinator.dispatch(reportEvent("d_dup_report", 1200, "success", true));
    const firstReport = coordinator.snapshot(1200);
    expect(firstReport.starTransfer?.direction).toBe("to-main");
    const firstCelebration =
      firstReport.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration
        ?.startedAtMs;
    coordinator.dispatch(reportEvent("d_dup_report", 1250, "success", true));
    const duplicate = coordinator.snapshot(1250);
    expect(
      duplicate.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration
        ?.startedAtMs,
    ).toBe(firstCelebration);
    coordinator.dispatch(reportEvent("d_dup_report", 3000, "success", true));
    const late = coordinator.snapshot(3000);
    expect(late.starTransfer).toBeNull();
    expect(
      late.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
  });

  it("lets a real dispatch fly after a failed report or failed preempt without reloading", () => {
    for (const mode of ["report", "preempt"] as const) {
      const coordinator = makeCoordinator();
      coordinator.dispatch(dispatchEvent("d_fail", 100));
      if (mode === "report") {
        coordinator.dispatch(reportEvent("d_fail", 200, "failed", true));
      } else {
        coordinator.dispatch(preemptEvent("failed", "d_fail", 200));
      }
      const failed = coordinator.snapshot(200);
      expect(failed.starTransfer).toBeNull();
      const failedMain = failed.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
      expect(failedMain?.state).toBe("failed");
      expect(failedMain?.preempted).toBe(true);

      coordinator.dispatch(dispatchEvent("d_after_fail", 300));
      const recovered = coordinator.snapshot(300);
      expect(recovered.starTransfer?.id).toBe(
        `${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d_after_fail`,
      );
      expect(recovered.starTransfer?.direction).toBe("to-worker");
      const workingMain = recovered.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
      expect(workingMain?.state).toBe("working");
      expect(workingMain?.preempted).toBe(false);

      coordinator.dispatch(reportEvent("d_after_fail", 1200, "success", true));
      const returned = coordinator.snapshot(1200);
      expect(returned.starTransfer?.direction).toBe("to-main");
      expect(
        returned.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration?.refId,
      ).toBe("d_after_fail");
    }
  });

  it("blocks dispatch while needs-you is active and resumes after syncBots clears it", () => {
    const coordinator = makeCoordinator();
    coordinator.syncBots(
      [
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_MAIN,
          state: "needs-you",
          activity: "focus",
        },
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_WORKER,
          state: "working",
          activity: "focus",
        },
      ],
      100,
    );
    const waiting = coordinator.snapshot(100);
    const waitingMain = waiting.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(waitingMain?.state).toBe("needs-you");
    expect(waitingMain?.preempted).toBe(true);
    expect(waitingMain?.preemptedReason).toBe("needs-you");

    coordinator.dispatch(dispatchEvent("d_needs", 200));
    const blocked = coordinator.snapshot(200);
    expect(blocked.starTransfer).toBeNull();
    expect(blocked.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.state).toBe(
      "needs-you",
    );

    coordinator.syncBots(
      [
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_MAIN,
          state: "idle",
          activity: "focus",
        },
        {
          environmentId: COORDINATOR_ENV,
          botId: COORDINATOR_WORKER,
          state: "working",
          activity: "focus",
        },
      ],
      300,
    );
    const cleared = coordinator.snapshot(300);
    const clearedMain = cleared.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(clearedMain?.state).toBe("idle");
    expect(clearedMain?.preempted).toBe(false);
    expect(clearedMain?.preemptedReason).toBeNull();

    coordinator.dispatch(dispatchEvent("d_after_needs", 400));
    const resumed = coordinator.snapshot(400);
    expect(resumed.starTransfer?.id).toBe(`${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d_after_needs`);
    expect(resumed.starTransfer?.direction).toBe("to-worker");
    expect(resumed.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.state).toBe(
      "working",
    );
  });

  it("preempts an in-flight star when syncBots re-enters paused after a resume", () => {
    const coordinator = makeCoordinator();
    const botsFor = (state: BotMascotState) => [
      {
        environmentId: COORDINATOR_ENV,
        botId: COORDINATOR_MAIN,
        state,
        activity: "focus" as const,
      },
      {
        environmentId: COORDINATOR_ENV,
        botId: COORDINATOR_WORKER,
        state: "working" as const,
        activity: "focus" as const,
      },
    ];
    coordinator.syncBots(botsFor("paused"), 100);
    expect(
      coordinator.snapshot(100).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.state,
    ).toBe("paused");

    coordinator.syncBots(botsFor("idle"), 200);
    const resumed = coordinator.snapshot(200);
    const resumedMain = resumed.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(resumedMain?.state).toBe("idle");
    expect(resumedMain?.preempted).toBe(false);

    coordinator.dispatch(dispatchEvent("d_paused_cycle", 300));
    const flying = coordinator.snapshot(300);
    expect(flying.starTransfer?.id).toBe(`${COORDINATOR_ENV}:${COORDINATOR_MAIN}:d_paused_cycle`);

    coordinator.syncBots(botsFor("paused"), 400);
    const preempted = coordinator.snapshot(400);
    expect(preempted.starTransfer).toBeNull();
    const preemptedMain = preempted.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(preemptedMain?.state).toBe("paused");
    expect(preemptedMain?.preempted).toBe(true);
    expect(preemptedMain?.preemptedReason).toBe("paused");

    coordinator.syncBots(botsFor("paused"), 500);
    const repeated = coordinator.snapshot(500);
    const repeatedMain = repeated.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)];
    expect(repeatedMain?.state).toBe("paused");
    expect(repeatedMain?.preempted).toBe(true);
    expect(repeatedMain?.preemptedReason).toBe("paused");
  });
});

describe("Chaos brand Star-C preset", () => {
  it("keeps legacy shapes and fixed Bot ID hashes byte-identical", () => {
    expect(BOT_MASCOT_BRAND_PRESETS).toEqual(["star-c"]);
    expect(BOT_MASCOT_STAR_C_TOKEN).toBe("brand:star-c");
    expect(isBotMascotBrandPreset("star-c")).toBe(true);
    expect(isBotMascotBrandPreset("STAR-C")).toBe(false);
    expect(isBotMascotBrandPreset("other")).toBe(false);
    expect(BOT_MASCOT_SHAPE_IDS).toEqual([
      "cube",
      "dumpling",
      "cloud",
      "drop",
      "onigiri",
      "bear",
      "poop",
    ]);
    expect(parseBotMascot("ceramic:poop:apricot", "bot_poop")).toEqual({
      kind: "ceramic",
      shape: "poop",
      glaze: "apricot",
    });
    expect(parseBotMascot("plush:poop:celadon", "bot_poop")).toEqual({
      kind: "plush",
      shape: "poop",
      glaze: "celadon",
    });
    expect(defaultBotMascotAppearance("bot_alpha")).toEqual({
      kind: "ceramic",
      shape: "drop",
      glaze: "sky",
    });
    expect(defaultBotMascotAppearance("bot_beta")).toEqual({
      kind: "ceramic",
      shape: "bear",
      glaze: "tangerine",
    });
    expect(defaultBotMascotAppearance("chaos")).toEqual({
      kind: "ceramic",
      shape: "bear",
      glaze: "obsidian",
    });
    expect(defaultBotMascotAppearance("bot_0")).toEqual({
      kind: "ceramic",
      shape: "bear",
      glaze: "tangerine",
    });
    expect(defaultBotMascotAppearance("bot_legacy")).toEqual({
      kind: "ceramic",
      shape: "cube",
      glaze: "tangerine",
    });
    expect(defaultBotMascotAppearance("bot_plush_default")).toEqual({
      kind: "ceramic",
      shape: "drop",
      glaze: "lavender",
    });
  });

  it("builds brand:star-c with safe shape and glaze fallbacks", () => {
    const appearance = brandStarCMascotAppearance("bot_alpha");
    expect(appearance).toEqual({
      kind: "brand",
      preset: "star-c",
      shape: "drop",
      glaze: "sky",
    });
    expect(brandStarCMascotAppearance()).toEqual({
      kind: "brand",
      preset: "star-c",
      shape: "onigiri",
      glaze: "sky",
    });
    expect(isBrandStarCMascot(appearance)).toBe(true);
    expect(isBrandStarCMascot({ kind: "brand", shape: "cube", glaze: "ivory" })).toBe(true);
    expect(isBrandStarCMascot({ kind: "ceramic", shape: "cube", glaze: "ivory" })).toBe(false);
    expect(isBrandStarCMascot(null)).toBe(false);
    expect(isBrandStarCMascot(undefined)).toBe(false);
  });

  it("roundtrips brand:star-c and preserves ceramic, plush, emoji, and unknown fallbacks", () => {
    const botId = "bot_brand_parse";
    const brand = brandStarCMascotAppearance(botId);
    expect(serializeBotMascot(brand)).toBe("brand:star-c");
    expect(serializeBotMascot({ kind: "brand", shape: "cube", glaze: "ivory" })).toBe(
      "brand:star-c",
    );
    expect(parseBotMascot("brand:star-c", botId)).toEqual(brand);
    expect(parseBotMascot("  BRAND : Star-C  ", botId)).toEqual(brand);
    expect(parseBotMascot(serializeBotMascot(brand), "other_bot")).toEqual(
      brandStarCMascotAppearance("other_bot"),
    );
    expect(parseBotMascot("ceramic:cube:ivory", botId)).toEqual({
      kind: "ceramic",
      shape: "cube",
      glaze: "ivory",
    });
    expect(parseBotMascot("plush: Bear : Tangerine ", botId)).toEqual({
      kind: "plush",
      shape: "bear",
      glaze: "tangerine",
    });
    const fallback = defaultBotMascotAppearance(botId);
    expect(parseBotMascot("🦊", botId)).toEqual({ ...fallback, customEmoji: "🦊" });
    for (const raw of [
      null,
      undefined,
      "",
      "brand:",
      "brand:unknown",
      "brand:star-c:extra",
      "brand:cube:ivory",
      "ceramic:unknown:ivory",
      "silk:cube:ivory",
      "unknown",
    ]) {
      expect(parseBotMascot(raw, botId)).toEqual(fallback);
    }
  });

  it("runs brand Star-C through the same state, physics, and deterministic personality path", () => {
    const botId = "bot_alpha";
    const brand = brandStarCMascotAppearance(botId);
    const ceramicEquivalent: BotMascotAppearance = {
      kind: "ceramic",
      shape: brand.shape,
      glaze: brand.glaze,
    };
    const personality = resolveBotMascotPersonality(botId);
    expect(personality.starDeflectionSign === -1 || personality.starDeflectionSign === 1).toBe(
      true,
    );
    expect(personality.starDeflectionOffsetPx).toBeGreaterThanOrEqual(0.6);
    expect(personality.starDeflectionOffsetPx).toBeLessThanOrEqual(2);
    expect(personality.catchBounceScale).toBeGreaterThanOrEqual(0.85);
    expect(personality.catchBounceScale).toBeLessThanOrEqual(1.2);
    expect(resolveBotMascotPersonality(botId)).toEqual(personality);
    for (const state of BOT_MASCOT_STATES) {
      const brandFrame = resolveBotMascotFrame({
        appearance: brand,
        state,
        size: 72,
        yaw: 0.4,
        pitch: -0.2,
        activity: "reading",
        botId,
      });
      const ceramicFrame = resolveBotMascotFrame({
        appearance: ceramicEquivalent,
        state,
        size: 72,
        yaw: 0.4,
        pitch: -0.2,
        activity: "reading",
        botId,
      });
      expect(brandFrame.material).toBe("ceramic");
      expect(brandFrame.eyeKind).toBe(ceramicFrame.eyeKind);
      expect(brandFrame.badgeTone).toBe(ceramicFrame.badgeTone);
      expect(brandFrame.nearEye).toEqual(ceramicFrame.nearEye);
      expect(brandFrame.farEye).toEqual(ceramicFrame.farEye);
      expect(brandFrame.bodyTiltDeg).toBe(ceramicFrame.bodyTiltDeg);
      expect(brandFrame.bodyOffsetX).toBe(ceramicFrame.bodyOffsetX);
      expect(brandFrame.bodyOffsetY).toBe(ceramicFrame.bodyOffsetY);
      expect(brandFrame.faceOffsetX).toBe(ceramicFrame.faceOffsetX);
      expect(brandFrame.faceOffsetY).toBe(ceramicFrame.faceOffsetY);
      expect(brandFrame.faceTiltDeg).toBe(ceramicFrame.faceTiltDeg);
      expect(brandFrame.settleBounceFactor).toBe(ceramicFrame.settleBounceFactor);
      expect(brandFrame.blinkIntervalMs).toBe(personality.blinkIntervalMs);
      expect(brandFrame.gazeLeadMs).toBe(personality.gazeLeadMs);
      expect(brandFrame.starDeflectionSign).toBe(personality.starDeflectionSign);
      expect(brandFrame.starDeflectionOffsetPx).toBe(personality.starDeflectionOffsetPx);
      expect(brandFrame.catchBounceScale).toBe(personality.catchBounceScale);
      expect(brandFrame.personality).toEqual(personality);
    }
  });

  it("keeps Chaos personality cues deterministic, varied, and disabled under reduced motion", () => {
    const neutral = resolveBotMascotPersonality(undefined);
    expect(neutral.starDeflectionSign).toBe(1);
    expect(neutral.starDeflectionOffsetPx).toBe(0);
    expect(neutral.catchBounceScale).toBe(1);
    const personalities = Array.from({ length: 64 }, (_, index) =>
      resolveBotMascotPersonality(`bot_chaos_${index}`),
    );
    expect(new Set(personalities.map((item) => item.starDeflectionSign)).size).toBe(2);
    expect(new Set(personalities.map((item) => item.starDeflectionOffsetPx)).size).toBeGreaterThan(
      1,
    );
    expect(new Set(personalities.map((item) => item.catchBounceScale)).size).toBeGreaterThan(1);
    for (const personality of personalities) {
      expect(personality.starDeflectionOffsetPx).toBeGreaterThanOrEqual(0.6);
      expect(personality.starDeflectionOffsetPx).toBeLessThanOrEqual(2);
      expect(personality.catchBounceScale).toBeGreaterThanOrEqual(0.85);
      expect(personality.catchBounceScale).toBeLessThanOrEqual(1.2);
    }
    const appearance = brandStarCMascotAppearance("bot_chaos_1");
    const active = resolveBotMascotFrame({
      appearance,
      state: "working",
      size: 72,
      botId: "bot_chaos_1",
    });
    const reduced = resolveBotMascotFrame({
      appearance,
      state: "working",
      size: 72,
      botId: "bot_chaos_1",
      reducedMotion: true,
    });
    expect(active.starDeflectionOffsetPx).toBeGreaterThan(0);
    expect(reduced.starDeflectionSign).toBe(1);
    expect(reduced.starDeflectionOffsetPx).toBe(0);
    expect(reduced.catchBounceScale).toBe(1);
  });

  it("hides the in-place brand star only while a cross-avatar transfer is in flight", () => {
    const handoff: BotMascotHandoffHint = {
      refId: "delegation:d1",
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
    const transfer: BotMascotStarTransfer = {
      id: "delegation:d1",
      environmentId: COORDINATOR_ENV,
      fromBotId: COORDINATOR_MAIN,
      toBotId: COORDINATOR_WORKER,
      direction: "to-worker",
      startedAtMs: 100,
      durationMs: 900,
      progress: 0.25,
    };
    expect(shouldHideBrandInPlaceStar(null, null, COORDINATOR_MAIN)).toBe(false);
    expect(shouldHideBrandInPlaceStar(handoff, transfer, COORDINATOR_MAIN)).toBe(true);
    expect(shouldHideBrandInPlaceStar(handoff, transfer, COORDINATOR_WORKER)).toBe(true);
    expect(shouldHideBrandInPlaceStar(handoff, transfer, "bot_other")).toBe(false);
    expect(
      shouldHideBrandInPlaceStar({ ...handoff, mode: "local-hint" }, transfer, COORDINATOR_MAIN),
    ).toBe(false);
    expect(
      shouldHideBrandInPlaceStar({ ...handoff, starVisible: false }, transfer, COORDINATOR_MAIN),
    ).toBe(false);
    expect(
      shouldHideBrandInPlaceStar({ ...handoff, progress: 1 }, transfer, COORDINATOR_MAIN),
    ).toBe(false);
    expect(
      shouldHideBrandInPlaceStar(
        { ...handoff, refId: "delegation:other" },
        transfer,
        COORDINATOR_MAIN,
      ),
    ).toBe(false);
    expect(
      shouldHideBrandInPlaceStar(handoff, { ...transfer, progress: 1 }, COORDINATOR_MAIN),
    ).toBe(false);

    const coordinator = makeCoordinator();
    coordinator.dispatch(dispatchEvent("d_star_c", 100));
    const outbound = coordinator.snapshot(100);
    const mainHandoff =
      outbound.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.handoff ?? null;
    const workerHandoff =
      outbound.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_WORKER)]?.handoff ?? null;
    const brandMain = brandStarCMascotAppearance(COORDINATOR_MAIN);
    const brandWorker = brandStarCMascotAppearance(COORDINATOR_WORKER);
    const mainFrame = resolveBotMascotFrame({
      appearance: brandMain,
      state: "working",
      size: 72,
      botId: COORDINATOR_MAIN,
      handoff: mainHandoff,
      starTransfer: outbound.starTransfer,
    });
    const workerFrame = resolveBotMascotFrame({
      appearance: brandWorker,
      state: "working",
      size: 72,
      botId: COORDINATOR_WORKER,
      handoff: workerHandoff,
      starTransfer: outbound.starTransfer,
    });
    const unrelatedFrame = resolveBotMascotFrame({
      appearance: brandStarCMascotAppearance("bot_other"),
      state: "idle",
      size: 72,
      botId: "bot_other",
      handoff: null,
      starTransfer: outbound.starTransfer,
    });
    const ceramicFrame = resolveBotMascotFrame({
      appearance: APPEARANCE,
      state: "working",
      size: 72,
      botId: COORDINATOR_MAIN,
      handoff: mainHandoff,
      starTransfer: outbound.starTransfer,
    });
    const idleFrame = resolveBotMascotFrame({
      appearance: brandMain,
      state: "idle",
      size: 72,
      botId: COORDINATOR_MAIN,
    });
    const reducedFrame = resolveBotMascotFrame({
      appearance: brandMain,
      state: "working",
      size: 72,
      botId: COORDINATOR_MAIN,
      handoff: mainHandoff,
      starTransfer: outbound.starTransfer,
      reducedMotion: true,
    });
    expect(mainFrame.hideInPlaceStar).toBe(true);
    expect(workerFrame.hideInPlaceStar).toBe(true);
    expect(unrelatedFrame.hideInPlaceStar).toBe(false);
    expect(ceramicFrame.hideInPlaceStar).toBe(false);
    expect(idleFrame.hideInPlaceStar).toBe(false);
    expect(reducedFrame.hideInPlaceStar).toBe(false);

    const landed = coordinator.snapshot(1000);
    expect(landed.starTransfer).toBeNull();
    const landedFrame = resolveBotMascotFrame({
      appearance: brandMain,
      state: "working",
      size: 72,
      botId: COORDINATOR_MAIN,
      handoff: landed.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.handoff ?? null,
      starTransfer: landed.starTransfer,
    });
    expect(landedFrame.hideInPlaceStar).toBe(false);

    const localCoordinator = makeCoordinator({}, { visibleAvatars: [COORDINATOR_MAIN] });
    localCoordinator.dispatch(dispatchEvent("d_star_c_local", 100));
    const localSnapshot = localCoordinator.snapshot(100);
    const localFrame = resolveBotMascotFrame({
      appearance: brandMain,
      state: "working",
      size: 72,
      botId: COORDINATOR_MAIN,
      handoff:
        localSnapshot.bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.handoff ?? null,
      starTransfer: localSnapshot.starTransfer,
    });
    expect(localFrame.hideInPlaceStar).toBe(false);
  });
});

describe("buildBotMascotObservedEvents attribution", () => {
  const OBSERVED_ENV = "env_observed";
  const OBSERVED_BOT = "bot_observed_main";
  const workerA: BotMascotObservedWorker = {
    avatarId: "worker:worker-a",
    workerId: "worker-a",
    botId: OBSERVED_BOT,
    environmentId: OBSERVED_ENV,
    threadId: "thread-a",
    controlState: "bot_managed",
    status: "running",
    runStatus: "running",
    delegationId: "delegation-a",
  };
  const workerB: BotMascotObservedWorker = {
    avatarId: "worker:worker-b",
    workerId: "worker-b",
    botId: OBSERVED_BOT,
    environmentId: OBSERVED_ENV,
    threadId: "thread-b",
    controlState: "bot_managed",
    status: "running",
    runStatus: "running",
    delegationId: "delegation-b",
  };
  const observedWorker = (
    overrides: Partial<BotMascotObservedWorker> = {},
  ): BotMascotObservedWorker => ({
    avatarId: "worker:worker-a",
    workerId: "worker-a",
    botId: OBSERVED_BOT,
    environmentId: OBSERVED_ENV,
    threadId: "thread-a",
    controlState: "bot_managed",
    status: "running",
    runStatus: "running",
    ...overrides,
  });
  const dispatchAction = (
    overrides: Partial<BotMascotObservedAction> = {},
  ): BotMascotObservedAction => ({
    actionId: "dispatch-a",
    commandType: "bot.worker.dispatch",
    status: "accepted",
    workerId: "worker-a",
    delegationId: "delegation-a",
    targetThreadId: "thread-a",
    ...overrides,
  });
  const reportAction = (
    overrides: Partial<BotMascotObservedAction> = {},
  ): BotMascotObservedAction => ({
    actionId: "report-a",
    commandType: "worker.report",
    status: "accepted",
    workerId: "worker-a",
    delegationId: "delegation-a",
    reportKind: "completed",
    reportConfirmed: true,
    ...overrides,
  });
  const observedItem = (id: string, status: string): BotMascotObservedItem => ({ id, status });

  it("attributes concurrent out-of-order Worker A and Worker B reports without cross-wire", () => {
    const input: BotMascotObservedEventsInput = {
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      workers: [workerA, workerB],
      items: [observedItem("item-a", "done"), observedItem("item-b", "done")],
      comments: [
        {
          commentId: "comment-b-wrong",
          itemId: "item-b",
          authorKind: "worker",
          authorId: "worker-b",
        },
        {
          commentId: "comment-a-unrelated",
          itemId: "item-a",
          authorKind: "worker",
          authorId: "worker-a",
        },
      ],
      actions: [
        dispatchAction({
          actionId: "dispatch-a",
          workerId: "worker-a",
          delegationId: "delegation-a",
        }),
        dispatchAction({
          actionId: "dispatch-b",
          status: "completed",
          workerId: "worker-b",
          delegationId: "delegation-b",
          itemId: "item-b",
        }),
        dispatchAction({
          actionId: "dispatch-a",
          status: "completed",
          workerId: "worker-a",
          delegationId: "delegation-a",
        }),
        reportAction({
          actionId: "report-b-1",
          workerId: "worker-b",
          delegationId: "delegation-b",
          itemId: "item-b",
        }),
        reportAction({
          actionId: "report-b-1",
          status: "completed",
          workerId: "worker-b",
          delegationId: "delegation-b",
          itemId: "item-b",
        }),
        reportAction({
          actionId: "report-a-1",
          workerId: "worker-a",
          delegationId: "delegation-a",
          itemId: "item-a",
        }),
        reportAction({
          actionId: "report-a-1",
          status: "completed",
          workerId: "worker-a",
          delegationId: "delegation-a",
          itemId: "item-a",
        }),
      ],
    };
    const events = buildBotMascotObservedEvents(input);
    expect(events).toEqual([
      expect.objectContaining({
        kind: "dispatch",
        refId: "delegation:delegation-a",
        eventId: "dispatch-a",
        status: "accepted",
        partnerBotId: "worker:worker-a",
      }),
      expect.objectContaining({
        kind: "dispatch",
        refId: "delegation:delegation-b",
        eventId: "dispatch-b",
        status: "accepted",
        partnerBotId: "worker:worker-b",
      }),
      expect.objectContaining({
        kind: "report",
        refId: "delegation:delegation-b",
        eventId: "report-b-1",
        outcome: "success",
        confirmed: true,
        partnerBotId: "worker:worker-b",
      }),
      expect.objectContaining({
        kind: "report",
        refId: "delegation:delegation-a",
        eventId: "report-a-1",
        outcome: "success",
        confirmed: true,
        partnerBotId: "worker:worker-a",
      }),
    ]);
    expect(events.filter((event) => event.kind === "report")).toHaveLength(2);
    expect(
      events.some((event) => event.kind === "dispatch" && event.eventId === "report-b-1"),
    ).toBe(false);

    const coordinator = new BotMascotEventCoordinator();
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-b",
          state: "working",
          activity: "focus",
        },
      ],
    });
    const [dispatchA, dispatchB, reportB, reportA] = events as [
      BotMascotEvent,
      BotMascotEvent,
      BotMascotEvent,
      BotMascotEvent,
    ];
    coordinator.dispatch({ ...dispatchA, atMs: 100 });
    expect(coordinator.snapshot(100).starTransfer?.toBotId).toBe("worker:worker-a");
    coordinator.dispatch({ ...dispatchB, atMs: 1100 });
    expect(coordinator.snapshot(1100).starTransfer?.toBotId).toBe("worker:worker-b");
    coordinator.dispatch({ ...reportB, atMs: 2100 });
    const returningB = coordinator.snapshot(2100);
    expect(returningB.starTransfer?.fromBotId).toBe("worker:worker-b");
    expect(returningB.starTransfer?.toBotId).toBe(OBSERVED_BOT);
    expect(
      returningB.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration?.refId,
    ).toBe("delegation:delegation-b");
    coordinator.dispatch({ ...reportA, atMs: 3100 });
    const returningA = coordinator.snapshot(3100);
    expect(returningA.starTransfer?.fromBotId).toBe("worker:worker-a");
    expect(returningA.starTransfer?.toBotId).toBe(OBSERVED_BOT);
    expect(
      returningA.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration?.refId,
    ).toBe("delegation:delegation-a");
  });

  it("fires sequential delegations on the same worker with distinct delegationIds", () => {
    const sharedWorker = observedWorker({ delegationId: "delegation-1" });
    const input: BotMascotObservedEventsInput = {
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      workers: [sharedWorker],
      actions: [
        dispatchAction({ actionId: "dispatch-1", delegationId: "delegation-1" }),
        dispatchAction({ actionId: "dispatch-2", delegationId: "delegation-2" }),
        reportAction({ actionId: "report-1", delegationId: "delegation-1" }),
        reportAction({ actionId: "report-2", delegationId: "delegation-2" }),
      ],
    };
    const events = buildBotMascotObservedEvents(input);
    expect(events).toHaveLength(4);
    expect(events.map((event) => [event.kind, event.refId, event.partnerBotId])).toEqual([
      ["dispatch", "delegation:delegation-1", "worker:worker-a"],
      ["dispatch", "delegation:delegation-2", "worker:worker-a"],
      ["report", "delegation:delegation-1", "worker:worker-a"],
      ["report", "delegation:delegation-2", "worker:worker-a"],
    ]);
    expect(
      events
        .filter((event) => event.kind === "report")
        .map((event) => (event.kind === "report" ? event.outcome : null)),
    ).toEqual(["success", "success"]);

    const coordinator = new BotMascotEventCoordinator();
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    const [dispatch1, dispatch2, report1, report2] = events as [
      BotMascotEvent,
      BotMascotEvent,
      BotMascotEvent,
      BotMascotEvent,
    ];
    coordinator.dispatch({ ...dispatch1, atMs: 100 });
    coordinator.dispatch({ ...report1, atMs: 1100 });
    expect(
      coordinator.snapshot(1100).bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration
        ?.refId,
    ).toBe("delegation:delegation-1");
    coordinator.dispatch({ ...dispatch2, atMs: 2100 });
    expect(coordinator.snapshot(2100).starTransfer?.toBotId).toBe("worker:worker-a");
    coordinator.dispatch({ ...report2, atMs: 3100 });
    const secondReturn = coordinator.snapshot(3100);
    expect(secondReturn.starTransfer?.fromBotId).toBe("worker:worker-a");
    expect(
      secondReturn.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration?.refId,
    ).toBe("delegation:delegation-2");
  });

  it("maps failed, unknown, cancelled, and taken-over outcomes without success or flight", () => {
    const idleWorker: BotMascotObservedWorker = {
      ...workerA,
      status: "completed",
      runStatus: "completed",
    };
    const build = (action: BotMascotObservedAction, worker: BotMascotObservedWorker = idleWorker) =>
      buildBotMascotObservedEvents({
        environmentId: OBSERVED_ENV,
        botId: OBSERVED_BOT,
        workers: [worker],
        actions: [action],
        items: [observedItem("item-a", "done")],
      });
    const expectOnlyPreempt = (
      events: BotMascotEvent[],
      kind: "failed" | "cancelled" | "taken-over" | "unknown-outcome",
    ) => {
      expect(events.some((event) => event.kind === "dispatch")).toBe(false);
      expect(events.some((event) => event.kind === "report")).toBe(false);
      expect(events.some((event) => event.kind === kind)).toBe(true);
    };

    expectOnlyPreempt(build(reportAction({ reportKind: "failed" })), "failed");
    expectOnlyPreempt(build(reportAction({ status: "failed" })), "failed");
    expectOnlyPreempt(build(reportAction({ status: "dispatched_unknown" })), "unknown-outcome");
    expectOnlyPreempt(build(reportAction({ status: "frozen_unknown" })), "unknown-outcome");
    expectOnlyPreempt(build(reportAction({ status: "unknown" })), "unknown-outcome");
    expectOnlyPreempt(build(reportAction({ status: "unknown_outcome" })), "unknown-outcome");
    expectOnlyPreempt(build(reportAction({ status: "cancelled" })), "cancelled");
    expectOnlyPreempt(build(reportAction({ status: "rejected" })), "cancelled");
    expectOnlyPreempt(build(reportAction({ status: "user_taken_over" })), "taken-over");
    expectOnlyPreempt(
      build(reportAction(), { ...workerA, controlState: "user_taken_over" }),
      "taken-over",
    );
    expectOnlyPreempt(build(dispatchAction({ status: "failed" })), "failed");
    expectOnlyPreempt(build(dispatchAction({ status: "dispatched_unknown" })), "unknown-outcome");
    expectOnlyPreempt(build(dispatchAction({ status: "frozen_unknown" })), "unknown-outcome");
    expectOnlyPreempt(build(dispatchAction({ status: "cancelled" })), "cancelled");
    expectOnlyPreempt(build(dispatchAction({ status: "rejected" })), "cancelled");
    expectOnlyPreempt(
      build(dispatchAction(), { ...workerA, controlState: "user_taken_over" }),
      "taken-over",
    );

    expect(build(reportAction({ reportKind: "progress" }))).toEqual([
      expect.objectContaining({ kind: "report", outcome: "quiet", confirmed: true }),
    ]);
    expect(build(reportAction({ reportKind: "needs_input" }))).toEqual([
      expect.objectContaining({ kind: "report", outcome: "quiet", confirmed: true }),
    ]);
  });

  it("never treats item done or action accepted alone as report success", () => {
    const idleWorker: BotMascotObservedWorker = {
      ...workerA,
      status: "completed",
      runStatus: "completed",
    };
    const build = (action: BotMascotObservedAction) =>
      buildBotMascotObservedEvents({
        environmentId: OBSERVED_ENV,
        botId: OBSERVED_BOT,
        workers: [idleWorker],
        actions: [action],
        items: [observedItem("item-a", "done")],
      });
    const quietProgress = build(
      reportAction({ itemId: "item-a", reportKind: "progress", reportConfirmed: true }),
    );
    expect(quietProgress).toEqual([
      expect.objectContaining({ kind: "report", outcome: "quiet", confirmed: true }),
    ]);
    expect(
      quietProgress.some((event) => event.kind === "report" && event.outcome === "success"),
    ).toBe(false);
    for (const action of [
      reportAction({ itemId: "item-a", reportKind: undefined, reportConfirmed: true }),
      reportAction({ itemId: "item-a", status: "completed", reportKind: undefined }),
      reportAction({ itemId: "item-a", reportKind: "completed", reportConfirmed: false }),
      reportAction({ itemId: "item-a", reportKind: "completed", reportConfirmed: undefined }),
    ]) {
      const events = build(action);
      expect(events.some((event) => event.kind === "report")).toBe(false);
    }
    expect(
      build(reportAction({ itemId: "item-a", reportKind: "completed", reportConfirmed: true })),
    ).toEqual([
      expect.objectContaining({
        kind: "report",
        outcome: "success",
        confirmed: true,
        partnerBotId: "worker:worker-a",
      }),
    ]);

    const coordinator = new BotMascotEventCoordinator();
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    const dispatch = buildBotMascotObservedEvents({
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      workers: [idleWorker],
      actions: [dispatchAction()],
    })[0]!;
    coordinator.dispatch({ ...dispatch, atMs: 100 });
    const quietReport = build(
      reportAction({ itemId: "item-a", reportKind: "progress", reportConfirmed: true }),
    )[0]!;
    coordinator.dispatch({ ...quietReport, atMs: 1200 });
    const snapshot = coordinator.snapshot(1200);
    expect(snapshot.starTransfer?.direction).toBe("to-main");
    expect(snapshot.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration).toBeNull();
  });

  it("drops missing-correlation reports and never synthesizes dispatch from reports", () => {
    const idleWorker: BotMascotObservedWorker = {
      ...workerA,
      status: "completed",
      runStatus: "completed",
    };
    const build = (
      action: BotMascotObservedAction,
      workers: ReadonlyArray<BotMascotObservedWorker> = [idleWorker],
    ) =>
      buildBotMascotObservedEvents({
        environmentId: OBSERVED_ENV,
        botId: OBSERVED_BOT,
        workers,
        actions: [action],
        items: [observedItem("item-a", "done")],
        comments: [
          {
            commentId: "comment-1",
            itemId: "item-a",
            authorKind: "worker",
            authorId: "worker-a",
          },
        ],
      });
    for (const action of [
      reportAction({ workerId: undefined }),
      reportAction({ workerId: "" }),
      reportAction({ delegationId: undefined }),
      reportAction({ delegationId: "   " }),
      reportAction({ workerId: undefined, delegationId: undefined }),
      reportAction({ workerId: "worker-unknown" }),
      reportAction({ status: "failed", workerId: undefined }),
      reportAction({ status: "cancelled", delegationId: undefined }),
    ]) {
      expect(build(action)).toEqual([]);
    }
    expect(build(reportAction(), [{ ...workerA, botId: "bot_other" }])).toEqual([]);
    expect(build(reportAction())).toEqual([
      expect.objectContaining({
        kind: "report",
        outcome: "success",
        confirmed: true,
        partnerBotId: "worker:worker-a",
      }),
    ]);
    expect(build(reportAction()).some((event) => event.kind === "dispatch")).toBe(false);
    expect(
      build(reportAction({ itemId: "item-a" }), [
        idleWorker,
        {
          ...idleWorker,
          avatarId: "worker:worker-other",
          workerId: "worker-other",
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        kind: "report",
        partnerBotId: "worker:worker-a",
      }),
    ]);
  });

  it("emits dispatch only for bot-managed workers with stable refs and skips cancelled items", () => {
    const idleWorker: BotMascotObservedWorker = {
      ...workerA,
      status: "completed",
      runStatus: "completed",
    };
    const dispatchOnly = (
      workers: ReadonlyArray<BotMascotObservedWorker>,
      actions: ReadonlyArray<BotMascotObservedAction> = [],
    ) =>
      buildBotMascotObservedEvents({
        environmentId: OBSERVED_ENV,
        botId: OBSERVED_BOT,
        workers,
        actions,
        items: [observedItem("item-a", "done"), observedItem("item-cancelled", "cancelled")],
      });

    expect(dispatchOnly([observedWorker({ delegationId: "delegation-stable" })])).toEqual([
      expect.objectContaining({
        kind: "dispatch",
        refId: "delegation:delegation-stable",
        partnerBotId: "worker:worker-a",
        status: "accepted",
      }),
    ]);
    expect(
      dispatchOnly([observedWorker({ delegationId: undefined, dispatchRefId: "ref-1" })]),
    ).toEqual([
      expect.objectContaining({
        kind: "dispatch",
        refId: "dispatch:ref-1",
        partnerBotId: "worker:worker-a",
      }),
    ]);
    expect(
      dispatchOnly([observedWorker({ delegationId: undefined, dispatchRefId: undefined })]),
    ).toEqual([]);
    expect(
      dispatchOnly([
        observedWorker({ delegationId: "delegation-owned", controlState: "user_owned" }),
      ]),
    ).toEqual([]);
    expect(
      dispatchOnly([
        observedWorker({ delegationId: "delegation-taken", controlState: "user_taken_over" }),
      ]).some((event) => event.kind === "dispatch"),
    ).toBe(false);
    expect(
      dispatchOnly([observedWorker({ delegationId: "delegation-done", status: "completed" })]),
    ).toEqual([]);
    expect(
      dispatchOnly([observedWorker({ delegationId: "delegation-unknown", runStatus: "unknown" })]),
    ).toEqual([]);
    expect(
      dispatchOnly(
        [idleWorker],
        [
          dispatchAction({
            workerId: undefined,
            delegationId: undefined,
            targetThreadId: "thread-a",
          }),
        ],
      ),
    ).toEqual([]);
    expect(dispatchOnly([idleWorker], [dispatchAction({ workerId: "worker-unknown" })])).toEqual(
      [],
    );
    expect(dispatchOnly([idleWorker], [dispatchAction({ workerId: undefined })])).toEqual([
      expect.objectContaining({
        kind: "dispatch",
        refId: "delegation:delegation-a",
        partnerBotId: "worker:worker-a",
      }),
    ]);
    expect(dispatchOnly([idleWorker], [reportAction({ itemId: "item-cancelled" })])).toEqual([]);
    expect(dispatchOnly([idleWorker], [reportAction({ itemId: "item-a" })])).toEqual([
      expect.objectContaining({ kind: "report", outcome: "success" }),
    ]);
  });

  it("deduplicates repeated status ticks and includes eventId in coordinator keys", () => {
    const keyedEvent: BotMascotEvent = {
      kind: "dispatch",
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      refId: "delegation:delegation-a",
      eventId: "dispatch-a",
      status: "accepted",
      atMs: 0,
    };
    expect(botMascotEventKey(keyedEvent)).toBe(
      `${OBSERVED_ENV}:${OBSERVED_BOT}:delegation:delegation-a:dispatch:dispatch-a`,
    );
    expect(botMascotEventKey({ ...keyedEvent, eventId: undefined })).toBe(
      `${OBSERVED_ENV}:${OBSERVED_BOT}:delegation:delegation-a:dispatch`,
    );
    const events = buildBotMascotObservedEvents({
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      workers: [workerA],
      actions: [
        dispatchAction({ actionId: "dispatch-a", status: "accepted" }),
        dispatchAction({ actionId: "dispatch-a", status: "completed" }),
        reportAction({ actionId: "report-a", status: "accepted" }),
        reportAction({ actionId: "report-a", status: "completed" }),
      ],
    });
    expect(events.filter((event) => event.kind === "dispatch")).toHaveLength(1);
    expect(events.filter((event) => event.kind === "report")).toHaveLength(1);

    const coordinator = new BotMascotEventCoordinator();
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    const [dispatch, report] = events as [BotMascotEvent, BotMascotEvent];
    coordinator.dispatch({ ...dispatch, atMs: 100 });
    coordinator.dispatch({ ...dispatch, atMs: 200 });
    coordinator.dispatch({ ...dispatch, eventId: "dispatch-other", atMs: 300 });
    const stillFirst = coordinator.snapshot(300);
    expect(stillFirst.starTransfer?.startedAtMs).toBe(100);
    coordinator.dispatch({ ...report, atMs: 1200 });
    const firstCelebration =
      coordinator.snapshot(1200).bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration
        ?.startedAtMs;
    coordinator.dispatch({ ...report, atMs: 1300 });
    coordinator.dispatch({ ...report, eventId: "report-other", atMs: 1400 });
    expect(
      coordinator.snapshot(1400).bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration
        ?.startedAtMs,
    ).toBe(firstCelebration);
  });

  it("never replays hydration history, preserves dedup across reconnect, and clears on machine switch", () => {
    const historyInput: BotMascotObservedEventsInput = {
      environmentId: "env_history",
      botId: "bot_history",
      workers: [
        observedWorker({
          environmentId: "env_history",
          botId: "bot_history",
          delegationId: "delegation-history",
        }),
      ],
      actions: [
        dispatchAction({
          actionId: "dispatch-history",
          delegationId: "delegation-history",
        }),
        reportAction({
          actionId: "report-history",
          delegationId: "delegation-history",
        }),
      ],
    };
    const historyEvents = buildBotMascotObservedEvents(historyInput);
    expect(historyEvents.map((event) => event.kind)).toEqual(["dispatch", "report"]);
    const coordinator = new BotMascotEventCoordinator();
    const baseline = coordinator.hydrate({
      atMs: 1000,
      bots: [
        {
          environmentId: "env_history",
          botId: "bot_history",
          state: "working",
          activity: "focus",
        },
        {
          environmentId: "env_history",
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
      history: historyEvents.map((event) => ({ ...event, atMs: 10 })),
    });
    expect(baseline.static).toBe(true);
    expect(baseline.starTransfer).toBeNull();
    expect(baseline.bots[botMascotAvatarKey("env_history", "bot_history")]?.celebration).toBeNull();
    coordinator.dispatch({ ...historyEvents[0]!, atMs: 1000 });
    coordinator.dispatch({ ...historyEvents[1]!, atMs: 1000 });
    const afterReplay = coordinator.snapshot(1000);
    expect(afterReplay.starTransfer).toBeNull();
    expect(
      afterReplay.bots[botMascotAvatarKey("env_history", "bot_history")]?.celebration,
    ).toBeNull();

    const liveDispatch = buildBotMascotObservedEvents({
      ...historyInput,
      actions: [
        dispatchAction({
          actionId: "dispatch-live",
          delegationId: "delegation-live",
        }),
      ],
    })[0]!;
    coordinator.dispatch({ ...liveDispatch, atMs: 2000 });
    expect(coordinator.snapshot(2000).starTransfer?.direction).toBe("to-worker");
    const reconnected = coordinator.hydrate({
      atMs: 5000,
      bots: [
        {
          environmentId: "env_history",
          botId: "bot_history",
          state: "working",
          activity: "focus",
        },
        {
          environmentId: "env_history",
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    expect(reconnected.starTransfer).toBeNull();
    expect(reconnected.static).toBe(true);
    coordinator.dispatch({ ...liveDispatch, atMs: 5100 });
    expect(coordinator.snapshot(5100).starTransfer).toBeNull();
    const nextDispatch = buildBotMascotObservedEvents({
      ...historyInput,
      actions: [
        dispatchAction({
          actionId: "dispatch-next",
          delegationId: "delegation-next",
        }),
      ],
    })[0]!;
    coordinator.dispatch({ ...nextDispatch, atMs: 5200 });
    expect(coordinator.snapshot(5200).starTransfer?.direction).toBe("to-worker");

    const machineB = new BotMascotEventCoordinator();
    const bEvents = buildBotMascotObservedEvents({
      environmentId: "env_b",
      botId: "bot_b",
      workers: [
        observedWorker({
          environmentId: "env_b",
          botId: "bot_b",
          delegationId: "delegation-b",
        }),
      ],
      actions: [
        dispatchAction({
          actionId: "dispatch-b",
          workerId: "worker-a",
          delegationId: "delegation-b",
        }),
      ],
    });
    const baselineB = machineB.hydrate({
      atMs: 2000,
      bots: [
        {
          environmentId: "env_b",
          botId: "bot_b",
          state: "working",
          activity: "focus",
        },
      ],
      history: bEvents.map((event) => ({ ...event, atMs: 10 })),
    });
    expect(baselineB.static).toBe(true);
    expect(baselineB.starTransfer).toBeNull();
    machineB.dispatch({ ...bEvents[0]!, atMs: 2000 });
    expect(machineB.snapshot(2000).starTransfer).toBeNull();

    const switching = makeCoordinator();
    switching.dispatch(dispatchEvent("d_switch", 100));
    expect(switching.snapshot(100).starTransfer).not.toBeNull();
    const cleared = switching.hydrate({ atMs: 5000, bots: [] });
    expect(cleared.starTransfer).toBeNull();
    expect(cleared.static).toBe(true);
  });

  it("does not let a late dispatch fly a returned star backwards", () => {
    const coordinator = new BotMascotEventCoordinator();
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    const dispatch: BotMascotEvent = {
      kind: "dispatch",
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      refId: "delegation:delegation-a",
      eventId: "dispatch-1",
      status: "accepted",
      partnerBotId: "worker:worker-a",
      atMs: 100,
    };
    const report: BotMascotEvent = {
      kind: "report",
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      refId: "delegation:delegation-a",
      eventId: "report-1",
      outcome: "success",
      confirmed: true,
      partnerBotId: "worker:worker-a",
      atMs: 1200,
    };
    coordinator.dispatch(dispatch);
    expect(coordinator.snapshot(100).starTransfer?.direction).toBe("to-worker");
    coordinator.dispatch(report);
    const returning = coordinator.snapshot(1200);
    expect(returning.starTransfer?.direction).toBe("to-main");
    expect(returning.starTransfer?.startedAtMs).toBe(1200);
    coordinator.dispatch({ ...dispatch, eventId: "dispatch-late-1", atMs: 1300 });
    const duringReturn = coordinator.snapshot(1300);
    expect(duringReturn.starTransfer?.direction).toBe("to-main");
    expect(duringReturn.starTransfer?.startedAtMs).toBe(1200);
    coordinator.dispatch({ ...dispatch, eventId: "dispatch-late-2", atMs: 2500 });
    const afterLanding = coordinator.snapshot(2500);
    expect(afterLanding.starTransfer).toBeNull();
    expect(afterLanding.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.star).toBe("none");
    expect(
      afterLanding.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration,
    ).toBeNull();
    coordinator.dispatch({ ...dispatch, eventId: "dispatch-stale", atMs: 900 });
    expect(coordinator.snapshot(2600).starTransfer).toBeNull();
  });

  it("keeps observed events static under reduced motion and clears live transfers", () => {
    const events = buildBotMascotObservedEvents({
      environmentId: OBSERVED_ENV,
      botId: OBSERVED_BOT,
      workers: [workerA],
      actions: [dispatchAction(), reportAction()],
    });
    expect(events.map((event) => event.kind)).toEqual(["dispatch", "report"]);
    const coordinator = new BotMascotEventCoordinator({ reducedMotion: true });
    coordinator.hydrate({
      atMs: 0,
      bots: [
        {
          environmentId: OBSERVED_ENV,
          botId: OBSERVED_BOT,
          state: "working",
          activity: "focus",
        },
        {
          environmentId: OBSERVED_ENV,
          botId: "worker:worker-a",
          state: "working",
          activity: "focus",
        },
      ],
    });
    coordinator.dispatch({ ...events[0]!, atMs: 100 });
    const outbound = coordinator.snapshot(100);
    expect(outbound.static).toBe(true);
    expect(outbound.starTransfer).toBeNull();
    expect(outbound.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.handoff).toBeNull();
    coordinator.dispatch({ ...events[1]!, atMs: 1200 });
    const returning = coordinator.snapshot(1200);
    expect(returning.static).toBe(true);
    expect(returning.starTransfer).toBeNull();
    expect(returning.bots[botMascotAvatarKey(OBSERVED_ENV, OBSERVED_BOT)]?.celebration).toBeNull();

    const live = makeCoordinator();
    live.dispatch(dispatchEvent("d_reduce_live", 100));
    expect(live.snapshot(100).starTransfer).not.toBeNull();
    live.setReducedMotion(true);
    expect(live.snapshot(100).starTransfer).toBeNull();
    live.dispatch(reportEvent("d_reduce_live", 1200));
    expect(
      live.snapshot(1200).bots[botMascotAvatarKey(COORDINATOR_ENV, COORDINATOR_MAIN)]?.celebration,
    ).toBeNull();
  });
});
