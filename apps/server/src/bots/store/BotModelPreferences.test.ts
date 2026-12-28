import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  BotModelPreferences,
  decodeBotModelPreferencesJson,
  decodeBotModelPreferencesJsonEffect,
  encodeBotModelPreferencesJson,
  encodeBotModelPreferencesJsonSync,
  hasBotModelPreferences,
  mergeBotModelPreferences,
} from "./BotModelPreferences.ts";

const decode = Schema.decodeUnknownEffect(BotModelPreferences);

it.effect(
  "decodes legacy provider/options input to canonical selections and round-trips options JSON",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decode({
        botDefaultModelSelection: {
          provider: "codex",
          model: "gpt-5-codex",
          options: { reasoningEffort: "high", fastMode: true, ignored: "   " },
        },
        workerDefaultModelSelection: null,
      });
      assert.equal(decoded.botDefaultModelSelection?.instanceId, "codex");
      assert.equal(decoded.botDefaultModelSelection?.model, "gpt-5-codex");
      assert.deepStrictEqual(decoded.botDefaultModelSelection?.options, [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ]);
      assert.isNull(decoded.workerDefaultModelSelection);

      const json = yield* encodeBotModelPreferencesJson(decoded);
      assert.equal(typeof json, "string");
      const raw = JSON.parse(json) as Record<string, unknown>;
      assert.deepStrictEqual(raw["botDefaultModelSelection"], {
        instanceId: "codex",
        model: "gpt-5-codex",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: true },
        ],
      });
      assert.isNull(raw["workerDefaultModelSelection"]);

      const decodedAgain = Option.getOrThrow(decodeBotModelPreferencesJson(json));
      assert.deepStrictEqual(decodedAgain, decoded);
      const decodedEffect = yield* decodeBotModelPreferencesJsonEffect(json);
      assert.deepStrictEqual(decodedEffect, decoded);
      assert.equal(encodeBotModelPreferencesJsonSync(decoded), json);
    }),
);

it.effect("distinguishes absent Bot keys from explicit nulls and merges independent fields", () =>
  Effect.gen(function* () {
    const botSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    } as const;
    const workerSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-6",
    } as const;

    const absent = yield* encodeBotModelPreferencesJson({});
    assert.equal(absent, "{}");
    assert.isFalse(hasBotModelPreferences({}));

    const explicitDefault = yield* encodeBotModelPreferencesJson({
      botDefaultModelSelection: null,
    });
    assert.deepStrictEqual(JSON.parse(explicitDefault), { botDefaultModelSelection: null });
    assert.isTrue(hasBotModelPreferences({ botDefaultModelSelection: null }));
    assert.deepStrictEqual(Option.getOrThrow(decodeBotModelPreferencesJson(explicitDefault)), {
      botDefaultModelSelection: null,
    });

    const untouchedBot = mergeBotModelPreferences(
      { botDefaultModelSelection: botSelection },
      { workerDefaultModelSelection: workerSelection },
    );
    assert.deepStrictEqual(untouchedBot, {
      botDefaultModelSelection: botSelection,
      workerDefaultModelSelection: workerSelection,
    });

    const clearedWorker = mergeBotModelPreferences(untouchedBot, {
      workerDefaultModelSelection: null,
    });
    assert.deepStrictEqual(clearedWorker, {
      botDefaultModelSelection: botSelection,
      workerDefaultModelSelection: null,
    });

    const resetBot = mergeBotModelPreferences(clearedWorker, {
      botDefaultModelSelection: null,
    });
    assert.deepStrictEqual(resetBot, {
      botDefaultModelSelection: null,
      workerDefaultModelSelection: null,
    });
    assert.deepStrictEqual(mergeBotModelPreferences({}, { botDefaultModelSelection: null }), {
      botDefaultModelSelection: null,
    });
  }),
);

it.effect("rejects invalid model selections and stored JSON through the Effect schemas", () =>
  Effect.gen(function* () {
    const invalidInput = yield* Effect.flip(
      decode({
        botDefaultModelSelection: { instanceId: "codex", model: "   " },
      }),
    );
    assert.equal(invalidInput._tag, "SchemaError");

    const invalidOptions = yield* Effect.flip(
      decode({
        workerDefaultModelSelection: {
          instanceId: "codex",
          model: "gpt-5-codex",
          options: [{ id: "reasoningEffort", value: { nested: true } }],
        },
      }),
    );
    assert.equal(invalidOptions._tag, "SchemaError");

    assert.isTrue(Option.isNone(decodeBotModelPreferencesJson("not json")));
    assert.isTrue(
      Option.isNone(
        decodeBotModelPreferencesJson(
          JSON.stringify({ botDefaultModelSelection: { instanceId: "", model: "gpt-5-codex" } }),
        ),
      ),
    );
    const storedFailure = yield* Effect.flip(decodeBotModelPreferencesJsonEffect('{"bot":'));
    assert.equal(storedFailure._tag, "SchemaError");
  }),
);
