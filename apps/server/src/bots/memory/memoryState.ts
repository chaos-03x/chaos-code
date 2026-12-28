import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  memoryFactDigest,
  READD_GUARD_MS,
  tidyUpRemovalFromLine,
  type TidyUpRemoval,
} from "./memoryGuard.ts";

/** Reserved internal row in bot_home_files; never exported, searchable or writable as memory. */
export const BOT_MEMORY_STATE_PATH = ".chaos-memory-state.json";
const BOT_MEMORY_STATE_VERSION = 1;
const MAX_MEMORY_TOMBSTONES = 256;
const MAX_TIDY_UP_REMOVALS = 512;

export interface MemoryTombstone {
  readonly digest: string;
  readonly at: number;
  readonly requestId?: string | undefined;
}

export interface BotMemoryState {
  readonly version: 1;
  readonly forgotten: ReadonlyArray<MemoryTombstone>;
  readonly tidyUpRemoved: ReadonlyArray<TidyUpRemoval>;
}

const TombstoneSchema = Schema.Struct({
  digest: Schema.String,
  at: Schema.Number,
  requestId: Schema.optionalKey(Schema.String),
});

const TidyUpRemovalSchema = Schema.Struct({
  digest: Schema.String,
  words: Schema.Array(Schema.String),
  at: Schema.Number,
});

const BotMemoryStateSchema = Schema.Struct({
  version: Schema.Literal(BOT_MEMORY_STATE_VERSION),
  forgotten: Schema.Array(TombstoneSchema),
  tidyUpRemoved: Schema.Array(TidyUpRemovalSchema),
});

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(BotMemoryStateSchema));
const encodeState = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const isBotMemoryStatePath = (path: string): boolean => path === BOT_MEMORY_STATE_PATH;

export const hasBotMemoryProtection = (state: BotMemoryState): boolean =>
  state.forgotten.length > 0 || state.tidyUpRemoved.length > 0;

export const emptyBotMemoryState = (): BotMemoryState => ({
  version: BOT_MEMORY_STATE_VERSION,
  forgotten: [],
  tidyUpRemoved: [],
});

/** Serializes normalized state for storage or transfer; it never carries forgotten plaintext. */
export const encodeBotMemoryState = (state: BotMemoryState): string =>
  encodeState(normalizeBotMemoryState(state));

/** Decodes stored or transferred state; null when malformed. */
export const decodeBotMemoryState = (content: string): BotMemoryState | null => {
  const decoded = decodeState(content);
  return decoded._tag === "None" ? null : normalizeBotMemoryState(decoded.value);
};

const normalizeTombstones = (
  tombstones: ReadonlyArray<MemoryTombstone>,
): ReadonlyArray<MemoryTombstone> => {
  const byDigest = new Map<string, MemoryTombstone>();
  for (const tombstone of tombstones) {
    const existing = byDigest.get(tombstone.digest);
    if (existing === undefined) {
      byDigest.set(tombstone.digest, tombstone);
      continue;
    }
    const requestId = existing.requestId ?? tombstone.requestId;
    byDigest.set(tombstone.digest, {
      digest: tombstone.digest,
      at: Math.max(existing.at, tombstone.at),
      ...(requestId === undefined ? {} : { requestId }),
    });
  }
  return [...byDigest.values()]
    .toSorted((left, right) => left.at - right.at)
    .slice(-MAX_MEMORY_TOMBSTONES);
};

const normalizeRemovals = (
  removals: ReadonlyArray<TidyUpRemoval>,
  now?: number | undefined,
): ReadonlyArray<TidyUpRemoval> => {
  const byDigest = new Map<string, TidyUpRemoval>();
  for (const removal of removals) {
    if (now !== undefined && removal.at < now - READD_GUARD_MS) {
      continue;
    }
    const existing = byDigest.get(removal.digest);
    if (existing === undefined || removal.at >= existing.at) {
      byDigest.set(removal.digest, {
        digest: removal.digest,
        words: [...new Set(removal.words)].slice(0, 64),
        at: removal.at,
      });
    }
  }
  return [...byDigest.values()]
    .toSorted((left, right) => left.at - right.at)
    .slice(-MAX_TIDY_UP_REMOVALS);
};

const normalizeBotMemoryState = (
  state: BotMemoryState,
  now?: number | undefined,
): BotMemoryState => ({
  version: BOT_MEMORY_STATE_VERSION,
  forgotten: normalizeTombstones(state.forgotten),
  tidyUpRemoved: normalizeRemovals(state.tidyUpRemoved, now),
});

export const readBotMemoryState = Effect.fn("BotMemoryState.readBotMemoryState")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
): Effect.fn.Return<BotMemoryState, SqlError.SqlError> {
  const rows = yield* sql<{ readonly content: string }>`
    SELECT content
    FROM bot_home_files
    WHERE bot_id = ${botId} AND path = ${BOT_MEMORY_STATE_PATH}
    LIMIT 1
  `;
  const content = rows[0]?.content;
  if (content === undefined || content.trim().length === 0) {
    return emptyBotMemoryState();
  }
  const decoded = decodeState(content);
  if (decoded._tag === "None") {
    return emptyBotMemoryState();
  }
  return normalizeBotMemoryState(decoded.value);
});

export const writeBotMemoryState = Effect.fn("BotMemoryState.writeBotMemoryState")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  state: BotMemoryState,
  updatedAt: string,
): Effect.fn.Return<void, SqlError.SqlError> {
  const content = encodeState(normalizeBotMemoryState(state));
  // Omit revision so the row works on both the V1 scaffold and V2+ stores; it stays 0 and never
  // advances the authoritative Home version or revision history.
  yield* sql`
    INSERT INTO bot_home_files (bot_id, path, content, updated_at)
    VALUES (${botId}, ${BOT_MEMORY_STATE_PATH}, ${content}, ${updatedAt})
    ON CONFLICT(bot_id, path) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at
  `;
});

export const deleteBotMemoryState = Effect.fn("BotMemoryState.deleteBotMemoryState")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
): Effect.fn.Return<void, SqlError.SqlError> {
  yield* sql`
    DELETE FROM bot_home_files
    WHERE bot_id = ${botId} AND path = ${BOT_MEMORY_STATE_PATH}
  `;
});

export const addMemoryTombstone = (
  state: BotMemoryState,
  fact: string,
  at: number,
  requestId?: string | undefined,
): {
  readonly state: BotMemoryState;
  readonly digest: string;
  readonly alreadyForgotten: boolean;
} => {
  const digest = memoryFactDigest(fact);
  const existing = state.forgotten.find((tombstone) => tombstone.digest === digest);
  const request = existing?.requestId ?? requestId;
  const next = normalizeTombstones([
    ...state.forgotten.filter((tombstone) => tombstone.digest !== digest),
    {
      digest,
      at: existing?.at ?? at,
      ...(request === undefined ? {} : { requestId: request }),
    },
  ]);
  return {
    state: {
      ...state,
      forgotten: next,
      // A forgotten fact no longer needs its Tidy-up guard words in durable state.
      tidyUpRemoved: state.tidyUpRemoved.filter((removal) => removal.digest !== digest),
    },
    digest,
    alreadyForgotten: existing !== undefined,
  };
};

export const recordTidyUpRemovedLines = (
  state: BotMemoryState,
  lines: ReadonlyArray<string>,
  at: number,
  now: number = at,
): BotMemoryState => {
  const forgotten = new Set(state.forgotten.map((tombstone) => tombstone.digest));
  const entries = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => tidyUpRemovalFromLine(line, at))
    .filter((removal) => !forgotten.has(removal.digest));
  return {
    ...state,
    tidyUpRemoved: normalizeRemovals([...state.tidyUpRemoved, ...entries], now),
  };
};

const digestsInContent = (content: string): ReadonlySet<string> =>
  new Set(
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => memoryFactDigest(line)),
  );

/** Explicit Undo restores a revision, so tombstones for facts it restores are lifted. */
const clearTombstonesForContent = (
  state: BotMemoryState,
  content: string,
): { readonly state: BotMemoryState; readonly cleared: number } => {
  if (state.forgotten.length === 0) {
    return { state, cleared: 0 };
  }
  const digests = digestsInContent(content);
  const forgotten = state.forgotten.filter((tombstone) => !digests.has(tombstone.digest));
  const cleared = state.forgotten.length - forgotten.length;
  return cleared === 0 ? { state, cleared: 0 } : { state: { ...state, forgotten }, cleared };
};

/** Explicit Undo of a Tidy-up lifts its 14-day readd guard for the lines it restored. */
export const clearTidyUpRemovalsForContent = (
  state: BotMemoryState,
  content: string,
): { readonly state: BotMemoryState; readonly cleared: number } => {
  if (state.tidyUpRemoved.length === 0) {
    return { state, cleared: 0 };
  }
  const digests = digestsInContent(content);
  const tidyUpRemoved = state.tidyUpRemoved.filter((removal) => !digests.has(removal.digest));
  const cleared = state.tidyUpRemoved.length - tidyUpRemoved.length;
  return cleared === 0 ? { state, cleared: 0 } : { state: { ...state, tidyUpRemoved }, cleared };
};

/**
 * An authorized undo restores a revision: tombstones for facts it brings back and 14-day
 * readd guards for lines it restores are both lifted together. Nothing else uses this.
 */
export const clearBotMemoryProtectionForRestoredContent = (
  state: BotMemoryState,
  content: string,
): {
  readonly state: BotMemoryState;
  readonly clearedTombstones: number;
  readonly clearedTidyUpRemovals: number;
} => {
  const tombstones = clearTombstonesForContent(state, content);
  const tidy = clearTidyUpRemovalsForContent(tombstones.state, content);
  return {
    state: tidy.state,
    clearedTombstones: tombstones.cleared,
    clearedTidyUpRemovals: tidy.cleared,
  };
};
