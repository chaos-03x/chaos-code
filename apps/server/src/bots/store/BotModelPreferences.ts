import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Schema from "effect/Schema";

/**
 * Persisted Bot/Worker model defaults. Keys are independent and exact-optional: an absent
 * `botDefaultModelSelection` is an old/unconfigured row that still resolves from legacy Home
 * metadata, while explicit `null` means "use the server default". Worker absence and null both
 * inherit, but keeping the explicit null lets a caller clear it without touching the Bot key.
 */
export const BotModelPreferences = Schema.Struct({
  botDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  workerDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
});
export type BotModelPreferences = typeof BotModelPreferences.Type;

const BotModelPreferencesJson = Schema.fromJsonString(BotModelPreferences);

export const decodeBotModelPreferencesJson = Schema.decodeUnknownOption(BotModelPreferencesJson);
export const decodeBotModelPreferencesJsonEffect =
  Schema.decodeUnknownEffect(BotModelPreferencesJson);
export const encodeBotModelPreferencesJson = Schema.encodeEffect(BotModelPreferencesJson);
export const encodeBotModelPreferencesJsonSync = Schema.encodeSync(BotModelPreferencesJson);

export const hasBotModelPreferences = (preferences: BotModelPreferences): boolean =>
  preferences.botDefaultModelSelection !== undefined ||
  preferences.workerDefaultModelSelection !== undefined;

/** Applies only the keys present on `patch`; an absent key keeps the existing value or absence. */
export const mergeBotModelPreferences = (
  current: BotModelPreferences,
  patch: BotModelPreferences,
): BotModelPreferences => {
  const merged: {
    botDefaultModelSelection?: ModelSelection | null;
    workerDefaultModelSelection?: ModelSelection | null;
  } = {};
  if (current.botDefaultModelSelection !== undefined) {
    merged.botDefaultModelSelection = current.botDefaultModelSelection;
  }
  if (current.workerDefaultModelSelection !== undefined) {
    merged.workerDefaultModelSelection = current.workerDefaultModelSelection;
  }
  if (patch.botDefaultModelSelection !== undefined) {
    merged.botDefaultModelSelection = patch.botDefaultModelSelection;
  }
  if (patch.workerDefaultModelSelection !== undefined) {
    merged.workerDefaultModelSelection = patch.workerDefaultModelSelection;
  }
  return merged;
};
