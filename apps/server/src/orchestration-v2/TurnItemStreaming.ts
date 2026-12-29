import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

/** Turn item types whose payload schema requires a `streaming` boolean. */
export const STREAMING_TURN_ITEM_TYPES = [
  "assistant_message",
  "reasoning",
  "proposed_plan",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

const STREAMING_TURN_ITEM_TYPE_SET: ReadonlySet<string> = new Set(STREAMING_TURN_ITEM_TYPES);

export const turnItemRequiresStreaming = (type: string): boolean =>
  STREAMING_TURN_ITEM_TYPE_SET.has(type);
