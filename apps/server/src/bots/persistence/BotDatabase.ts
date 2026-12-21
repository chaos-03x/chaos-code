import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

export const DEFAULT_BOTS_DB_FILENAME = "bots.sqlite";

/** Pure path helper; `layerBotDatabase` resolves the state directory with Effect's `Path` service. */
export const resolveBotsDbPath = (stateDir: string): string => {
  if (stateDir === "" || stateDir === ".") return DEFAULT_BOTS_DB_FILENAME;
  const separator = stateDir.endsWith("/") || stateDir.endsWith("\\") ? "" : "/";
  return `${stateDir}${separator}${DEFAULT_BOTS_DB_FILENAME}`;
};

export class BotDatabaseError extends Schema.TaggedError<BotDatabaseError>()("BotDatabaseError", {
  operation: Schema.String,
  dbPath: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Bot database ${this.operation} failed for ${this.dbPath}: ${this.detail}`;
  }
}

export class BotMigrationError extends Schema.TaggedError<BotMigrationError>()(
  "BotMigrationError",
  {
    version: Schema.Number,
    migrationName: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Bot database migration ${this.version}_${this.migrationName} failed: ${this.detail}`;
  }
}

export class BotDatabaseDisabledError extends Schema.TaggedError<BotDatabaseDisabledError>()(
  "BotDatabaseDisabledError",
  {},
) {
  override get message(): string {
    return "Bot persistence is disabled on this server.";
  }
}

export interface BotMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>;
}

export interface BotDatabaseHealth {
  readonly ok: boolean;
  readonly enabled: boolean;
  readonly dbPath: string | null;
  readonly schemaVersion: number;
  readonly latestMigrationVersion: number;
  readonly journalMode: string | null;
  readonly foreignKeysEnabled: boolean;
}

export class BotDatabase extends Context.Service<
  BotDatabase,
  {
    readonly enabled: boolean;
    readonly stateDir: string | null;
    readonly dbPath: string | null;
    /** Applies pending migrations atomically, returning the versions applied by this call. */
    readonly migrate: Effect.Effect<
      ReadonlyArray<number>,
      BotDatabaseError | BotMigrationError | BotDatabaseDisabledError
    >;
    /** Runs `effect` in a transaction on this database's private SQLite connection. */
    readonly transaction: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      A,
      E | SqlError.SqlError | BotDatabaseError | BotDatabaseDisabledError,
      Exclude<R, SqlClient.SqlClient>
    >;
    readonly health: Effect.Effect<BotDatabaseHealth, BotDatabaseError>;
    /** Closes the underlying SQLite connection. Idempotent. */
    readonly close: Effect.Effect<void>;
  }
>()("t3/bots/persistence/BotDatabase") {}

export const BOT_SCHEMA_MIGRATIONS_V1: BotMigration = {
  version: 1,
  name: "CoreBotTables",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE bots (
        bot_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE bot_session_bindings (
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, session_id)
      )
    `;
    yield* sql`
      CREATE TABLE bot_home_files (
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, path)
      )
    `;
    yield* sql`
      CREATE TABLE bot_memory_revisions (
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, revision)
      )
    `;
  }),
};

export const CORE_BOT_MIGRATIONS: ReadonlyArray<BotMigration> = [BOT_SCHEMA_MIGRATIONS_V1];

const databaseError = (
  operation: string,
  dbPath: string,
  detail: string,
  cause?: unknown,
): BotDatabaseError =>
  new BotDatabaseError({
    operation,
    dbPath,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const migrationError = (
  version: number,
  migrationName: string,
  detail: string,
  cause?: unknown,
): BotMigrationError =>
  new BotMigrationError({
    version,
    migrationName,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const validateMigrations = Effect.fn("BotDatabase.validateMigrations")(function* (
  migrations: ReadonlyArray<BotMigration>,
) {
  let previousVersion = 0;
  const seenNames = new Set<string>();
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      return yield* migrationError(
        migration.version,
        migration.name,
        `Migration version must be a positive integer, got ${migration.version}.`,
      );
    }
    if (migration.version <= previousVersion) {
      return yield* migrationError(
        migration.version,
        migration.name,
        `Migration versions must be strictly increasing; ${migration.version} follows ${previousVersion}.`,
      );
    }
    if (migration.name.trim().length === 0) {
      return yield* migrationError(
        migration.version,
        migration.name,
        "Migration name must not be empty.",
      );
    }
    if (seenNames.has(migration.name)) {
      return yield* migrationError(
        migration.version,
        migration.name,
        `Migration name ${migration.name} is duplicated.`,
      );
    }
    seenNames.add(migration.name);
    previousVersion = migration.version;
  }
});

export const validateBotStateDir = Effect.fn("BotDatabase.validateStateDir")(function* (
  botStateDir: string,
  homeDir: string,
) {
  const path = yield* Path.Path;
  if (botStateDir.trim().length === 0) {
    return yield* databaseError("open", "", "Bot state directory must not be empty.");
  }
  const stateDir = path.resolve(botStateDir);
  const dbPath = path.join(stateDir, DEFAULT_BOTS_DB_FILENAME);
  const userDataDir = path.resolve(homeDir, ".t3", "userdata");
  const relativeToUserData = path.relative(userDataDir, stateDir);
  const insideUserData =
    relativeToUserData === "" ||
    (relativeToUserData !== ".." &&
      !relativeToUserData.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeToUserData));
  if (insideUserData) {
    return yield* databaseError(
      "open",
      dbPath,
      "Refusing to open the bot database inside the T3 userdata directory.",
    );
  }
  return { stateDir, dbPath };
});

const makeBotDatabaseService = Effect.fn("BotDatabase.makeService")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly stateDir: string;
    readonly dbPath: string;
    readonly migrations: ReadonlyArray<BotMigration>;
    readonly closeConnection: Effect.Effect<void>;
  },
) {
  const { stateDir, dbPath, migrations, closeConnection } = options;

  yield* Effect.gen(function* () {
    yield* sql`PRAGMA busy_timeout = 5000;`;
    yield* sql`PRAGMA foreign_keys = ON;`;
    yield* sql`PRAGMA journal_mode = WAL;`;
    yield* sql`PRAGMA synchronous = NORMAL;`;
  }).pipe(
    Effect.mapError((cause) =>
      databaseError("configure", dbPath, "Failed to configure the bot database.", cause),
    ),
  );

  let closed = false;

  const migrate = Effect.fn("BotDatabase.migrate")(function* () {
    if (closed) {
      return yield* databaseError("migrate", dbPath, "The bot database is closed.");
    }
    yield* validateMigrations(migrations);
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )
    `.pipe(
      Effect.mapError((cause) =>
        databaseError("migrate", dbPath, "Failed to ensure the migration table.", cause),
      ),
    );
    const recorded = yield* sql<{ readonly version: number; readonly name: string }>`
      SELECT version, name FROM bot_schema_migrations ORDER BY version
    `.pipe(
      Effect.mapError((cause) =>
        databaseError("migrate", dbPath, "Failed to read migration history.", cause),
      ),
    );
    const providedByVersion = new Map(
      migrations.map((migration) => [migration.version, migration] as const),
    );
    for (const row of recorded) {
      const provided = providedByVersion.get(row.version);
      if (provided === undefined) {
        return yield* migrationError(
          row.version,
          row.name,
          `Recorded migration ${row.version}_${row.name} is not provided by this build.`,
        );
      }
      if (provided.name !== row.name) {
        return yield* migrationError(
          row.version,
          row.name,
          `Recorded migration name ${row.name} does not match provided name ${provided.name}.`,
        );
      }
    }

    let maxRecordedVersion = 0;
    for (const row of recorded) {
      maxRecordedVersion = Math.max(maxRecordedVersion, row.version);
    }
    const recordedVersions = new Set(recorded.map((row) => row.version));
    const applied: Array<number> = [];
    for (const migration of migrations) {
      if (recordedVersions.has(migration.version)) continue;
      if (migration.version < maxRecordedVersion) {
        return yield* migrationError(
          migration.version,
          migration.name,
          `Migration version ${migration.version} is missing before recorded version ${maxRecordedVersion}.`,
        );
      }
      const appliedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* migration.sql;
            yield* sql`
              INSERT INTO bot_schema_migrations (version, name, applied_at)
              VALUES (${migration.version}, ${migration.name}, ${appliedAt})
            `;
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        )
        .pipe(
          Effect.mapError((cause) =>
            migrationError(
              migration.version,
              migration.name,
              "Migration transaction rolled back.",
              cause,
            ),
          ),
        );
      applied.push(migration.version);
    }
    return applied;
  });

  const transaction = Effect.fn("BotDatabase.transaction")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.fn.Return<
    A,
    E | SqlError.SqlError | BotDatabaseError,
    Exclude<R, SqlClient.SqlClient>
  > {
    if (closed) {
      return yield* databaseError("transaction", dbPath, "The bot database is closed.");
    }
    return yield* sql.withTransaction(effect.pipe(Effect.provideService(SqlClient.SqlClient, sql)));
  });

  const health = Effect.fn("BotDatabase.health")(function* () {
    if (closed) {
      return yield* databaseError("health", dbPath, "The bot database is closed.");
    }
    const schemaRows = yield* sql<{ readonly version: number | null }>`
      SELECT MAX(version) AS version FROM bot_schema_migrations
    `.pipe(
      Effect.mapError((cause) =>
        databaseError("health", dbPath, "Failed to read migration state.", cause),
      ),
    );
    const journalRows = yield* sql<{ readonly journal_mode: string }>`PRAGMA journal_mode`.pipe(
      Effect.mapError((cause) =>
        databaseError("health", dbPath, "Failed to read journal mode.", cause),
      ),
    );
    const foreignKeyRows = yield* sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`.pipe(
      Effect.mapError((cause) =>
        databaseError("health", dbPath, "Failed to read foreign-key state.", cause),
      ),
    );
    const schemaVersion = schemaRows[0]?.version ?? 0;
    const journalMode = (journalRows[0]?.journal_mode ?? "").toLowerCase();
    const foreignKeysEnabled = (foreignKeyRows[0]?.foreign_keys ?? 0) === 1;
    const latestMigrationVersion = migrations.at(-1)?.version ?? 0;
    return {
      ok: journalMode === "wal" && foreignKeysEnabled && schemaVersion === latestMigrationVersion,
      enabled: true,
      dbPath,
      schemaVersion,
      latestMigrationVersion,
      journalMode,
      foreignKeysEnabled,
    } satisfies BotDatabaseHealth;
  });

  const close = Effect.fn("BotDatabase.close")(function* () {
    if (closed) return;
    closed = true;
    yield* closeConnection;
  });

  const database = BotDatabase.of({
    enabled: true,
    stateDir,
    dbPath,
    migrate: migrate(),
    transaction,
    health: health(),
    close: close(),
  });

  yield* migrate();
  return database;
});

const makeBotDatabase = Effect.fn("BotDatabase.make")(function* (
  botStateDir: string,
  migrations: ReadonlyArray<BotMigration>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const { stateDir, dbPath } = yield* validateBotStateDir(botStateDir, homeDir);

  yield* fs
    .makeDirectory(path.dirname(dbPath), { recursive: true })
    .pipe(
      Effect.mapError((cause) =>
        databaseError("open", dbPath, "Failed to create the bot state directory.", cause),
      ),
    );

  const dbScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(dbScope, Exit.void));

  const sqliteLayer = NodeSqliteClient.layer({
    filename: dbPath,
    readerWorker: true,
    writerWorker: true,
    spanAttributes: {
      "db.name": path.basename(dbPath),
      "service.name": "t3code-bots",
    },
  });
  const context = yield* Layer.buildWithScope(sqliteLayer, dbScope).pipe(
    Effect.mapError((cause) =>
      databaseError("open", dbPath, "Failed to open the bot database.", cause),
    ),
  );
  const sql = Context.get(context, SqlClient.SqlClient);

  return yield* makeBotDatabaseService(sql, {
    stateDir,
    dbPath,
    migrations,
    closeConnection: Scope.close(dbScope, Exit.void),
  });
});

const disabledDatabase = BotDatabase.of({
  enabled: false,
  stateDir: null,
  dbPath: null,
  migrate: Effect.fail(new BotDatabaseDisabledError()),
  transaction: Effect.fn("BotDatabase.disabledTransaction")(function* <A, E, R>(
    _effect: Effect.Effect<A, E, R>,
  ) {
    return yield* new BotDatabaseDisabledError();
  }),
  health: Effect.succeed({
    ok: false,
    enabled: false,
    dbPath: null,
    schemaVersion: 0,
    latestMigrationVersion: 0,
    journalMode: null,
    foreignKeysEnabled: false,
  }),
  close: Effect.void,
});

/** A layer for servers that disable bot persistence; it opens no files and fails only on use. */
export const layerBotDatabaseDisabled = Layer.succeed(BotDatabase, disabledDatabase);

export const layerBotDatabase = (
  botStateDir: string,
  migrations: ReadonlyArray<BotMigration> = CORE_BOT_MIGRATIONS,
): Layer.Layer<
  BotDatabase,
  BotDatabaseError | BotMigrationError,
  FileSystem.FileSystem | Path.Path
> => Layer.effect(BotDatabase, makeBotDatabase(botStateDir, migrations));

export interface BotDatabaseFromSqlClientOptions {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly migrations?: ReadonlyArray<BotMigration> | undefined;
}

/**
 * Builds the `BotDatabase` service on an existing shared `SqlClient` instead of opening its
 * own connection. The shared client's owner closes it; `BotDatabase.close` is a no-op there.
 */
export const layerBotDatabaseFromSqlClient = (
  options: BotDatabaseFromSqlClientOptions,
): Layer.Layer<BotDatabase, BotDatabaseError | BotMigrationError, SqlClient.SqlClient> =>
  Layer.effect(
    BotDatabase,
    Effect.flatMap(SqlClient.SqlClient, (sql) =>
      makeBotDatabaseService(sql, {
        stateDir: options.stateDir,
        dbPath: options.dbPath,
        migrations: options.migrations ?? CORE_BOT_MIGRATIONS,
        closeConnection: Effect.void,
      }),
    ),
  );

export const runBotTransaction = Effect.fn("BotDatabase.runTransaction")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const database = yield* BotDatabase;
  return yield* database.transaction(effect);
});
