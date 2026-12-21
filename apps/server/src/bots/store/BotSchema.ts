import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotPersistence from "../persistence/BotDatabase.ts";

const addColumnIfMissing = Effect.fn("BotSchema.addColumnIfMissing")(function* (
  sql: SqlClient.SqlClient,
  table: string,
  column: string,
  definition: string,
) {
  const rows = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`;
  if (rows.some((row) => row.name === column)) return;
  yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
});

/**
 * Adds the MCP binding/memory columns to the V1 scaffold, then creates the Stage 1-3 Bot tables.
 * Kept idempotent so databases opened by the earlier MCP bootstrap upgrade cleanly.
 */
export const BOT_SCHEMA_MIGRATIONS_V2: BotPersistence.BotMigration = {
  version: 2,
  name: "UnifiedBotTables",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* addColumnIfMissing(sql, "bots", "active_epoch", "INTEGER NOT NULL DEFAULT 1");
    yield* addColumnIfMissing(sql, "bots", "client_request_id", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "create_request_json", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "template_id", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "status", "TEXT NOT NULL DEFAULT 'active'");
    yield* addColumnIfMissing(sql, "bots", "paused_at", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "default_machine", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "project_bindings_json", "TEXT NOT NULL DEFAULT '[]'");
    yield* addColumnIfMissing(sql, "bots", "mascot", "TEXT");

    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "environment_id",
      "TEXT NOT NULL DEFAULT ''",
    );
    yield* addColumnIfMissing(sql, "bot_session_bindings", "thread_id", "TEXT NOT NULL DEFAULT ''");
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "provider_instance_id",
      "TEXT NOT NULL DEFAULT ''",
    );
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "provider_session_id",
      "TEXT NOT NULL DEFAULT ''",
    );
    yield* addColumnIfMissing(sql, "bot_session_bindings", "epoch", "INTEGER NOT NULL DEFAULT 1");

    yield* addColumnIfMissing(sql, "bot_home_files", "revision", "INTEGER NOT NULL DEFAULT 0");

    yield* addColumnIfMissing(sql, "bot_memory_revisions", "path", "TEXT NOT NULL DEFAULT ''");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "digest", "TEXT NOT NULL DEFAULT ''");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "client_request_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "kind", "TEXT NOT NULL DEFAULT 'write'");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "reverted_from_revision", "INTEGER");

    yield* sql`
      UPDATE bot_session_bindings
      SET provider_session_id = session_id
      WHERE provider_session_id = '' AND session_id <> ''
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_session_bindings_identity_idx
      ON bot_session_bindings (environment_id, thread_id)
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bots_client_request_idx
      ON bots (client_request_id)
      WHERE client_request_id IS NOT NULL
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_revisions_client_request_idx
      ON bot_memory_revisions (bot_id, client_request_id)
      WHERE client_request_id IS NOT NULL
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS chats (
        chat_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('home', 'side', 'automation', 'external', 'group')),
        title TEXT,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'archived', 'closed')),
        parent_chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_epoch INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        closed_at TEXT
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS chats_bot_idx ON chats (bot_id, created_at, chat_id)
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS chats_active_home_idx
      ON chats (bot_id)
      WHERE kind = 'home' AND status = 'open'
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS chat_runs (
        run_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
        epoch INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('queued', 'running', 'completed', 'failed', 'interrupted', 'cancelled')
        ),
        environment_id TEXT,
        thread_id TEXT,
        provider_instance_id TEXT,
        provider_session_id TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS chat_runs_chat_idx ON chat_runs (chat_id, created_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS chat_runs_bot_status_idx ON chat_runs (bot_id, status)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS items (
        item_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        number INTEGER NOT NULL,
        client_request_id TEXT,
        create_request_json TEXT,
        title TEXT NOT NULL,
        description TEXT,
        done_means TEXT,
        status TEXT NOT NULL DEFAULT 'planned' CHECK (
          status IN ('planned', 'working', 'waiting', 'needs_you', 'done', 'canceled')
        ),
        version INTEGER NOT NULL DEFAULT 1,
        snoozed_until TEXT,
        close_note TEXT,
        last_activity_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT,
        UNIQUE (bot_id, number)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS items_bot_status_idx
      ON items (bot_id, status, last_activity_at DESC)
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS items_client_request_idx
      ON items (bot_id, client_request_id)
      WHERE client_request_id IS NOT NULL
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS item_comments (
        comment_id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
        client_request_id TEXT,
        author_kind TEXT NOT NULL CHECK (author_kind IN ('owner', 'bot', 'worker', 'system')),
        author_id TEXT,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS item_comments_item_idx
      ON item_comments (item_id, created_at, comment_id)
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS item_comments_client_request_idx
      ON item_comments (item_id, client_request_id)
      WHERE client_request_id IS NOT NULL
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS item_links (
        item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        label TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (item_id, kind, ref)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS item_links_ref_idx ON item_links (kind, ref)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS waits (
        wait_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        item_id TEXT REFERENCES items(item_id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'event',
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (
          status IN ('active', 'resolved', 'cancelled', 'expired')
        ),
        due_at TEXT,
        resolution TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS waits_active_idx ON waits (bot_id, status, created_at, wait_id)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS waits_item_idx ON waits (item_id, status)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS automations (
        automation_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'schedule',
        name TEXT NOT NULL,
        description TEXT,
        schedule TEXT,
        time_zone TEXT NOT NULL CHECK (length(trim(time_zone)) > 0),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (
          status IN ('active', 'paused', 'archived')
        ),
        event_source TEXT,
        event_name TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        next_run_at TEXT,
        last_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS automations_bot_idx ON automations (bot_id, created_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS automations_due_idx
      ON automations (enabled, status, next_run_at)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS automation_runs (
        run_id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL REFERENCES automations(automation_id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        bot_epoch INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('scheduled', 'claimed', 'running', 'completed', 'failed', 'skipped', 'cancelled')
        ),
        scheduled_for TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (automation_id, scheduled_for)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS automation_runs_status_idx
      ON automation_runs (bot_id, status, scheduled_for)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS custom_templates (
        template_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        category TEXT,
        mascot TEXT,
        template_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS custom_templates_name_idx ON custom_templates (name)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS connector_accounts (
        account_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        external_account_id TEXT NOT NULL,
        display_name TEXT,
        status TEXT NOT NULL DEFAULT 'paired' CHECK (
          status IN ('paired', 'revoked', 'error')
        ),
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revoked_at TEXT,
        UNIQUE (bot_id, platform, external_account_id)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS connector_accounts_bot_idx
      ON connector_accounts (bot_id, platform)
    `;
  }),
};

export const BOT_V2_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V2,
];

export const BOT_FULL_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  ...BotPersistence.CORE_BOT_MIGRATIONS,
  ...BOT_V2_MIGRATIONS,
];
