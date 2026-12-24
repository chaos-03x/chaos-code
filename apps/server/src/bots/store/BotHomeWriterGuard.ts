import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

/**
 * One definition of "may this machine write this bot's Home files". A Bot Home has exactly one
 * writer: the machine its coordinator row records as the Home authority. A NULL record means the
 * authority was never transferred (the un-migrated default, and the original Home), so the local
 * machine is the writer. A bot with no coordinator row is a single-machine bot and stays writable.
 */
export class BotHomeWriteNotHomeError extends Schema.TaggedError<BotHomeWriteNotHomeError>()(
  "BotHomeWriteNotHomeError",
  {
    botId: Schema.String,
    operation: Schema.String,
    /** The Home authority recorded in this bot store, or null when the store cannot name one. */
    homeMachineId: Schema.NullOr(Schema.String),
    localMachineId: Schema.NullOr(Schema.String),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const tableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

export type LocalHomeWriterVerdict =
  | { readonly kind: "local" }
  | { readonly kind: "not_home"; readonly homeMachineId: string }
  | { readonly kind: "unmigrated" };

/**
 * Reads where this bot's Home authority is recorded, without mutating anything. Absent table or
 * row means "no recorded authority" (single-machine store); a table without the `home_machine_id`
 * column means the store predates V7 and cannot prove who the writer is.
 */
export const classifyLocalHomeWriter: (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly localMachineId: string | null },
) => Effect.Effect<LocalHomeWriterVerdict, SqlError.SqlError> = Effect.fn(
  "BotHomeWriterGuard.classifyLocalHomeWriter",
)(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly localMachineId: string | null },
) {
  if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
    return { kind: "local" } satisfies LocalHomeWriterVerdict;
  }
  const columns = yield* tableColumns(sql, "bot_coordinator_state");
  if (!columns.has("home_machine_id")) {
    return { kind: "unmigrated" } satisfies LocalHomeWriterVerdict;
  }
  const rows = yield* sql<{ readonly home_machine_id: string | null }>`
    SELECT home_machine_id
    FROM bot_coordinator_state
    WHERE bot_id = ${input.botId}
    LIMIT 1
  `;
  const recorded = rows[0];
  if (recorded === undefined || recorded.home_machine_id === null) {
    return { kind: "local" } satisfies LocalHomeWriterVerdict;
  }
  const home = recorded.home_machine_id;
  if (input.localMachineId !== null && home === input.localMachineId) {
    return { kind: "local" } satisfies LocalHomeWriterVerdict;
  }
  return { kind: "not_home", homeMachineId: home } satisfies LocalHomeWriterVerdict;
});

/**
 * Refuses a local Home write that belongs to another machine. Every local writer (ws RPCs,
 * automations, import, MCP) goes through this, so a machine that only executes for a moved bot can
 * never mint a forked revision.
 */
export const assertLocalHomeWriter = Effect.fn("BotHomeWriterGuard.assertLocalHomeWriter")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly botId: string;
      readonly localMachineId: string | null;
      readonly operation: string;
    },
  ) {
    const verdict = yield* classifyLocalHomeWriter(sql, input);
    if (verdict.kind === "local") return;
    if (verdict.kind === "unmigrated") {
      return yield* new BotHomeWriteNotHomeError({
        botId: input.botId,
        operation: input.operation,
        homeMachineId: null,
        localMachineId: input.localMachineId,
        detail: `Bot ${input.botId} has no recorded Home authority column in this bot store, so ${input.operation} cannot prove this machine is its Home writer; write on the Home machine after the store is migrated.`,
      });
    }
    return yield* new BotHomeWriteNotHomeError({
      botId: input.botId,
      operation: input.operation,
      homeMachineId: verdict.homeMachineId,
      localMachineId: input.localMachineId,
      detail: `Bot ${input.botId} is homed on ${verdict.homeMachineId}; ${input.operation} may only rewrite its Home on ${verdict.homeMachineId}${input.localMachineId === null ? "" : `, not ${input.localMachineId}`}.`,
    });
  },
);

/**
 * Which epoch rule an outbox action must obey (spec §18.4). Only H's own delivery is `home`, and
 * only when this machine is the bot's recorded Home; every other machine keeps `coordinator`, so an
 * epoch change still freezes it. `unmigrated` fails closed on the fence, exactly like the write
 * guard, because a store that cannot name its Home cannot prove who may outrun the epoch.
 */
export const localOutboxAuthority = Effect.fn("BotHomeWriterGuard.localOutboxAuthority")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly localMachineId: string | null },
): Effect.fn.Return<"home" | "coordinator", SqlError.SqlError> {
  const verdict = yield* classifyLocalHomeWriter(sql, input);
  return verdict.kind === "local" ? ("home" as const) : ("coordinator" as const);
});
