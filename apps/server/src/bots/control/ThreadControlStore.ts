import type {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Actor } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";

export const THREAD_CONTROL_STATES = ["user_owned", "bot_managed", "user_taken_over"] as const;
export type ThreadControlState = (typeof THREAD_CONTROL_STATES)[number];

export const QUEUED_COMMAND_GUARD_STATUSES = ["active", "quarantined", "dispatched"] as const;
export type QueuedCommandGuardStatus = (typeof QUEUED_COMMAND_GUARD_STATUSES)[number];

export class ThreadControlVersionConflictError extends Schema.TaggedError<ThreadControlVersionConflictError>()(
  "ThreadControlVersionConflictError",
  {
    environmentId: Schema.String,
    threadId: Schema.String,
    expectedVersion: Schema.Int,
    actualVersion: Schema.Int,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} in environment ${this.environmentId} is at control version ${this.actualVersion}, not expected ${this.expectedVersion}.`;
  }
}

export class ThreadControlInvalidTransitionError extends Schema.TaggedError<ThreadControlInvalidTransitionError>()(
  "ThreadControlInvalidTransitionError",
  {
    environmentId: Schema.String,
    threadId: Schema.String,
    state: Schema.Literals(THREAD_CONTROL_STATES),
    operation: Schema.String,
  },
) {
  override get message(): string {
    return `Cannot ${this.operation} thread ${this.threadId} in environment ${this.environmentId} while it is ${this.state}.`;
  }
}

export class ThreadControlDispatchRejectedError extends Schema.TaggedError<ThreadControlDispatchRejectedError>()(
  "ThreadControlDispatchRejectedError",
  {
    threadId: Schema.String,
    commandId: Schema.optional(Schema.String),
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} rejected the bot command${this.commandId === undefined ? "" : ` ${this.commandId}`}: ${this.reason}`;
  }
}

export class ThreadControlStorageError extends Schema.TaggedError<ThreadControlStorageError>()(
  "ThreadControlStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Thread control storage operation ${this.operation} failed.`;
  }
}

export const ThreadControlDomainError = Schema.Union([
  ThreadControlVersionConflictError,
  ThreadControlInvalidTransitionError,
  ThreadControlDispatchRejectedError,
]);
export type ThreadControlDomainError = typeof ThreadControlDomainError.Type;

export const ThreadControlError = Schema.Union([
  ThreadControlDomainError,
  ThreadControlStorageError,
]);
export type ThreadControlError = typeof ThreadControlError.Type;

const isThreadControlDomainError = Schema.is(ThreadControlDomainError);

export interface BotReleaseResult {
  readonly releasedThreads: number;
  readonly revokedGuards: number;
  readonly cancelledOutboxActions: number;
}

export interface ThreadControlStateRecord {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: ThreadControlState;
  readonly botId: string | null;
  readonly bindingId: string | null;
  readonly controlVersion: number;
  readonly updatedAt: string | null;
}

export interface QueuedCommandGuard {
  readonly environmentId: EnvironmentId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly botId: string;
  readonly bindingId: string;
  readonly expectedControlVersion: number;
  readonly status: QueuedCommandGuardStatus;
  readonly messageId: MessageId | null;
}

export interface ThreadControlBotOrigin {
  readonly botId: string;
  readonly bindingId: string;
  readonly expectedControlVersion: number;
}

export type ThreadControlActor =
  | {
      readonly kind: "user";
      readonly commandId?: CommandId | undefined;
    }
  | {
      readonly kind: "bot";
      readonly botId?: string | undefined;
      readonly bindingId?: string | undefined;
      readonly expectedVersion?: number | undefined;
      readonly commandId?: CommandId | undefined;
    };

export interface ThreadControlSendGateInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly createdBy: OrchestrationV2Actor;
  readonly messageId: MessageId;
  readonly botControl?: ThreadControlBotOrigin | undefined;
}

export interface ThreadControlStoreShape {
  readonly getState: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly bindToBot: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    botId: string,
    bindingId: string,
    expectedVersion: number,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly rebindToBot: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    botId: string,
    bindingId: string,
    expectedVersion: number,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly takeOverByUser: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly handBackToBot: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    botId: string,
    bindingId: string,
    expectedVersion: number,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly transferToBot: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    botId: string,
    bindingId: string,
    expectedVersion: number,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly releaseToUser: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    expectedVersion: number,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly registerBotQueuedCommand: (
    environmentId: EnvironmentId,
    commandId: CommandId,
    threadId: ThreadId,
    botId: string,
    bindingId: string,
    expectedVersion: number,
    messageId?: MessageId | undefined,
  ) => Effect.Effect<QueuedCommandGuard, ThreadControlError>;
  /**
   * The serial-lock gate. Runs inside T3's target thread lock: a user send takes over a
   * bot-managed work thread, and a bot send is verified with its queued-command guard registered
   * before the native send. It never holds a lock of its own while a dispatch runs.
   */
  readonly gateDispatch: (
    input: ThreadControlSendGateInput,
  ) => Effect.Effect<void, ThreadControlError>;
  readonly verifyDispatchAllowed: (
    actor: ThreadControlActor,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Effect.Effect<ThreadControlStateRecord, ThreadControlError>;
  readonly getQueuedCommandGuard: (
    commandId: CommandId,
  ) => Effect.Effect<Option.Option<QueuedCommandGuard>, ThreadControlError>;
  readonly listQueuedCommandGuards: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<QueuedCommandGuard>, ThreadControlError>;
  readonly cancelQueuedCommandGuard?: (
    commandId: CommandId,
  ) => Effect.Effect<void, ThreadControlError>;
  readonly markQueuedCommandDispatched: (
    commandId: CommandId,
  ) => Effect.Effect<Option.Option<QueuedCommandGuard>, ThreadControlError>;
  readonly canStartQueuedRun: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly messageId: MessageId;
    readonly createdBy: OrchestrationV2Actor;
  }) => Effect.Effect<boolean, ThreadControlError>;
  readonly releaseAllForBot?: (
    botId: string,
  ) => Effect.Effect<BotReleaseResult, ThreadControlError>;
}

interface ThreadControlRow {
  readonly environment_id: string;
  readonly thread_id: string;
  readonly state: string;
  readonly bot_id: string | null;
  readonly binding_id: string | null;
  readonly control_version: number;
  readonly updated_at: string;
}

interface QueuedCommandGuardRow {
  readonly environment_id: string;
  readonly command_id: string;
  readonly thread_id: string;
  readonly bot_id: string;
  readonly binding_id: string;
  readonly expected_control_version: number;
  readonly status: string;
  readonly message_id: string | null;
}

const THREAD_CONTROL_SCHEMA = [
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
] as const;

const THREAD_CONTROL_INDEXES = [
  `DROP INDEX IF EXISTS bot_queued_command_guards_thread_status`,
  `DROP INDEX IF EXISTS bot_queued_command_guards_message`,
  `CREATE INDEX IF NOT EXISTS bot_queued_command_guards_env_thread_status
    ON bot_queued_command_guards (environment_id, thread_id, status)`,
  `CREATE INDEX IF NOT EXISTS bot_queued_command_guards_env_thread_message
    ON bot_queued_command_guards (environment_id, thread_id, message_id)`,
] as const;

export const initThreadControlSchema: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const statement of THREAD_CONTROL_SCHEMA) {
      yield* sql.unsafe(statement);
    }
    const columns = yield* sql<{ readonly name: string }>`
      PRAGMA table_info(bot_queued_command_guards)
    `;
    if (!columns.some((column) => column.name === "environment_id")) {
      yield* sql.unsafe(
        `ALTER TABLE bot_queued_command_guards ADD COLUMN environment_id TEXT NOT NULL DEFAULT ''`,
      );
      // A guard written before the column existed belongs to the only control row for its thread.
      yield* sql.unsafe(`
        UPDATE bot_queued_command_guards
        SET environment_id = (
          SELECT control.environment_id FROM bot_thread_control AS control
          WHERE control.thread_id = bot_queued_command_guards.thread_id
        )
        WHERE environment_id = ''
          AND 1 = (
            SELECT COUNT(*) FROM bot_thread_control AS control
            WHERE control.thread_id = bot_queued_command_guards.thread_id
          )
      `);
    }
    for (const statement of THREAD_CONTROL_INDEXES) {
      yield* sql.unsafe(statement);
    }
  });

const tableExistsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = ${table}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0] !== undefined));

const tableHasColumnWithSql = (sql: SqlClient.SqlClient, table: string, column: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => rows.some((row) => row.name === column)));

const hasCurrentConversationBindingWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  if (!(yield* tableExistsWithSql(sql, "chat_bindings"))) return false;
  if (!(yield* tableHasColumnWithSql(sql, "chat_bindings", "is_current"))) return false;
  const rows = yield* sql<{ readonly chat_id: string }>`
    SELECT chat_id
    FROM chat_bindings
    WHERE environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND is_current = 1
    LIMIT 1
  `;
  return rows[0] !== undefined;
});

const revokeThreadSessionBindingsWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  nowIso: string,
) {
  if (!(yield* tableExistsWithSql(sql, "bot_session_bindings"))) return;
  if (!(yield* tableHasColumnWithSql(sql, "bot_session_bindings", "status"))) return;
  const hasRevokedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "revoked_at");
  const hasUpdatedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "updated_at");
  if (hasRevokedAt && hasUpdatedAt) {
    yield* sql`
      UPDATE bot_session_bindings
      SET status = 'revoked', revoked_at = ${nowIso}, updated_at = ${nowIso}
      WHERE environment_id = ${environmentId}
        AND thread_id = ${threadId}
        AND status = 'active'
    `;
  } else {
    yield* sql`
      UPDATE bot_session_bindings
      SET status = 'revoked'
      WHERE environment_id = ${environmentId}
        AND thread_id = ${threadId}
        AND status = 'active'
    `;
  }
});

const cancelThreadOutboxActionsWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly botId: string | null;
    readonly bindingId: string | null;
    readonly nowIso: string;
    readonly reason: string;
  },
) {
  if (!(yield* tableExistsWithSql(sql, "bot_outbox_actions"))) return;
  const hasBindingId = yield* tableHasColumnWithSql(sql, "bot_outbox_actions", "binding_id");
  const hasLastError = yield* tableHasColumnWithSql(sql, "bot_outbox_actions", "last_error");
  const hasUpdatedAt = yield* tableHasColumnWithSql(sql, "bot_outbox_actions", "updated_at");
  if (hasBindingId && input.bindingId !== null) {
    if (hasLastError && hasUpdatedAt) {
      yield* sql`
        UPDATE bot_outbox_actions
        SET
          status = 'cancelled',
          last_error = ${input.reason},
          updated_at = ${input.nowIso}
        WHERE status IN ('pending', 'claimed')
          AND (
            (target_environment_id = ${input.environmentId} AND target_thread_id = ${input.threadId})
            OR binding_id = ${input.bindingId}
            OR (
              bot_id = ${input.botId ?? ""}
              AND target_environment_id = ${input.environmentId}
              AND target_thread_id = ${input.threadId}
            )
          )
      `;
    } else {
      yield* sql`
        UPDATE bot_outbox_actions
        SET status = 'cancelled'
        WHERE status IN ('pending', 'claimed')
          AND (
            (target_environment_id = ${input.environmentId} AND target_thread_id = ${input.threadId})
            OR binding_id = ${input.bindingId}
          )
      `;
    }
    return;
  }
  if (hasLastError && hasUpdatedAt) {
    yield* sql`
      UPDATE bot_outbox_actions
      SET
        status = 'cancelled',
        last_error = ${input.reason},
        updated_at = ${input.nowIso}
      WHERE status IN ('pending', 'claimed')
        AND target_environment_id = ${input.environmentId}
        AND target_thread_id = ${input.threadId}
    `;
  } else {
    yield* sql`
      UPDATE bot_outbox_actions
      SET status = 'cancelled'
      WHERE status IN ('pending', 'claimed')
        AND target_environment_id = ${input.environmentId}
        AND target_thread_id = ${input.threadId}
    `;
  }
});

/**
 * Releases every thread a bot controls back to its user and revokes all of the bot's local
 * execution credentials. Safe to call inside a caller-owned transaction.
 */
export const releaseAllForBotWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  let releasedThreads = 0;
  let revokedGuards = 0;
  let cancelledOutboxActions = 0;
  if (yield* tableExistsWithSql(sql, "bot_thread_control")) {
    const released = yield* sql<{ readonly thread_id: string }>`
      UPDATE bot_thread_control
      SET
        state = 'user_owned',
        bot_id = NULL,
        binding_id = NULL,
        control_version = control_version + 1,
        updated_at = ${nowIso}
      WHERE bot_id = ${botId}
      RETURNING thread_id
    `;
    releasedThreads = released.length;
  }
  if (yield* tableExistsWithSql(sql, "bot_queued_command_guards")) {
    const guards = yield* sql<{ readonly command_id: string }>`
      UPDATE bot_queued_command_guards
      SET status = 'quarantined'
      WHERE bot_id = ${botId}
        AND status = 'active'
      RETURNING command_id
    `;
    revokedGuards = guards.length;
  }
  if (yield* tableExistsWithSql(sql, "bot_session_bindings")) {
    if (yield* tableHasColumnWithSql(sql, "bot_session_bindings", "status")) {
      const hasRevokedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "revoked_at");
      const hasUpdatedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "updated_at");
      if (hasRevokedAt && hasUpdatedAt) {
        yield* sql`
          UPDATE bot_session_bindings
          SET status = 'revoked', revoked_at = ${nowIso}, updated_at = ${nowIso}
          WHERE bot_id = ${botId}
            AND status = 'active'
        `;
      } else {
        yield* sql`
          UPDATE bot_session_bindings
          SET status = 'revoked'
          WHERE bot_id = ${botId}
            AND status = 'active'
        `;
      }
    }
  }
  if (yield* tableExistsWithSql(sql, "bot_outbox_actions")) {
    const hasLastError = yield* tableHasColumnWithSql(sql, "bot_outbox_actions", "last_error");
    const hasUpdatedAt = yield* tableHasColumnWithSql(sql, "bot_outbox_actions", "updated_at");
    if (hasLastError && hasUpdatedAt) {
      const actions = yield* sql<{ readonly action_id: string }>`
        UPDATE bot_outbox_actions
        SET
          status = 'cancelled',
          last_error = 'Cancelled because the bot was deleted or released',
          updated_at = ${nowIso}
        WHERE bot_id = ${botId}
          AND status IN ('pending', 'claimed')
        RETURNING action_id
      `;
      cancelledOutboxActions = actions.length;
    } else {
      const actions = yield* sql<{ readonly action_id: string }>`
        UPDATE bot_outbox_actions
        SET status = 'cancelled'
        WHERE bot_id = ${botId}
          AND status IN ('pending', 'claimed')
        RETURNING action_id
      `;
      cancelledOutboxActions = actions.length;
    }
  }
  return {
    releasedThreads,
    revokedGuards,
    cancelledOutboxActions,
  } satisfies BotReleaseResult;
});

const asState = (value: string): ThreadControlState => {
  if ((THREAD_CONTROL_STATES as ReadonlyArray<string>).includes(value)) {
    return value as ThreadControlState;
  }
  throw new Error(`Unknown thread control state: ${value}`);
};

const asGuardStatus = (value: string): QueuedCommandGuardStatus => {
  if ((QUEUED_COMMAND_GUARD_STATUSES as ReadonlyArray<string>).includes(value)) {
    return value as QueuedCommandGuardStatus;
  }
  throw new Error(`Unknown queued command guard status: ${value}`);
};

const defaultControl = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadControlStateRecord => ({
  environmentId,
  threadId,
  state: "user_owned",
  botId: null,
  bindingId: null,
  controlVersion: 0,
  updatedAt: null,
});

const rowToControl = (row: ThreadControlRow): ThreadControlStateRecord => ({
  environmentId: row.environment_id as EnvironmentId,
  threadId: row.thread_id as ThreadId,
  state: asState(row.state),
  botId: row.bot_id,
  bindingId: row.binding_id,
  controlVersion: row.control_version,
  updatedAt: row.updated_at,
});

const rowToGuard = (row: QueuedCommandGuardRow): QueuedCommandGuard => ({
  environmentId: row.environment_id as EnvironmentId,
  commandId: row.command_id as CommandId,
  threadId: row.thread_id as ThreadId,
  botId: row.bot_id,
  bindingId: row.binding_id,
  expectedControlVersion: row.expected_control_version,
  status: asGuardStatus(row.status),
  messageId: row.message_id as MessageId | null,
});

const loadControl = (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Effect.Effect<ThreadControlStateRecord, SqlError.SqlError> =>
  sql<ThreadControlRow>`
    SELECT environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
    FROM bot_thread_control
    WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
    LIMIT 1
  `.pipe(
    Effect.map((rows) =>
      rows[0] === undefined ? defaultControl(environmentId, threadId) : rowToControl(rows[0]),
    ),
  );

const runTransaction = Effect.fn("ThreadControlStore.runTransaction")(function* <A, E>(
  operation: string,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.fn.Return<A, ThreadControlError, BotPersistence.BotDatabase> {
  const database = yield* BotPersistence.BotDatabase;
  return yield* database
    .transaction(effect)
    .pipe(
      Effect.mapError((cause) =>
        isThreadControlDomainError(cause)
          ? cause
          : new ThreadControlStorageError({ operation, cause }),
      ),
    );
});

const loadGuardByCommandOrMessage = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  commandId: CommandId,
  messageId: MessageId | null,
) {
  const rows = yield* sql<QueuedCommandGuardRow>`
    SELECT environment_id, command_id, thread_id, bot_id, binding_id,
      expected_control_version, status, message_id
    FROM bot_queued_command_guards
    WHERE environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND (command_id = ${commandId} OR (${messageId} IS NOT NULL AND message_id = ${messageId}))
    LIMIT 1
  `;
  return rows[0];
});

/** Shared by the store method and the serial-lock gate, so both commit the same takeover rows. */
const takeOverByUserWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  const current = yield* loadControl(sql, environmentId, threadId);
  // A Bot conversation thread (home/side) is never a worker control record; user messages
  // in the bot chat must pass through without taking over the thread.
  if (yield* hasCurrentConversationBindingWithSql(sql, environmentId, threadId)) {
    return current;
  }
  if (current.state !== "bot_managed") return current;
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const updated = yield* sql<ThreadControlRow>`
    UPDATE bot_thread_control
    SET state = 'user_taken_over',
        control_version = control_version + 1,
        updated_at = ${nowIso}
    WHERE environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND state = 'bot_managed'
      AND control_version = ${current.controlVersion}
    RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
  `;
  const row = updated[0];
  if (row === undefined) {
    const latest = yield* loadControl(sql, environmentId, threadId);
    if (latest.state !== "bot_managed") return latest;
    return yield* new ThreadControlVersionConflictError({
      environmentId,
      threadId,
      expectedVersion: current.controlVersion,
      actualVersion: latest.controlVersion,
    });
  }
  yield* sql`
    UPDATE bot_queued_command_guards
    SET status = 'quarantined'
    WHERE environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND status = 'active'
  `;
  yield* revokeThreadSessionBindingsWithSql(sql, environmentId, threadId, nowIso);
  yield* cancelThreadOutboxActionsWithSql(sql, {
    environmentId,
    threadId,
    botId: current.botId,
    bindingId: current.bindingId,
    nowIso,
    reason: "Cancelled due to user takeover",
  });
  return rowToControl(row);
});

const verifyDispatchAllowedWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  actor: ThreadControlActor,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  const control = yield* loadControl(sql, environmentId, threadId);
  let guard: QueuedCommandGuardRow | undefined;
  if (actor.commandId !== undefined) {
    const guardRows = yield* sql<QueuedCommandGuardRow>`
      SELECT environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
      FROM bot_queued_command_guards
      WHERE command_id = ${actor.commandId}
      LIMIT 1
    `;
    guard = guardRows[0];
    if (guard !== undefined) {
      if (guard.environment_id !== environmentId || guard.thread_id !== threadId) {
        return yield* new ThreadControlDispatchRejectedError({
          threadId,
          commandId: actor.commandId,
          reason: "The queued command belongs to another thread.",
        });
      }
      if (guard.status === "quarantined") {
        return yield* new ThreadControlDispatchRejectedError({
          threadId,
          commandId: actor.commandId,
          reason: "The queued bot command is quarantined.",
        });
      }
      if (guard.status === "dispatched") {
        return yield* new ThreadControlDispatchRejectedError({
          threadId,
          commandId: actor.commandId,
          reason: "The queued bot command was already dispatched.",
        });
      }
    }
  }
  if (actor.kind === "user") return control;
  if (control.state !== "bot_managed") {
    return yield* new ThreadControlDispatchRejectedError({
      threadId,
      commandId: actor.commandId,
      reason: `The thread is ${control.state}, not bot_managed.`,
    });
  }
  if (actor.botId === undefined || actor.botId !== control.botId) {
    return yield* new ThreadControlDispatchRejectedError({
      threadId,
      commandId: actor.commandId,
      reason: "The bot is not the thread's current controller.",
    });
  }
  if (actor.bindingId === undefined || actor.bindingId !== control.bindingId) {
    return yield* new ThreadControlDispatchRejectedError({
      threadId,
      commandId: actor.commandId,
      reason: "The binding is not the thread's current binding.",
    });
  }
  if (actor.expectedVersion === undefined || actor.expectedVersion !== control.controlVersion) {
    return yield* new ThreadControlDispatchRejectedError({
      threadId,
      commandId: actor.commandId,
      reason: `The bot command version ${actor.expectedVersion ?? "missing"} is stale; the thread is at version ${control.controlVersion}.`,
    });
  }
  if (guard !== undefined) {
    if (
      guard.environment_id !== environmentId ||
      guard.bot_id !== actor.botId ||
      guard.binding_id !== actor.bindingId ||
      guard.expected_control_version !== control.controlVersion
    ) {
      return yield* new ThreadControlDispatchRejectedError({
        threadId,
        commandId: actor.commandId,
        reason: "The queued command guard does not match the current control binding or version.",
      });
    }
  }
  return control;
});

const registerBotQueuedCommandWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  environmentId: EnvironmentId,
  commandId: CommandId,
  threadId: ThreadId,
  botId: string,
  bindingId: string,
  expectedVersion: number,
  messageId?: MessageId | undefined,
) {
  const controlRows = yield* sql<ThreadControlRow>`
    SELECT environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
    FROM bot_thread_control
    WHERE environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND state = 'bot_managed'
      AND bot_id = ${botId}
      AND binding_id = ${bindingId}
      AND control_version = ${expectedVersion}
    LIMIT 1
  `;
  if (controlRows[0] === undefined) {
    return yield* new ThreadControlDispatchRejectedError({
      threadId,
      commandId,
      reason: `No bot-managed control at version ${expectedVersion} for bot ${botId} binding ${bindingId}.`,
    });
  }
  const existingRows = yield* sql<QueuedCommandGuardRow>`
    SELECT environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
    FROM bot_queued_command_guards
    WHERE command_id = ${commandId}
    LIMIT 1
  `;
  const existing = existingRows[0];
  if (existing !== undefined) {
    if (
      existing.environment_id !== environmentId ||
      existing.thread_id !== threadId ||
      existing.bot_id !== botId ||
      existing.binding_id !== bindingId ||
      existing.expected_control_version !== expectedVersion
    ) {
      return yield* new ThreadControlDispatchRejectedError({
        threadId,
        commandId,
        reason: "Queued command guard metadata conflicts with the existing command.",
      });
    }
    return rowToGuard(existing);
  }
  const inserted = yield* sql<QueuedCommandGuardRow>`
    INSERT INTO bot_queued_command_guards (
      command_id, environment_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
    ) VALUES (
      ${commandId}, ${environmentId}, ${threadId}, ${botId}, ${bindingId}, ${expectedVersion}, 'active', ${messageId ?? null}
    )
    RETURNING environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
  `;
  return rowToGuard(inserted[0]!);
});

const makeStore = (database: BotPersistence.BotDatabase["Service"]): ThreadControlStoreShape => {
  const getState: ThreadControlStoreShape["getState"] = (environmentId, threadId) =>
    runTransaction(
      "getState",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* loadControl(sql, environmentId, threadId);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const bindToBot: ThreadControlStoreShape["bindToBot"] = (
    environmentId,
    threadId,
    botId,
    bindingId,
    expectedVersion,
  ) =>
    runTransaction(
      "bindToBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, environmentId, threadId);
        if (current.state !== "user_owned") {
          return yield* new ThreadControlInvalidTransitionError({
            environmentId,
            threadId,
            state: current.state,
            operation: "bindToBot",
          });
        }
        if (current.controlVersion !== expectedVersion) {
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: current.controlVersion,
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ThreadControlRow>`
          INSERT INTO bot_thread_control (
            environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
          ) VALUES (
            ${environmentId}, ${threadId}, 'bot_managed', ${botId}, ${bindingId}, ${expectedVersion + 1}, ${nowIso}
          )
          ON CONFLICT(environment_id, thread_id) DO UPDATE SET
            state = 'bot_managed',
            bot_id = excluded.bot_id,
            binding_id = excluded.binding_id,
            control_version = excluded.control_version,
            updated_at = excluded.updated_at
          WHERE bot_thread_control.state = 'user_owned'
            AND bot_thread_control.control_version = ${expectedVersion}
          RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        `;
        const row = updated[0];
        if (row === undefined) {
          const latest = yield* loadControl(sql, environmentId, threadId);
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: latest.controlVersion,
          });
        }
        return rowToControl(row);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const rebindToBot: ThreadControlStoreShape["rebindToBot"] = (
    environmentId,
    threadId,
    botId,
    bindingId,
    expectedVersion,
  ) =>
    runTransaction(
      "rebindToBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, environmentId, threadId);
        if (current.state !== "bot_managed" || current.botId !== botId) {
          return yield* new ThreadControlInvalidTransitionError({
            environmentId,
            threadId,
            state: current.state,
            operation: "rebindToBot",
          });
        }
        if (current.controlVersion !== expectedVersion) {
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: current.controlVersion,
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ThreadControlRow>`
          UPDATE bot_thread_control
          SET binding_id = ${bindingId},
              control_version = ${expectedVersion + 1},
              updated_at = ${nowIso}
          WHERE environment_id = ${environmentId}
            AND thread_id = ${threadId}
            AND state = 'bot_managed'
            AND bot_id = ${botId}
            AND control_version = ${expectedVersion}
          RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        `;
        const row = updated[0];
        if (row === undefined) {
          const latest = yield* loadControl(sql, environmentId, threadId);
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: latest.controlVersion,
          });
        }
        return rowToControl(row);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const takeOverByUser: ThreadControlStoreShape["takeOverByUser"] = (environmentId, threadId) =>
    runTransaction(
      "takeOverByUser",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        takeOverByUserWithSql(sql, environmentId, threadId),
      ),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const handBackToBot: ThreadControlStoreShape["handBackToBot"] = (
    environmentId,
    threadId,
    botId,
    bindingId,
    expectedVersion,
  ) =>
    runTransaction(
      "handBackToBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, environmentId, threadId);
        if (current.state !== "user_taken_over") {
          return yield* new ThreadControlInvalidTransitionError({
            environmentId,
            threadId,
            state: current.state,
            operation: "handBackToBot",
          });
        }
        // Handback only returns a taken-over thread to the bot that owned it; switching bots is
        // an explicit transfer while bot-managed, not an implicit change on handback.
        if (
          current.botId === null ||
          current.botId !== botId ||
          current.bindingId === null ||
          current.bindingId !== bindingId
        ) {
          return yield* new ThreadControlInvalidTransitionError({
            environmentId,
            threadId,
            state: current.state,
            operation: "handBackToBot",
          });
        }
        const botsTables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name = 'bots'
          LIMIT 1
        `;
        if (botsTables[0] !== undefined) {
          const botRows = yield* sql<{ readonly bot_id: string }>`
            SELECT bot_id FROM bots WHERE bot_id = ${botId} LIMIT 1
          `;
          if (botRows[0] === undefined) {
            return yield* new ThreadControlInvalidTransitionError({
              environmentId,
              threadId,
              state: current.state,
              operation: "handBackToBot",
            });
          }
        }
        if (current.controlVersion !== expectedVersion) {
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: current.controlVersion,
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ThreadControlRow>`
          UPDATE bot_thread_control
          SET state = 'bot_managed',
              bot_id = ${botId},
              binding_id = ${bindingId},
              control_version = control_version + 1,
              updated_at = ${nowIso}
          WHERE environment_id = ${environmentId}
            AND thread_id = ${threadId}
            AND state = 'user_taken_over'
            AND control_version = ${expectedVersion}
          RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        `;
        const row = updated[0];
        if (row === undefined) {
          const latest = yield* loadControl(sql, environmentId, threadId);
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: latest.controlVersion,
          });
        }
        return rowToControl(row);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const transferToBot: ThreadControlStoreShape["transferToBot"] = (
    environmentId,
    threadId,
    botId,
    bindingId,
    expectedVersion,
  ) =>
    runTransaction(
      "transferToBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, environmentId, threadId);
        if (current.state !== "bot_managed") {
          return yield* new ThreadControlInvalidTransitionError({
            environmentId,
            threadId,
            state: current.state,
            operation: "transferToBot",
          });
        }
        if (current.controlVersion !== expectedVersion) {
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: current.controlVersion,
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ThreadControlRow>`
          UPDATE bot_thread_control
          SET bot_id = ${botId},
              binding_id = ${bindingId},
              control_version = control_version + 1,
              updated_at = ${nowIso}
          WHERE environment_id = ${environmentId}
            AND thread_id = ${threadId}
            AND state = 'bot_managed'
            AND control_version = ${expectedVersion}
          RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        `;
        const row = updated[0];
        if (row === undefined) {
          const latest = yield* loadControl(sql, environmentId, threadId);
          if (latest.state !== "bot_managed") {
            return yield* new ThreadControlInvalidTransitionError({
              environmentId,
              threadId,
              state: latest.state,
              operation: "transferToBot",
            });
          }
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: latest.controlVersion,
          });
        }
        if (current.botId !== botId || current.bindingId !== bindingId) {
          if (current.botId !== null && current.bindingId !== null) {
            yield* sql`
              UPDATE bot_queued_command_guards
              SET status = 'quarantined'
              WHERE environment_id = ${environmentId}
                AND thread_id = ${threadId}
                AND bot_id = ${current.botId}
                AND binding_id = ${current.bindingId}
                AND status = 'active'
            `;
          }
          yield* revokeThreadSessionBindingsWithSql(sql, environmentId, threadId, nowIso);
          yield* cancelThreadOutboxActionsWithSql(sql, {
            environmentId,
            threadId,
            botId: current.botId,
            bindingId: current.bindingId,
            nowIso,
            reason: "Cancelled due to bot transfer",
          });
        }
        return rowToControl(row);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const releaseToUser: ThreadControlStoreShape["releaseToUser"] = (
    environmentId,
    threadId,
    expectedVersion,
  ) =>
    runTransaction(
      "releaseToUser",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, environmentId, threadId);
        if (current.state === "user_owned") {
          if (current.controlVersion !== expectedVersion) {
            return yield* new ThreadControlVersionConflictError({
              environmentId,
              threadId,
              expectedVersion,
              actualVersion: current.controlVersion,
            });
          }
          return current;
        }
        if (current.controlVersion !== expectedVersion) {
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: current.controlVersion,
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ThreadControlRow>`
          UPDATE bot_thread_control
          SET state = 'user_owned',
              bot_id = NULL,
              binding_id = NULL,
              control_version = control_version + 1,
              updated_at = ${nowIso}
          WHERE environment_id = ${environmentId}
            AND thread_id = ${threadId}
            AND state IN ('bot_managed', 'user_taken_over')
            AND control_version = ${expectedVersion}
          RETURNING environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        `;
        const row = updated[0];
        if (row === undefined) {
          const latest = yield* loadControl(sql, environmentId, threadId);
          return yield* new ThreadControlVersionConflictError({
            environmentId,
            threadId,
            expectedVersion,
            actualVersion: latest.controlVersion,
          });
        }
        if (current.botId !== null && current.bindingId !== null) {
          yield* sql`
            UPDATE bot_queued_command_guards
            SET status = 'quarantined'
            WHERE environment_id = ${environmentId}
              AND thread_id = ${threadId}
              AND bot_id = ${current.botId}
              AND binding_id = ${current.bindingId}
              AND status = 'active'
          `;
        }
        yield* revokeThreadSessionBindingsWithSql(sql, environmentId, threadId, nowIso);
        yield* cancelThreadOutboxActionsWithSql(sql, {
          environmentId,
          threadId,
          botId: current.botId,
          bindingId: current.bindingId,
          nowIso,
          reason: "Cancelled because the thread was released to the user",
        });
        return rowToControl(row);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const registerBotQueuedCommand: ThreadControlStoreShape["registerBotQueuedCommand"] = (
    environmentId,
    commandId,
    threadId,
    botId,
    bindingId,
    expectedVersion,
    messageId,
  ) =>
    runTransaction(
      "registerBotQueuedCommand",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        registerBotQueuedCommandWithSql(
          sql,
          environmentId,
          commandId,
          threadId,
          botId,
          bindingId,
          expectedVersion,
          messageId,
        ),
      ),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const verifyDispatchAllowed: ThreadControlStoreShape["verifyDispatchAllowed"] = (
    actor,
    environmentId,
    threadId,
  ) =>
    runTransaction(
      "verifyDispatchAllowed",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        verifyDispatchAllowedWithSql(sql, actor, environmentId, threadId),
      ),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const gateDispatch: ThreadControlStoreShape["gateDispatch"] = (input) =>
    runTransaction(
      "gateDispatch",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* loadControl(sql, input.environmentId, input.threadId);
        if (input.botControl !== undefined) {
          yield* verifyDispatchAllowedWithSql(
            sql,
            {
              kind: "bot",
              botId: input.botControl.botId,
              bindingId: input.botControl.bindingId,
              expectedVersion: input.botControl.expectedControlVersion,
              commandId: input.commandId,
            },
            input.environmentId,
            input.threadId,
          );
          // A bot send can queue in the Orchestrator even when it asks to start now, so every bot
          // send registers its guard here. A takeover quarantines it before it could start.
          yield* registerBotQueuedCommandWithSql(
            sql,
            input.environmentId,
            input.commandId,
            input.threadId,
            input.botControl.botId,
            input.botControl.bindingId,
            input.botControl.expectedControlVersion,
            input.messageId,
          );
          return;
        }
        if (current.state === "user_owned") return;
        if (input.createdBy === "user") {
          // The takeover commits with this gate. Even if the send itself is refused afterwards,
          // the user keeps control instead of the bot silently resuming the thread.
          yield* takeOverByUserWithSql(sql, input.environmentId, input.threadId);
          return;
        }
        // An internal wake on a controlled thread still passes, but a command already identified
        // as a bot command must never lose its control metadata on the way in.
        const guard = yield* loadGuardByCommandOrMessage(
          sql,
          input.environmentId,
          input.threadId,
          input.commandId,
          input.messageId,
        );
        if (guard !== undefined && guard.status === "active") {
          return yield* new ThreadControlDispatchRejectedError({
            threadId: input.threadId,
            commandId: input.commandId,
            reason: "A bot-origin command is missing its control metadata and was quarantined.",
          });
        }
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const getQueuedCommandGuard: ThreadControlStoreShape["getQueuedCommandGuard"] = (commandId) =>
    runTransaction(
      "getQueuedCommandGuard",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<QueuedCommandGuardRow>`
          SELECT environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
          FROM bot_queued_command_guards
          WHERE command_id = ${commandId}
          LIMIT 1
        `;
        return Option.fromUndefinedOr(rows[0] === undefined ? undefined : rowToGuard(rows[0]));
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const listQueuedCommandGuards: ThreadControlStoreShape["listQueuedCommandGuards"] = (
    environmentId,
    threadId,
  ) =>
    runTransaction(
      "listQueuedCommandGuards",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<QueuedCommandGuardRow>`
          SELECT environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
          FROM bot_queued_command_guards
          WHERE environment_id = ${environmentId}
            AND thread_id = ${threadId}
          ORDER BY command_id
        `;
        return rows.map(rowToGuard);
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const cancelQueuedCommandGuard: NonNullable<
    ThreadControlStoreShape["cancelQueuedCommandGuard"]
  > = (commandId) =>
    runTransaction(
      "cancelQueuedCommandGuard",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          DELETE FROM bot_queued_command_guards
          WHERE command_id = ${commandId}
            AND status = 'active'
        `;
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const markQueuedCommandDispatched: ThreadControlStoreShape["markQueuedCommandDispatched"] = (
    commandId,
  ) =>
    runTransaction(
      "markQueuedCommandDispatched",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<QueuedCommandGuardRow>`
          UPDATE bot_queued_command_guards
          SET status = CASE WHEN status = 'active' THEN 'dispatched' ELSE status END
          WHERE command_id = ${commandId}
          RETURNING environment_id, command_id, thread_id, bot_id, binding_id, expected_control_version, status, message_id
        `;
        return Option.fromUndefinedOr(rows[0] === undefined ? undefined : rowToGuard(rows[0]));
      }),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  const canStartQueuedRun: ThreadControlStoreShape["canStartQueuedRun"] = (input) =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const control = yield* loadControl(sql, input.environmentId, input.threadId);
          const guardRows = yield* sql<QueuedCommandGuardRow>`
            SELECT environment_id, command_id, thread_id, bot_id, binding_id,
              expected_control_version, status, message_id
            FROM bot_queued_command_guards
            WHERE environment_id = ${input.environmentId}
              AND thread_id = ${input.threadId}
              AND (message_id = ${input.messageId} OR command_id = ${input.messageId})
            LIMIT 1
          `;
          const guard = guardRows[0];
          if (guard === undefined) return true;
          return (
            guard.status === "active" &&
            control.state === "bot_managed" &&
            guard.bot_id === control.botId &&
            guard.binding_id === control.bindingId &&
            guard.expected_control_version === control.controlVersion
          );
        }),
      )
      .pipe(
        Effect.catchTags({ BotDatabaseDisabledError: () => Effect.succeed(true) }),
        Effect.mapError((cause) =>
          isThreadControlDomainError(cause)
            ? cause
            : new ThreadControlStorageError({ operation: "canStartQueuedRun", cause }),
        ),
      );

  const releaseAllForBot: NonNullable<ThreadControlStoreShape["releaseAllForBot"]> = (botId) =>
    runTransaction(
      "releaseAllForBot",
      Effect.flatMap(SqlClient.SqlClient, (sql) => releaseAllForBotWithSql(sql, botId)),
    ).pipe(Effect.provideService(BotPersistence.BotDatabase, database));

  return ThreadControlStore.of({
    getState,
    bindToBot,
    rebindToBot,
    takeOverByUser,
    handBackToBot,
    transferToBot,
    releaseToUser,
    registerBotQueuedCommand,
    gateDispatch,
    verifyDispatchAllowed,
    getQueuedCommandGuard,
    listQueuedCommandGuards,
    cancelQueuedCommandGuard,
    markQueuedCommandDispatched,
    canStartQueuedRun,
    releaseAllForBot,
  });
};

export class ThreadControlStore extends Context.Service<
  ThreadControlStore,
  ThreadControlStoreShape
>()("t3/bots/control/ThreadControlStore") {}

export const layer: Layer.Layer<ThreadControlStore, never, BotPersistence.BotDatabase> =
  Layer.effect(
    ThreadControlStore,
    Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      yield* database.transaction(initThreadControlSchema).pipe(Effect.orDie);
      return makeStore(database);
    }),
  );
