// oxlint-disable effecttsgo/node-builtin-import -- The tests create synthetic SQLite fixtures under temporary directories and inspect imported rows and files directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { MessageId, PlanId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeThread,
  makeTurnItem,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  T3ImportInvalidPathError,
  T3ImportSourceMissingError,
  T3ImportUnsupportedMigrationError,
} from "./ImportFromT3.ts";
import {
  applyPendingT3UserDataIncremental,
  importT3UserDataIncremental,
  stageT3UserDataIncremental,
  T3ImportIncrementalAttachmentError,
  T3ImportIncrementalCollisionError,
  T3ImportIncrementalTargetMissingError,
  T3ImportIncrementalUnsupportedError,
} from "./ImportFromT3Incremental.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";

type Row = Record<string, unknown>;

const SCHEMA_SQL = `
CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE projection_projects (
  project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
  scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT, default_model_selection_json TEXT, default_thread_env_mode TEXT,
  favicon_path TEXT, auto_pull INTEGER NOT NULL DEFAULT 0, project_icon_json TEXT,
  pinned_at TEXT, archived_at TEXT, has_custom_title INTEGER NOT NULL DEFAULT 0,
  tracked_folders_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, deleted_at TEXT, runtime_mode TEXT NOT NULL DEFAULT 'full-access',
  interaction_mode TEXT NOT NULL DEFAULT 'default', model_selection_json TEXT,
  archived_at TEXT, latest_user_message_at TEXT, pending_approval_count INTEGER NOT NULL DEFAULT 0,
  pending_user_input_count INTEGER NOT NULL DEFAULT 0,
  has_actionable_proposed_plan INTEGER NOT NULL DEFAULT 0, settled_override TEXT,
  settled_at TEXT, snoozed_until TEXT, snoozed_at TEXT, title_regeneration_request_id TEXT,
  title_regeneration_started_at TEXT, pinned_at TEXT, pin_order_key TEXT,
  linked_pull_request_json TEXT, unsettled_at TEXT, branch_pull_request_json TEXT,
  active_order_key TEXT, title_state_json TEXT, auto_settle_disabled_at TEXT
);
CREATE TABLE projection_thread_messages (
  message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL,
  text TEXT NOT NULL, is_streaming INTEGER NOT NULL, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, attachments_json TEXT, context_json TEXT
);
CREATE TABLE projection_thread_sessions (
  thread_id TEXT PRIMARY KEY, status TEXT NOT NULL, provider_name TEXT,
  provider_session_id TEXT, provider_thread_id TEXT, active_turn_id TEXT, last_error TEXT,
  updated_at TEXT NOT NULL, runtime_mode TEXT NOT NULL DEFAULT 'full-access',
  provider_instance_id TEXT
);
CREATE TABLE projection_thread_pull_requests (
  thread_id TEXT NOT NULL, host TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL,
  url TEXT NOT NULL, source TEXT NOT NULL, linked_at TEXT NOT NULL, snapshot_json TEXT,
  stack_json TEXT, PRIMARY KEY (thread_id, host, repository, number)
);
CREATE TABLE orchestration_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  aggregate_kind TEXT NOT NULL, stream_id TEXT NOT NULL, stream_version INTEGER NOT NULL,
  event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, command_id TEXT,
  causation_event_id TEXT, correlation_id TEXT, actor_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
  application_event_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE orchestration_command_receipts (
  command_id TEXT PRIMARY KEY, aggregate_kind TEXT NOT NULL, aggregate_id TEXT NOT NULL,
  accepted_at TEXT NOT NULL, result_sequence INTEGER NOT NULL, status TEXT NOT NULL,
  error TEXT, command_type TEXT NOT NULL DEFAULT 'legacy'
);
CREATE TABLE orchestration_v2_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, command_id TEXT,
  thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT, provider TEXT, raw_event_id TEXT,
  event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  driver TEXT, provider_instance_id TEXT
);
CREATE TABLE orchestration_v2_command_receipts (
  command_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, command_type TEXT NOT NULL,
  accepted_at TEXT NOT NULL, result_sequence INTEGER NOT NULL, status TEXT NOT NULL, error TEXT
);
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL,
  active_provider_thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL,
  provider_instance_id TEXT, fork_run_ids_json TEXT
);
CREATE TABLE orchestration_v2_projection_runs (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, provider TEXT NOT NULL,
  provider_thread_id TEXT, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT,
  payload_json TEXT NOT NULL, provider_instance_id TEXT,
  model_anchor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE orchestration_v2_projection_run_attempts (
  attempt_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
  attempt_ordinal INTEGER NOT NULL, root_node_id TEXT NOT NULL, provider TEXT NOT NULL,
  provider_thread_id TEXT NOT NULL, provider_turn_id TEXT, status TEXT NOT NULL,
  payload_json TEXT NOT NULL, provider_instance_id TEXT
);
CREATE TABLE orchestration_v2_projection_nodes (
  node_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, parent_node_id TEXT,
  root_node_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
  provider_thread_id TEXT, provider_turn_id TEXT, runtime_request_id TEXT,
  checkpoint_scope_id TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_provider_sessions (
  provider_session_id TEXT PRIMARY KEY, thread_id TEXT, provider TEXT NOT NULL,
  status TEXT NOT NULL, model TEXT, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  driver TEXT, provider_instance_id TEXT
);
CREATE TABLE orchestration_v2_projection_provider_threads (
  provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, owner_node_id TEXT, provider TEXT NOT NULL,
  provider_session_id TEXT, status TEXT NOT NULL, first_run_ordinal INTEGER,
  last_run_ordinal INTEGER, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  driver TEXT, provider_instance_id TEXT
);
CREATE TABLE orchestration_v2_projection_provider_session_bindings (
  provider_session_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  PRIMARY KEY (provider_session_id, thread_id)
);
CREATE TABLE orchestration_v2_projection_provider_turns (
  provider_turn_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, provider_thread_id TEXT NOT NULL,
  node_id TEXT NOT NULL, run_attempt_id TEXT, ordinal INTEGER NOT NULL, status TEXT NOT NULL,
  started_at TEXT, completed_at TEXT, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_runtime_requests (
  runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, node_id TEXT NOT NULL,
  provider_turn_id TEXT, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
  resolved_at TEXT, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_messages (
  message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT,
  role TEXT NOT NULL, streaming INTEGER NOT NULL, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, search_text TEXT, cjk_bigrams TEXT
);
CREATE TABLE orchestration_v2_projection_plans (
  plan_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_turn_items (
  turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT,
  provider_thread_id TEXT, provider_turn_id TEXT, parent_item_id TEXT, ordinal INTEGER NOT NULL,
  type TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  inline_work_output INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE orchestration_v2_turn_item_positions (
  thread_id TEXT NOT NULL, turn_item_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  PRIMARY KEY (thread_id, turn_item_id), UNIQUE (thread_id, ordinal)
);
CREATE TABLE orchestration_v2_projection_checkpoint_scopes (
  scope_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT NOT NULL,
  parent_scope_id TEXT, provider_thread_id TEXT, kind TEXT NOT NULL,
  ordinal_within_parent INTEGER NOT NULL, advances_app_run_count INTEGER NOT NULL,
  created_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_checkpoints (
  checkpoint_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, scope_id TEXT NOT NULL, run_id TEXT,
  node_id TEXT NOT NULL, parent_checkpoint_id TEXT, ordinal_within_scope INTEGER NOT NULL,
  app_run_ordinal INTEGER, status TEXT NOT NULL, captured_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_context_handoffs (
  context_handoff_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, target_run_id TEXT NOT NULL,
  to_provider_thread_id TEXT NOT NULL, strategy TEXT NOT NULL, status TEXT NOT NULL,
  updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_context_transfers (
  context_transfer_id TEXT PRIMARY KEY, source_thread_id TEXT NOT NULL,
  target_thread_id TEXT NOT NULL, target_run_id TEXT, type TEXT NOT NULL, status TEXT NOT NULL,
  source_provider TEXT, target_provider TEXT, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  source_provider_instance_id TEXT, target_provider_instance_id TEXT
);
CREATE TABLE orchestration_v2_projection_subagents (
  subagent_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, parent_node_id TEXT NOT NULL,
  provider TEXT NOT NULL, provider_thread_id TEXT, child_thread_id TEXT, origin TEXT NOT NULL,
  status TEXT NOT NULL, started_at TEXT, completed_at TEXT, updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL, driver TEXT, provider_instance_id TEXT,
  completion_delivery_state TEXT
);
CREATE TABLE orchestration_v2_legacy_imports (
  thread_id TEXT PRIMARY KEY, source_updated_at TEXT NOT NULL, shell_imported_at TEXT NOT NULL,
  transcript_imported_at TEXT, imported_message_count INTEGER NOT NULL DEFAULT 0, last_error TEXT
);
CREATE TABLE orchestration_v2_projection_metadata (
  projection_name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, last_sequence INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_turn_item_counts (
  thread_id TEXT NOT NULL, run_key TEXT NOT NULL, item_count INTEGER NOT NULL,
  PRIMARY KEY (thread_id, run_key)
);
CREATE TABLE orchestration_v2_projection_thread_item_counts (
  thread_id TEXT PRIMARY KEY, item_count INTEGER NOT NULL
);
CREATE TABLE orchestration_v2_projection_turn_item_ordinal_buckets (
  thread_id TEXT NOT NULL, level INTEGER NOT NULL, bucket INTEGER NOT NULL,
  item_count INTEGER NOT NULL, PRIMARY KEY (thread_id, level, bucket)
);
CREATE TABLE auth_sessions (session_id TEXT PRIMARY KEY, subject TEXT);
CREATE TABLE auth_pairing_links (id TEXT PRIMARY KEY, credential TEXT);
CREATE TABLE auth_connect_devices (proof_key_thumbprint TEXT PRIMARY KEY);
CREATE TABLE peer_environment_links (environment_id TEXT PRIMARY KEY, secret_name TEXT);
CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, enabled INTEGER, next_run_at TEXT, last_run_status TEXT, webhook_token TEXT, webhook_secret TEXT);
CREATE TABLE scheduled_task_webhook_pending (delivery_id TEXT PRIMARY KEY);
CREATE TABLE workflow_triggers (trigger_id TEXT PRIMARY KEY, next_at TEXT);
CREATE TABLE workflow_hooks (hook_id TEXT PRIMARY KEY, token TEXT);
CREATE TABLE pending_settle_scripts (thread_id TEXT PRIMARY KEY, settled_at TEXT);
CREATE TABLE orchestration_v2_effect_outbox (effect_id TEXT PRIMARY KEY, thread_id TEXT);
CREATE TABLE orchestration_v2_effect_outbox_next (effect_id TEXT PRIMARY KEY);
CREATE TABLE provider_session_runtime (thread_id TEXT PRIMARY KEY, provider_name TEXT, adapter_key TEXT, status TEXT, last_seen_at TEXT);
CREATE TABLE orchestration_v2_thread_launch_workflows (command_id TEXT PRIMARY KEY, thread_id TEXT);
`;

const createSchema = (databasePath: string): void => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec(SCHEMA_SQL);
    const insert = database.prepare(
      "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (?, ?)",
    );
    for (const [id, name] of migrationManifest) insert.run(id, name);
  } finally {
    database.close();
  }
};

const insert = (database: NodeSqlite.DatabaseSync, table: string, row: Row): void => {
  const columns = Object.keys(row);
  const sql = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  database.prepare(sql).run(...columns.map((column) => row[column] as never));
};

const update = (
  database: NodeSqlite.DatabaseSync,
  table: string,
  where: string,
  params: ReadonlyArray<unknown>,
  row: Row,
): void => {
  const columns = Object.keys(row);
  const sql = `UPDATE "${table}" SET ${columns.map((column) => `"${column}" = ?`).join(", ")} WHERE ${where}`;
  database
    .prepare(sql)
    .run(...columns.map((column) => row[column] as never), ...(params as never[]));
};

const selectAll = (
  database: NodeSqlite.DatabaseSync,
  table: string,
  where = "1 = 1",
  params: ReadonlyArray<unknown> = [],
): Row[] =>
  database.prepare(`SELECT * FROM "${table}" WHERE ${where}`).all(...(params as never[])) as Row[];

const fingerprint = async (path: string): Promise<string> =>
  NodeCrypto.createHash("sha256")
    .update(await NodeFSP.readFile(path))
    .digest("hex");

const exists = async (path: string): Promise<boolean> =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

const tableExists = (database: NodeSqlite.DatabaseSync, tableName: string): boolean =>
  database
    .prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(tableName) !== undefined;

const migrateRealDatabase = (databasePath: string) =>
  runMigrations().pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

const expectRejection = async <E extends Error>(
  promise: Promise<unknown>,
  errorType: new (...args: any[]) => E,
): Promise<E> => {
  try {
    await promise;
  } catch (error) {
    assert.instanceOf(error, errorType);
    return error as E;
  }
  throw new Error(`Expected rejection with ${errorType.name}`);
};

const iso = "2026-12-27T00:00:00.000Z";

const insertProject = (
  database: NodeSqlite.DatabaseSync,
  projectId: string,
  title: string,
  workspaceRoot: string,
) => {
  insert(database, "projection_projects", {
    project_id: projectId,
    title,
    workspace_root: workspaceRoot,
    scripts_json: "[]",
    created_at: iso,
    updated_at: iso,
  });
};

const insertThread = (
  database: NodeSqlite.DatabaseSync,
  threadId: string,
  projectId: string,
  title: string,
  extra: Row = {},
) => {
  insert(database, "orchestration_v2_projection_threads", {
    thread_id: threadId,
    project_id: projectId,
    title,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: iso,
    updated_at: iso,
    payload_json: JSON.stringify({ id: threadId, projectId, title }),
    ...extra,
  });
};

const insertEvent = (
  database: NodeSqlite.DatabaseSync,
  event: {
    readonly sequence?: number;
    readonly eventId: string;
    readonly kind?: "thread" | "project";
    readonly streamId: string;
    readonly streamVersion: number;
    readonly eventType: string;
    readonly payload: unknown;
    readonly version?: 1 | 2;
    readonly metadata?: unknown;
  },
) => {
  insert(database, "orchestration_events", {
    ...(event.sequence === undefined ? {} : { sequence: event.sequence }),
    event_id: event.eventId,
    aggregate_kind: event.kind ?? "thread",
    stream_id: event.streamId,
    stream_version: event.streamVersion,
    event_type: event.eventType,
    occurred_at: iso,
    actor_kind: "server",
    payload_json: JSON.stringify(event.payload),
    metadata_json: JSON.stringify(event.metadata ?? {}),
    application_event_version: event.version ?? 2,
  });
};

const writeAttachment = async (sourceDir: string, relative: string, bytes: string) => {
  const path = NodePath.join(sourceDir, "attachments", relative);
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, bytes);
};

const makeComprehensiveFixture = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-import-"));
  const sourceDir = NodePath.join(root, "t3");
  const targetDir = NodePath.join(root, "chaos");
  await NodeFSP.mkdir(sourceDir, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(targetDir, "attachments"), { recursive: true });
  createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
  createSchema(NodePath.join(targetDir, "statev2.sqlite"));

  const targetDb = new NodeSqlite.DatabaseSync(NodePath.join(targetDir, "statev2.sqlite"));
  try {
    insertProject(targetDb, "proj-existing", "Target project", "/target/project");
    insertThread(targetDb, "thread-existing", "proj-existing", "Target existing", {
      payload_json: JSON.stringify({
        id: "thread-existing",
        projectId: "proj-existing",
        title: "Target existing",
      }),
    });
    insertEvent(targetDb, {
      sequence: 5,
      eventId: "ev-target-existing",
      streamId: "thread-existing",
      streamVersion: 0,
      eventType: "thread.created",
      payload: { id: "thread-existing" },
    });
    insert(targetDb, "orchestration_command_receipts", {
      command_id: "cmd-target-existing",
      aggregate_kind: "thread",
      aggregate_id: "thread-existing",
      accepted_at: iso,
      result_sequence: 5,
      status: "accepted",
      error: null,
      command_type: "thread.send",
    });
    insert(targetDb, "orchestration_v2_projection_metadata", {
      projection_name: "thread-projections",
      schema_version: 2,
      last_sequence: 5,
      updated_at: iso,
    });
    insert(targetDb, "orchestration_v2_projection_metadata", {
      projection_name: "event-log-pruned-through",
      schema_version: 2,
      last_sequence: 7,
      updated_at: iso,
    });
    insert(targetDb, "orchestration_v2_projection_metadata", {
      projection_name: "event-log-run:target",
      schema_version: 2,
      last_sequence: 5,
      updated_at: iso,
    });
  } finally {
    targetDb.close();
  }
  await NodeFSP.writeFile(NodePath.join(targetDir, "attachments", "existing.txt"), "keep-me");

  const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
  try {
    insertProject(
      sourceDb,
      "proj-existing",
      "Source project should not overwrite",
      "/source/project",
    );
    insertProject(sourceDb, "proj-new", "New project", "/source/new-project");
    insertThread(
      sourceDb,
      "thread-existing",
      "proj-existing",
      "Source existing should be skipped",
      {
        payload_json: JSON.stringify({
          id: "thread-existing",
          projectId: "proj-existing",
          title: "Source existing",
        }),
      },
    );
    insertThread(sourceDb, "thread-new", "proj-new", "New thread", {
      payload_json: JSON.stringify({
        id: "thread-new",
        projectId: "proj-new",
        title: "New thread",
        guestShare: { id: "share-1", host: "guest.example", messages: [] },
        limitRecovery: { autoResume: true, requestId: "req" },
      }),
    });
    insertThread(sourceDb, "thread-reuse", "proj-existing", "Reused project thread");
    insert(sourceDb, "projection_threads", {
      thread_id: "thread-new",
      project_id: "proj-new",
      title: "Legacy new thread",
      created_at: iso,
      updated_at: iso,
    });
    insert(sourceDb, "projection_thread_messages", {
      message_id: "v1msg",
      thread_id: "thread-new",
      role: "user",
      text: "legacy message",
      is_streaming: 0,
      created_at: iso,
      updated_at: iso,
      attachments_json: JSON.stringify([
        {
          id: "att-v1",
          type: "file",
          name: "c.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 2,
        },
      ]),
      context_json: JSON.stringify({ records: [{ kind: "image", attachmentId: "att-v1-ctx" }] }),
    });
    insert(sourceDb, "projection_thread_sessions", {
      thread_id: "thread-new",
      status: "idle",
      updated_at: iso,
    });
    insert(sourceDb, "projection_thread_pull_requests", {
      thread_id: "thread-new",
      host: "github.com",
      repository: "org/repo",
      number: 1,
      url: "https://github.com/org/repo/pull/1",
      source: "manual",
      linked_at: iso,
    });
    insert(sourceDb, "orchestration_v2_projection_runs", {
      run_id: "run-new",
      thread_id: "thread-new",
      ordinal: 1,
      provider: "codex",
      provider_thread_id: "pthread-new",
      status: "running",
      requested_at: iso,
      payload_json: JSON.stringify({
        id: "run-new",
        status: "running",
        delegatedCompletion: { generation: 1, messageId: "m", taskIds: ["task-1"] },
        delegatedTaskId: "task-1",
      }),
    });
    insert(sourceDb, "orchestration_v2_projection_run_attempts", {
      attempt_id: "attempt-new",
      thread_id: "thread-new",
      run_id: "run-new",
      attempt_ordinal: 1,
      root_node_id: "node-new",
      provider: "codex",
      provider_thread_id: "pthread-new",
      status: "running",
      payload_json: JSON.stringify({ id: "attempt-new", status: "running" }),
    });
    insert(sourceDb, "orchestration_v2_projection_nodes", {
      node_id: "node-new",
      thread_id: "thread-new",
      run_id: "run-new",
      root_node_id: "node-new",
      kind: "root_turn",
      status: "running",
      payload_json: JSON.stringify({ id: "node-new", status: "running" }),
    });
    insert(sourceDb, "orchestration_v2_projection_provider_sessions", {
      provider_session_id: "session-new",
      thread_id: "thread-new",
      provider: "codex",
      status: "running",
      updated_at: iso,
      payload_json: JSON.stringify({ id: "session-new", status: "running" }),
    });
    insert(sourceDb, "orchestration_v2_projection_provider_threads", {
      provider_thread_id: "pthread-new",
      thread_id: "thread-new",
      provider: "codex",
      provider_session_id: "session-new",
      status: "active",
      updated_at: iso,
      payload_json: JSON.stringify({
        id: "pthread-new",
        status: "active",
        pendingBackgroundTasks: [{ taskId: "bg-1" }],
      }),
    });
    insert(sourceDb, "orchestration_v2_projection_provider_session_bindings", {
      provider_session_id: "session-new",
      thread_id: "thread-new",
    });
    insert(sourceDb, "orchestration_v2_projection_provider_turns", {
      provider_turn_id: "pturn-new",
      thread_id: "thread-new",
      provider_thread_id: "pthread-new",
      node_id: "node-new",
      ordinal: 1,
      status: "running",
      payload_json: JSON.stringify({ id: "pturn-new", status: "running" }),
    });
    insert(sourceDb, "orchestration_v2_projection_runtime_requests", {
      runtime_request_id: "req-new",
      thread_id: "thread-new",
      node_id: "node-new",
      kind: "user_input",
      status: "pending",
      created_at: iso,
      payload_json: JSON.stringify({ id: "req-new", status: "pending" }),
    });
    insert(sourceDb, "orchestration_v2_projection_messages", {
      message_id: "msg-new",
      thread_id: "thread-new",
      role: "user",
      streaming: 1,
      created_at: iso,
      updated_at: iso,
      payload_json: JSON.stringify({
        id: "msg-new",
        streaming: true,
        attachments: [
          { id: "att-msg", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 3 },
        ],
      }),
    });
    insert(sourceDb, "orchestration_v2_projection_turn_items", {
      turn_item_id: "item-new",
      thread_id: "thread-new",
      ordinal: 1,
      type: "user_message",
      status: "pending",
      updated_at: iso,
      payload_json: JSON.stringify({
        id: "item-new",
        type: "user_message",
        status: "pending",
        streaming: true,
        attachments: [
          {
            id: "att-item",
            type: "file",
            name: "b.bin",
            mimeType: "application/octet-stream",
            sizeBytes: 3,
          },
        ],
        context: { records: [{ kind: "image", attachmentId: "att-ctx" }] },
      }),
    });
    insert(sourceDb, "orchestration_v2_projection_turn_items", {
      turn_item_id: "item-rec",
      thread_id: "thread-new",
      ordinal: 2,
      type: "dynamic_tool",
      status: "completed",
      updated_at: iso,
      payload_json: JSON.stringify({
        id: "item-rec",
        type: "dynamic_tool",
        status: "completed",
        toolName: "mcp__t3-code__preview_recording_stop",
        output: { id: "att-rec" },
      }),
    });
    insert(sourceDb, "orchestration_v2_turn_item_positions", {
      thread_id: "thread-new",
      turn_item_id: "item-new",
      ordinal: 1,
    });
    insert(sourceDb, "orchestration_v2_projection_turn_item_counts", {
      thread_id: "thread-new",
      run_key: "",
      item_count: 2,
    });
    insert(sourceDb, "orchestration_v2_projection_thread_item_counts", {
      thread_id: "thread-new",
      item_count: 2,
    });
    insert(sourceDb, "orchestration_v2_projection_turn_item_ordinal_buckets", {
      thread_id: "thread-new",
      level: 2,
      bucket: 0,
      item_count: 2,
    });
    insert(sourceDb, "orchestration_v2_projection_context_handoffs", {
      context_handoff_id: "handoff-new",
      thread_id: "thread-new",
      target_run_id: "run-new",
      to_provider_thread_id: "pthread-new",
      strategy: "manual_context",
      status: "pending",
      updated_at: iso,
      payload_json: JSON.stringify({ id: "handoff-new", status: "pending" }),
    });
    insert(sourceDb, "orchestration_v2_projection_context_transfers", {
      context_transfer_id: "transfer-new",
      source_thread_id: "thread-existing",
      target_thread_id: "thread-new",
      type: "fork",
      status: "pending",
      updated_at: iso,
      payload_json: JSON.stringify({ id: "transfer-new", status: "pending" }),
    });
    insert(sourceDb, "orchestration_v2_legacy_imports", {
      thread_id: "thread-new",
      source_updated_at: iso,
      shell_imported_at: iso,
      transcript_imported_at: iso,
      imported_message_count: 1,
    });
    insertEvent(sourceDb, {
      sequence: 1,
      eventId: "ev-proj-new",
      kind: "project",
      streamId: "proj-new",
      streamVersion: 0,
      eventType: "project.created",
      payload: { projectId: "proj-new", title: "New project" },
    });
    insertEvent(sourceDb, {
      sequence: 2,
      eventId: "ev-existing-src",
      streamId: "thread-existing",
      streamVersion: 0,
      eventType: "thread.created",
      payload: { id: "thread-existing" },
    });
    insertEvent(sourceDb, {
      sequence: 3,
      eventId: "ev-new-created",
      streamId: "thread-new",
      streamVersion: 0,
      eventType: "thread.created",
      payload: { id: "thread-new", title: "New thread" },
    });
    insertEvent(sourceDb, {
      sequence: 4,
      eventId: "ev-anchor",
      streamId: "thread-new",
      streamVersion: 1,
      eventType: "subagent.updated",
      payload: { id: "anchor", prompt: "long prompt", progress: "reading", status: "running" },
    });
    insertEvent(sourceDb, {
      sequence: 5,
      eventId: "ev-borrow",
      streamId: "thread-new",
      streamVersion: 2,
      eventType: "turn-item.updated",
      payload: { id: "item-new", prompt: "", promptSequence: 4, status: "completed" },
    });
    insertEvent(sourceDb, {
      sequence: 6,
      eventId: "ev-v1",
      streamId: "thread-new",
      streamVersion: 3,
      eventType: "thread.message-sent",
      payload: { text: "v1 event" },
      version: 1,
    });
    insertEvent(sourceDb, {
      sequence: 7,
      eventId: "ev-reuse",
      streamId: "thread-reuse",
      streamVersion: 0,
      eventType: "thread.created",
      payload: { id: "thread-reuse" },
    });
    insertEvent(sourceDb, {
      sequence: 8,
      eventId: "ev-proj-existing-src",
      kind: "project",
      streamId: "proj-existing",
      streamVersion: 0,
      eventType: "project.meta-updated",
      payload: { projectId: "proj-existing", title: "Should not import" },
    });
    insert(sourceDb, "orchestration_command_receipts", {
      command_id: "cmd-new",
      aggregate_kind: "thread",
      aggregate_id: "thread-new",
      accepted_at: iso,
      result_sequence: 4,
      status: "accepted",
      error: null,
      command_type: "thread.send",
    });
    insert(sourceDb, "orchestration_command_receipts", {
      command_id: "cmd-dangling",
      aggregate_kind: "thread",
      aggregate_id: "thread-new",
      accepted_at: iso,
      result_sequence: 99,
      status: "accepted",
      error: null,
      command_type: "thread.send",
    });
    insert(sourceDb, "orchestration_command_receipts", {
      command_id: "cmd-existing-src",
      aggregate_kind: "thread",
      aggregate_id: "thread-existing",
      accepted_at: iso,
      result_sequence: 2,
      status: "accepted",
      error: null,
      command_type: "thread.send",
    });
    insert(sourceDb, "orchestration_v2_events", {
      sequence: 1,
      event_id: "v2ev-new",
      thread_id: "thread-new",
      event_type: "thread.created",
      occurred_at: iso,
      payload_json: JSON.stringify({ id: "thread-new" }),
    });
    insert(sourceDb, "orchestration_v2_command_receipts", {
      command_id: "v2cmd-new",
      thread_id: "thread-new",
      command_type: "thread.send",
      accepted_at: iso,
      result_sequence: 1,
      status: "accepted",
      error: null,
    });
    insert(sourceDb, "orchestration_v2_projection_metadata", {
      projection_name: "thread-projections",
      schema_version: 2,
      last_sequence: 8,
      updated_at: iso,
    });
    insert(sourceDb, "orchestration_v2_projection_metadata", {
      projection_name: "event-log-pruned-through",
      schema_version: 2,
      last_sequence: 50,
      updated_at: iso,
    });
    insert(sourceDb, "orchestration_v2_projection_metadata", {
      projection_name: "event-log-run:source",
      schema_version: 2,
      last_sequence: 8,
      updated_at: iso,
    });
    insert(sourceDb, "orchestration_v2_projection_metadata", {
      projection_name: "expired-output:thread-new",
      schema_version: 2,
      last_sequence: 2,
      updated_at: iso,
    });
    insert(sourceDb, "auth_sessions", { session_id: "secret-session", subject: "alice" });
    insert(sourceDb, "auth_pairing_links", { id: "pair-1", credential: "secret-token" });
    insert(sourceDb, "auth_connect_devices", { proof_key_thumbprint: "thumb-1" });
    insert(sourceDb, "peer_environment_links", {
      environment_id: "peer-1",
      secret_name: "peer-secret",
    });
    insert(sourceDb, "scheduled_tasks", {
      task_id: "task-1",
      enabled: 1,
      next_run_at: iso,
      last_run_status: "completed",
      webhook_token: "tok",
      webhook_secret: "sec",
    });
    insert(sourceDb, "scheduled_task_webhook_pending", { delivery_id: "delivery-1" });
    insert(sourceDb, "workflow_triggers", { trigger_id: "trigger-1", next_at: iso });
    insert(sourceDb, "workflow_hooks", { hook_id: "hook-1", token: "hook-secret" });
    insert(sourceDb, "pending_settle_scripts", { thread_id: "thread-new", settled_at: iso });
    insert(sourceDb, "orchestration_v2_effect_outbox", {
      effect_id: "effect-1",
      thread_id: "thread-new",
    });
    insert(sourceDb, "orchestration_v2_effect_outbox_next", { effect_id: "effect-2" });
    insert(sourceDb, "provider_session_runtime", {
      thread_id: "thread-new",
      provider_name: "codex",
      adapter_key: "codex",
      status: "running",
      last_seen_at: iso,
    });
    insert(sourceDb, "orchestration_v2_thread_launch_workflows", {
      command_id: "launch-1",
      thread_id: "thread-new",
    });
  } finally {
    sourceDb.close();
  }
  for (const [relative, bytes] of [
    ["att-msg.png", "png"],
    ["att-item.bin", "bin"],
    ["att-item.bin.txt", "bin-text"],
    ["att-ctx.png", "ctx"],
    ["att-rec.webm", "rec"],
    ["att-v1.bin", "v1"],
    ["att-v1-ctx.png", "v1ctx"],
    ["unreferenced.bin", "unused"],
  ] as const) {
    await writeAttachment(sourceDir, relative, bytes);
  }
  return { root, sourceDir, targetDir };
};

describe("ImportFromT3Incremental", () => {
  it("stages and applies only missing threads/projects, remaps sequences, sanitizes authority, and preserves target rows", async () => {
    const fixture = await makeComprehensiveFixture();
    try {
      const sourceDbPath = NodePath.join(fixture.sourceDir, "statev2.sqlite");
      const targetDbPath = NodePath.join(fixture.targetDir, "statev2.sqlite");
      const sourceBefore = await fingerprint(sourceDbPath);
      const targetBefore = await fingerprint(targetDbPath);
      const phases: string[] = [];

      const staged = await stageT3UserDataIncremental({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
        onProgress: (phase) => phases.push(phase),
      });
      assert.deepEqual(
        {
          threadsImported: staged.summary.threadsImported,
          threadsSkipped: staged.summary.threadsSkipped,
          projectsImported: staged.summary.projectsImported,
          projectsReused: staged.summary.projectsReused,
          eventsImported: staged.summary.eventsImported,
          attachmentsCopied: staged.summary.attachmentsCopied,
        },
        {
          threadsImported: 2,
          threadsSkipped: 1,
          projectsImported: 1,
          projectsReused: 1,
          eventsImported: 6,
          attachmentsCopied: 7,
        },
      );
      assert.include(phases, "copying_database");
      assert.include(phases, "sanitizing_database");
      assert.include(phases, "copying_attachments");
      assert.equal(phases.at(-1), "ready_to_relaunch");
      assert.isTrue(await exists(staged.readyPath));
      assert.isTrue(await exists(staged.databasePath));
      assert.sameMembers(
        [...staged.strippedTokenTables],
        ["auth_connect_devices", "auth_pairing_links", "auth_sessions", "peer_environment_links"],
      );
      assert.equal(await fingerprint(sourceDbPath), sourceBefore);
      assert.equal(await fingerprint(targetDbPath), targetBefore);
      assert.equal(
        await NodeFSP.readFile(
          NodePath.join(fixture.targetDir, "attachments", "existing.txt"),
          "utf8",
        ),
        "keep-me",
      );
      assert.isFalse(
        await exists(
          NodePath.join(staged.pendingDir, "incremental", "attachments", "unreferenced.bin"),
        ),
      );

      const stagedDb = new NodeSqlite.DatabaseSync(staged.databasePath, { readOnly: true });
      try {
        for (const excludedTable of [
          "auth_sessions",
          "auth_pairing_links",
          "auth_connect_devices",
          "peer_environment_links",
          "scheduled_tasks",
          "scheduled_task_webhook_pending",
          "workflow_triggers",
          "workflow_hooks",
          "pending_settle_scripts",
          "orchestration_v2_effect_outbox",
          "orchestration_v2_effect_outbox_next",
          "provider_session_runtime",
          "orchestration_v2_thread_launch_workflows",
        ] as const) {
          assert.isFalse(
            tableExists(stagedDb, excludedTable),
            `${excludedTable} must not be staged`,
          );
        }
      } finally {
        stagedDb.close();
      }

      const applied = await applyPendingT3UserDataIncremental({
        targetDir: fixture.targetDir,
        pendingDir: staged.pendingDir,
        readyPath: staged.readyPath,
      });
      assert.equal(applied.summary.threadsImported, 2);
      assert.equal(applied.summary.threadsSkipped, 1);
      assert.equal(applied.summary.attachmentsCopied, 7);
      assert.isFalse(await exists(staged.pendingDir));
      assert.equal(
        await NodeFSP.readFile(
          NodePath.join(fixture.targetDir, "attachments", "att-item.bin.txt"),
          "utf8",
        ),
        "bin-text",
      );
      assert.equal(
        await NodeFSP.readFile(
          NodePath.join(fixture.targetDir, "attachments", "att-v1-ctx.png"),
          "utf8",
        ),
        "v1ctx",
      );
      assert.isFalse(
        await exists(NodePath.join(fixture.targetDir, "attachments", "unreferenced.bin")),
      );
      assert.equal(
        await NodeFSP.readFile(
          NodePath.join(fixture.targetDir, "attachments", "existing.txt"),
          "utf8",
        ),
        "keep-me",
      );

      const imported = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        assert.deepEqual(
          selectAll(imported, "projection_projects", "project_id = ?", ["proj-existing"]).map(
            (row) => row.title,
          ),
          ["Target project"],
        );
        assert.deepEqual(
          selectAll(imported, "projection_projects", "project_id = ?", ["proj-new"]).map(
            (row) => row.title,
          ),
          ["New project"],
        );
        assert.deepEqual(
          selectAll(imported, "orchestration_v2_projection_threads", "thread_id = ?", [
            "thread-existing",
          ]).map((row) => row.title),
          ["Target existing"],
        );
        const newThread = selectAll(
          imported,
          "orchestration_v2_projection_threads",
          "thread_id = ?",
          ["thread-new"],
        )[0]!;
        const newThreadPayload = JSON.parse(String(newThread.payload_json)) as Record<
          string,
          unknown
        >;
        assert.isUndefined(newThreadPayload.guestShare);
        assert.isUndefined(newThreadPayload.limitRecovery);
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_threads", "thread_id = ?", [
            "thread-reuse",
          ]).length,
          1,
        );

        const run = selectAll(imported, "orchestration_v2_projection_runs", "run_id = ?", [
          "run-new",
        ])[0]!;
        assert.equal(run.status, "interrupted");
        const runPayload = JSON.parse(String(run.payload_json)) as Record<string, unknown>;
        assert.equal(runPayload.status, "interrupted");
        assert.isUndefined(runPayload.delegatedCompletion);
        assert.isUndefined(runPayload.delegatedTaskId);
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_run_attempts", "attempt_id = ?", [
            "attempt-new",
          ])[0]!.status,
          "interrupted",
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_nodes", "node_id = ?", ["node-new"])[0]!
            .status,
          "interrupted",
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_provider_sessions",
            "provider_session_id = ?",
            ["session-new"],
          )[0]!.status,
          "stopped",
        );
        const providerThread = selectAll(
          imported,
          "orchestration_v2_projection_provider_threads",
          "provider_thread_id = ?",
          ["pthread-new"],
        )[0]!;
        assert.equal(providerThread.status, "idle");
        const providerThreadPayload = JSON.parse(String(providerThread.payload_json)) as Record<
          string,
          unknown
        >;
        assert.isUndefined(providerThreadPayload.pendingBackgroundTasks);
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_provider_session_bindings",
            "thread_id = ?",
            ["thread-new"],
          ).length,
          1,
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_provider_turns",
            "provider_turn_id = ?",
            ["pturn-new"],
          )[0]!.status,
          "interrupted",
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_runtime_requests",
            "runtime_request_id = ?",
            ["req-new"],
          )[0]!.status,
          "cancelled",
        );
        const message = selectAll(
          imported,
          "orchestration_v2_projection_messages",
          "message_id = ?",
          ["msg-new"],
        )[0]!;
        assert.equal(Number(message.streaming), 0);
        assert.equal(
          (JSON.parse(String(message.payload_json)) as Record<string, unknown>).streaming,
          false,
        );
        const item = selectAll(
          imported,
          "orchestration_v2_projection_turn_items",
          "turn_item_id = ?",
          ["item-new"],
        )[0]!;
        assert.equal(item.status, "interrupted");
        assert.equal(
          (JSON.parse(String(item.payload_json)) as Record<string, unknown>).status,
          "interrupted",
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_context_handoffs",
            "context_handoff_id = ?",
            ["handoff-new"],
          )[0]!.status,
          "failed",
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_context_transfers",
            "context_transfer_id = ?",
            ["transfer-new"],
          )[0]!.status,
          "failed",
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_turn_item_counts", "thread_id = ?", [
            "thread-new",
          ])[0]!.item_count,
          2,
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_thread_item_counts", "thread_id = ?", [
            "thread-new",
          ])[0]!.item_count,
          2,
        );
        assert.equal(
          selectAll(
            imported,
            "orchestration_v2_projection_turn_item_ordinal_buckets",
            "thread_id = ?",
            ["thread-new"],
          ).length,
          1,
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_turn_item_positions", "thread_id = ?", [
            "thread-new",
          ])[0]!.turn_item_id,
          "item-new",
        );

        assert.equal(
          selectAll(imported, "projection_threads", "thread_id = ?", ["thread-new"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "projection_thread_messages", "thread_id = ?", ["thread-new"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "projection_thread_sessions", "thread_id = ?", ["thread-new"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "projection_thread_pull_requests", "thread_id = ?", ["thread-new"])
            .length,
          1,
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_legacy_imports", "thread_id = ?", ["thread-new"])
            .length,
          1,
        );

        const events = selectAll(imported, "orchestration_events", "1 = 1").sort(
          (left, right) => Number(left.sequence) - Number(right.sequence),
        );
        assert.deepEqual(
          events.map((event) => [event.event_id, Number(event.sequence)]),
          [
            ["ev-target-existing", 5],
            ["ev-proj-new", 8],
            ["ev-new-created", 9],
            ["ev-anchor", 10],
            ["ev-borrow", 11],
            ["ev-v1", 12],
            ["ev-reuse", 13],
          ],
        );
        assert.equal(
          selectAll(imported, "orchestration_events", "event_id = ?", ["ev-existing-src"]).length,
          0,
        );
        assert.equal(
          selectAll(imported, "orchestration_events", "event_id = ?", ["ev-proj-existing-src"])
            .length,
          0,
        );
        const borrow = selectAll(imported, "orchestration_events", "event_id = ?", [
          "ev-borrow",
        ])[0]!;
        assert.equal(
          (JSON.parse(String(borrow.payload_json)) as Record<string, unknown>).promptSequence,
          10,
        );
        assert.equal(
          selectAll(imported, "orchestration_command_receipts", "command_id = ?", ["cmd-new"])[0]!
            .result_sequence,
          10,
        );
        assert.equal(
          selectAll(imported, "orchestration_command_receipts", "command_id = ?", [
            "cmd-dangling",
          ])[0]!.result_sequence,
          0,
        );
        assert.equal(
          selectAll(imported, "orchestration_command_receipts", "command_id = ?", [
            "cmd-existing-src",
          ]).length,
          0,
        );
        assert.equal(
          selectAll(imported, "orchestration_command_receipts", "command_id = ?", [
            "cmd-target-existing",
          ])[0]!.result_sequence,
          5,
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_events", "event_id = ?", ["v2ev-new"]).length,
          1,
        );
        assert.isAbove(
          Number(
            selectAll(imported, "orchestration_v2_events", "event_id = ?", ["v2ev-new"])[0]!
              .sequence,
          ),
          0,
        );
        assert.isAbove(
          Number(
            selectAll(imported, "orchestration_v2_command_receipts", "command_id = ?", [
              "v2cmd-new",
            ])[0]!.result_sequence,
          ),
          0,
        );

        const metadata = selectAll(imported, "orchestration_v2_projection_metadata");
        const metadataByName = new Map(metadata.map((row) => [String(row.projection_name), row]));
        assert.equal(metadataByName.get("event-log-pruned-through")?.last_sequence, 7);
        assert.equal(metadataByName.get("event-log-run:target")?.last_sequence, 5);
        assert.isUndefined(metadataByName.get("event-log-run:source"));
        assert.equal(metadataByName.get("expired-output:thread-new")?.last_sequence, 2);
        assert.equal(metadataByName.get("thread-projections")?.last_sequence, 13);

        for (const table of [
          "auth_sessions",
          "auth_pairing_links",
          "auth_connect_devices",
          "peer_environment_links",
          "scheduled_tasks",
          "scheduled_task_webhook_pending",
          "workflow_triggers",
          "workflow_hooks",
          "pending_settle_scripts",
          "orchestration_v2_effect_outbox",
          "orchestration_v2_effect_outbox_next",
          "provider_session_runtime",
          "orchestration_v2_thread_launch_workflows",
        ] as const) {
          assert.equal(selectAll(imported, table).length, 0, `${table} must stay empty`);
        }
      } finally {
        imported.close();
      }

      const retryStage = await stageT3UserDataIncremental({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
      });
      assert.equal(retryStage.summary.threadsImported, 0);
      assert.equal(retryStage.summary.threadsSkipped, 3);
      assert.equal(retryStage.summary.projectsImported, 0);
      assert.equal(retryStage.summary.eventsImported, 0);
      assert.equal(retryStage.summary.attachmentsCopied, 0);
      const retryApplied = await applyPendingT3UserDataIncremental({
        targetDir: fixture.targetDir,
        pendingDir: retryStage.pendingDir,
        readyPath: retryStage.readyPath,
      });
      assert.equal(retryApplied.summary.threadsImported, 0);
      assert.isFalse(await exists(retryStage.pendingDir));
    } finally {
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rolls back attachment collisions/files and supports idempotent retry after commit", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-incremental-collision-"),
    );
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      createSchema(NodePath.join(targetDir, "statev2.sqlite"));
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insertProject(sourceDb, "p1", "Project", "/p1");
        insertThread(sourceDb, "t1", "p1", "Thread");
        insert(sourceDb, "orchestration_v2_projection_messages", {
          message_id: "m1",
          thread_id: "t1",
          role: "user",
          streaming: 0,
          created_at: iso,
          updated_at: iso,
          payload_json: JSON.stringify({
            id: "m1",
            attachments: [
              { id: "att1", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 3 },
            ],
          }),
        });
        insertEvent(sourceDb, {
          eventId: "e1",
          streamId: "t1",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "t1" },
        });
      } finally {
        sourceDb.close();
      }
      await writeAttachment(sourceDir, "att1.png", "source");

      const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
      const stagedBackup = NodePath.join(root, "pending-backup");
      await NodeFSP.cp(staged.pendingDir, stagedBackup, { recursive: true });
      await NodeFSP.mkdir(NodePath.join(targetDir, "attachments"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(targetDir, "attachments", "att1.png"), "conflict");

      const targetDbPath = NodePath.join(targetDir, "statev2.sqlite");
      await expectRejection(
        applyPendingT3UserDataIncremental({
          targetDir,
          pendingDir: staged.pendingDir,
          readyPath: staged.readyPath,
        }),
        T3ImportIncrementalCollisionError,
      );
      assert.isTrue(await exists(staged.pendingDir));
      const afterCollision = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        assert.equal(selectAll(afterCollision, "orchestration_v2_projection_threads").length, 0);
        assert.equal(selectAll(afterCollision, "orchestration_events").length, 0);
      } finally {
        afterCollision.close();
      }
      assert.equal(
        await NodeFSP.readFile(NodePath.join(targetDir, "attachments", "att1.png"), "utf8"),
        "conflict",
      );
      assert.deepEqual(await NodeFSP.readdir(NodePath.join(targetDir, "attachments")), [
        "att1.png",
      ]);

      await NodeFSP.rm(NodePath.join(targetDir, "attachments", "att1.png"));
      const applied = await applyPendingT3UserDataIncremental({
        targetDir,
        pendingDir: staged.pendingDir,
        readyPath: staged.readyPath,
      });
      assert.equal(applied.summary.threadsImported, 1);
      assert.equal(applied.summary.attachmentsCopied, 1);
      assert.equal(
        await NodeFSP.readFile(NodePath.join(targetDir, "attachments", "att1.png"), "utf8"),
        "source",
      );
      assert.isFalse(await exists(staged.pendingDir));

      await NodeFSP.cp(stagedBackup, NodePath.join(targetDir, ".pending-t3-import"), {
        recursive: true,
      });
      const replay = await applyPendingT3UserDataIncremental({ targetDir });
      assert.equal(replay.summary.threadsImported, 0);
      assert.equal(replay.summary.threadsSkipped, 1);
      assert.isFalse(await exists(NodePath.join(targetDir, ".pending-t3-import")));
      const finalDb = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        assert.equal(selectAll(finalDb, "orchestration_v2_projection_threads").length, 1);
        assert.equal(selectAll(finalDb, "orchestration_events").length, 1);
      } finally {
        finalDb.close();
      }
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back copied attachment files when the database write fails and retries cleanly", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-incremental-db-fail-"),
    );
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      createSchema(NodePath.join(targetDir, "statev2.sqlite"));
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insertProject(sourceDb, "p1", "Project", "/p1");
        insertThread(sourceDb, "t1", "p1", "Thread");
        insert(sourceDb, "orchestration_v2_projection_messages", {
          message_id: "m1",
          thread_id: "t1",
          role: "user",
          streaming: 0,
          created_at: iso,
          updated_at: iso,
          payload_json: JSON.stringify({
            id: "m1",
            attachments: [
              { id: "att1", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 3 },
            ],
          }),
        });
        insertEvent(sourceDb, {
          eventId: "e1",
          streamId: "t1",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "t1" },
        });
      } finally {
        sourceDb.close();
      }
      await writeAttachment(sourceDir, "att1.png", "source");
      const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
      const targetDbPath = NodePath.join(targetDir, "statev2.sqlite");
      const targetDb = new NodeSqlite.DatabaseSync(targetDbPath);
      try {
        targetDb.exec(
          "CREATE TRIGGER fail_thread_insert BEFORE INSERT ON orchestration_v2_projection_threads BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
        );
      } finally {
        targetDb.close();
      }
      await expectRejection(applyPendingT3UserDataIncremental({ targetDir }), Error);
      assert.isTrue(await exists(NodePath.join(staged.pendingDir, "ready.json")));
      assert.isFalse(await exists(NodePath.join(targetDir, "attachments", "att1.png")));
      const afterFailure = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        assert.equal(selectAll(afterFailure, "orchestration_v2_projection_threads").length, 0);
        assert.equal(selectAll(afterFailure, "orchestration_events").length, 0);
      } finally {
        afterFailure.close();
      }
      const fixDb = new NodeSqlite.DatabaseSync(targetDbPath);
      try {
        fixDb.exec("DROP TRIGGER fail_thread_insert;");
      } finally {
        fixDb.close();
      }
      const applied = await applyPendingT3UserDataIncremental({ targetDir });
      assert.equal(applied.summary.threadsImported, 1);
      assert.equal(applied.summary.attachmentsCopied, 1);
      assert.equal(
        await NodeFSP.readFile(NodePath.join(targetDir, "attachments", "att1.png"), "utf8"),
        "source",
      );
      assert.isFalse(await exists(staged.pendingDir));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects overlap, missing target, unsupported shapes, missing attachments, and stage collisions before target changes", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-reject-"));
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      createSchema(NodePath.join(targetDir, "statev2.sqlite"));
      const targetDbPath = NodePath.join(targetDir, "statev2.sqlite");
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insertProject(sourceDb, "p1", "Project", "/p1");
        insertThread(sourceDb, "t1", "p1", "Thread");
        insertEvent(sourceDb, {
          eventId: "e1",
          streamId: "t1",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "t1" },
        });
      } finally {
        sourceDb.close();
      }

      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir: sourceDir }),
        T3ImportInvalidPathError,
      );
      await expectRejection(
        stageT3UserDataIncremental({
          sourceDir,
          targetDir: NodePath.join(root, "missing-target"),
        }),
        T3ImportIncrementalTargetMissingError,
      );
      await expectRejection(
        stageT3UserDataIncremental({
          sourceDir: NodePath.join(root, "missing-source"),
          targetDir,
        }),
        T3ImportSourceMissingError,
      );

      const targetBefore = await fingerprint(targetDbPath);
      const sourceDbModify = new NodeSqlite.DatabaseSync(
        NodePath.join(sourceDir, "statev2.sqlite"),
      );
      try {
        update(sourceDbModify, "orchestration_events", "event_id = ?", ["e1"], {
          payload_json: JSON.stringify({ id: "t1", promptSequence: 123 }),
        });
      } finally {
        sourceDbModify.close();
      }
      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportIncrementalUnsupportedError,
      );
      assert.equal(await fingerprint(targetDbPath), targetBefore);
      assert.isFalse(await exists(NodePath.join(targetDir, ".pending-t3-import")));

      const sourceDbRestore = new NodeSqlite.DatabaseSync(
        NodePath.join(sourceDir, "statev2.sqlite"),
      );
      try {
        update(sourceDbRestore, "orchestration_events", "event_id = ?", ["e1"], {
          payload_json: JSON.stringify({ id: "t1" }),
        });
        insert(sourceDbRestore, "orchestration_v2_projection_messages", {
          message_id: "m1",
          thread_id: "t1",
          role: "user",
          streaming: 0,
          created_at: iso,
          updated_at: iso,
          payload_json: JSON.stringify({
            id: "m1",
            attachments: [{ id: "../evil", type: "image" }],
          }),
        });
      } finally {
        sourceDbRestore.close();
      }
      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportIncrementalAttachmentError,
      );
      assert.equal(await fingerprint(targetDbPath), targetBefore);

      const sourceDbFix = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        update(sourceDbFix, "orchestration_v2_projection_messages", "message_id = ?", ["m1"], {
          payload_json: JSON.stringify({
            id: "m1",
            attachments: [{ id: "missing-att", type: "image" }],
          }),
        });
      } finally {
        sourceDbFix.close();
      }
      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportIncrementalAttachmentError,
      );
      assert.equal(await fingerprint(targetDbPath), targetBefore);

      const sourceDbFix2 = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        update(sourceDbFix2, "orchestration_v2_projection_messages", "message_id = ?", ["m1"], {
          payload_json: JSON.stringify({ id: "m1", attachments: [] }),
        });
        update(sourceDbFix2, "orchestration_v2_projection_threads", "thread_id = ?", ["t1"], {
          project_id: "missing-project",
          payload_json: JSON.stringify({ id: "t1", projectId: "missing-project" }),
        });
      } finally {
        sourceDbFix2.close();
      }
      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportIncrementalUnsupportedError,
      );
      assert.equal(await fingerprint(targetDbPath), targetBefore);

      const sourceDbFix3 = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        update(sourceDbFix3, "orchestration_v2_projection_threads", "thread_id = ?", ["t1"], {
          project_id: "p1",
          payload_json: JSON.stringify({ id: "t1", projectId: "p1" }),
        });
      } finally {
        sourceDbFix3.close();
      }
      const targetDb = new NodeSqlite.DatabaseSync(targetDbPath);
      try {
        insertThread(targetDb, "other-target-thread", "p1", "Other");
        insertEvent(targetDb, {
          eventId: "e1",
          streamId: "other-target-thread",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "other-target-thread" },
        });
      } finally {
        targetDb.close();
      }
      const collisionTargetBefore = await fingerprint(targetDbPath);
      await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportIncrementalCollisionError,
      );
      assert.equal(await fingerprint(targetDbPath), collisionTargetBefore);
      assert.isFalse(await exists(NodePath.join(targetDir, ".pending-t3-import")));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("imports V1-only threads and events through the incremental path", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-v1-"));
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      createSchema(NodePath.join(targetDir, "statev2.sqlite"));
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insertProject(sourceDb, "p-v1", "Legacy project", "/legacy");
        insert(sourceDb, "projection_threads", {
          thread_id: "t-v1",
          project_id: "p-v1",
          title: "Legacy thread",
          created_at: iso,
          updated_at: iso,
        });
        insert(sourceDb, "projection_thread_messages", {
          message_id: "m-v1",
          thread_id: "t-v1",
          role: "user",
          text: "hello legacy",
          is_streaming: 0,
          created_at: iso,
          updated_at: iso,
          attachments_json: JSON.stringify([
            {
              id: "att-v1-only",
              type: "file",
              name: "f.txt",
              mimeType: "text/plain",
              sizeBytes: 2,
            },
          ]),
        });
        insertEvent(sourceDb, {
          eventId: "ev-v1-only",
          streamId: "t-v1",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { threadId: "t-v1" },
          version: 1,
        });
      } finally {
        sourceDb.close();
      }
      await writeAttachment(sourceDir, "att-v1-only.txt", "v1");
      const result = await importT3UserDataIncremental({ sourceDir, targetDir });
      assert.equal(result.summary.threadsImported, 1);
      assert.equal(result.summary.projectsImported, 1);
      assert.equal(result.summary.eventsImported, 1);
      assert.equal(result.summary.attachmentsCopied, 1);
      assert.equal(
        await NodeFSP.readFile(NodePath.join(targetDir, "attachments", "att-v1-only.txt"), "utf8"),
        "v1",
      );
      const imported = new NodeSqlite.DatabaseSync(NodePath.join(targetDir, "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        assert.equal(
          selectAll(imported, "projection_threads", "thread_id = ?", ["t-v1"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "projection_thread_messages", "thread_id = ?", ["t-v1"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "orchestration_events", "stream_id = ?", ["t-v1"]).length,
          1,
        );
        assert.equal(
          selectAll(imported, "orchestration_v2_projection_threads", "thread_id = ?", ["t-v1"])
            .length,
          0,
        );
      } finally {
        imported.close();
      }
      const retry = await stageT3UserDataIncremental({ sourceDir, targetDir });
      assert.equal(retry.summary.threadsImported, 0);
      assert.equal(retry.summary.threadsSkipped, 1);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("excludes a large unrelated payload from the selective staging artifact", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-incremental-large-payload-"),
    );
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      createSchema(NodePath.join(targetDir, "statev2.sqlite"));

      const targetDb = new NodeSqlite.DatabaseSync(NodePath.join(targetDir, "statev2.sqlite"));
      try {
        insertProject(targetDb, "proj-existing", "Target project", "/target/project");
        insertThread(targetDb, "thread-existing", "proj-existing", "Target thread");
        insertEvent(targetDb, {
          sequence: 1,
          eventId: "ev-target-existing",
          streamId: "thread-existing",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "thread-existing" },
        });
      } finally {
        targetDb.close();
      }

      const marker = "UNRELATED_LARGE_PAYLOAD_MARKER";
      const largePayload = `${marker}:${"x".repeat(4 * 1024 * 1024)}`;
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insertProject(sourceDb, "proj-existing", "Source project", "/source/project");
        insertProject(sourceDb, "proj-new", "New project", "/source/new-project");
        insertThread(sourceDb, "thread-existing", "proj-existing", "Source existing");
        insertThread(sourceDb, "thread-new", "proj-new", "New thread");
        insert(sourceDb, "orchestration_v2_projection_messages", {
          message_id: "msg-existing-large",
          thread_id: "thread-existing",
          role: "assistant",
          streaming: 0,
          created_at: iso,
          updated_at: iso,
          payload_json: JSON.stringify({ id: "msg-existing-large", text: largePayload }),
        });
        insert(sourceDb, "orchestration_v2_projection_messages", {
          message_id: "msg-new",
          thread_id: "thread-new",
          role: "user",
          streaming: 0,
          created_at: iso,
          updated_at: iso,
          payload_json: JSON.stringify({ id: "msg-new", text: "small payload" }),
        });
        insertEvent(sourceDb, {
          sequence: 1,
          eventId: "ev-existing-large",
          streamId: "thread-existing",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "thread-existing", text: largePayload },
        });
        insertEvent(sourceDb, {
          sequence: 2,
          eventId: "ev-new",
          streamId: "thread-new",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "thread-new" },
        });
        insert(sourceDb, "auth_sessions", { session_id: "secret", subject: largePayload });
      } finally {
        sourceDb.close();
      }
      assert.isAbove(
        (await NodeFSP.stat(NodePath.join(sourceDir, "statev2.sqlite"))).size,
        largePayload.length,
      );

      const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
      const stagedBytes = await NodeFSP.readFile(staged.databasePath);
      assert.isBelow(stagedBytes.byteLength, 512 * 1024);
      assert.isFalse(stagedBytes.includes(Buffer.from(marker)));
      const stagedDb = new NodeSqlite.DatabaseSync(staged.databasePath, { readOnly: true });
      try {
        assert.deepEqual(
          selectAll(stagedDb, "projection_projects").map((row) => row.project_id),
          ["proj-new"],
        );
        assert.deepEqual(
          selectAll(stagedDb, "orchestration_v2_projection_threads").map((row) => row.thread_id),
          ["thread-new"],
        );
        assert.deepEqual(
          selectAll(stagedDb, "orchestration_v2_projection_messages").map((row) => row.message_id),
          ["msg-new"],
        );
        assert.deepEqual(
          selectAll(stagedDb, "orchestration_events").map((row) => row.event_id),
          ["ev-new"],
        );
        for (const excludedTable of [
          "auth_sessions",
          "scheduled_tasks",
          "orchestration_v2_effect_outbox",
          "provider_session_runtime",
        ] as const) {
          assert.isFalse(tableExists(stagedDb, excludedTable));
        }
      } finally {
        stagedDb.close();
      }

      const applied = await applyPendingT3UserDataIncremental({
        targetDir,
        pendingDir: staged.pendingDir,
        readyPath: staged.readyPath,
      });
      assert.equal(applied.summary.threadsImported, 1);
      assert.equal(applied.summary.threadsSkipped, 1);
      const targetBytes = await NodeFSP.readFile(NodePath.join(targetDir, "statev2.sqlite"));
      assert.isFalse(targetBytes.includes(Buffer.from(marker)));
      const appliedDb = new NodeSqlite.DatabaseSync(NodePath.join(targetDir, "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        assert.deepEqual(
          selectAll(appliedDb, "orchestration_v2_projection_threads").map((row) => row.thread_id),
          ["thread-existing", "thread-new"],
        );
        assert.equal(selectAll(appliedDb, "orchestration_v2_projection_messages").length, 1);
      } finally {
        appliedDb.close();
      }
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it.effect(
    "rechecks the target against real migrated schemas before apply and retries cleanly",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-migrated-")),
        );
        const sourceDir = NodePath.join(root, "source");
        const targetDir = NodePath.join(root, "target");
        const sourceDatabasePath = NodePath.join(sourceDir, "statev2.sqlite");
        const targetDatabasePath = NodePath.join(targetDir, "statev2.sqlite");
        yield* Effect.ensuring(
          Effect.gen(function* () {
            yield* Effect.promise(async () => {
              await NodeFSP.mkdir(sourceDir, { recursive: true });
              await NodeFSP.mkdir(targetDir, { recursive: true });
            });
            yield* migrateRealDatabase(sourceDatabasePath);
            yield* migrateRealDatabase(targetDatabasePath);
            yield* Effect.promise(async () => {
              const targetDb = new NodeSqlite.DatabaseSync(targetDatabasePath);
              try {
                insertProject(targetDb, "p-existing", "Target project", "/target/existing");
                insertThread(targetDb, "t-existing", "p-existing", "Target existing");
                insertEvent(targetDb, {
                  sequence: 5,
                  eventId: "ev-target-existing",
                  streamId: "t-existing",
                  streamVersion: 0,
                  eventType: "thread.created",
                  payload: { id: "t-existing" },
                });
              } finally {
                targetDb.close();
              }

              const sourceDb = new NodeSqlite.DatabaseSync(sourceDatabasePath);
              try {
                insertProject(sourceDb, "p-existing", "Source existing", "/source/existing");
                insertProject(sourceDb, "p-new", "New project", "/source/new");
                insertThread(sourceDb, "t-existing", "p-existing", "Source existing");
                insertThread(sourceDb, "t-new", "p-new", "New thread");
                insertThread(sourceDb, "t-raced", "p-existing", "Raced thread");
                insert(sourceDb, "orchestration_v2_projection_messages", {
                  message_id: "m-new",
                  thread_id: "t-new",
                  role: "user",
                  streaming: 0,
                  created_at: iso,
                  updated_at: iso,
                  payload_json: JSON.stringify({
                    id: "m-new",
                    attachments: [
                      {
                        id: "att-new",
                        type: "image",
                        name: "new.png",
                        mimeType: "image/png",
                        sizeBytes: 1,
                      },
                    ],
                  }),
                });
                insert(sourceDb, "orchestration_v2_projection_messages", {
                  message_id: "m-raced",
                  thread_id: "t-raced",
                  role: "user",
                  streaming: 0,
                  created_at: iso,
                  updated_at: iso,
                  payload_json: JSON.stringify({
                    id: "m-raced",
                    attachments: [
                      {
                        id: "att-raced",
                        type: "image",
                        name: "raced.png",
                        mimeType: "image/png",
                        sizeBytes: 1,
                      },
                    ],
                  }),
                });
                insertEvent(sourceDb, {
                  sequence: 1,
                  eventId: "ev-new",
                  streamId: "t-new",
                  streamVersion: 0,
                  eventType: "thread.created",
                  payload: { id: "t-new" },
                });
                insertEvent(sourceDb, {
                  sequence: 2,
                  eventId: "ev-raced",
                  streamId: "t-raced",
                  streamVersion: 0,
                  eventType: "thread.created",
                  payload: { id: "t-raced" },
                });
              } finally {
                sourceDb.close();
              }
              await writeAttachment(sourceDir, "att-new.png", "n");
              await writeAttachment(sourceDir, "att-raced.png", "r");

              const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
              assert.equal(staged.summary.threadsImported, 2);
              assert.equal(staged.summary.threadsSkipped, 1);
              assert.equal(staged.summary.projectsImported, 1);
              assert.equal(staged.summary.projectsReused, 1);
              assert.equal(staged.summary.attachmentsCopied, 2);
              assert.equal(staged.summary.eventsImported, 2);

              const targetDbBeforeApply = new NodeSqlite.DatabaseSync(targetDatabasePath);
              try {
                insertThread(
                  targetDbBeforeApply,
                  "t-raced",
                  "p-existing",
                  "Target gained raced thread",
                );
                insertProject(targetDbBeforeApply, "p-other", "Target other", "/target/other");
                insertThread(targetDbBeforeApply, "t-other", "p-other", "Target other thread");
                insertEvent(targetDbBeforeApply, {
                  sequence: 6,
                  eventId: "ev-target-other",
                  streamId: "t-other",
                  streamVersion: 0,
                  eventType: "thread.created",
                  payload: { id: "t-other" },
                });
              } finally {
                targetDbBeforeApply.close();
              }

              const applied = await applyPendingT3UserDataIncremental({ targetDir });
              assert.equal(applied.summary.threadsImported, 1);
              assert.equal(applied.summary.threadsSkipped, 2);
              assert.equal(applied.summary.projectsImported, 1);
              assert.equal(applied.summary.eventsImported, 1);
              assert.equal(applied.summary.attachmentsCopied, 1);
              assert.isFalse(await exists(NodePath.join(targetDir, ".pending-t3-import")));
              assert.equal(
                await NodeFSP.readFile(
                  NodePath.join(targetDir, "attachments", "att-new.png"),
                  "utf8",
                ),
                "n",
              );
              assert.isFalse(
                await exists(NodePath.join(targetDir, "attachments", "att-raced.png")),
              );

              const appliedDb = new NodeSqlite.DatabaseSync(targetDatabasePath, { readOnly: true });
              try {
                assert.equal(
                  selectAll(appliedDb, "orchestration_v2_projection_threads", "thread_id = ?", [
                    "t-existing",
                  ])[0]!.title,
                  "Target existing",
                );
                assert.equal(
                  selectAll(appliedDb, "orchestration_v2_projection_threads", "thread_id = ?", [
                    "t-raced",
                  ])[0]!.title,
                  "Target gained raced thread",
                );
                assert.equal(
                  selectAll(appliedDb, "orchestration_v2_projection_threads", "thread_id = ?", [
                    "t-new",
                  ])[0]!.title,
                  "New thread",
                );
                assert.equal(
                  selectAll(appliedDb, "orchestration_v2_projection_threads", "thread_id = ?", [
                    "t-other",
                  ])[0]!.title,
                  "Target other thread",
                );
                const events = selectAll(appliedDb, "orchestration_events");
                assert.deepEqual(events.map((event) => event.event_id).sort(), [
                  "ev-new",
                  "ev-target-existing",
                  "ev-target-other",
                ]);
                assert.isAbove(
                  Number(
                    selectAll(appliedDb, "orchestration_events", "event_id = ?", ["ev-new"])[0]!
                      .sequence,
                  ),
                  6,
                );
                assert.equal(
                  selectAll(appliedDb, "orchestration_v2_projection_messages", "message_id = ?", [
                    "m-raced",
                  ]).length,
                  0,
                );
              } finally {
                appliedDb.close();
              }

              const retryStage = await stageT3UserDataIncremental({ sourceDir, targetDir });
              assert.equal(retryStage.summary.threadsImported, 0);
              assert.equal(retryStage.summary.threadsSkipped, 3);
              assert.equal(retryStage.summary.projectsImported, 0);
              assert.equal(retryStage.summary.eventsImported, 0);
              assert.equal(retryStage.summary.attachmentsCopied, 0);
              const retryApplied = await applyPendingT3UserDataIncremental({
                targetDir,
                pendingDir: retryStage.pendingDir,
                readyPath: retryStage.readyPath,
              });
              assert.equal(retryApplied.summary.threadsImported, 0);
              assert.equal(retryApplied.summary.threadsSkipped, 3);
              assert.isFalse(await exists(retryStage.pendingDir));
            });
          }),
          Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
        );
      }),
  );

  it("reads committed uncheckpointed WAL frames in a read-only transaction for staging", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-incremental-live-wal-"),
    );
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    const sourceDatabasePath = NodePath.join(sourceDir, "statev2.sqlite");
    const targetDatabasePath = NodePath.join(targetDir, "statev2.sqlite");
    let writer: NodeSqlite.DatabaseSync | undefined;
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(sourceDatabasePath);
      createSchema(targetDatabasePath);
      writer = new NodeSqlite.DatabaseSync(sourceDatabasePath);
      writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
      insertProject(writer, "p-wal", "WAL project", "/wal/project");
      insertThread(writer, "t-wal", "p-wal", "WAL thread");
      insertEvent(writer, {
        sequence: 1,
        eventId: "ev-wal",
        streamId: "t-wal",
        streamVersion: 0,
        eventType: "thread.created",
        payload: { id: "t-wal" },
      });
      const walSize = (await NodeFSP.stat(`${sourceDatabasePath}-wal`)).size;
      assert.isAbove(walSize, 0);
      const dbBefore = await fingerprint(sourceDatabasePath);
      const walBefore = await fingerprint(`${sourceDatabasePath}-wal`);

      const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
      assert.equal(staged.summary.threadsImported, 1);
      assert.equal(staged.summary.projectsImported, 1);
      assert.equal(staged.summary.eventsImported, 1);
      assert.equal(await fingerprint(sourceDatabasePath), dbBefore);
      assert.equal(await fingerprint(`${sourceDatabasePath}-wal`), walBefore);
      const stagedDb = new NodeSqlite.DatabaseSync(staged.databasePath, { readOnly: true });
      try {
        assert.equal(
          selectAll(stagedDb, "orchestration_v2_projection_threads", "thread_id = ?", ["t-wal"])
            .length,
          1,
        );
        assert.equal(
          selectAll(stagedDb, "orchestration_events", "event_id = ?", ["ev-wal"]).length,
          1,
        );
      } finally {
        stagedDb.close();
      }
      const applied = await applyPendingT3UserDataIncremental({
        targetDir,
        pendingDir: staged.pendingDir,
        readyPath: staged.readyPath,
      });
      assert.equal(applied.summary.threadsImported, 1);
      const appliedDb = new NodeSqlite.DatabaseSync(targetDatabasePath, { readOnly: true });
      try {
        assert.equal(
          selectAll(appliedDb, "orchestration_v2_projection_threads", "thread_id = ?", ["t-wal"])
            .length,
          1,
        );
        assert.equal(
          selectAll(appliedDb, "orchestration_events", "event_id = ?", ["ev-wal"]).length,
          1,
        );
      } finally {
        appliedDb.close();
      }
    } finally {
      writer?.close();
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("streams more than 125k selected events without overflowing the call stack", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-events-"));
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    const eventCount = 130_000;
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      const sourceDbPath = NodePath.join(sourceDir, "statev2.sqlite");
      const targetDbPath = NodePath.join(targetDir, "statev2.sqlite");
      createSchema(sourceDbPath);
      createSchema(targetDbPath);
      const targetDb = new NodeSqlite.DatabaseSync(targetDbPath);
      try {
        insertProject(targetDb, "existing", "Existing", "/existing");
        insertThread(targetDb, "existing-thread", "existing", "Existing thread");
        insertEvent(targetDb, {
          sequence: 7,
          eventId: "existing-event",
          streamId: "existing-thread",
          streamVersion: 0,
          eventType: "thread.created",
          payload: { id: "existing-thread" },
        });
        targetDb.exec("PRAGMA journal_mode = WAL;");
      } finally {
        targetDb.close();
      }
      const sourceDb = new NodeSqlite.DatabaseSync(sourceDbPath);
      try {
        insertProject(sourceDb, "new", "New", "/new");
        insertThread(sourceDb, "new-thread", "new", "New thread");
        const eventStatement = sourceDb.prepare(
          `INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
           VALUES (?, 'thread', 'new-thread', ?, 'thread.created', ?, 'server', ?, '{}', 2)`,
        );
        sourceDb.exec("BEGIN");
        for (let index = 0; index < eventCount; index += 1) {
          eventStatement.run(`event-${index}`, index, iso, JSON.stringify({ id: "new-thread" }));
        }
        sourceDb.exec("COMMIT");
      } finally {
        sourceDb.close();
      }

      const staged = await stageT3UserDataIncremental({ sourceDir, targetDir });
      assert.equal(staged.summary.threadsImported, 1);
      assert.equal(staged.summary.eventsImported, eventCount);
      const applied = await applyPendingT3UserDataIncremental({ targetDir });
      assert.equal(applied.summary.eventsImported, eventCount);

      const appliedDb = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        const count = appliedDb
          .prepare(
            "SELECT COUNT(*) AS count FROM orchestration_events WHERE stream_id = 'new-thread'",
          )
          .get() as { readonly count?: number };
        assert.equal(Number(count.count), eventCount);
        assert.equal(
          Number(
            selectAll(appliedDb, "orchestration_events", "event_id = ?", ["event-0"])[0]?.sequence,
          ),
          8,
        );
        assert.equal(
          Number(
            selectAll(appliedDb, "orchestration_events", "event_id = ?", [
              `event-${eventCount - 1}`,
            ])[0]?.sequence,
          ),
          7 + eventCount,
        );
      } finally {
        appliedDb.close();
      }
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects unsupported source migrations before staging without touching the target", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-incremental-migrations-"),
    );
    const sourceDir = NodePath.join(root, "source");
    const targetDir = NodePath.join(root, "target");
    try {
      await NodeFSP.mkdir(sourceDir, { recursive: true });
      await NodeFSP.mkdir(targetDir, { recursive: true });
      createSchema(NodePath.join(sourceDir, "statev2.sqlite"));
      const targetDbPath = NodePath.join(targetDir, "statev2.sqlite");
      createSchema(targetDbPath);
      const unsupportedMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;
      const sourceDb = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      try {
        insert(sourceDb, "effect_sql_migrations", {
          migration_id: unsupportedMigrationId,
          name: "FutureMigration",
        });
      } finally {
        sourceDb.close();
      }
      const targetBefore = await fingerprint(targetDbPath);
      const error = await expectRejection(
        stageT3UserDataIncremental({ sourceDir, targetDir }),
        T3ImportUnsupportedMigrationError,
      );
      assert.include(error.message, `${unsupportedMigrationId}_FutureMigration`);
      assert.equal(await fingerprint(targetDbPath), targetBefore);
      assert.isFalse(await exists(NodePath.join(targetDir, ".pending-t3-import")));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it.effect("imports streaming turn items that still decode through the projection store", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-incremental-streaming-")),
      );
      const sourceDir = NodePath.join(root, "source");
      const targetDir = NodePath.join(root, "target");
      const sourceDatabasePath = NodePath.join(sourceDir, "statev2.sqlite");
      const targetDatabasePath = NodePath.join(targetDir, "statev2.sqlite");
      const threadId = ThreadId.make("thread-imported-streaming");
      const assistantId = TurnItemId.make("item-imported-assistant");
      const reasoningId = TurnItemId.make("item-imported-reasoning");
      const planId = TurnItemId.make("item-imported-plan");
      const storeLayer = (filename: string) =>
        ProjectionStore.layer.pipe(
          Layer.provide(PlatformNodeCrypto.layerDigest),
          Layer.provide(NodeSqliteClient.layer({ filename })),
        );
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(sourceDir, { recursive: true });
            await NodeFSP.mkdir(targetDir, { recursive: true });
          });
          yield* migrateRealDatabase(sourceDatabasePath);
          yield* migrateRealDatabase(targetDatabasePath);
          yield* Effect.sync(() => {
            const sourceDb = new NodeSqlite.DatabaseSync(sourceDatabasePath);
            try {
              insertProject(sourceDb, "project-imported", "Imported project", "/imported");
            } finally {
              sourceDb.close();
            }
            const targetDb = new NodeSqlite.DatabaseSync(targetDatabasePath);
            try {
              insertProject(targetDb, "project-existing", "Existing project", "/existing");
            } finally {
              targetDb.close();
            }
          });

          const now = DateTime.makeUnsafe(iso);
          yield* Effect.gen(function* () {
            const store = yield* ProjectionStore.ProjectionStoreV2;
            const thread = makeThread(threadId, now, {
              projectId: ProjectId.make("project-imported"),
              title: "Imported thread",
            });
            yield* store.apply(threadCreatedEvent("event:import:thread", thread));
            yield* store.apply(
              turnItemUpdatedEvent(
                "event:import:assistant",
                makeTurnItem(threadId, assistantId, now, {
                  type: "assistant_message",
                  status: "completed",
                  messageId: MessageId.make("message-imported-assistant"),
                  text: "Synthetic assistant",
                  streaming: false,
                }),
              ),
            );
            yield* store.apply(
              turnItemUpdatedEvent(
                "event:import:reasoning",
                makeTurnItem(threadId, reasoningId, now, {
                  type: "reasoning",
                  status: "completed",
                  text: "Synthetic reasoning",
                  streaming: true,
                }),
              ),
            );
            yield* store.apply(
              turnItemUpdatedEvent(
                "event:import:plan",
                makeTurnItem(threadId, planId, now, {
                  type: "proposed_plan",
                  status: "completed",
                  planId: PlanId.make("plan-imported"),
                  markdown: "Synthetic plan",
                  streaming: true,
                }),
              ),
            );
          }).pipe(Effect.provide(storeLayer(sourceDatabasePath)));

          const result = yield* Effect.promise(() =>
            importT3UserDataIncremental({ sourceDir, targetDir }),
          );
          assert.equal(result.summary.threadsImported, 1);
          assert.equal(result.summary.threadsSkipped, 0);

          const snapshot = yield* Effect.gen(function* () {
            const store = yield* ProjectionStore.ProjectionStoreV2;
            return yield* store.getThreadSnapshotWindow(threadId, { rowLimit: 20 });
          }).pipe(Effect.provide(storeLayer(targetDatabasePath)));
          const items = new Map(
            snapshot.projection.turnItems.map((item) => [String(item.id), item]),
          );
          const assistant = items.get(String(assistantId));
          const reasoning = items.get(String(reasoningId));
          const plan = items.get(String(planId));
          assert.isDefined(assistant);
          assert.isDefined(reasoning);
          assert.isDefined(plan);
          assert.include(assistant, { streaming: false });
          assert.include(reasoning, { streaming: false });
          assert.include(plan, { streaming: false });
        }),
        Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
    }),
  );
});
