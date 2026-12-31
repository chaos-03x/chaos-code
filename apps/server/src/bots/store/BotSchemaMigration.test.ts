// oxlint-disable effecttsgo/node-builtin-import -- fixtures compare authoritative content against a stored snapshot SHA-256 digest.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "./BotSchema.ts";

/**
 * Real-SQLite fixtures for the v3 migration. Every database lives in a temp directory; nothing
 * here touches `~/.t3/userdata` or an existing install.
 */

const LEGACY_V2_MIGRATIONS = [
  ...BotPersistence.CORE_BOT_MIGRATIONS,
  ...BotSchema.BOT_V2_MIGRATIONS,
];

const LEGACY_V3_MIGRATIONS = [...LEGACY_V2_MIGRATIONS, ...BotSchema.BOT_V3_MIGRATIONS];

const LEGACY_V4_MIGRATIONS = [...LEGACY_V3_MIGRATIONS, ...BotSchema.BOT_V4_MIGRATIONS];

const LEGACY_V5_MIGRATIONS = [...LEGACY_V4_MIGRATIONS, ...BotSchema.BOT_V5_MIGRATIONS];

/** Everything up to V8: the store a real install has the moment before V9 runs. */
const BOT_FULL_MIGRATIONS_BEFORE_V9 = [
  ...BotPersistence.CORE_BOT_MIGRATIONS,
  ...BotSchema.BOT_V2_MIGRATIONS,
  ...BotSchema.BOT_V3_MIGRATIONS,
  ...BotSchema.BOT_V4_MIGRATIONS,
  ...BotSchema.BOT_V5_MIGRATIONS,
  ...BotSchema.BOT_V6_MIGRATIONS,
  ...BotSchema.BOT_V7_MIGRATIONS,
  ...BotSchema.BOT_V8_MIGRATIONS,
];

/** Everything up to V10: the store immediately before model preferences are added. */
const BOT_FULL_MIGRATIONS_BEFORE_V11 = [
  ...BOT_FULL_MIGRATIONS_BEFORE_V9,
  ...BotSchema.BOT_V9_MIGRATIONS,
  ...BotSchema.BOT_V10_MIGRATIONS,
];

/** Everything up to V12: the store immediately before generic Bot webhooks are added. */
const BOT_FULL_MIGRATIONS_BEFORE_V13 = [
  ...BOT_FULL_MIGRATIONS_BEFORE_V11,
  ...BotSchema.BOT_V11_MIGRATIONS,
  ...BotSchema.BOT_V12_MIGRATIONS,
];

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-migration-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const openWith = <A, E>(
  stateDir: string,
  migrations: ReadonlyArray<BotPersistence.BotMigration>,
  use: Effect.Effect<A, E, BotPersistence.BotDatabase>,
) =>
  use.pipe(
    Effect.provide(
      BotPersistence.layerBotDatabase(stateDir, migrations).pipe(Layer.provide(NodeServices.layer)),
    ),
  );

const sqlRows = <Row extends object>(
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<unknown>
) => Effect.flatMap(SqlClient.SqlClient, (sql) => sql<Row>(strings, ...values));

const integrityCheck = Effect.gen(function* () {
  const integrity = yield* sqlRows<{ readonly integrity_check: string }>`PRAGMA integrity_check`;
  const foreignKeys = yield* sqlRows<{
    readonly table: string;
    readonly rowid: number;
    readonly parent: string;
  }>`PRAGMA foreign_key_check`;
  return { integrity: integrity.map((row) => row.integrity_check), foreignKeys };
});

const tableNames = Effect.gen(function* () {
  const rows = yield* sqlRows<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
  `;
  return rows.map((row) => row.name);
});

const columnNames = (table: string) =>
  sqlRows<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table}) ORDER BY name
  `.pipe(Effect.map((rows) => rows.map((row) => row.name)));

const sha256Hex = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const seedLegacyBot = (botId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO bots (bot_id, name, created_at, updated_at)
      VALUES (${botId}, 'Legacy Bot', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO chats (chat_id, bot_id, kind, title, created_at, updated_at)
      VALUES (
        ${`${botId}-home`},
        ${botId},
        'home',
        'Home',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z'
      )
    `;
  });

it.effect("upgrades a fresh database to v6 and reopens idempotently", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const first = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return {
            health: yield* db.health,
            migrations: yield* db.transaction(
              sqlRows<{ readonly version: number; readonly name: string }>`
                SELECT version, name FROM bot_schema_migrations ORDER BY version
              `,
            ),
            tables: yield* db.transaction(tableNames),
            prWatchEventPk: yield* db.transaction(
              sqlRows<{ readonly name: string }>`
                SELECT name FROM pragma_table_info('bot_pr_watch_events')
                WHERE pk > 0
                ORDER BY pk
              `.pipe(Effect.map((rows) => rows.map((row) => row.name))),
            ),
            automationRunColumns: yield* db.transaction(columnNames("bot_automation_runs")),
            checks: yield* db.transaction(integrityCheck),
            reapplied: yield* db.migrate,
          };
        }),
      );

      assert.isTrue(first.health.ok);
      assert.equal(first.health.schemaVersion, 13);
      assert.equal(first.health.latestMigrationVersion, 13);
      assert.deepStrictEqual(first.reapplied, []);
      assert.deepStrictEqual(first.migrations, [
        { version: 1, name: "CoreBotTables" },
        { version: 2, name: "UnifiedBotTables" },
        { version: 3, name: "CoreV2AuthoritativeSchema" },
        { version: 4, name: "PerBotPrWatchEventsAndAutomationState" },
        { version: 5, name: "BotRunOutcomesAndGroupMemberChats" },
        { version: 6, name: "BotFoldersAndOrder" },
        { version: 7, name: "BotCoordinatorActiveSwitch" },
        { version: 8, name: "BotSingleWriterHistoryOrder" },
        { version: 9, name: "BotRunOutcomeSettlement" },
        { version: 10, name: "BotFirstGreetingAndTidyCursor" },
        { version: 11, name: "BotModelPreferences" },
        { version: 12, name: "BotItemReassignment" },
        { version: 13, name: "BotWebhooks" },
      ]);
      assert.deepStrictEqual(first.prWatchEventPk, ["bot_id", "pr_key", "head_sha", "event_kind"]);
      for (const column of [
        "native_environment_id",
        "native_thread_id",
        "native_run_id",
        "native_command_id",
        "native_user_message_id",
        "execution_status",
      ]) {
        assert.include(first.automationRunColumns, column);
      }
      assert.deepStrictEqual(first.checks.integrity, ["ok"]);
      assert.deepStrictEqual(first.checks.foreignKeys, []);

      for (const table of [
        "bot_requests",
        "chat_bindings",
        "bot_changes",
        "bot_home_conflicts",
        "bot_thread_control",
        "bot_queued_command_guards",
        "bot_thread_observer_cursor",
        "bot_outbox_actions",
        "bot_coordinator_state",
        "bot_switch_log",
        "bot_approvals",
        "bot_inflight_actions",
        "bot_dispatches",
        "bot_home_snapshot_state",
        "bot_home_snapshot_files",
        "bot_handoffs",
        "bot_workers",
        "bot_automation_runs",
        "bot_automation_suggestions",
        "bot_pr_watch_events",
        "bot_proactive_settings",
        "bot_automation_bot_pause_watermarks",
        "bot_look_around_state",
        "bot_groups",
        "bot_group_members",
        "bot_group_threads",
        "bot_group_messages",
        "bot_group_turn_state",
        "bot_connector_inbound_events",
        "bot_connector_outbound_intents",
        "bot_connector_cursors",
        "bot_pr_watches",
        "bot_pr_watch_deliveries",
        "bot_run_outcomes",
        "bot_group_member_chats",
        "bot_folders",
        "bot_webhooks",
        "bot_webhook_deliveries",
      ]) {
        assert.include(first.tables, table);
      }
      assert.notInclude(first.tables, "automation_runs");

      const second = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return {
            health: yield* db.health,
            reapplied: yield* db.migrate,
            checks: yield* db.transaction(integrityCheck),
          };
        }),
      );
      assert.deepStrictEqual(second.reapplied, []);
      assert.isTrue(second.health.ok);
      assert.deepStrictEqual(second.checks.integrity, ["ok"]);
      assert.deepStrictEqual(second.checks.foreignKeys, []);
    }),
  ),
);

it.effect("upgrades a v2 database and folds legacy automation_runs into bot_automation_runs", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openWith(
        stateDir,
        LEGACY_V2_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          assert.equal(health.schemaVersion, 2);
          yield* db.transaction(seedLegacyBot("bot-legacy"));
          yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                INSERT INTO automations (
                  automation_id, bot_id, chat_id, name, schedule, time_zone, created_at, updated_at
                ) VALUES (
                  'automation-legacy', 'bot-legacy', 'bot-legacy-home', 'Morning',
                  '0 9 * * *', 'UTC', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                )
              `;
              yield* sql`
                INSERT INTO automation_runs (
                  run_id, automation_id, bot_id, chat_id, bot_epoch, status,
                  scheduled_for, created_at, updated_at
                ) VALUES (
                  'run-legacy', 'automation-legacy', 'bot-legacy', 'bot-legacy-home', 4,
                  'completed', '2026-01-02T09:00:00.000Z',
                  '2026-01-02T09:00:00.000Z', '2026-01-02T09:05:00.000Z'
                )
              `;
              yield* sql`
                INSERT INTO connector_accounts (
                  account_id, bot_id, platform, external_account_id, display_name,
                  status, config_json, created_at, updated_at
                ) VALUES (
                  'account-legacy', 'bot-legacy', 'telegram', 'tg-1', 'Legacy Telegram',
                  'paired', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                )
              `;
            }),
          );
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const runs = yield* db.transaction(
            sqlRows<{
              readonly run_id: string;
              readonly bot_id: string;
              readonly status: string;
              readonly scheduled_for: string;
              readonly execution_chat_id: string | null;
              readonly epoch: number;
            }>`
              SELECT run_id, bot_id, status, scheduled_for, execution_chat_id, epoch
              FROM bot_automation_runs
            `,
          );
          const tables = yield* db.transaction(tableNames);
          const checks = yield* db.transaction(integrityCheck);
          const accountStatuses = yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                UPDATE connector_accounts SET status = 'configured' WHERE account_id = 'account-legacy'
              `;
              yield* sql`
                UPDATE connector_accounts SET status = 'disconnected' WHERE account_id = 'account-legacy'
              `;
              return yield* sql<{ readonly account_id: string; readonly status: string }>`
                SELECT account_id, status FROM connector_accounts ORDER BY account_id
              `;
            }),
          );
          const columns = yield* db.transaction(columnNames("connector_accounts"));
          return { runs, tables, checks, accountStatuses, columns, health: yield* db.health };
        }),
      );

      assert.isTrue(upgraded.health.ok);
      assert.equal(upgraded.health.schemaVersion, 13);
      assert.notInclude(upgraded.tables, "automation_runs");
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
      assert.deepStrictEqual(upgraded.runs, [
        {
          run_id: "run-legacy",
          bot_id: "bot-legacy",
          status: "completed",
          scheduled_for: "2026-01-02T09:00:00.000Z",
          execution_chat_id: "bot-legacy-home",
          epoch: 4,
        },
      ]);
      assert.deepStrictEqual(upgraded.accountStatuses, [
        { account_id: "account-legacy", status: "disconnected" },
      ]);
      assert.include(upgraded.columns, "bot_id");
      assert.include(upgraded.columns, "revoked_at");
    }),
  ),
);

it.effect("marks placeholder session bindings needs_rebuild instead of promoting them", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openWith(
        stateDir,
        LEGACY_V2_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(seedLegacyBot("bot-bindings"));
          yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const createdAt = "2026-01-01T00:00:00.000Z";
              yield* sql`
                INSERT INTO bot_session_bindings (
                  bot_id, session_id, created_at, environment_id, thread_id,
                  provider_instance_id, provider_session_id, epoch
                ) VALUES
                  ('bot-bindings', 'pending:abc', ${createdAt}, 'env-1', 'thread-pending', '', '', 1),
                  ('bot-bindings', 'session-blank', ${createdAt}, 'env-1', 'thread-blank', 'codex', '', 1),
                  ('bot-bindings', 'session-pending-word', ${createdAt}, 'env-1', 'thread-word', 'codex', 'pending', 1),
                  ('bot-bindings', 'session-no-env', ${createdAt}, '', 'thread-no-env', 'codex', 'provider-session-9', 1),
                  ('bot-bindings', 'session-good', ${createdAt}, 'env-1', 'thread-good', 'codex', 'provider-session-1', 1)
              `;
            }),
          );
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const rows = yield* db.transaction(
            sqlRows<{
              readonly thread_id: string;
              readonly provider_session_id: string;
              readonly status: string;
              readonly binding_id: string;
              readonly role_kind: string;
              readonly updated_at: string | null;
            }>`
              SELECT thread_id, provider_session_id, status, binding_id, role_kind, updated_at
              FROM bot_session_bindings
              ORDER BY thread_id
            `,
          );
          return { rows, checks: yield* db.transaction(integrityCheck) };
        }),
      );

      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      const statuses = new Map(upgraded.rows.map((row) => [row.thread_id, row.status]));
      for (const threadId of [
        "thread-pending",
        "thread-blank",
        "thread-word",
        "thread-no-env",
        "thread-good",
      ]) {
        assert.equal(statuses.get(threadId), "needs_rebuild");
      }
      // No placeholder became a session: blank identities stay blank rather than being copied
      // from `session_id`, and the literal `pending` marker is left as the evidence it is.
      const byThread = new Map(upgraded.rows.map((row) => [row.thread_id, row]));
      assert.equal(byThread.get("thread-pending")?.provider_session_id, "");
      assert.equal(byThread.get("thread-blank")?.provider_session_id, "");
      assert.equal(byThread.get("thread-good")?.provider_session_id, "provider-session-1");
      assert.isNotNull(upgraded.rows[0]?.updated_at);
      assert.equal(upgraded.rows[0]?.role_kind, "conversation");
    }),
  ),
);

it.effect(
  "keeps a fully identified binding active and records divergent Home content as a conflict",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* openWith(
          stateDir,
          LEGACY_V2_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            yield* db.transaction(seedLegacyBot("bot-home"));
            yield* db.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const createdAt = "2026-01-01T00:00:00.000Z";
                // A partially migrated install already carries the binding id column; the row below
                // is complete evidence, so v3 must leave it active instead of demanding a rebuild.
                yield* sql`
                ALTER TABLE bot_session_bindings ADD COLUMN binding_id TEXT NOT NULL DEFAULT ''
              `;
                yield* sql`
                INSERT INTO bot_session_bindings (
                  bot_id, session_id, created_at, environment_id, thread_id,
                  provider_instance_id, provider_session_id, epoch, binding_id
                ) VALUES (
                  'bot-home', 'session-ready', ${createdAt}, 'env-1', 'thread-ready',
                  'codex', 'provider-session-7', 1, 'binding-ready'
                )
              `;
                yield* sql`
                INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
                VALUES
                  ('bot-home', 'SOUL.md', 'authoritative soul', ${createdAt}, 3),
                  ('bot-home', 'MEMORY.md', 'same on both sides', ${createdAt}, 2)
              `;
                yield* sql`
                CREATE TABLE IF NOT EXISTS bot_home_snapshot_files (
                  bot_id TEXT NOT NULL,
                  path TEXT NOT NULL,
                  revision INTEGER NOT NULL,
                  sha256 TEXT NOT NULL,
                  bytes INTEGER NOT NULL,
                  updated_at TEXT NOT NULL,
                  PRIMARY KEY (bot_id, path)
                )
              `;
                yield* sql`
                INSERT INTO bot_home_snapshot_files (bot_id, path, revision, sha256, bytes, updated_at)
                VALUES
                  ('bot-home', 'SOUL.md', 4, ${sha256Hex("snapshot soul")}, 13, ${createdAt}),
                  ('bot-home', 'MEMORY.md', 2, ${sha256Hex("same on both sides")}, 19, ${createdAt})
              `;
              }),
            );
          }),
        );

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            const conflicts = yield* db.transaction(
              sqlRows<{
                readonly bot_id: string;
                readonly path: string;
                readonly authoritative_revision: number;
                readonly authoritative_sha256: string;
                readonly authoritative_source: string;
                readonly snapshot_revision: number;
                readonly snapshot_sha256: string;
                readonly snapshot_source: string;
                readonly resolved: number;
              }>`
              SELECT
                bot_id, path, authoritative_revision, authoritative_sha256, authoritative_source,
                snapshot_revision, snapshot_sha256, snapshot_source, resolved
              FROM bot_home_conflicts
              ORDER BY path
            `,
            );
            const homeFiles = yield* db.transaction(
              sqlRows<{
                readonly path: string;
                readonly content: string;
                readonly revision: number;
              }>`
              SELECT path, content, revision FROM bot_home_files ORDER BY path
            `,
            );
            const bindings = yield* db.transaction(
              sqlRows<{ readonly status: string; readonly binding_id: string }>`
              SELECT status, binding_id FROM bot_session_bindings
            `,
            );
            return {
              conflicts,
              homeFiles,
              bindings,
              checks: yield* db.transaction(integrityCheck),
            };
          }),
        );

        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        assert.deepStrictEqual(upgraded.conflicts, [
          {
            bot_id: "bot-home",
            path: "SOUL.md",
            authoritative_revision: 3,
            authoritative_sha256: sha256Hex("authoritative soul"),
            authoritative_source: "bot_home_files",
            snapshot_revision: 4,
            snapshot_sha256: sha256Hex("snapshot soul"),
            snapshot_source: "bot_home_snapshot_files",
            resolved: 0,
          },
        ]);
        // Neither side is clobbered: the authoritative row keeps its content and revision.
        assert.deepStrictEqual(upgraded.homeFiles, [
          { path: "MEMORY.md", content: "same on both sides", revision: 2 },
          { path: "SOUL.md", content: "authoritative soul", revision: 3 },
        ]);
        assert.deepStrictEqual(upgraded.bindings, [
          { status: "active", binding_id: "binding-ready" },
        ]);
      }),
    ),
);

it.effect("enforces request, chat binding and change feed uniqueness", () =>
  withTempDir((stateDir) =>
    openWith(
      stateDir,
      BotSchema.BOT_FULL_MIGRATIONS,
      Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        const result = yield* db.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const now = "2026-01-01T00:00:00.000Z";
            yield* sql`
              INSERT INTO bots (bot_id, name, created_at, updated_at)
              VALUES ('bot-u', 'Unique Bot', ${now}, ${now})
            `;
            yield* sql`
              INSERT INTO chats (chat_id, bot_id, kind, created_at, updated_at)
              VALUES
                ('chat-1', 'bot-u', 'home', ${now}, ${now}),
                ('chat-2', 'bot-u', 'side', ${now}, ${now})
            `;
            yield* sql`
              INSERT INTO bot_requests (
                caller_namespace, operation, client_request_id, payload_digest,
                created_at, updated_at
              ) VALUES ('desktop', 'bots.create', 'req-1', 'digest-1', ${now}, ${now})
            `;
            const duplicateRequest = yield* Effect.flip(
              sql`
                INSERT INTO bot_requests (
                  caller_namespace, operation, client_request_id, payload_digest,
                  created_at, updated_at
                ) VALUES ('desktop', 'bots.create', 'req-1', 'digest-2', ${now}, ${now})
              `.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            );
            yield* sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                is_current, created_at, updated_at
              ) VALUES ('chat-1', 1, 'bot-u', 'env-1', 'thread-a', 'ready', 1, ${now}, ${now})
            `;
            const secondCurrentForChat = yield* Effect.flip(
              sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status,
                  is_current, created_at, updated_at
                ) VALUES ('chat-1', 2, 'bot-u', 'env-1', 'thread-b', 'ready', 1, ${now}, ${now})
              `.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            );
            const secondCurrentForThread = yield* Effect.flip(
              sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status,
                  is_current, created_at, updated_at
                ) VALUES ('chat-2', 1, 'bot-u', 'env-1', 'thread-a', 'ready', 1, ${now}, ${now})
              `.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            );
            // A superseded generation may share the thread, and non-current rows are unconstrained.
            yield* sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                is_current, created_at, updated_at
              ) VALUES
                ('chat-1', 2, 'bot-u', 'env-1', 'thread-b', 'preparing', 0, ${now}, ${now}),
                ('chat-2', 1, 'bot-u', 'env-1', 'thread-a', 'preparing', 0, ${now}, ${now})
            `;
            yield* sql`
              INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, created_at)
              VALUES ('bot', 'bot-u', 'bot-u', 1, ${now}), ('bot', 'bot-u', 'bot-u', 2, ${now})
            `;
            const sequences = yield* sql<{ readonly seq: number }>`
              SELECT seq FROM bot_changes ORDER BY seq
            `;
            return { duplicateRequest, secondCurrentForChat, secondCurrentForThread, sequences };
          }),
        );

        assert.equal(result.duplicateRequest._tag, "SqlError");
        assert.equal(result.secondCurrentForChat._tag, "SqlError");
        assert.equal(result.secondCurrentForThread._tag, "SqlError");
        assert.deepStrictEqual(
          result.sequences.map((row) => Number(row.seq)),
          [1, 2],
        );
        const checks = yield* db.transaction(integrityCheck);
        assert.deepStrictEqual(checks.integrity, ["ok"]);
        assert.deepStrictEqual(checks.foreignKeys, []);
      }),
    ),
  ),
);

it.effect(
  "completes a database whose module schemas ran before the v3 migration was recorded",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        // Older builds created runtime tables lazily from each module and left some of them out of
        // `bot_schema_migrations`. A guard table without `environment_id` reproduces the shape the
        // pre-v3 ThreadControlStore could leave behind.
        yield* openWith(
          stateDir,
          LEGACY_V2_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            yield* db.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                yield* sql`
                CREATE TABLE IF NOT EXISTS bot_queued_command_guards (
                  command_id TEXT PRIMARY KEY,
                  thread_id TEXT NOT NULL,
                  bot_id TEXT NOT NULL,
                  binding_id TEXT NOT NULL,
                  expected_control_version INTEGER NOT NULL,
                  status TEXT NOT NULL CHECK (status IN ('active', 'quarantined', 'dispatched')),
                  message_id TEXT
                )
              `;
                yield* sql`
                INSERT INTO bot_queued_command_guards (
                  command_id, thread_id, bot_id, binding_id, expected_control_version, status
                ) VALUES ('command-1', 'thread-legacy', 'bot-legacy', 'binding-1', 2, 'active')
              `;
                yield* sql`
                CREATE TABLE IF NOT EXISTS bot_thread_observer_cursor (
                  observer_bot_id TEXT NOT NULL,
                  environment_id TEXT NOT NULL,
                  thread_id TEXT NOT NULL,
                  last_position INTEGER NOT NULL,
                  updated_at TEXT NOT NULL,
                  PRIMARY KEY (observer_bot_id, environment_id, thread_id)
                )
              `;
              }),
            );
          }),
        );

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            const guards = yield* db.transaction(
              sqlRows<{ readonly command_id: string; readonly environment_id: string }>`
              SELECT command_id, environment_id FROM bot_queued_command_guards
            `,
            );
            const indexes = yield* db.transaction(
              sqlRows<{ readonly name: string }>`
              SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name
            `,
            );
            return {
              guards,
              indexes: indexes.map((row) => row.name),
              tables: yield* db.transaction(tableNames),
              checks: yield* db.transaction(integrityCheck),
              health: yield* db.health,
            };
          }),
        );

        assert.isTrue(upgraded.health.ok);
        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
        assert.deepStrictEqual(upgraded.guards, [{ command_id: "command-1", environment_id: "" }]);
        for (const index of [
          "bot_queued_command_guards_env_thread_status",
          "bot_queued_command_guards_env_thread_message",
          "bot_outbox_actions_operation_step_uidx",
          "chat_bindings_current_chat_uidx",
          "chat_bindings_current_thread_uidx",
          "bot_changes_bot_seq_idx",
        ]) {
          assert.include(upgraded.indexes, index);
        }
        assert.include(upgraded.tables, "bot_outbox_actions");
        assert.include(upgraded.tables, "bot_requests");
      }),
    ),
);

it.effect("upgrades a v1 database through v2 to v3 without trusting pending placeholders", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openWith(
        stateDir,
        BotPersistence.CORE_BOT_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
              INSERT INTO bots (bot_id, name, created_at, updated_at)
              VALUES ('bot-v1', 'V1 Bot', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
            `;
              yield* sql`
              INSERT INTO bot_session_bindings (bot_id, session_id, created_at)
              VALUES ('bot-v1', 'pending:placeholder', '2026-01-01T00:00:00.000Z')
            `;
            }),
          );
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const bindings = yield* db.transaction(
            sqlRows<{
              readonly session_id: string;
              readonly provider_session_id: string;
              readonly status: string;
              readonly bot_epoch: number;
            }>`
              SELECT session_id, provider_session_id, status, bot_epoch
              FROM bot_session_bindings
            `,
          );
          return {
            bindings,
            checks: yield* db.transaction(integrityCheck),
            health: yield* db.health,
          };
        }),
      );

      assert.isTrue(upgraded.health.ok);
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
      assert.lengthOf(upgraded.bindings, 1);
      const binding = upgraded.bindings[0];
      assert.equal(binding?.status, "needs_rebuild");
      assert.equal(binding?.session_id, "pending:placeholder");
      assert.equal(binding?.provider_session_id, "");
    }),
  ),
);

it.effect(
  "marks bindings with a pending provider session or empty provider instance as needs_rebuild",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* openWith(
          stateDir,
          LEGACY_V2_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            yield* db.transaction(seedLegacyBot("bot-rebuild"));
            yield* db.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const createdAt = "2026-01-01T00:00:00.000Z";
                yield* sql`
                ALTER TABLE bot_session_bindings ADD COLUMN binding_id TEXT NOT NULL DEFAULT ''
              `;
                yield* sql`
                INSERT INTO bot_session_bindings (
                  bot_id, session_id, created_at, environment_id, thread_id,
                  provider_instance_id, provider_session_id, epoch, binding_id
                ) VALUES
                  ('bot-rebuild', 'session-ready-pending-prefix', ${createdAt}, 'env-1', 'thread-pending-prefix', 'codex', 'pending:abc', 1, 'binding-a'),
                  ('bot-rebuild', 'session-ready-no-instance', ${createdAt}, 'env-1', 'thread-no-instance', '', 'provider-session-2', 1, 'binding-b'),
                  ('bot-rebuild', 'session-ready-complete', ${createdAt}, 'env-1', 'thread-complete', 'codex', 'provider-session-3', 1, 'binding-c')
              `;
              }),
            );
          }),
        );

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            const rows = yield* db.transaction(
              sqlRows<{
                readonly thread_id: string;
                readonly provider_instance_id: string;
                readonly provider_session_id: string;
                readonly status: string;
              }>`
                SELECT thread_id, provider_instance_id, provider_session_id, status
                FROM bot_session_bindings
                ORDER BY thread_id
              `,
            );
            return { rows, checks: yield* db.transaction(integrityCheck) };
          }),
        );

        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        const byThread = new Map(upgraded.rows.map((row) => [row.thread_id, row]));
        assert.equal(byThread.get("thread-pending-prefix")?.status, "needs_rebuild");
        assert.equal(byThread.get("thread-pending-prefix")?.provider_session_id, "");
        assert.equal(byThread.get("thread-no-instance")?.status, "needs_rebuild");
        assert.equal(byThread.get("thread-no-instance")?.provider_session_id, "provider-session-2");
        assert.equal(byThread.get("thread-complete")?.status, "active");
      }),
    ),
);

it.effect(
  "upgrades a v3 database to v6, preserves legacy PR watch events with backfilled bot ids, and adds missing automation tables",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* openWith(
          stateDir,
          LEGACY_V3_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            yield* db.transaction(seedLegacyBot("bot-v3"));
            yield* db.transaction(seedLegacyBot("bot-v3-peer"));
            yield* db.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                yield* sql`
                  INSERT INTO automations (
                    automation_id, bot_id, chat_id, name, time_zone, created_at, updated_at
                  ) VALUES (
                    'automation-v3', 'bot-v3', 'bot-v3-home', 'Legacy automation',
                    'UTC', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                  )
                `;
                // Reproduce the pre-v4 shape: no proactive/watermark tables and a global PR event key.
                yield* sql`DROP TABLE IF EXISTS bot_proactive_settings`;
                yield* sql`DROP TABLE IF EXISTS bot_automation_bot_pause_watermarks`;
                yield* sql`DROP TABLE bot_pr_watch_events`;
                yield* sql`
                  CREATE TABLE bot_pr_watch_events (
                    pr_key TEXT NOT NULL,
                    head_sha TEXT NOT NULL,
                    event_kind TEXT NOT NULL,
                    automation_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    source_event_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (pr_key, head_sha, event_kind)
                  )
                `;
                yield* sql`
                  INSERT INTO bot_pr_watch_events (
                    pr_key, head_sha, event_kind, automation_id, source, source_event_id, created_at
                  ) VALUES
                    (
                      'owner/repo#1', 'sha-1', 'ci_failed', 'automation-v3', 't3_watch',
                      'evt-1', '2026-01-01T00:00:00.000Z'
                    ),
                    (
                      'owner/repo#2', 'sha-2', 'ci_passed', 'automation-missing', 'webhook',
                      'evt-2', '2026-01-01T00:00:00.000Z'
                    )
                `;
              }),
            );
          }),
        );

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            const rows = yield* db.transaction(
              sqlRows<{
                readonly bot_id: string;
                readonly pr_key: string;
                readonly head_sha: string;
                readonly event_kind: string;
                readonly automation_id: string;
                readonly source: string;
                readonly source_event_id: string;
                readonly created_at: string;
              }>`
                SELECT
                  bot_id, pr_key, head_sha, event_kind, automation_id, source,
                  source_event_id, created_at
                FROM bot_pr_watch_events
                ORDER BY pr_key
              `,
            );
            const primaryKey = yield* db.transaction(
              sqlRows<{ readonly name: string }>`
                SELECT name FROM pragma_table_info('bot_pr_watch_events')
                WHERE pk > 0
                ORDER BY pk
              `.pipe(Effect.map((pkRows) => pkRows.map((row) => row.name))),
            );
            const proactive = yield* db.transaction(columnNames("bot_proactive_settings"));
            const watermarks = yield* db.transaction(
              columnNames("bot_automation_bot_pause_watermarks"),
            );
            return {
              health: yield* db.health,
              reapplied: yield* db.migrate,
              tables: yield* db.transaction(tableNames),
              rows,
              primaryKey,
              proactive,
              watermarks,
              checks: yield* db.transaction(integrityCheck),
            };
          }),
        );

        assert.isTrue(upgraded.health.ok);
        assert.equal(upgraded.health.schemaVersion, 13);
        assert.deepStrictEqual(upgraded.reapplied, []);
        assert.include(upgraded.tables, "bot_proactive_settings");
        assert.include(upgraded.tables, "bot_automation_bot_pause_watermarks");
        assert.deepStrictEqual(upgraded.primaryKey, ["bot_id", "pr_key", "head_sha", "event_kind"]);
        assert.deepStrictEqual(upgraded.proactive, [
          "bot_id",
          "look_around_json",
          "tidy_up_json",
          "updated_at",
        ]);
        assert.deepStrictEqual(upgraded.watermarks, [
          "bot_id",
          "paused_watermark_ms",
          "updated_at",
        ]);
        assert.deepStrictEqual(upgraded.rows, [
          {
            bot_id: "bot-v3",
            pr_key: "owner/repo#1",
            head_sha: "sha-1",
            event_kind: "ci_failed",
            automation_id: "automation-v3",
            source: "t3_watch",
            source_event_id: "evt-1",
            created_at: "2026-01-01T00:00:00.000Z",
          },
          {
            bot_id: "unknown",
            pr_key: "owner/repo#2",
            head_sha: "sha-2",
            event_kind: "ci_passed",
            automation_id: "automation-missing",
            source: "webhook",
            source_event_id: "evt-2",
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ]);
        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
      }),
    ),
);

it.effect(
  "upgrades a v4 database to v6 with run outcomes, group member chats and native automation columns",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const before = yield* openWith(
          stateDir,
          LEGACY_V4_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            // A genuine pre-V5 table predates the six native automation columns.
            const v5AutomationColumns = [
              "native_environment_id",
              "native_thread_id",
              "native_run_id",
              "native_command_id",
              "native_user_message_id",
              "execution_status",
            ];
            yield* db.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.forEach(v5AutomationColumns, (column) =>
                  sql.unsafe(`ALTER TABLE bot_automation_runs DROP COLUMN ${column}`),
                ),
              ),
            );
            return {
              health: yield* db.health,
              tables: yield* db.transaction(tableNames),
              automationRunColumns: yield* db.transaction(columnNames("bot_automation_runs")),
            };
          }),
        );
        assert.isTrue(before.health.ok);
        assert.equal(before.health.schemaVersion, 4);
        assert.notInclude(before.tables, "bot_run_outcomes");
        assert.notInclude(before.tables, "bot_group_member_chats");
        for (const column of [
          "native_environment_id",
          "native_thread_id",
          "native_run_id",
          "native_command_id",
          "native_user_message_id",
          "execution_status",
        ]) {
          assert.notInclude(before.automationRunColumns, column);
        }

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            return {
              health: yield* db.health,
              reapplied: yield* db.migrate,
              tables: yield* db.transaction(tableNames),
              automationRunColumns: yield* db.transaction(columnNames("bot_automation_runs")),
              groupMemberChatColumns: yield* db.transaction(columnNames("bot_group_member_chats")),
              checks: yield* db.transaction(integrityCheck),
            };
          }),
        );
        assert.isTrue(upgraded.health.ok);
        assert.equal(upgraded.health.schemaVersion, 13);
        assert.deepStrictEqual(upgraded.reapplied, []);
        assert.include(upgraded.tables, "bot_run_outcomes");
        assert.include(upgraded.tables, "bot_group_member_chats");
        for (const column of [
          "native_environment_id",
          "native_thread_id",
          "native_run_id",
          "native_command_id",
          "native_user_message_id",
          "execution_status",
        ]) {
          assert.include(upgraded.automationRunColumns, column);
        }
        assert.include(upgraded.groupMemberChatColumns, "machine_id");
        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
      }),
    ),
);

it.effect(
  "rebuilds an early v5 bot_group_member_chats table to add machine_id and preserve rows",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* openWith(
          stateDir,
          LEGACY_V4_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            yield* db.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  const now = "2026-01-01T00:00:00.000Z";
                  yield* sql`
                  INSERT INTO bots (bot_id, name, created_at, updated_at)
                  VALUES ('bot-early-v5', 'Early V5', ${now}, ${now})
                `;
                  yield* sql`
                  INSERT INTO chats (
                    chat_id, bot_id, kind, title, status, metadata_json,
                    created_epoch, created_at, updated_at
                  ) VALUES (
                    'chat-early-v5', 'bot-early-v5', 'group', 'Early V5', 'open', '{}',
                    1, ${now}, ${now}
                  )
                `;
                  yield* sql`
                  INSERT INTO bot_groups (
                    group_id, name, reply_mode_json, scope, created_at, updated_at
                  ) VALUES (
                    'group-early-v5', 'Early V5', '{"kind":"mentions"}', 'group_room',
                    ${now}, ${now}
                  )
                `;
                  yield* sql`
                  CREATE TABLE bot_group_member_chats (
                    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
                    group_thread_id TEXT NOT NULL,
                    bot_id TEXT NOT NULL,
                    chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (group_id, group_thread_id, bot_id)
                  )
                `;
                  yield* sql`
                  INSERT INTO bot_group_member_chats (
                    group_id, group_thread_id, bot_id, chat_id, created_at, updated_at
                  ) VALUES (
                    'group-early-v5', 'thread-early-v5', 'bot-early-v5', 'chat-early-v5',
                    ${now}, ${now}
                  )
                `;
                }),
              ),
            );
          }),
        );

        const upgraded = yield* openWith(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
          Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            return {
              health: yield* db.health,
              columns: yield* db.transaction(columnNames("bot_group_member_chats")),
              primaryKey: yield* db.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  sql<{ readonly name: string }>`
                    SELECT name FROM pragma_table_info('bot_group_member_chats')
                    WHERE pk > 0 ORDER BY pk
                  `.pipe(Effect.map((rows) => rows.map((row) => row.name))),
                ),
              ),
              rows: yield* db.transaction(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) =>
                    sql<{ readonly machine_id: string; readonly chat_id: string }>`
                    SELECT machine_id, chat_id FROM bot_group_member_chats
                  `,
                ),
              ),
              checks: yield* db.transaction(integrityCheck),
            };
          }),
        );
        assert.isTrue(upgraded.health.ok);
        assert.equal(upgraded.health.schemaVersion, 13);
        assert.deepStrictEqual(upgraded.columns, [
          "bot_id",
          "chat_id",
          "created_at",
          "group_id",
          "group_thread_id",
          "machine_id",
          "updated_at",
        ]);
        assert.deepStrictEqual(upgraded.primaryKey, [
          "group_id",
          "group_thread_id",
          "machine_id",
          "bot_id",
        ]);
        assert.deepStrictEqual(upgraded.rows, [{ machine_id: "", chat_id: "chat-early-v5" }]);
        assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
        assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
      }),
    ),
);

it.effect("upgrades a v5 database to v6 with bot_folders and bot placement columns", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const before = yield* openWith(
        stateDir,
        LEGACY_V5_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(seedLegacyBot("bot-v5"));
          return {
            health: yield* db.health,
            tables: yield* db.transaction(tableNames),
            botColumns: yield* db.transaction(columnNames("bots")),
            sessionColumns: yield* db.transaction(columnNames("bot_session_bindings")),
          };
        }),
      );
      assert.isTrue(before.health.ok);
      assert.equal(before.health.schemaVersion, 5);
      assert.notInclude(before.tables, "bot_folders");
      for (const column of ["folder_id", "position", "pinned"]) {
        assert.notInclude(before.botColumns, column);
      }
      assert.notInclude(before.sessionColumns, "session_mode");

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const bots = yield* db.transaction(
            sqlRows<{
              readonly folder_id: string | null;
              readonly position: number | null;
              readonly pinned: number;
            }>`SELECT folder_id, position, pinned FROM bots WHERE bot_id = 'bot-v5'`,
          );
          const invalidPinned = yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              return yield* Effect.flip(
                sql`UPDATE bots SET pinned = 2 WHERE bot_id = 'bot-v5'`.pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                ),
              );
            }),
          );
          return {
            health: yield* db.health,
            reapplied: yield* db.migrate,
            tables: yield* db.transaction(tableNames),
            botColumns: yield* db.transaction(columnNames("bots")),
            folderColumns: yield* db.transaction(columnNames("bot_folders")),
            sessionColumns: yield* db.transaction(columnNames("bot_session_bindings")),
            bots,
            invalidPinned,
            checks: yield* db.transaction(integrityCheck),
          };
        }),
      );

      assert.isTrue(upgraded.health.ok);
      assert.equal(upgraded.health.schemaVersion, 13);
      assert.deepStrictEqual(upgraded.reapplied, []);
      assert.include(upgraded.tables, "bot_folders");
      for (const column of ["folder_id", "position", "pinned"]) {
        assert.include(upgraded.botColumns, column);
      }
      assert.deepStrictEqual(upgraded.folderColumns, [
        "collapsed",
        "created_at",
        "folder_id",
        "name",
        "position",
        "updated_at",
      ]);
      assert.include(upgraded.sessionColumns, "session_mode");
      assert.deepStrictEqual(upgraded.bots, [{ folder_id: null, position: null, pinned: 0 }]);
      assert.equal(upgraded.invalidPinned._tag, "SqlError");
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
    }),
  ),
);

/**
 * The V9 rebuild is the only path that turns a store's old `status`/`quiet` into the six-state model.
 * Every legacy value must map to its documented successor, and the run identity must survive.
 */
it.effect("rebuilds a v8 bot_run_outcomes table into the six-state model without losing rows", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openWith(
        stateDir,
        BOT_FULL_MIGRATIONS_BEFORE_V9,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const now = "2026-01-01T00:00:00.000Z";
                yield* sql`
                  INSERT INTO bots (bot_id, name, created_at, updated_at)
                  VALUES ('bot-v9', 'V9', ${now}, ${now})
                `;
                const rows = [
                  ["v9-pending", "pending", 0, null],
                  ["v9-settled", "settled", 0, null],
                  ["v9-quiet", "settled", 1, null],
                  ["v9-failed", "failed", 0, null],
                  ["v9-cancelled", "cancelled", 0, null],
                  ["v9-delivered", "delivered", 0, now],
                  ["v9-delivered-quiet", "delivered", 1, now],
                ] as const;
                for (const [outcomeId, status, quiet, deliveredAt] of rows) {
                  yield* sql`
                    INSERT INTO bot_run_outcomes (
                      outcome_id, bot_id, environment_id, thread_id, command_id, run_id,
                      consumer_kind, consumer_ref_json, status, final_text, quiet,
                      created_at, updated_at, delivered_at
                    ) VALUES (
                      ${outcomeId}, 'bot-v9', 'env-old', 'thread-old', ${`cmd-${outcomeId}`},
                      ${`run-${outcomeId}`}, 'group', '{"groupId":"group-v9"}', ${status},
                      ${status === "settled" ? "Ready" : null}, ${quiet}, ${now}, ${now},
                      ${deliveredAt}
                    )
                  `;
                }
                // A retired consumer kind must not make the rebuild fail, and its row is kept.
                yield* sql`
                  INSERT INTO bot_run_outcomes (
                    outcome_id, bot_id, environment_id, thread_id, command_id, run_id,
                    consumer_kind, consumer_ref_json, status, final_text, quiet,
                    created_at, updated_at
                  ) VALUES (
                    'v9-retired', 'bot-v9', 'env-old', 'thread-old', 'cmd-v9-retired', 'run-v9-retired',
                    'sidechat_close', '{}', 'settled', 'Retired kind', 0, ${now}, ${now}
                  )
                `;
              }),
            ),
          );
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return {
            health: yield* db.health,
            rows: yield* db.transaction(
              sqlRows<{
                readonly outcome_id: string;
                readonly result_state: string;
                readonly root_run_id: string | null;
                readonly answering_run_id: string | null;
                readonly delivered_at: string | null;
                readonly consumer_kind: string;
                readonly run_wait_started_at: string;
              }>`
                SELECT outcome_id, result_state, root_run_id, answering_run_id, delivered_at,
                  consumer_kind, run_wait_started_at
                FROM bot_run_outcomes
                ORDER BY outcome_id
              `,
            ),
            columns: yield* db.transaction(columnNames("bot_run_outcomes")),
            indexes: yield* db.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly name: string; readonly sql: string | null }>`
                  SELECT name, sql FROM sqlite_master
                  WHERE type = 'index' AND tbl_name = 'bot_run_outcomes'
                  ORDER BY name
                `,
              ),
            ),
            checks: yield* db.transaction(integrityCheck),
          };
        }),
      );

      assert.isTrue(upgraded.health.ok);
      assert.equal(upgraded.health.schemaVersion, 13);
      // The old result columns are gone: the six-state column is now the only verdict.
      assert.notInclude(upgraded.columns, "status");
      assert.notInclude(upgraded.columns, "quiet");
      assert.notInclude(upgraded.columns, "run_id");
      const byId = new Map(upgraded.rows.map((row) => [row.outcome_id, row]));
      const expectState = (outcomeId: string, resultState: string) =>
        assert.equal(byId.get(outcomeId)?.result_state, resultState, outcomeId);
      expectState("v9-pending", "pending");
      expectState("v9-settled", "success");
      expectState("v9-quiet", "quiet");
      expectState("v9-failed", "failed");
      expectState("v9-cancelled", "interrupted");
      expectState("v9-delivered", "success");
      expectState("v9-delivered-quiet", "quiet");
      expectState("v9-retired", "success");
      // A retired consumer kind is folded into `first_run` so no row is dropped.
      assert.equal(byId.get("v9-retired")?.consumer_kind, "first_run");
      // The run identity and delivery proof carry over.
      assert.equal(byId.get("v9-settled")?.root_run_id, "run-v9-settled");
      assert.equal(byId.get("v9-settled")?.answering_run_id, "run-v9-settled");
      assert.equal(byId.get("v9-delivered")?.delivered_at, "2026-01-01T00:00:00.000Z");
      assert.equal(byId.get("v9-pending")?.delivered_at, null);
      // Timer A's anchor exists on every row, including migrated ones.
      for (const row of upgraded.rows) assert.isNotEmpty(row.run_wait_started_at);

      // Both legacy indexes are rebuilt on the new columns, never left dangling.
      const indexSql = new Map(upgraded.indexes.map((index) => [index.name, index.sql ?? ""]));
      assert.include(indexSql.get("bot_run_outcomes_pending_idx") ?? "", "result_state");
      assert.include(indexSql.get("bot_run_outcomes_pending_idx") ?? "", "next_check_at");
      assert.include(indexSql.get("bot_run_outcomes_thread_run_idx") ?? "", "answering_run_id");
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
    }),
  ),
);

it.effect("adds a nullable bots.model_preferences_json at v11 without backfilling old rows", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const createdAt = "2026-01-01T00:00:00.000Z";
      yield* openWith(
        stateDir,
        BOT_FULL_MIGRATIONS_BEFORE_V11,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          assert.equal(health.schemaVersion, 10);
          yield* db.transaction(seedLegacyBot("bot-v10"));
          yield* db.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                  UPDATE bots
                  SET create_request_json = ${JSON.stringify({
                    name: "Legacy Bot",
                    modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
                  })}
                  WHERE bot_id = 'bot-v10'
                `;
              yield* sql`
                  UPDATE chats
                  SET metadata_json = ${JSON.stringify({
                    modelSelection: { instanceId: "codex", model: "gpt-5-codex" },
                  })}
                  WHERE chat_id = 'bot-v10-home'
                `;
              const columns = yield* sql<{ readonly name: string }>`
                  SELECT name FROM pragma_table_info('bots')
                `;
              assert.notInclude(
                columns.map((column) => column.name),
                "model_preferences_json",
              );
            }),
          );
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          const columns = yield* db.transaction(
            sqlRows<{
              readonly name: string;
              readonly notnull: number;
              readonly dflt_value: string | null;
            }>`
                SELECT name, "notnull", dflt_value FROM pragma_table_info('bots')
                WHERE name = 'model_preferences_json'
              `,
          );
          const bots = yield* db.transaction(
            sqlRows<{
              readonly bot_id: string;
              readonly name: string;
              readonly updated_at: string;
              readonly model_preferences_json: string | null;
              readonly create_request_json: string | null;
            }>`
                SELECT bot_id, name, updated_at, model_preferences_json, create_request_json
                FROM bots
                WHERE bot_id = 'bot-v10'
              `,
          );
          const chats = yield* db.transaction(
            sqlRows<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = 'bot-v10-home'
              `,
          );
          return {
            health,
            columns,
            bots,
            chats,
            checks: yield* db.transaction(integrityCheck),
          };
        }),
      );

      assert.equal(upgraded.health.schemaVersion, 13);
      assert.deepStrictEqual(upgraded.columns, [
        { name: "model_preferences_json", notnull: 0, dflt_value: null },
      ]);
      assert.equal(upgraded.bots[0]?.bot_id, "bot-v10");
      assert.equal(upgraded.bots[0]?.name, "Legacy Bot");
      assert.equal(upgraded.bots[0]?.updated_at, createdAt);
      assert.isNull(upgraded.bots[0]?.model_preferences_json);
      assert.include(upgraded.bots[0]?.create_request_json ?? "", "gpt-5-codex");
      assert.include(upgraded.chats[0]?.metadata_json ?? "", "gpt-5-codex");
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
    }),
  ),
);

it.effect("upgrades a v12 database to v13 with bot_webhooks and bot_webhook_deliveries", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* openWith(
        stateDir,
        BOT_FULL_MIGRATIONS_BEFORE_V13,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          assert.equal(health.schemaVersion, 12);
          yield* db.transaction(seedLegacyBot("bot-v12"));
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO automations (
                  automation_id, bot_id, chat_id, kind, name, time_zone, event_source,
                  created_at, updated_at
                ) VALUES (
                  'automation-v12', 'bot-v12', 'bot-v12-home', 'event', 'Webhook rule', 'UTC',
                  'webhook', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                )
              `,
            ),
          );
          const tables = yield* db.transaction(tableNames);
          assert.notInclude(tables, "bot_webhooks");
          assert.notInclude(tables, "bot_webhook_deliveries");
        }),
      );

      const upgraded = yield* openWith(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const health = yield* db.health;
          const migrations = yield* db.transaction(
            sqlRows<{ readonly version: number; readonly name: string }>`
              SELECT version, name FROM bot_schema_migrations WHERE version >= 12 ORDER BY version
            `,
          );
          const tables = yield* db.transaction(tableNames);
          const webhookColumns = yield* db.transaction(columnNames("bot_webhooks"));
          const deliveryColumns = yield* db.transaction(columnNames("bot_webhook_deliveries"));
          const automation = yield* db.transaction(
            sqlRows<{ readonly name: string; readonly event_source: string | null }>`
              SELECT name, event_source FROM automations WHERE automation_id = 'automation-v12'
            `,
          );
          const checks = yield* db.transaction(integrityCheck);
          return {
            health,
            migrations,
            tables,
            webhookColumns,
            deliveryColumns,
            automation,
            checks,
          };
        }),
      );

      assert.isTrue(upgraded.health.ok);
      assert.equal(upgraded.health.schemaVersion, 13);
      assert.equal(upgraded.health.latestMigrationVersion, 13);
      assert.deepStrictEqual(upgraded.migrations, [
        { version: 12, name: "BotItemReassignment" },
        { version: 13, name: "BotWebhooks" },
      ]);
      assert.include(upgraded.tables, "bot_webhooks");
      assert.include(upgraded.tables, "bot_webhook_deliveries");
      for (const column of [
        "hook_id",
        "bot_id",
        "automation_id",
        "chat_id",
        "token_hash",
        "token_ref",
        "hmac_enabled",
        "hmac_secret_ref",
        "enabled",
        "created_at",
        "updated_at",
        "rotated_at",
        "revoked_at",
      ]) {
        assert.include(upgraded.webhookColumns, column);
      }
      for (const column of [
        "delivery_row_id",
        "hook_id",
        "delivery_id",
        "source",
        "method",
        "outcome",
        "run_id",
        "received_at",
        "created_at",
      ]) {
        assert.include(upgraded.deliveryColumns, column);
      }
      assert.deepStrictEqual(upgraded.automation, [
        { name: "Webhook rule", event_source: "webhook" },
      ]);
      assert.deepStrictEqual(upgraded.checks.integrity, ["ok"]);
      assert.deepStrictEqual(upgraded.checks.foreignKeys, []);
    }),
  ),
);
