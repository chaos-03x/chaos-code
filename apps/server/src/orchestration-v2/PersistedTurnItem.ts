import { OrchestrationV2TurnItemJson } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { turnItemRequiresStreaming } from "./TurnItemStreaming.ts";

// Older imported T3 rows can lack `streaming` on settled items. Default it only for those
// reads; every adapted payload still passes the strict schema, and all others are unchanged.
const SETTLED_TURN_ITEM_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const adaptPersistedTurnItemValue = (parsed: unknown): unknown => {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return parsed;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.type !== "string" ||
    !turnItemRequiresStreaming(record.type) ||
    Object.hasOwn(record, "streaming") ||
    typeof record.status !== "string" ||
    !SETTLED_TURN_ITEM_STATUSES.has(record.status)
  ) {
    return parsed;
  }
  return { ...record, streaming: false };
};
const decodePersistedTurnItemJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
const decodePersistedTurnItemValue = Schema.decodeUnknownEffect(OrchestrationV2TurnItemJson);
const decodePersistedTurnItemJsonSync = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);
const decodePersistedTurnItemValueSync = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);
export const decodePersistedTurnItemPayload = (payloadJson: string | undefined) =>
  decodePersistedTurnItemJson(payloadJson).pipe(
    Effect.map(adaptPersistedTurnItemValue),
    Effect.flatMap(decodePersistedTurnItemValue),
  );
export const decodePersistedTurnItemPayloadSync = (payloadJson: string | undefined) =>
  decodePersistedTurnItemValueSync(
    adaptPersistedTurnItemValue(decodePersistedTurnItemJsonSync(payloadJson)),
  );
