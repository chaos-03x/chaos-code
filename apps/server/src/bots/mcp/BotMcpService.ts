import {
  BotMemoryReadResult,
  BotMemoryWriteResult,
  OrchestratorMcpFailure,
  canonicalJsonDigest,
  type BotMemoryReadInput,
  type BotMemoryWriteInput,
  type BotSessionBinding,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";

const BOT_MCP_COLUMNS: ReadonlyArray<{
  readonly table: "bots" | "bot_session_bindings" | "bot_home_files" | "bot_memory_revisions";
  readonly column: string;
  readonly definition: string;
}> = [
  {
    table: "bots",
    column: "active_epoch",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "bot_session_bindings",
    column: "environment_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "thread_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "provider_instance_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "provider_session_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "epoch",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "bot_home_files",
    column: "revision",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "bot_memory_revisions",
    column: "path",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_memory_revisions",
    column: "digest",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_memory_revisions",
    column: "client_request_id",
    definition: "TEXT",
  },
];

const tableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`.pipe(
    Effect.map((rows) => new Set(rows.map((row) => row.name))),
  );

/**
 * BotDatabase's V1 scaffold predates the MCP binding and memory request fields.
 * Add them on this database's own connection, idempotently, without touching T3's
 * main persistence migrations.
 */
export const ensureBotMcpSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columnsByTable = new Map<string, Set<string>>();
  for (const { table } of BOT_MCP_COLUMNS) {
    if (columnsByTable.has(table)) continue;
    columnsByTable.set(table, yield* tableColumns(sql, table));
  }
  for (const { table, column, definition } of BOT_MCP_COLUMNS) {
    const columns = columnsByTable.get(table);
    if (columns === undefined || columns.has(column)) continue;
    columns.add(column);
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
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
    CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_revisions_client_request_idx
    ON bot_memory_revisions (bot_id, client_request_id)
    WHERE client_request_id IS NOT NULL
  `;
});

interface BindingRow {
  readonly bot_id: string;
  readonly active_epoch: number;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly provider_instance_id: string;
  readonly provider_session_id: string;
  readonly epoch: number;
}

const bindingFailure = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const resolveBindingWithSql = Effect.fn("BotMcpService.resolveBindingWithSql")(function* (
  sql: SqlClient.SqlClient,
  scope: McpInvocationContext.McpInvocationScope,
) {
  const thread = scope.thread;
  if (thread === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message:
        "Bot memory tools act as a bound T3 thread session, so they need an agent running inside a bound thread.",
    });
  }
  const rows = yield* sql<BindingRow>`
    SELECT
      b.bot_id,
      b.active_epoch,
      s.environment_id,
      s.thread_id,
      s.provider_instance_id,
      s.provider_session_id,
      s.epoch
    FROM bot_session_bindings s
    JOIN bots b ON b.bot_id = s.bot_id
    WHERE s.environment_id = ${scope.environmentId}
      AND s.thread_id = ${thread.threadId}
    LIMIT 2
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* bindingFailure(
      "This thread is not bound to a bot. Bot memory tools are only available to sessions bound to a bot.",
    );
  }
  if (rows.length > 1) {
    return yield* bindingFailure(
      "Multiple bot bindings match this thread; refuse to guess which bot owns this session.",
    );
  }
  if (
    row.provider_instance_id !== thread.providerInstanceId ||
    row.provider_session_id !== thread.providerSessionId
  ) {
    return yield* bindingFailure(
      "This session's provider instance or provider session does not match the bot binding.",
    );
  }
  if (row.epoch !== row.active_epoch) {
    return yield* bindingFailure(
      `This bot session binding is from epoch ${row.epoch}, but bot ${row.bot_id} is now at epoch ${row.active_epoch}. Rebind a fresh session before using bot memory tools.`,
    );
  }
  return {
    botId: row.bot_id,
    environmentId: scope.environmentId,
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    providerSessionId: row.provider_session_id,
    epoch: row.epoch,
  };
});

const assertClaims = Effect.fn("BotMcpService.assertClaims")(function* (
  binding: BotSessionBinding,
  input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
) {
  if (input.botId !== undefined && input.botId !== binding.botId) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "The provided botId does not match the bot bound to this session. Bot tools never act on a caller-provided botId.",
    });
  }
  if (input.expectedEpoch !== undefined && input.expectedEpoch !== binding.epoch) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `expectedEpoch ${input.expectedEpoch} does not match the bound bot's active epoch ${binding.epoch}.`,
    });
  }
});

const memoryDigest = (path: string, content: string): string =>
  canonicalJsonDigest({ path, content });

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

const mapStorageFailure = (
  error:
    | OrchestratorMcpFailure
    | BotDatabase.BotDatabaseError
    | BotDatabase.BotDatabaseDisabledError
    | SqlError,
): OrchestratorMcpFailure =>
  isOrchestratorMcpFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The bot memory store is unavailable.",
      });

interface HomeFileRow {
  readonly content: string;
  readonly revision: number;
  readonly updated_at: string;
}

interface RevisionRequestRow {
  readonly revision: number;
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly created_at: string;
}

export class BotMcpService extends Context.Service<
  BotMcpService,
  {
    readonly resolveCallerBinding: (
      scope: McpInvocationContext.McpInvocationScope,
    ) => Effect.Effect<BotSessionBinding, OrchestratorMcpFailure>;
    readonly readMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryReadInput,
    ) => Effect.Effect<BotMemoryReadResult, OrchestratorMcpFailure>;
    readonly writeMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryWriteInput,
    ) => Effect.Effect<BotMemoryWriteResult, OrchestratorMcpFailure>;
  }
>()("t3/bots/mcp/BotMcpService") {}

const makeBotMcpService = Effect.fn("BotMcpService.make")(function* (
  database: BotDatabase.BotDatabase["Service"],
) {
  yield* database.transaction(ensureBotMcpSchema).pipe(Effect.orDie);

  const resolveCallerBinding = Effect.fn("BotMcpService.resolveCallerBinding")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    return yield* database
      .transaction(Effect.flatMap(SqlClient.SqlClient, (sql) => resolveBindingWithSql(sql, scope)))
      .pipe(Effect.mapError(mapStorageFailure));
  });

  const readMemory = Effect.fn("BotMcpService.readMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryReadInput,
  ) {
    return yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope);
          yield* assertClaims(binding, input);
          const rows = yield* sql<HomeFileRow>`
            SELECT content, revision, updated_at
            FROM bot_home_files
            WHERE bot_id = ${binding.botId} AND path = ${input.path}
            LIMIT 1
          `;
          const file = rows[0];
          return {
            botId: binding.botId,
            path: input.path,
            revision: file?.revision ?? 0,
            content: file?.content ?? null,
            updatedAt: file?.updated_at ?? null,
            epoch: binding.epoch,
          };
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));
  });

  const writeMemory = Effect.fn("BotMcpService.writeMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryWriteInput,
  ) {
    return yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope);
          yield* assertClaims(binding, input);
          const digest = memoryDigest(input.path, input.content);
          const existingRows = yield* sql<RevisionRequestRow>`
            SELECT revision, path, content, digest, created_at
            FROM bot_memory_revisions
            WHERE bot_id = ${binding.botId} AND client_request_id = ${input.clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.digest === digest &&
              existing.path === input.path &&
              existing.content === input.content
            ) {
              return {
                botId: binding.botId,
                path: existing.path,
                revision: existing.revision,
                content: existing.content,
                createdAt: existing.created_at,
                epoch: binding.epoch,
                replayed: true,
              };
            }
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `clientRequestId "${input.clientRequestId}" was already used for a different bot_memory_write. Retry with identical content or use a new clientRequestId.`,
            });
          }
          const fileRows = yield* sql<{ readonly revision: number }>`
            SELECT revision
            FROM bot_home_files
            WHERE bot_id = ${binding.botId} AND path = ${input.path}
            LIMIT 1
          `;
          const currentVersion = fileRows[0]?.revision ?? 0;
          if (input.baseVersion !== undefined && input.baseVersion !== currentVersion) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Version conflict for "${input.path}": baseVersion ${input.baseVersion} is stale; the latest revision is ${currentVersion}. Read it again and retry with a new clientRequestId.`,
            });
          }
          const nextRows = yield* sql<{ readonly revision: number }>`
            SELECT COALESCE(MAX(revision), 0) + 1 AS revision
            FROM bot_memory_revisions
            WHERE bot_id = ${binding.botId}
          `;
          const revision = nextRows[0]?.revision ?? 1;
          const createdAt = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            INSERT INTO bot_memory_revisions (
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id
            )
            VALUES (
              ${binding.botId},
              ${revision},
              ${input.content},
              ${createdAt},
              ${input.path},
              ${digest},
              ${input.clientRequestId}
            )
          `;
          yield* sql`
            INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
            VALUES (
              ${binding.botId},
              ${input.path},
              ${input.content},
              ${createdAt},
              ${revision}
            )
            ON CONFLICT(bot_id, path) DO UPDATE SET
              content = excluded.content,
              updated_at = excluded.updated_at,
              revision = excluded.revision
          `;
          return {
            botId: binding.botId,
            path: input.path,
            revision,
            content: input.content,
            createdAt,
            epoch: binding.epoch,
            replayed: false,
          };
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));
  });

  return BotMcpService.of({
    resolveCallerBinding,
    readMemory,
    writeMemory,
  });
});

export const layerFromDatabase = (
  database: BotDatabase.BotDatabase["Service"],
): Layer.Layer<BotMcpService> => Layer.effect(BotMcpService, makeBotMcpService(database));

export const layer = Layer.effect(
  BotMcpService,
  Effect.flatMap(BotDatabase.BotDatabase, makeBotMcpService),
);
