import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "./BotDatabase.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-db-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const botLayer = (
  stateDir: string,
  migrations: ReadonlyArray<BotPersistence.BotMigration> = BotPersistence.CORE_BOT_MIGRATIONS,
) => BotPersistence.layerBotDatabase(stateDir, migrations).pipe(Layer.provide(NodeServices.layer));

const openBotDatabase = <A, E>(
  stateDir: string,
  use: Effect.Effect<A, E, BotPersistence.BotDatabase>,
  migrations: ReadonlyArray<BotPersistence.BotMigration> = BotPersistence.CORE_BOT_MIGRATIONS,
) => use.pipe(Effect.provide(botLayer(stateDir, migrations)));

const insertBot = (botId: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO bots (bot_id, name, created_at, updated_at)
      VALUES (${botId}, ${name}, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `;
  });

const readMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly version: number;
    readonly name: string;
    readonly applied_at: string;
  }>`
    SELECT version, name, applied_at FROM bot_schema_migrations ORDER BY version
  `;
});

const readBots = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly bot_id: string; readonly name: string }>`
    SELECT bot_id, name FROM bots ORDER BY bot_id
  `;
});

it.effect("initializes bots.sqlite in an isolated temp directory", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dbPath = path.join(stateDir, BotPersistence.DEFAULT_BOTS_DB_FILENAME);
      assert.equal(BotPersistence.resolveBotsDbPath(stateDir), dbPath);
      assert.isFalse(yield* fs.exists(dbPath));

      const result = yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const tables = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly name: string }>`
                SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
              `,
            ),
          );
          const health = yield* db.health;
          return {
            dbPath: db.dbPath,
            enabled: db.enabled,
            health,
            tables: tables.map((row) => row.name),
          };
        }),
      );

      assert.isTrue(yield* fs.exists(dbPath));
      assert.equal(result.dbPath, dbPath);
      assert.isTrue(result.enabled);
      assert.isTrue(result.health.ok);
      assert.isTrue(result.health.enabled);
      assert.equal(result.health.schemaVersion, 1);
      assert.equal(result.health.latestMigrationVersion, 1);
      for (const table of [
        "bots",
        "bot_session_bindings",
        "bot_home_files",
        "bot_memory_revisions",
        "bot_schema_migrations",
      ]) {
        assert.include(result.tables, table);
      }
    }),
  ),
);

// §20.3: a read-then-write transaction must not interleave, or `assignHomeSeqForChat` could read
// the same maximum twice. A real conflict must surface as an error, never a silent overwrite.

it.effect("serializes concurrent transactions on its one connection", () =>
  withTempDir((stateDir) =>
    openBotDatabase(
      stateDir,
      Effect.gen(function* () {
        const database = yield* BotPersistence.BotDatabase;
        // The database's private connection is handed back by an empty transaction, exactly as
        // the backup restore does; the test holds no ambient SqlClient of its own.
        const sql = yield* database.transaction(SqlClient.SqlClient);
        yield* sql`
          CREATE TABLE IF NOT EXISTS serial_probe (
            probe_id TEXT PRIMARY KEY,
            sequence INTEGER NOT NULL
          )
        `;
        const append = (probeId: string) =>
          database.transaction(
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly max: number | null }>`
                SELECT MAX(sequence) AS max FROM serial_probe
              `;
              const next = Number(rows[0]?.max ?? 0) + 1;
              // A yield between the read and the write is what would expose a missing lock.
              yield* Effect.yieldNow;
              yield* sql`
                INSERT INTO serial_probe (probe_id, sequence) VALUES (${probeId}, ${next})
              `;
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          );
        yield* Effect.all(
          Array.from({ length: 8 }, (_, index) => append(`probe-${index}`)),
          { concurrency: "unbounded" },
        );
        const rows = yield* sql<{ readonly sequence: number }>`
          SELECT sequence FROM serial_probe ORDER BY sequence
        `;
        // Serialized read-then-write gives every caller its own sequence, exactly once.
        assert.deepStrictEqual(
          rows.map((row) => Number(row.sequence)),
          [1, 2, 3, 4, 5, 6, 7, 8],
        );

        // A real constraint conflict is a visible error, never a silent drop.
        const conflict = yield* Effect.exit(
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (inner) =>
                inner`INSERT INTO serial_probe (probe_id, sequence) VALUES ('probe-0', 99)`,
            ),
          ),
        );
        assert.equal(conflict._tag, "Failure");
        const after = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM serial_probe
        `;
        assert.equal(Number(after[0]?.count ?? 0), 8);
      }),
    ),
  ),
);

it.effect("re-running migrations is idempotent and preserves rows across reopen", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const first = yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(insertBot("bot-1", "First bot"));
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_memory_revisions (bot_id, revision, content, created_at)
                VALUES ('bot-1', 1, 'remembered', '2026-01-01T00:00:00.000Z')
              `,
            ),
          );
          const reapplied = yield* db.migrate;
          assert.deepStrictEqual(reapplied, []);
          const migrations = yield* db.transaction(readMigrations);
          yield* db.close;
          yield* db.close;
          const closedError = yield* Effect.flip(db.health);
          assert.equal(closedError._tag, "BotDatabaseError");
          return migrations;
        }),
      );

      const second = yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const reapplied = yield* db.migrate;
          assert.deepStrictEqual(reapplied, []);
          const bots = yield* db.transaction(readBots);
          const migrations = yield* db.transaction(readMigrations);
          const revisions = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly content: string }>`
                SELECT content FROM bot_memory_revisions ORDER BY revision
              `,
            ),
          );
          return { bots, migrations, revisions };
        }),
      );

      assert.deepStrictEqual(second.bots, [{ bot_id: "bot-1", name: "First bot" }]);
      assert.deepStrictEqual(second.migrations, first);
      assert.deepStrictEqual(second.revisions, [{ content: "remembered" }]);
      assert.lengthOf(second.migrations, 1);
    }),
  ),
);

it.effect("rolls back a failing migration without corrupting prior state", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(insertBot("bot-existing", "Existing"));
        }),
      );

      const failingMigration: BotPersistence.BotMigration = {
        version: 2,
        name: "BrokenV2",
        sql: Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TABLE should_roll_back (value TEXT)`;
          yield* sql`
            INSERT INTO bots (bot_id, name, created_at, updated_at)
            VALUES (
              'bot-rolled-back',
              'Rolled back',
              '2026-01-01T00:00:00.000Z',
              '2026-01-01T00:00:00.000Z'
            )
          `;
          yield* sql`INSERT INTO missing_table (value) VALUES ('boom')`;
        }),
      };

      const error = yield* Effect.scoped(
        Layer.build(botLayer(stateDir, [...BotPersistence.CORE_BOT_MIGRATIONS, failingMigration])),
      ).pipe(Effect.flip);
      assert.equal(error._tag, "BotMigrationError");
      assert.include(error.message, "2_BrokenV2");

      const inspection = yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const rolledBackTables = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly name: string }>`
                SELECT name FROM sqlite_schema
                WHERE type = 'table' AND name = 'should_roll_back'
              `,
            ),
          );
          const bots = yield* db.transaction(readBots);
          const migrations = yield* db.transaction(readMigrations);
          return { rolledBackTables, bots, migrations };
        }),
      );

      assert.deepStrictEqual(inspection.rolledBackTables, []);
      assert.deepStrictEqual(inspection.bots, [{ bot_id: "bot-existing", name: "Existing" }]);
      assert.deepStrictEqual(
        inspection.migrations.map(({ version, name }) => ({ version, name })),
        [{ version: 1, name: "CoreBotTables" }],
      );
    }),
  ),
);

it.effect("enforces foreign keys and enables WAL mode", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const result = yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          const foreignKeyError = yield* db
            .transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`
                  INSERT INTO bot_session_bindings (bot_id, session_id, created_at)
                  VALUES ('missing-bot', 'session-1', '2026-01-01T00:00:00.000Z')
                `,
              ),
            )
            .pipe(Effect.flip);
          yield* db.transaction(insertBot("bot-1", "FK bot"));
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_session_bindings (bot_id, session_id, created_at)
                VALUES ('bot-1', 'session-1', '2026-01-01T00:00:00.000Z')
              `,
            ),
          );
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`DELETE FROM bots WHERE bot_id = 'bot-1'`,
            ),
          );
          const bindings = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly session_id: string }>`
                SELECT session_id FROM bot_session_bindings ORDER BY session_id
              `,
            ),
          );
          return { health, foreignKeyError, bindings };
        }),
      );

      assert.equal(result.health.journalMode, "wal");
      assert.isTrue(result.health.foreignKeysEnabled);
      assert.isTrue(result.health.ok);
      assert.isTrue(SqlError.isSqlError(result.foreignKeyError));
      assert.deepStrictEqual(result.bindings, []);
    }),
  ),
);

it.effect("coexists with a sibling T3 SQLite database without modifying it", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t3DbPath = path.join(stateDir, "statev2.sqlite");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE threads (thread_id TEXT PRIMARY KEY, title TEXT NOT NULL)`;
        yield* sql`
          INSERT INTO threads (thread_id, title) VALUES ('thread-1', 'Chaos thread')
        `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: t3DbPath })));

      const before = yield* fs.readFile(t3DbPath);
      yield* openBotDatabase(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(insertBot("bot-1", "Bot"));
        }),
      );
      const after = yield* fs.readFile(t3DbPath);

      assert.deepStrictEqual(Array.from(after), Array.from(before));
      assert.isTrue(yield* fs.exists(path.join(stateDir, BotPersistence.DEFAULT_BOTS_DB_FILENAME)));
      const t3Rows = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ readonly thread_id: string; readonly title: string }>`
          SELECT thread_id, title FROM threads ORDER BY thread_id
        `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: t3DbPath, readonly: true })));
      assert.deepStrictEqual(t3Rows, [{ thread_id: "thread-1", title: "Chaos thread" }]);
    }),
  ),
);

it.effect("refuses to open inside the T3 userdata directory", () =>
  withTempDir((homeDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataDir = path.join(homeDir, ".t3", "userdata");
      const error = yield* Effect.scoped(Layer.build(botLayer(userDataDir))).pipe(
        Effect.flip,
        Effect.provideService(HostProcess.HomeDirectory, homeDir),
      );
      assert.equal(error._tag, "BotDatabaseError");
      assert.isFalse(
        yield* fs.exists(path.join(userDataDir, BotPersistence.DEFAULT_BOTS_DB_FILENAME)),
      );
    }),
  ),
);

it.effect("disabled layer opens no files and fails operations cleanly", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const result = yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        const health = yield* db.health;
        const transactionError = yield* Effect.flip(
          db.transaction(Effect.flatMap(SqlClient.SqlClient, (sql) => sql`SELECT 1`)),
        );
        const migrateError = yield* Effect.flip(db.migrate);
        yield* db.close;
        return {
          enabled: db.enabled,
          dbPath: db.dbPath,
          health,
          transactionError,
          migrateError,
        };
      }).pipe(Effect.provide(BotPersistence.layerBotDatabaseDisabled));

      assert.isFalse(result.enabled);
      assert.isNull(result.dbPath);
      assert.isFalse(result.health.enabled);
      assert.isFalse(result.health.ok);
      assert.equal(result.transactionError._tag, "BotDatabaseDisabledError");
      assert.equal(result.migrateError._tag, "BotDatabaseDisabledError");
      assert.isFalse(
        yield* fs.exists(path.join(stateDir, BotPersistence.DEFAULT_BOTS_DB_FILENAME)),
      );
    }),
  ),
);
