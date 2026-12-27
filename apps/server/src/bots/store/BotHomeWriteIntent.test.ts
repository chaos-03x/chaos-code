import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotHomeWriteIntent from "./BotHomeWriteIntent.ts";

const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });

const seedSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_home_files (
      bot_id TEXT NOT NULL,
      path TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (bot_id, path)
    )
  `;
  yield* sql`
    CREATE TABLE bot_memory_revisions (
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      path TEXT NOT NULL,
      digest TEXT NOT NULL,
      client_request_id TEXT,
      kind TEXT NOT NULL,
      reverted_from_revision INTEGER,
      PRIMARY KEY (bot_id, revision)
    )
  `;
  yield* sql`
    CREATE TABLE bot_changes (
      resource_kind TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      bot_id TEXT,
      version INTEGER NOT NULL,
      deleted INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
});

const readFile = (botId: string, path: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly content: string; readonly revision: number }>`
      SELECT content, revision FROM bot_home_files
      WHERE bot_id = ${botId} AND path = ${path}
      LIMIT 1
    `,
  );

const countRevisions = (botId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM bot_memory_revisions WHERE bot_id = ${botId}
    `,
  ).pipe(Effect.map((rows) => Number(rows[0]?.count ?? 0)));

const writeState = (botId: string, state: BotMemoryState.BotMemoryState) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    BotMemoryState.writeBotMemoryState(sql, botId, state, "2027-01-01T00:00:00.000Z"),
  );

const readState = (botId: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => BotMemoryState.readBotMemoryState(sql, botId));

it.effect(
  "H commit enforces durable forgetting, the tidy-up guard and reservation atomically",
  () =>
    Effect.gen(function* () {
      yield* seedSchema;
      const sql = yield* SqlClient.SqlClient;
      const botId = "bot-h-guard";
      const initial = "# Memory\n- 2026-12-01 deploy secret\n- keep this\n";
      const activeAt = 4_102_444_800_000;
      yield* writeState(
        botId,
        BotMemoryState.recordTidyUpRemovedLines(
          BotMemoryState.addMemoryTombstone(
            BotMemoryState.emptyBotMemoryState(),
            "deploy secret",
            activeAt,
            "forget-1",
          ).state,
          ["- 2026-12-02 tidy removed line"],
          activeAt,
          activeAt,
        ),
      );
      yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
      VALUES (${botId}, 'MEMORY.md', ${initial}, '2027-01-01T00:00:00.000Z', 1)
    `;
      yield* sql`
      INSERT INTO bot_memory_revisions (
        bot_id, revision, content, created_at, path, digest, client_request_id, kind,
        reverted_from_revision
      ) VALUES (
        ${botId}, 1, ${initial}, '2027-01-01T00:00:00.000Z', 'MEMORY.md', 'seed', NULL,
        'write', NULL
      )
    `;
      const stateBefore = yield* readState(botId);

      const forgotten = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-forgotten",
        baseVersion: 1,
        content: "# Memory\n- keep this\n- 2026-12-03 Deploy secret\n",
      });
      assert.equal(forgotten.status, "rejected");
      if (forgotten.status === "rejected") {
        assert.isTrue(forgotten.detail.startsWith("forgotten_fact:"));
      }
      const retriedForgotten = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-forgotten",
        baseVersion: 1,
        content: "# Memory\n- keep this\n- 2026-12-03 Deploy secret\n",
      });
      assert.equal(retriedForgotten.status, "rejected");

      const tidy = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-tidy-readd",
        baseVersion: 1,
        content: "# Memory\n- keep this\n- 2026-12-02 tidy removed line\n",
      });
      assert.equal(tidy.status, "rejected");
      if (tidy.status === "rejected") {
        assert.isTrue(tidy.detail.startsWith("tidy_up_guard:"));
      }

      const reserved = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: BotMemoryState.BOT_MEMORY_STATE_PATH,
        clientRequestId: "write-reserved",
        baseVersion: 0,
        content: "{}",
      });
      assert.equal(reserved.status, "rejected");
      if (reserved.status === "rejected") {
        assert.isTrue(reserved.detail.startsWith("reserved_path:"));
      }

      assert.deepStrictEqual(yield* readFile(botId, "MEMORY.md"), [
        { content: initial, revision: 1 },
      ]);
      assert.equal(yield* countRevisions(botId), 1);
      assert.deepStrictEqual(yield* readState(botId), stateBefore);

      const committed = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-ok",
        baseVersion: 1,
        content: "# Memory\n- keep this\n- fresh fact\n",
      });
      assert.equal(committed.status, "committed");
      if (committed.status === "committed") {
        assert.equal(committed.revision, 2);
        assert.isFalse(committed.replayed);
      }
      const replay = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-ok",
        baseVersion: 1,
        content: "# Memory\n- keep this\n- fresh fact\n",
      });
      assert.deepStrictEqual(
        replay,
        { status: "committed", revision: 2, replayed: true },
        "same clientRequestId replays even with the old baseVersion",
      );
      const stale = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
        botId,
        path: "MEMORY.md",
        clientRequestId: "write-stale",
        baseVersion: 1,
        content: "# Memory\n- stale overwrite\n",
      });
      assert.deepStrictEqual(stale, { status: "conflict", currentVersion: 2 });
      assert.equal(yield* countRevisions(botId), 2);
    }).pipe(Effect.provide(sqliteLayer)),
);

it.effect("H commit allows a fact once its 14-day tidy-up guard has expired", () =>
  Effect.gen(function* () {
    yield* seedSchema;
    const sql = yield* SqlClient.SqlClient;
    const botId = "bot-h-expired";
    const removedLine = "- 2026-12-02 old release fact";
    const expiredAt = -BotMemoryGuard.READD_GUARD_MS * 2;
    yield* writeState(
      botId,
      BotMemoryState.recordTidyUpRemovedLines(
        BotMemoryState.emptyBotMemoryState(),
        [removedLine],
        expiredAt,
        expiredAt,
      ),
    );
    yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
      VALUES (${botId}, 'MEMORY.md', '# Memory\n', '2027-01-01T00:00:00.000Z', 1)
    `;
    yield* sql`
      INSERT INTO bot_memory_revisions (
        bot_id, revision, content, created_at, path, digest, client_request_id, kind,
        reverted_from_revision
      ) VALUES (
        ${botId}, 1, '# Memory\n', '2027-01-01T00:00:00.000Z', 'MEMORY.md', 'seed', NULL,
        'write', NULL
      )
    `;
    const committed = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
      botId,
      path: "MEMORY.md",
      clientRequestId: "write-after-expiry",
      baseVersion: 1,
      content: `# Memory\n${removedLine}\n`,
    });
    assert.equal(committed.status, "committed");
    if (committed.status === "committed") {
      assert.equal(committed.revision, 2);
    }
  }).pipe(Effect.provide(sqliteLayer)),
);
