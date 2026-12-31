// oxlint-disable effecttsgo/node-builtin-import -- v3 reconciliation compares authoritative Home content against the snapshot digest with a synchronous SHA-256 helper.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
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

const tableColumns = Effect.fn("BotSchema.tableColumns")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`;
  return new Set(rows.map((row) => row.name));
});

const tableExists = Effect.fn("BotSchema.tableExists")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `;
  return rows.length > 0;
});

const applyStatements = Effect.fn("BotSchema.applyStatements")(function* (
  sql: SqlClient.SqlClient,
  statements: ReadonlyArray<string>,
) {
  for (const statement of statements) {
    yield* sql.unsafe(statement);
  }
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

/**
 * Runtime DDL owned by the Bot core modules, restated here so a v3 database is complete even when
 * a module's lazy `init*Schema` never ran. Each statement matches the owning module byte for byte;
 * those modules keep their idempotent `CREATE TABLE IF NOT EXISTS` as a fallback for older
 * databases, but v3 is the single place a fresh database gets its shape from.
 */
const CORE_V2_RUNTIME_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bot_thread_control (
    environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('user_owned', 'bot_managed', 'user_taken_over')),
    bot_id TEXT,
    binding_id TEXT,
    control_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (environment_id, thread_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_queued_command_guards (
    command_id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL DEFAULT '',
    thread_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    expected_control_version INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'quarantined', 'dispatched')),
    message_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS bot_thread_observer_cursor (
    observer_bot_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    last_position INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (observer_bot_id, environment_id, thread_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_outbox_actions (
    action_id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE,
    target_environment_id TEXT NOT NULL,
    target_thread_id TEXT,
    command_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    item_id TEXT,
    bot_id TEXT NOT NULL,
    bot_epoch INTEGER NOT NULL,
    control_version INTEGER,
    binding_id TEXT,
    status TEXT NOT NULL CHECK (
      status IN (
        'pending',
        'claimed',
        'dispatched_unknown',
        'accepted',
        'frozen_unknown',
        'completed',
        'cancelled',
        'rejected'
      )
    ),
    receipt_sequence INTEGER,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_outbox_actions_bot_status
    ON bot_outbox_actions (bot_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS bot_outbox_actions_target_environment
    ON bot_outbox_actions (target_environment_id, status)`,
  `CREATE TABLE IF NOT EXISTS bot_coordinator_state (
    bot_id TEXT PRIMARY KEY,
    active_machine_id TEXT NOT NULL,
    active_epoch INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'paused_switching', 'recovering')),
    pending_switch_id TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_switch_log (
    switch_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    from_machine_id TEXT NOT NULL,
    to_machine_id TEXT NOT NULL,
    expected_epoch INTEGER NOT NULL,
    new_epoch INTEGER,
    source_offline INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('initiated', 'committed', 'ready', 'failed')),
    in_flight_json TEXT NOT NULL,
    snapshot_digest TEXT,
    preflight_verified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_switch_preflights (
    bot_id TEXT NOT NULL,
    source_epoch INTEGER NOT NULL,
    target_machine_id TEXT NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    reasons_json TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    snapshot_digest TEXT,
    PRIMARY KEY (bot_id, source_epoch, target_machine_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_approvals (
    approval_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_inflight_actions (
    action_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    description TEXT NOT NULL,
    outcome TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_dispatches (
    dispatch_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_home_snapshot_state (
    bot_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_home_snapshot_files (
    bot_id TEXT NOT NULL,
    path TEXT NOT NULL,
    revision INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (bot_id, path)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_handoffs (
    handoff_id TEXT PRIMARY KEY,
    client_request_id TEXT NOT NULL UNIQUE,
    request_json TEXT NOT NULL,
    source_environment_id TEXT NOT NULL,
    source_thread_id TEXT NOT NULL,
    message_position INTEGER NOT NULL,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('existing', 'new_blank', 'new_template')),
    goal TEXT,
    bot_id TEXT NOT NULL,
    chat_id TEXT,
    item_id TEXT,
    binding_id TEXT NOT NULL,
    session_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'completed')),
    failure_stage TEXT,
    failure_placement TEXT,
    failure_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_handoffs_source_idx
    ON bot_handoffs (source_environment_id, source_thread_id)`,
  `CREATE TABLE IF NOT EXISTS bot_workers (
    worker_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    bot_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    worker_environment_id TEXT NOT NULL,
    worker_thread_id TEXT NOT NULL,
    command_id TEXT NOT NULL,
    command_type TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    outbox_action_id TEXT NOT NULL,
    bot_epoch INTEGER NOT NULL,
    control_version INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_workers_bot_idx
    ON bot_workers (bot_id, created_at, worker_id)`,
  `CREATE INDEX IF NOT EXISTS bot_workers_item_idx
    ON bot_workers (item_id, created_at, worker_id)`,
  `CREATE INDEX IF NOT EXISTS bot_workers_thread_idx
    ON bot_workers (worker_environment_id, worker_thread_id)`,
  `CREATE TABLE IF NOT EXISTS bot_automation_bot_pauses (
    bot_id TEXT PRIMARY KEY,
    resumed_at TEXT NOT NULL,
    paused_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_proactive_settings (
    bot_id TEXT PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
    look_around_json TEXT,
    tidy_up_json TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_automation_bot_pause_watermarks (
    bot_id TEXT PRIMARY KEY,
    paused_watermark_ms INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_automation_runs (
    run_id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    trigger TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    status TEXT NOT NULL,
    scheduled_for TEXT,
    execution_chat_id TEXT,
    delivery_chat_id TEXT,
    target_destination TEXT,
    wake_bot INTEGER NOT NULL DEFAULT 1,
    model_woken INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT NOT NULL DEFAULT 'not_applicable',
    item_id TEXT,
    context_json TEXT NOT NULL DEFAULT '{}',
    event_source TEXT,
    event_id TEXT,
    pr_key TEXT,
    head_sha TEXT,
    event_kind TEXT,
    error_code TEXT,
    error_message TEXT,
    result_note TEXT,
    epoch INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    dispatched_at TEXT,
    finished_at TEXT,
    native_environment_id TEXT,
    native_thread_id TEXT,
    native_run_id TEXT,
    native_command_id TEXT,
    native_user_message_id TEXT,
    execution_status TEXT,
    UNIQUE (automation_id, dedupe_key)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_automation_runs_bot_status_idx
    ON bot_automation_runs (bot_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS bot_automation_runs_automation_idx
    ON bot_automation_runs (automation_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_automation_suggestions (
    suggestion_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    run_id TEXT,
    title TEXT NOT NULL,
    why TEXT NOT NULL,
    ask TEXT NOT NULL,
    link TEXT,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS bot_automation_suggestions_bot_status_idx
    ON bot_automation_suggestions (bot_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_pr_watch_events (
    bot_id TEXT NOT NULL,
    pr_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    event_kind TEXT NOT NULL,
    automation_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (bot_id, pr_key, head_sha, event_kind)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_look_around_state (
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('look-around', 'tidy-up')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    suppressed INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    disabled_reason TEXT,
    last_outcome TEXT,
    last_error TEXT,
    last_run_id TEXT,
    last_looked_at TEXT,
    next_due_at TEXT,
    usage_limited_until TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (bot_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_groups (
    group_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    reply_mode_json TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'group_room' CHECK (scope = 'group_room'),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_group_members (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    machine_id TEXT NOT NULL DEFAULT 'local',
    bot_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    session_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    joined_at TEXT NOT NULL,
    left_at TEXT,
    PRIMARY KEY (group_id, machine_id, bot_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_group_members_active_idx
    ON bot_group_members (group_id, active, joined_at)`,
  `CREATE TABLE IF NOT EXISTS bot_group_threads (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (group_id, thread_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_group_messages (
    message_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL DEFAULT '',
    sequence INTEGER NOT NULL,
    sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'bot')),
    sender_bot_id TEXT,
    text TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'group_room' CHECK (scope = 'group_room'),
    mentions_json TEXT NOT NULL DEFAULT '[]',
    mentioned_all INTEGER NOT NULL DEFAULT 0,
    targets_json TEXT NOT NULL DEFAULT '[]',
    loop_stopped INTEGER NOT NULL DEFAULT 0,
    hop_depth INTEGER NOT NULL DEFAULT 0,
    next_hop_depth INTEGER NOT NULL DEFAULT 0,
    turn_generation INTEGER NOT NULL DEFAULT 0,
    client_request_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (group_id, client_request_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_group_messages_thread_sequence_idx
    ON bot_group_messages (group_id, thread_id, sequence)`,
  `CREATE TABLE IF NOT EXISTS bot_group_turn_state (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL DEFAULT '',
    turn_generation INTEGER NOT NULL DEFAULT 0,
    active_turns_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (group_id, thread_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_connector_inbound_events (
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    message_json TEXT NOT NULL,
    route_json TEXT NOT NULL,
    received_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (platform, account_id, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_connector_inbound_events_account_idx
    ON bot_connector_inbound_events (account_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_connector_outbound_intents (
    intent_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    inbound_event_id TEXT NOT NULL,
    origin_json TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'frozen_unknown', 'failed')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT,
    acked_at TEXT,
    frozen_at TEXT,
    requires_owner_approval_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_connector_outbound_intents_inbound_idx
    ON bot_connector_outbound_intents (platform, account_id, inbound_event_id)`,
  `CREATE TABLE IF NOT EXISTS bot_connector_cursors (
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    cursor_key TEXT NOT NULL,
    cursor_value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (platform, account_id, cursor_key)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_pr_watches (
    watch_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
    pr_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (
      status IN ('active', 'merged', 'closed', 'expired', 'cancelled')
    ),
    wait_id TEXT NOT NULL,
    deadline_at TEXT,
    end_reason TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_active_idx
    ON bot_pr_watches (bot_id, pr_key, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_deadline_idx
    ON bot_pr_watches (status, deadline_at)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_item_idx
    ON bot_pr_watches (item_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_pr_watch_deliveries (
    delivery_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    watch_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    pr_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    event_kind TEXT NOT NULL,
    source TEXT NOT NULL,
    detail_json TEXT,
    outcome TEXT NOT NULL,
    needs_owner_action INTEGER NOT NULL DEFAULT 0,
    wake_bot INTEGER NOT NULL DEFAULT 0,
    wait_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (bot_id, pr_key, head_sha, event_kind)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watch_deliveries_bot_idx
    ON bot_pr_watch_deliveries (bot_id, created_at, delivery_id)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watch_deliveries_watch_idx
    ON bot_pr_watch_deliveries (watch_id, created_at)`,
] as const;

/** `connector_accounts.status` values the runtime needs; v2 only allowed paired/revoked/error. */
const CONNECTOR_ACCOUNT_STATUSES_V3 = ["paired", "revoked", "error", "configured", "disconnected"];

const sha256Hex = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const rebuildConnectorAccounts = Effect.fn("BotSchema.rebuildConnectorAccounts")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'connector_accounts' LIMIT 1
  `;
  const current = rows[0]?.sql ?? null;
  if (
    current !== null &&
    CONNECTOR_ACCOUNT_STATUSES_V3.every((status) => current.includes(status))
  ) {
    return;
  }
  yield* sql`DROP TABLE IF EXISTS connector_accounts_v3`;
  yield* sql`
    CREATE TABLE connector_accounts_v3 (
      account_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      external_account_id TEXT NOT NULL,
      display_name TEXT,
      status TEXT NOT NULL DEFAULT 'paired' CHECK (
        status IN ('paired', 'revoked', 'error', 'configured', 'disconnected')
      ),
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      UNIQUE (bot_id, platform, external_account_id)
    )
  `;
  if (current !== null) {
    yield* sql`
      INSERT INTO connector_accounts_v3 (
        account_id,
        bot_id,
        platform,
        external_account_id,
        display_name,
        status,
        config_json,
        created_at,
        updated_at,
        revoked_at
      )
      SELECT
        account_id,
        bot_id,
        platform,
        external_account_id,
        display_name,
        status,
        config_json,
        created_at,
        updated_at,
        revoked_at
      FROM connector_accounts
    `;
    yield* sql`DROP TABLE connector_accounts`;
  }
  yield* sql`ALTER TABLE connector_accounts_v3 RENAME TO connector_accounts`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS connector_accounts_bot_idx
    ON connector_accounts (bot_id, platform)
  `;
});

/** Moves legacy `automation_runs` history into `bot_automation_runs`, then drops the old table. */
const consolidateAutomationRuns = Effect.fn("BotSchema.consolidateAutomationRuns")(function* (
  sql: SqlClient.SqlClient,
) {
  if (!(yield* tableExists(sql, "automation_runs"))) return;
  const legacyColumns = yield* tableColumns(sql, "automation_runs");
  const chatColumn = legacyColumns.has("chat_id") ? "chat_id" : "NULL";
  const epochColumn = legacyColumns.has("bot_epoch") ? "bot_epoch" : "1";
  yield* sql.unsafe(`
    INSERT OR IGNORE INTO bot_automation_runs (
      run_id,
      automation_id,
      bot_id,
      trigger,
      dedupe_key,
      status,
      scheduled_for,
      execution_chat_id,
      delivery_chat_id,
      target_destination,
      wake_bot,
      model_woken,
      delivery_status,
      context_json,
      epoch,
      created_at,
      updated_at,
      started_at,
      finished_at
    )
    SELECT
      run_id,
      automation_id,
      bot_id,
      'scheduled',
      'legacy:' || run_id,
      CASE status
        WHEN 'scheduled' THEN 'pending'
        WHEN 'claimed' THEN 'dispatching'
        WHEN 'running' THEN 'dispatched'
        WHEN 'skipped' THEN 'skipped_precheck'
        ELSE status
      END,
      scheduled_for,
      ${chatColumn},
      ${chatColumn},
      'chat',
      1,
      0,
      'not_applicable',
      '{}',
      ${epochColumn},
      created_at,
      updated_at,
      started_at,
      finished_at
    FROM automation_runs
  `);
  yield* sql`DROP TABLE automation_runs`;
});

/**
 * storage §5.4: a snapshot digest that disagrees with the authoritative content is a conflict, not
 * a newer truth. Record both sides and refuse to treat the version as switchable until resolved.
 */
const recordHomeContentConflicts = Effect.fn("BotSchema.recordHomeContentConflicts")(function* (
  sql: SqlClient.SqlClient,
) {
  if (!(yield* tableExists(sql, "bot_home_files"))) return;
  if (!(yield* tableExists(sql, "bot_home_snapshot_files"))) return;
  const detectedAt = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<{
    readonly bot_id: string;
    readonly path: string;
    readonly content: string;
    readonly file_revision: number;
    readonly snapshot_revision: number;
    readonly snapshot_sha256: string;
    readonly snapshot_bytes: number;
  }>`
    SELECT
      files.bot_id AS bot_id,
      files.path AS path,
      files.content AS content,
      files.revision AS file_revision,
      snapshot.revision AS snapshot_revision,
      snapshot.sha256 AS snapshot_sha256,
      snapshot.bytes AS snapshot_bytes
    FROM bot_home_files AS files
    JOIN bot_home_snapshot_files AS snapshot
      ON snapshot.bot_id = files.bot_id AND snapshot.path = files.path
    JOIN bots AS bot ON bot.bot_id = files.bot_id
  `;
  for (const row of rows) {
    const contentDigest = sha256Hex(row.content);
    if (contentDigest === row.snapshot_sha256) continue;
    yield* sql`
      INSERT INTO bot_home_conflicts (
        conflict_id,
        bot_id,
        path,
        authoritative_revision,
        authoritative_sha256,
        authoritative_bytes,
        authoritative_source,
        snapshot_revision,
        snapshot_sha256,
        snapshot_bytes,
        snapshot_source,
        detected_at,
        resolved
      ) VALUES (
        ${`home-conflict:${row.bot_id}:${row.path}`},
        ${row.bot_id},
        ${row.path},
        ${Number(row.file_revision)},
        ${contentDigest},
        ${new TextEncoder().encode(row.content).byteLength},
        'bot_home_files',
        ${Number(row.snapshot_revision)},
        ${row.snapshot_sha256},
        ${Number(row.snapshot_bytes)},
        'bot_home_snapshot_files',
        ${detectedAt},
        0
      )
      ON CONFLICT (bot_id, path) DO NOTHING
    `;
  }
});

/**
 * Core v2 authoritative schema. Repairs must never fabricate evidence: a binding with a missing,
 * blank or `pending` provider identity becomes `needs_rebuild` instead of a real session (§5.3).
 */
export const BOT_SCHEMA_MIGRATIONS_V3: BotPersistence.BotMigration = {
  version: 3,
  name: "CoreV2AuthoritativeSchema",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* addColumnIfMissing(sql, "bots", "lifecycle_version", "INTEGER NOT NULL DEFAULT 1");
    yield* addColumnIfMissing(sql, "bots", "default_time_zone", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "kickoff_source", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "kickoff_status", "TEXT NOT NULL DEFAULT 'pending'");
    yield* addColumnIfMissing(sql, "bots", "home_version", "INTEGER NOT NULL DEFAULT 0");
    yield* addColumnIfMissing(sql, "bots", "active_epoch", "INTEGER NOT NULL DEFAULT 1");

    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "binding_id",
      "TEXT NOT NULL DEFAULT ''",
    );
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
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "bot_epoch",
      "INTEGER NOT NULL DEFAULT 1",
    );
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "role_kind",
      "TEXT NOT NULL DEFAULT 'conversation' CHECK (role_kind IN ('conversation', 'work'))",
    );
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "control_version",
      "INTEGER NOT NULL DEFAULT 0",
    );
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "status",
      "TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'needs_rebuild'))",
    );
    yield* addColumnIfMissing(sql, "bot_session_bindings", "revoked_at", "TEXT");
    yield* addColumnIfMissing(sql, "bot_session_bindings", "updated_at", "TEXT");

    yield* addColumnIfMissing(sql, "bot_home_files", "revision", "INTEGER NOT NULL DEFAULT 1");
    yield* addColumnIfMissing(sql, "bot_home_files", "sha256", "TEXT");
    yield* addColumnIfMissing(sql, "bot_home_files", "bytes", "INTEGER");
    yield* addColumnIfMissing(sql, "bot_home_files", "source", "TEXT");

    yield* addColumnIfMissing(sql, "bot_memory_revisions", "path", "TEXT NOT NULL DEFAULT ''");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "digest", "TEXT NOT NULL DEFAULT ''");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "client_request_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_memory_revisions", "source", "TEXT");

    yield* applyStatements(sql, CORE_V2_RUNTIME_SCHEMA);

    // A guard row written before `environment_id` existed predates its indexes too.
    yield* addColumnIfMissing(
      sql,
      "bot_queued_command_guards",
      "environment_id",
      "TEXT NOT NULL DEFAULT ''",
    );
    yield* sql`DROP INDEX IF EXISTS bot_queued_command_guards_thread_status`;
    yield* sql`DROP INDEX IF EXISTS bot_queued_command_guards_message`;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_queued_command_guards_env_thread_status
      ON bot_queued_command_guards (environment_id, thread_id, status)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_queued_command_guards_env_thread_message
      ON bot_queued_command_guards (environment_id, thread_id, message_id)
    `;

    yield* addColumnIfMissing(sql, "bot_outbox_actions", "operation_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "step_key", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "binding_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "lease_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "lease_expires_at", "TEXT");
    yield* addColumnIfMissing(
      sql,
      "bot_outbox_actions",
      "attempt_number",
      "INTEGER NOT NULL DEFAULT 0",
    );
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "command_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "run_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "receipt_json", "TEXT");
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "source_lifecycle_version", "INTEGER");
    yield* addColumnIfMissing(sql, "bot_switch_log", "preflight_verified_at", "TEXT");
    yield* sql`
      CREATE TRIGGER IF NOT EXISTS bot_automation_bot_resume_trigger
      AFTER UPDATE OF status ON bots
      WHEN OLD.status <> 'active' AND NEW.status = 'active'
      BEGIN
        INSERT OR REPLACE INTO bot_automation_bot_pauses (bot_id, resumed_at, paused_at, updated_at)
        VALUES (NEW.bot_id, NEW.updated_at, OLD.paused_at, NEW.updated_at);
      END
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_requests (
        caller_namespace TEXT NOT NULL,
        operation TEXT NOT NULL,
        client_request_id TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_progress' CHECK (
          status IN ('in_progress', 'completed', 'failed')
        ),
        result_kind TEXT,
        result_id TEXT,
        result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (caller_namespace, operation, client_request_id)
      )
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS chat_bindings (
        chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
        generation INTEGER NOT NULL CHECK (generation >= 1),
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('preparing', 'ready', 'superseded', 'failed', 'closed')
        ),
        operation_id TEXT,
        is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
        failure_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (chat_id, generation)
      )
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS chat_bindings_current_chat_uidx
      ON chat_bindings (chat_id)
      WHERE is_current = 1
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS chat_bindings_current_thread_uidx
      ON chat_bindings (environment_id, thread_id)
      WHERE is_current = 1
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        resource_kind TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        bot_id TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        created_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_changes_bot_seq_idx ON bot_changes (bot_id, seq)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_changes_resource_seq_idx ON bot_changes (resource_kind, seq)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_home_conflicts (
        conflict_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        authoritative_revision INTEGER NOT NULL,
        authoritative_sha256 TEXT NOT NULL,
        authoritative_bytes INTEGER NOT NULL,
        authoritative_source TEXT NOT NULL DEFAULT 'bot_home_files',
        snapshot_revision INTEGER NOT NULL,
        snapshot_sha256 TEXT NOT NULL,
        snapshot_bytes INTEGER NOT NULL,
        snapshot_source TEXT NOT NULL DEFAULT 'bot_home_snapshot_files',
        detected_at TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
        resolved_at TEXT,
        resolution TEXT,
        UNIQUE (bot_id, path)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_home_conflicts_unresolved_idx
      ON bot_home_conflicts (bot_id, resolved)
    `;

    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_outbox_actions_operation_step_uidx
      ON bot_outbox_actions (operation_id, step_key)
      WHERE operation_id IS NOT NULL AND step_key IS NOT NULL
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_session_bindings_status_idx
      ON bot_session_bindings (bot_id, status)
    `;

    yield* rebuildConnectorAccounts(sql);
    yield* consolidateAutomationRuns(sql);

    // storage §5.3: a binding without a real provider identity is pending work, not evidence.
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE bot_session_bindings
      SET
        status = 'needs_rebuild',
        updated_at = COALESCE(updated_at, ${nowIso})
      WHERE status <> 'needs_rebuild'
        AND (
          trim(COALESCE(environment_id, '')) = ''
          OR trim(COALESCE(provider_instance_id, '')) = ''
          OR trim(COALESCE(provider_session_id, '')) = ''
          OR trim(provider_session_id) = 'pending'
          OR provider_session_id LIKE 'pending:%'
          OR provider_session_id LIKE '%:pending'
          OR session_id LIKE 'pending:%'
          OR session_id LIKE '%:pending'
          OR trim(COALESCE(binding_id, '')) = ''
        )
    `;
    if ((yield* tableColumns(sql, "bot_session_bindings")).has("epoch")) {
      yield* sql`
        UPDATE bot_session_bindings
        SET bot_epoch = epoch
        WHERE epoch IS NOT NULL AND bot_epoch <> epoch
      `;
    }
    // v2 copied `session_id` into `provider_session_id`; a placeholder copied that way is not an
    // identity, so it is cleared rather than kept as a session the runtime might trust.
    yield* sql`
      UPDATE bot_session_bindings
      SET provider_session_id = ''
      WHERE trim(provider_session_id) = 'pending'
        OR provider_session_id LIKE 'pending:%'
        OR provider_session_id LIKE '%:pending'
    `;

    yield* recordHomeContentConflicts(sql);
  }),
};

export const BOT_V3_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V3,
];

export const BOT_SCHEMA_MIGRATIONS_V4: BotPersistence.BotMigration = {
  version: 4,
  name: "PerBotPrWatchEventsAndAutomationState",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_proactive_settings (
        bot_id TEXT PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
        look_around_json TEXT,
        tidy_up_json TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_automation_bot_pause_watermarks (
        bot_id TEXT PRIMARY KEY,
        paused_watermark_ms INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;

    const prWatchEventColumns = yield* tableColumns(sql, "bot_pr_watch_events");
    if (!prWatchEventColumns.has("bot_id")) {
      yield* sql`DROP TABLE IF EXISTS bot_pr_watch_events_v4`;
      yield* sql`
        CREATE TABLE bot_pr_watch_events_v4 (
          bot_id TEXT NOT NULL,
          pr_key TEXT NOT NULL,
          head_sha TEXT NOT NULL,
          event_kind TEXT NOT NULL,
          automation_id TEXT NOT NULL,
          source TEXT NOT NULL,
          source_event_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (bot_id, pr_key, head_sha, event_kind)
        )
      `;
      if (prWatchEventColumns.size > 0) {
        yield* sql`
          INSERT INTO bot_pr_watch_events_v4 (
            bot_id,
            pr_key,
            head_sha,
            event_kind,
            automation_id,
            source,
            source_event_id,
            created_at
          )
          SELECT
            COALESCE(
              (SELECT a.bot_id FROM automations a WHERE a.automation_id = old.automation_id),
              'unknown'
            ),
            old.pr_key,
            old.head_sha,
            old.event_kind,
            old.automation_id,
            old.source,
            old.source_event_id,
            old.created_at
          FROM bot_pr_watch_events AS old
        `;
        yield* sql`DROP TABLE bot_pr_watch_events`;
      }
      yield* sql`ALTER TABLE bot_pr_watch_events_v4 RENAME TO bot_pr_watch_events`;
    }
  }),
};

export const BOT_V4_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V4,
];

/**
 * Early V5 databases created `bot_group_member_chats` before `machine_id` joined its primary key.
 * Rebuilds that table in place so one bot id on two machines never shares a group chat.
 */
export const ensureBotGroupMemberChatsMachineIdSchema = Effect.fn(
  "BotSchema.ensureBotGroupMemberChatsMachineIdSchema",
)(function* (sql: SqlClient.SqlClient) {
  const columns = yield* tableColumns(sql, "bot_group_member_chats");
  if (columns.size === 0 || columns.has("machine_id")) return;
  yield* sql`DROP INDEX IF EXISTS bot_group_member_chats_chat_uidx`;
  yield* sql`ALTER TABLE bot_group_member_chats RENAME TO bot_group_member_chats_legacy`;
  yield* sql`
    CREATE TABLE bot_group_member_chats (
      group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
      group_thread_id TEXT NOT NULL,
      machine_id TEXT NOT NULL DEFAULT '',
      bot_id TEXT NOT NULL,
      chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (group_id, group_thread_id, machine_id, bot_id)
    )
  `;
  yield* sql`
    INSERT INTO bot_group_member_chats (
      group_id, group_thread_id, machine_id, bot_id, chat_id, created_at, updated_at
    )
    SELECT group_id, group_thread_id, '', bot_id, chat_id, created_at, updated_at
    FROM bot_group_member_chats_legacy
  `;
  yield* sql`DROP TABLE bot_group_member_chats_legacy`;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_group_member_chats_chat_uidx
    ON bot_group_member_chats (chat_id)
  `;
});

/**
 * Every consumer that waits on a bot turn (group room, automation, connector, first run and the
 * proactive passes) records the same run identity and the same settled reply here, so one
 * projection read at reconcile time decides for all of them instead of each re-deriving it.
 */
export const BOT_SCHEMA_MIGRATIONS_V5: BotPersistence.BotMigration = {
  version: 5,
  name: "BotRunOutcomesAndGroupMemberChats",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_run_outcomes (
        outcome_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        user_message_id TEXT,
        run_id TEXT,
        consumer_kind TEXT NOT NULL CHECK (
          consumer_kind IN (
            'group',
            'automation',
            'connector',
            'sidechat_close',
            'first_run',
            'look_around',
            'tidy_up'
          )
        ),
        consumer_ref_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'settled', 'delivered', 'failed', 'cancelled')
        ),
        final_text TEXT,
        quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1)),
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settled_at TEXT,
        delivered_at TEXT
      )
    `;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_run_outcomes_command_consumer_uidx
      ON bot_run_outcomes (command_id, consumer_kind)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_pending_idx
      ON bot_run_outcomes (status, environment_id, updated_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_thread_run_idx
      ON bot_run_outcomes (environment_id, thread_id, run_id)
    `;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_group_member_chats (
        group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        group_thread_id TEXT NOT NULL,
        machine_id TEXT NOT NULL DEFAULT '',
        bot_id TEXT NOT NULL,
        chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (group_id, group_thread_id, machine_id, bot_id)
      )
    `;
    yield* ensureBotGroupMemberChatsMachineIdSchema(sql);
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_group_member_chats_chat_uidx
      ON bot_group_member_chats (chat_id)
    `;

    yield* addColumnIfMissing(sql, "bot_automation_runs", "native_environment_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_automation_runs", "native_thread_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_automation_runs", "native_run_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_automation_runs", "native_command_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_automation_runs", "native_user_message_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_automation_runs", "execution_status", "TEXT");
  }),
};

export const BOT_V5_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V5,
];

export const BOT_SCHEMA_MIGRATIONS_V6: BotPersistence.BotMigration = {
  version: 6,
  name: "BotFoldersAndOrder",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_folders (
        folder_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;

    yield* addColumnIfMissing(sql, "bots", "folder_id", "TEXT");
    yield* addColumnIfMissing(sql, "bots", "position", "INTEGER");
    yield* addColumnIfMissing(
      sql,
      "bots",
      "pinned",
      "INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))",
    );
    yield* addColumnIfMissing(
      sql,
      "bot_session_bindings",
      "session_mode",
      "TEXT NOT NULL DEFAULT 'standard'",
    );
  }),
};

export const BOT_V6_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V6,
];

export const BOT_SCHEMA_MIGRATIONS_V7: BotPersistence.BotMigration = {
  version: 7,
  name: "BotCoordinatorActiveSwitch",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* addColumnIfMissing(sql, "bot_coordinator_state", "active_switch_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_coordinator_state", "home_machine_id", "TEXT");
    yield* addColumnIfMissing(sql, "bot_coordinator_state", "home_grant_public_key", "TEXT");
  }),
};

export const BOT_V7_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V7,
];

/**
 * 2C′ single-writer foundation: H's per-chat authoritative history order (`home_seq`) and the
 * durable structured Home write intent, plus the persistent definition of business execution
 * identity (U2) and execution provenance (U11) for 2D′ to resolve. Every addition is nullable and
 * idempotent, so a V5-rerun or a fresh store converges to the same shape.
 */
export const BOT_SCHEMA_MIGRATIONS_V8: BotPersistence.BotMigration = {
  version: 8,
  name: "BotSingleWriterHistoryOrder",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_chat_history_migrations (
        chat_id TEXT PRIMARY KEY,
        segments INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT NOT NULL
      )
    `;

    // BotChatHistoryMirror owns this table and creates it at layer build, which can happen after
    // this migration on a fresh store. Both sides add the columns idempotently, so either order
    // converges on the same shape.
    if (yield* tableExists(sql, "bot_chat_history_segments")) {
      yield* addColumnIfMissing(sql, "bot_chat_history_segments", "home_seq", "INTEGER");
      yield* addColumnIfMissing(sql, "bot_chat_history_segments", "home_order_state", "TEXT");
      yield* addColumnIfMissing(sql, "bot_chat_history_segments", "home_seq_origin", "TEXT");
      yield* sql`
        CREATE UNIQUE INDEX IF NOT EXISTS bot_chat_history_segments_home_seq_uidx
        ON bot_chat_history_segments (chat_id, home_seq)
        WHERE home_seq IS NOT NULL
      `;
    }

    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_home_file_write_intents (
        intent_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        path TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        content TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        client_request_id TEXT NOT NULL,
        execution_environment_id TEXT NOT NULL,
        execution_epoch INTEGER NOT NULL,
        execution_generation INTEGER,
        binding_version INTEGER,
        binding_id TEXT,
        command_id TEXT,
        chat_id TEXT,
        source TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'committed', 'conflict', 'rejected')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        conflict_reason TEXT,
        last_error TEXT,
        committed_revision INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        committed_at TEXT,
        UNIQUE (bot_id, client_request_id)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_home_file_write_intents_pending_idx
      ON bot_home_file_write_intents (status, updated_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_home_file_write_intents_target_idx
      ON bot_home_file_write_intents (bot_id, path, status)
    `;

    if (yield* tableExists(sql, "bot_run_outcomes")) {
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "execution_environment_id", "TEXT");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "execution_generation", "INTEGER");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "binding_version", "INTEGER");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "binding_id", "TEXT");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "root_run_id", "TEXT");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "answering_run_id", "TEXT");
      yield* addColumnIfMissing(sql, "bot_run_outcomes", "continuations_json", "TEXT");
    }
  }),
};

export const BOT_V8_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V8,
];

/**
 * The result columns of the 2D′ settlement model (spec M2). Writing them as a list keeps the V9
 * rebuild, the runtime DDL in `BotRunOutcomeService`, and the backup import mapping in one place.
 */
export const BOT_RUN_OUTCOME_RESULT_STATES = [
  "pending",
  "success",
  "quiet",
  "failed",
  "interrupted",
  "unknown",
] as const;

/**
 * Consumer kinds that can still register an outcome. `sidechat_close` and `tidy_up` are gone: no
 * production caller ever registered them and no deliverer exists (spec M13 / §19.3). `first_run`
 * stays because the first-greeting flow (F11) may still need it.
 */
export const BOT_RUN_OUTCOME_CONSUMER_KINDS = [
  "group",
  "automation",
  "connector",
  "first_run",
  "look_around",
] as const;

const OUTCOME_RESULT_STATE_CHECK = BOT_RUN_OUTCOME_RESULT_STATES.map((state) => `'${state}'`).join(
  ", ",
);
const OUTCOME_CONSUMER_KIND_CHECK = BOT_RUN_OUTCOME_CONSUMER_KINDS.map((kind) => `'${kind}'`).join(
  ", ",
);

const createBotRunOutcomesV9Sql = (table: string): string =>
  `
  CREATE TABLE ${table} (
    outcome_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    command_id TEXT NOT NULL,
    user_message_id TEXT,
    consumer_kind TEXT NOT NULL CHECK (consumer_kind IN (${OUTCOME_CONSUMER_KIND_CHECK})),
    consumer_ref_json TEXT NOT NULL,
    result_state TEXT NOT NULL CHECK (result_state IN (${OUTCOME_RESULT_STATE_CHECK})),
    result_revision INTEGER NOT NULL DEFAULT 0,
    final_text TEXT,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    settled_at TEXT,
    delivered_at TEXT,
    run_wait_started_at TEXT NOT NULL,
    terminal_observed_at TEXT,
    root_run_id TEXT,
    answering_run_id TEXT,
    continuations_json TEXT NOT NULL DEFAULT '[]',
    execution_environment_id TEXT,
    execution_epoch INTEGER,
    execution_generation INTEGER,
    binding_id TEXT,
    binding_version INTEGER,
    control_version INTEGER,
    origin_action_id TEXT,
    delivery_action_id TEXT,
    next_check_at TEXT,
    archived_at TEXT,
    evidence_json TEXT
  )
`.trim();

/** A pre-V9 row becomes the six-state model without losing anything (spec M2.2). */
const legacyResultStateSql = (hasStatus: boolean, hasQuiet: boolean): string => {
  if (!hasStatus) return "'pending'";
  const quiet = hasQuiet ? "quiet = 1" : "0 = 1";
  return `
  CASE
    WHEN status = 'pending' THEN 'pending'
    WHEN status = 'delivered' AND ${quiet} THEN 'quiet'
    WHEN status = 'delivered' THEN 'success'
    WHEN status = 'settled' AND ${quiet} THEN 'quiet'
    WHEN status = 'settled' THEN 'success'
    WHEN status = 'cancelled' THEN 'interrupted'
    ELSE 'failed'
  END`.trim();
};

/**
 * `sidechat_close` and `tidy_up` are retired consumer kinds (spec M13 / §19.3). A retired row keeps
 * its data and its unique business key by moving to `first_run` — the only remaining kind without a
 * production producer — instead of the migration deleting rows or failing on them.
 */
const legacyConsumerKindSql = `
  CASE
    WHEN consumer_kind IN (${OUTCOME_CONSUMER_KIND_CHECK}) THEN consumer_kind
    ELSE 'first_run'
  END`.trim();

/**
 * Brings `bot_run_outcomes` to the six-state settlement shape (spec M2 / §19.1). Safe to run on
 * every layer build: a fresh store gets the table, a pre-V9 store is rebuilt with its rows mapped,
 * and a V9 store only has its two indexes re-checked. Both the migration and the runtime DDL call
 * it, so there is one definition of the table.
 */
export const ensureBotRunOutcomeSettlementSchema = Effect.fn(
  "BotSchema.ensureBotRunOutcomeSettlementSchema",
)(function* (sql: SqlClient.SqlClient) {
  const ensureIndexes = Effect.gen(function* () {
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_run_outcomes_command_consumer_uidx
      ON bot_run_outcomes (command_id, consumer_kind)
    `;
    yield* sql`DROP INDEX IF EXISTS bot_run_outcomes_pending_idx`;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_pending_idx
      ON bot_run_outcomes (result_state, environment_id, next_check_at)
    `;
    yield* sql`DROP INDEX IF EXISTS bot_run_outcomes_thread_run_idx`;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_thread_run_idx
      ON bot_run_outcomes (environment_id, thread_id, answering_run_id)
    `;
  });

  if (!(yield* tableExists(sql, "bot_run_outcomes"))) {
    yield* sql.unsafe(createBotRunOutcomesV9Sql("bot_run_outcomes"));
    yield* ensureIndexes;
    return;
  }

  const columns = yield* tableColumns(sql, "bot_run_outcomes");
  // A store whose runtime already created the V9 shape keeps its rows untouched.
  if (columns.has("result_state")) {
    yield* ensureIndexes;
    return;
  }

  const hasStatus = columns.has("status");
  const hasQuiet = columns.has("quiet");
  const hasRunId = columns.has("run_id");
  yield* sql`DROP INDEX IF EXISTS bot_run_outcomes_command_consumer_uidx`;
  yield* sql`DROP INDEX IF EXISTS bot_run_outcomes_pending_idx`;
  yield* sql`DROP INDEX IF EXISTS bot_run_outcomes_thread_run_idx`;
  yield* sql`DROP TABLE IF EXISTS bot_run_outcomes_v9`;
  yield* sql.unsafe(createBotRunOutcomesV9Sql("bot_run_outcomes_v9"));
  // `delivered_at` is preserved verbatim: it is the only proof a result reached its target.
  // `settled_at` stays for terminal rows and is NULL for `unknown`, which is not terminal.
  const runId = hasRunId ? "run_id" : "NULL";
  const rootRunId = columns.has("root_run_id") ? `COALESCE(root_run_id, ${runId})` : runId;
  const answeringRunId = columns.has("answering_run_id")
    ? `COALESCE(answering_run_id, ${runId})`
    : runId;
  const continuations = columns.has("continuations_json")
    ? "COALESCE(continuations_json, '[]')"
    : "'[]'";
  const executionEnvironment = columns.has("execution_environment_id")
    ? "COALESCE(execution_environment_id, environment_id)"
    : "environment_id";
  const nullable = (column: string) => (columns.has(column) ? column : "NULL");
  // A retired kind folds to `first_run`; if that command id already has a `first_run` row (or two
  // retired rows), the new unique index (command_id, consumer_kind) cannot be created and the store
  // would retry this migration forever. Refuse up front with the exact ids; no row is deleted or
  // rewritten (F5 keeps all history), and the operator decides how to resolve the collision.
  const collisions = yield* sql<{ readonly command_id: string; readonly outcome_ids: string }>`
    SELECT command_id, group_concat(outcome_id, ',') AS outcome_ids
    FROM bot_run_outcomes
    WHERE consumer_kind = 'first_run'
      OR consumer_kind NOT IN (${OUTCOME_CONSUMER_KIND_CHECK})
    GROUP BY command_id
    HAVING COUNT(*) > 1
    LIMIT 5
  `;
  if (collisions.length > 0) {
    const detail = collisions
      .map((row) => `command ${row.command_id} has outcomes ${row.outcome_ids}`)
      .join("; ");
    return yield* Effect.die(
      new Error(
        `Bot run outcome migration cannot fold a retired consumer kind into "first_run": another outcome already exists for the same command id. Resolve the collision and retry the migration (${detail}).`,
      ),
    );
  }
  yield* sql.unsafe(`
    INSERT INTO bot_run_outcomes_v9 (
      outcome_id, bot_id, environment_id, thread_id, command_id, user_message_id,
      consumer_kind, consumer_ref_json, result_state, result_revision, final_text,
      error_code, error_message, created_at, updated_at, settled_at, delivered_at,
      run_wait_started_at, terminal_observed_at, root_run_id, answering_run_id,
      continuations_json, execution_environment_id, execution_epoch,
      execution_generation, binding_id, binding_version, control_version,
      origin_action_id, delivery_action_id, next_check_at, archived_at, evidence_json
    )
    SELECT
      outcome_id, bot_id, environment_id, thread_id, command_id, user_message_id,
      ${legacyConsumerKindSql}, consumer_ref_json,
      ${legacyResultStateSql(hasStatus, hasQuiet)},
      0, final_text, error_code, error_message, created_at, updated_at, settled_at,
      delivered_at, created_at, NULL, ${rootRunId}, ${answeringRunId}, ${continuations},
      ${executionEnvironment}, NULL, ${nullable("execution_generation")},
      ${nullable("binding_id")}, ${nullable("binding_version")},
      ${nullable("control_version")}, NULL, NULL, NULL, NULL, NULL
    FROM bot_run_outcomes
  `);
  yield* sql`DROP TABLE bot_run_outcomes`;
  yield* sql`ALTER TABLE bot_run_outcomes_v9 RENAME TO bot_run_outcomes`;
  yield* ensureIndexes;
});

export const BOT_SCHEMA_MIGRATIONS_V9: BotPersistence.BotMigration = {
  version: 9,
  name: "BotRunOutcomeSettlement",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureBotRunOutcomeSettlementSchema(sql);
    // H's own result delivery must survive a coordinator epoch change, so the outbox states who
    // owns each action and when it is next due (spec M7 / §18.4).
    yield* addColumnIfMissing(
      sql,
      "bot_outbox_actions",
      "authority",
      "TEXT NOT NULL DEFAULT 'coordinator' CHECK (authority IN ('coordinator', 'home'))",
    );
    yield* addColumnIfMissing(sql, "bot_outbox_actions", "next_attempt_at", "TEXT");
    // Tidy-up's read position: `through` is the last successfully processed instant, `first_from`
    // the start of the first run that did not finish. A failed run never moves either (M10).
    yield* addColumnIfMissing(sql, "bot_look_around_state", "tidy_through_ms", "INTEGER");
    yield* addColumnIfMissing(sql, "bot_look_around_state", "tidy_first_from_ms", "INTEGER");
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_outbox_actions_authority_due
      ON bot_outbox_actions (authority, status, next_attempt_at)
    `;
  }),
};

export const BOT_V9_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V9,
];

export const BOT_SCHEMA_MIGRATIONS_V10: BotPersistence.BotMigration = {
  version: 10,
  name: "BotFirstGreetingAndTidyCursor",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Greeting delivery is independent from the owner's first-run work rules: a greeting can be
    // sent once while owner first-run rules stay pending until the owner's first Home turn.
    yield* addColumnIfMissing(
      sql,
      "bots",
      "first_greeting_status",
      "TEXT NOT NULL DEFAULT 'pending'",
    );
    yield* sql`
      UPDATE bots
      SET first_greeting_status = 'delivered'
      WHERE first_greeting_status = 'pending'
        AND (
          kickoff_status = 'delivered'
          OR EXISTS (
            SELECT 1
            FROM bot_outbox_actions AS o
            WHERE o.bot_id = bots.bot_id
              AND o.command_type = 'first.greeting'
              AND o.status IN ('accepted', 'completed', 'dispatched_unknown', 'frozen_unknown')
          )
        )
    `;
    // Tidy-up's monotonic cursor is the last consumed segment's SQLite rowid; legacy rows with a
    // numeric-only `tidy_through_ms` keep rowid NULL and are read inclusively from that instant.
    yield* addColumnIfMissing(sql, "bot_look_around_state", "tidy_through_rowid", "INTEGER");
  }),
};

export const BOT_V10_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V10,
];

export const BOT_SCHEMA_MIGRATIONS_V11: BotPersistence.BotMigration = {
  version: 11,
  name: "BotModelPreferences",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* addColumnIfMissing(sql, "bots", "model_preferences_json", "TEXT");
  }),
};

export const BOT_V11_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V11,
];

export const BOT_SCHEMA_MIGRATIONS_V12: BotPersistence.BotMigration = {
  version: 12,
  name: "BotItemReassignment",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* addColumnIfMissing(
      sql,
      "items",
      "assignee_kind",
      "TEXT NOT NULL DEFAULT 'bot' CHECK (assignee_kind IN ('bot', 'owner'))",
    );
    yield* addColumnIfMissing(sql, "items", "created_by_bot_id", "TEXT");
    yield* sql`
      UPDATE items
      SET created_by_bot_id = bot_id
      WHERE created_by_bot_id IS NULL
    `;
    yield* sql`DROP INDEX IF EXISTS items_client_request_idx`;
    yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS items_creator_client_request_idx
      ON items (created_by_bot_id, client_request_id)
      WHERE client_request_id IS NOT NULL
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS item_assignment_events (
        event_id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
        version_after INTEGER NOT NULL CHECK (version_after >= 1),
        from_bot_id TEXT NOT NULL,
        from_assignee_kind TEXT NOT NULL CHECK (from_assignee_kind IN ('bot', 'owner')),
        from_chat_id TEXT,
        from_number INTEGER NOT NULL,
        to_bot_id TEXT NOT NULL,
        to_assignee_kind TEXT NOT NULL CHECK (to_assignee_kind IN ('bot', 'owner')),
        to_chat_id TEXT,
        to_number INTEGER NOT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('owner', 'bot', 'system')),
        actor_id TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (item_id, version_after)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS item_assignment_events_item_idx
      ON item_assignment_events (item_id, version_after DESC)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS item_assignment_events_from_number_idx
      ON item_assignment_events (from_bot_id, from_number)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS item_assignment_events_to_number_idx
      ON item_assignment_events (to_bot_id, to_number)
    `;
  }),
};

export const BOT_V12_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V12,
];

export const BOT_SCHEMA_MIGRATIONS_V13: BotPersistence.BotMigration = {
  version: 13,
  name: "BotWebhooks",
  sql: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_webhooks (
        hook_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        automation_id TEXT NOT NULL REFERENCES automations(automation_id) ON DELETE CASCADE,
        chat_id TEXT REFERENCES chats(chat_id) ON DELETE SET NULL,
        token_hash TEXT NOT NULL,
        token_ref TEXT NOT NULL,
        hmac_enabled INTEGER NOT NULL DEFAULT 0 CHECK (hmac_enabled IN (0, 1)),
        hmac_secret_ref TEXT,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        rotated_at TEXT,
        revoked_at TEXT,
        UNIQUE (automation_id)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_webhooks_bot_enabled_idx
      ON bot_webhooks (bot_id, enabled)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_webhooks_automation_idx
      ON bot_webhooks (automation_id)
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_webhook_deliveries (
        delivery_row_id TEXT PRIMARY KEY,
        hook_id TEXT NOT NULL REFERENCES bot_webhooks(hook_id) ON DELETE CASCADE,
        delivery_id TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('relay', 'direct')),
        method TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (
          outcome IN (
            'pending',
            'accepted',
            'duplicate',
            'rejected_signature',
            'disabled',
            'bot_paused',
            'error'
          )
        ),
        run_id TEXT,
        received_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (hook_id, delivery_id)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_webhook_deliveries_hook_idx
      ON bot_webhook_deliveries (hook_id, received_at DESC)
    `;
  }),
};

export const BOT_V13_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  BOT_SCHEMA_MIGRATIONS_V13,
];

export const BOT_FULL_MIGRATIONS: ReadonlyArray<BotPersistence.BotMigration> = [
  ...BotPersistence.CORE_BOT_MIGRATIONS,
  ...BOT_V2_MIGRATIONS,
  ...BOT_V3_MIGRATIONS,
  ...BOT_V4_MIGRATIONS,
  ...BOT_V5_MIGRATIONS,
  ...BOT_V6_MIGRATIONS,
  ...BOT_V7_MIGRATIONS,
  ...BOT_V8_MIGRATIONS,
  ...BOT_V9_MIGRATIONS,
  ...BOT_V10_MIGRATIONS,
  ...BOT_V11_MIGRATIONS,
  ...BOT_V12_MIGRATIONS,
  ...BOT_V13_MIGRATIONS,
];
