import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { memoryFactDigest } from "./memoryGuard.ts";
import {
  BOT_MEMORY_STATE_PATH,
  addMemoryTombstone,
  emptyBotMemoryState,
  readBotMemoryState,
  recordTidyUpRemovedLines,
  writeBotMemoryState,
} from "./memoryState.ts";

const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });

it.effect("durably stores only fingerprint tombstones and prunes tidy-up removals", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE bot_home_files (
        bot_id TEXT NOT NULL,
        path TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, path)
      )
    `;
    const fact = "secret deployment passphrase";
    const added = addMemoryTombstone(emptyBotMemoryState(), fact, 1000, "req-1");
    const state = recordTidyUpRemovedLines(
      added.state,
      ["- 2026-11-01 old release note"],
      1000,
      1000,
    );
    yield* writeBotMemoryState(sql, "bot-1", state, "2027-01-01T00:00:00.000Z");
    const stored = yield* sql<{ readonly content: string }>`
      SELECT content FROM bot_home_files
      WHERE bot_id = 'bot-1' AND path = ${BOT_MEMORY_STATE_PATH}
    `;
    assert.isDefined(stored[0]);
    assert.notInclude(stored[0]?.content ?? "", fact);
    assert.include(stored[0]?.content ?? "", memoryFactDigest(fact));
    const read = yield* readBotMemoryState(sql, "bot-1");
    assert.deepStrictEqual(read, state);
    assert.deepStrictEqual(yield* readBotMemoryState(sql, "bot-2"), emptyBotMemoryState());
  }).pipe(Effect.provide(sqliteLayer)),
);
