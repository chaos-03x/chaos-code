import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

/**
 * H's authoritative order of a chat's mirrored history: one monotonic `home_seq` per chat,
 * assigned once and never changed. A placed row is skipped on replay and on re-backfill, so
 * history can neither be renumbered nor duplicated.
 */
export const HOME_ORDER_STATES = ["assigned", "recovered", "late"] as const;
export type HomeOrderState = (typeof HOME_ORDER_STATES)[number];

/**
 * A row is `late` when it arrived after the chat's history had already moved past the instant it
 * reports: the executor produced it earlier, but it reached H last. `home_seq` still appends it in
 * arrival order (assigned sequences are never renumbered), and the flag is what makes the gap
 * visible instead of silently claiming the row's own turn happened after the one before it.
 */
export const HOME_LATE_TOLERANCE_MS = 5_000;

export const HOME_SEQ_ORIGINS = ["arrival", "legacy_backfill"] as const;
export type HomeSeqOrigin = (typeof HOME_SEQ_ORIGINS)[number];

export interface HomeOrderCandidate {
  readonly generation: number;
  readonly environmentId: string;
  readonly threadId: string;
  readonly originEventId: string;
  readonly originSeq: number;
  readonly role: string;
  readonly commandId: string | null;
  readonly occurredAt: string;
}

const ROLE_RANK: Readonly<Record<string, number>> = { user: 0, assistant: 1, tool: 2, system: 3 };

const roleRank = (role: string): number => ROLE_RANK[role] ?? 3;

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

/**
 * Orders one chat's unplaced history deterministically. A turn is a `commandId`; turns run in the
 * earliest time any of their events claims, and inside a turn the question precedes its answer.
 * A row with no command is its own turn. Every remaining tie falls through to a stable id, so equal
 * input always yields equal output and no two runs disagree about where a message belongs.
 */
export const orderHistoryCandidates = (
  candidates: ReadonlyArray<HomeOrderCandidate>,
): ReadonlyArray<HomeOrderCandidate> => {
  const turnKeyOf = (candidate: HomeOrderCandidate): string =>
    candidate.commandId === null || candidate.commandId.length === 0
      ? `\u0000${candidate.originEventId}`
      : candidate.commandId;
  const turnStart = new Map<string, string>();
  for (const candidate of candidates) {
    const key = turnKeyOf(candidate);
    const current = turnStart.get(key);
    if (current === undefined || candidate.occurredAt < current) {
      turnStart.set(key, candidate.occurredAt);
    }
  }
  return [...candidates].sort((left, right) => {
    const leftKey = turnKeyOf(left);
    const rightKey = turnKeyOf(right);
    return (
      compareText(
        turnStart.get(leftKey) ?? left.occurredAt,
        turnStart.get(rightKey) ?? right.occurredAt,
      ) ||
      compareText(leftKey, rightKey) ||
      roleRank(left.role) - roleRank(right.role) ||
      compareText(left.occurredAt, right.occurredAt) ||
      left.originSeq - right.originSeq ||
      compareText(left.originEventId, right.originEventId) ||
      left.generation - right.generation ||
      compareText(left.environmentId, right.environmentId) ||
      compareText(left.threadId, right.threadId)
    );
  });
};

interface UnplacedSegmentRow {
  readonly generation: number;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly origin_event_id: string;
  readonly origin_seq: number;
  readonly role: string;
  readonly command_id: string | null;
  readonly occurred_at: string;
}

export interface AssignHomeSeqResult {
  readonly placed: number;
  readonly firstSeq: number | null;
  /** Rows appended after the chat's history had already moved past them (append-only, marked). */
  readonly late?: number | undefined;
}

/**
 * Appends one chat's not-yet-placed segments after the chat's current maximum. Placed rows are
 * never touched, so an identical replay places nothing and an assigned sequence never moves.
 */
export const assignHomeSeqForChat = Effect.fn("BotHomeHistoryOrder.assignHomeSeqForChat")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly chatId: string;
      readonly state: HomeOrderState;
      readonly origin: HomeSeqOrigin;
      /** `insertion` keeps a live batch in the order the executor reported; `deterministic` sorts. */
      readonly ordering: "insertion" | "deterministic";
    },
  ): Effect.fn.Return<AssignHomeSeqResult, SqlError.SqlError> {
    const unplaced = yield* sql<UnplacedSegmentRow>`
      SELECT generation, environment_id, thread_id, origin_event_id, origin_seq, role,
        command_id, occurred_at
      FROM bot_chat_history_segments
      WHERE chat_id = ${input.chatId} AND home_seq IS NULL
      ORDER BY rowid ASC
    `;
    if (unplaced.length === 0) return { placed: 0, firstSeq: null };
    const existing = yield* sql<{ readonly max_seq: number | null }>`
      SELECT MAX(home_seq) AS max_seq FROM bot_chat_history_segments WHERE chat_id = ${input.chatId}
    `;
    // The newest instant already placed in this chat. A segment that reports an earlier time is
    // arriving after history moved past it, so it is marked late rather than presented as current.
    const placedLatest = yield* sql<{ readonly latest: string | null }>`
      SELECT MAX(occurred_at) AS latest FROM bot_chat_history_segments
      WHERE chat_id = ${input.chatId} AND home_seq IS NOT NULL
    `;
    const placedLatestMillis = Date.parse(placedLatest[0]?.latest ?? "");
    const firstSeq = Number(existing[0]?.max_seq ?? 0) + 1;
    let next = firstSeq;
    const candidates = unplaced.map((row) => ({
      generation: Number(row.generation),
      environmentId: row.environment_id,
      threadId: row.thread_id,
      originEventId: row.origin_event_id,
      originSeq: Number(row.origin_seq),
      role: row.role,
      commandId: row.command_id,
      occurredAt: row.occurred_at,
    }));
    const ordered =
      input.ordering === "insertion" ? candidates : orderHistoryCandidates(candidates);
    let late = 0;
    for (const candidate of ordered) {
      const occurredMillis = Date.parse(candidate.occurredAt);
      const isLate =
        Number.isFinite(placedLatestMillis) &&
        Number.isFinite(occurredMillis) &&
        occurredMillis + HOME_LATE_TOLERANCE_MS < placedLatestMillis;
      if (isLate) late += 1;
      yield* sql`
        UPDATE bot_chat_history_segments
        SET home_seq = ${next}, home_order_state = ${isLate ? "late" : input.state},
          home_seq_origin = ${input.origin}
        WHERE chat_id = ${input.chatId}
          AND generation = ${candidate.generation}
          AND environment_id = ${candidate.environmentId}
          AND thread_id = ${candidate.threadId}
          AND origin_event_id = ${candidate.originEventId}
          AND home_seq IS NULL
      `;
      next += 1;
    }
    return { placed: ordered.length, firstSeq, late };
  },
);

export interface BackfillHomeSeqResult {
  readonly chats: number;
  readonly placed: number;
  readonly skipped: number;
}

/**
 * The one-time backfill for history mirrored before H owned the order, and the resume point for an
 * interrupted run. A chat is marked in `bot_chat_history_migrations` once it is fully placed, so a
 * second run skips it and neither loses history nor renumbers it.
 */
export const backfillHomeSeq = Effect.fn("BotHomeHistoryOrder.backfillHomeSeq")(function* (
  sql: SqlClient.SqlClient,
): Effect.fn.Return<BackfillHomeSeqResult, SqlError.SqlError> {
  const chats = yield* sql<{ readonly chat_id: string }>`
    SELECT DISTINCT chat_id FROM bot_chat_history_segments
  `;
  let placed = 0;
  let count = 0;
  let skipped = 0;
  for (const chat of chats) {
    const done = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id FROM bot_chat_history_migrations WHERE chat_id = ${chat.chat_id} LIMIT 1
    `;
    if (done.length > 0) {
      skipped += 1;
      continue;
    }
    const result = yield* assignHomeSeqForChat(sql, {
      chatId: chat.chat_id,
      state: "recovered",
      origin: "legacy_backfill",
      ordering: "deterministic",
    });
    yield* sql`
      INSERT INTO bot_chat_history_migrations (chat_id, segments, completed_at)
      VALUES (${chat.chat_id}, ${result.placed}, ${DateTime.formatIso(yield* DateTime.now)})
      ON CONFLICT (chat_id) DO UPDATE SET
        segments = bot_chat_history_migrations.segments + excluded.segments,
        completed_at = excluded.completed_at
    `;
    placed += result.placed;
    count += 1;
  }
  return { chats: count, placed, skipped };
});
