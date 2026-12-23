import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { BotCoordinatorNotFoundError, BotSwitchConflictError } from "./BotCoordinatorSwitch.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import { BotValidationError } from "../store/BotRepository.ts";

const PEER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export interface RebindHomeAuthorityInput {
  readonly botId: string;
  /** The stale value the caller is replacing. Required: a re-bind never guesses what it changes. */
  readonly expectedHomeMachineId: string;
  /** The new Home authority. Required: never derived from this server's own environment id. */
  readonly homeMachineId: string;
}

export interface RebindHomeAuthorityResult {
  readonly botId: string;
  readonly previousHomeMachineId: string | null;
  readonly homeMachineId: string;
  readonly reboundPreparations: number;
}

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const tableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

/**
 * Explicit, user-initiated repair of a recorded Home authority after that machine's environment id
 * changed. Local only: no protocol, no epoch change, and `issuer === penv` is untouched. The
 * recorded `home_machine_id` is rewritten only for the exact stale value the caller names, so it is
 * never inherited silently; an unknown bot, absent authority, switch in flight or no-op is refused.
 */
export const rebindHomeAuthority = (
  database: Pick<BotPersistence.BotDatabase["Service"], "transaction">,
  input: RebindHomeAuthorityInput,
): Effect.Effect<
  RebindHomeAuthorityResult,
  | BotCoordinatorNotFoundError
  | BotSwitchConflictError
  | BotValidationError
  | SqlError.SqlError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
> =>
  database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (!PEER_ID_PATTERN.test(input.homeMachineId)) {
        return yield* new BotValidationError({
          field: "homeMachineId",
          reason: "must be a safe machine id",
        });
      }
      if (!PEER_ID_PATTERN.test(input.expectedHomeMachineId)) {
        return yield* new BotValidationError({
          field: "expectedHomeMachineId",
          reason: "must be a safe machine id",
        });
      }
      if (input.homeMachineId === input.expectedHomeMachineId) {
        return yield* new BotValidationError({
          field: "homeMachineId",
          reason: "the new Home authority is already the recorded one",
        });
      }
      if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
        return yield* new BotCoordinatorNotFoundError({ botId: input.botId });
      }
      const columns = yield* tableColumns(sql, "bot_coordinator_state");
      if (!columns.has("home_machine_id")) {
        return yield* new BotValidationError({
          field: "home_machine_id",
          reason: "this bot store has no recorded Home authority column",
        });
      }
      const rows = yield* sql<{
        readonly home_machine_id: string | null;
        readonly status: string;
        readonly pending_switch_id: string | null;
      }>`
        SELECT home_machine_id, status, pending_switch_id
        FROM bot_coordinator_state
        WHERE bot_id = ${input.botId}
        LIMIT 1
      `;
      const state = rows[0];
      if (state === undefined) {
        return yield* new BotCoordinatorNotFoundError({ botId: input.botId });
      }
      if (state.home_machine_id === null) {
        return yield* new BotValidationError({
          field: "home_machine_id",
          reason: "no Home authority is recorded for this bot, so there is nothing to re-bind",
        });
      }
      if (state.home_machine_id !== input.expectedHomeMachineId) {
        return yield* new BotSwitchConflictError({
          botId: input.botId,
          switchId: state.pending_switch_id ?? "",
          reason: `the recorded Home authority is ${state.home_machine_id}, not ${input.expectedHomeMachineId}`,
        });
      }
      if (state.status !== "active" || state.pending_switch_id !== null) {
        return yield* new BotSwitchConflictError({
          botId: input.botId,
          switchId: state.pending_switch_id ?? "",
          reason: `a re-bind is refused while the bot coordinator is ${state.status}`,
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE bot_coordinator_state
        SET home_machine_id = ${input.homeMachineId}, updated_at = ${nowIso}
        WHERE bot_id = ${input.botId}
          AND home_machine_id = ${input.expectedHomeMachineId}
      `;
      let reboundPreparations = 0;
      if (yield* tableExists(sql, "bot_switch_prepares")) {
        const prepareColumns = yield* tableColumns(sql, "bot_switch_prepares");
        if (prepareColumns.has("home_machine_id")) {
          const updated = yield* sql<{ readonly switch_id: string }>`
            UPDATE bot_switch_prepares
            SET home_machine_id = ${input.homeMachineId}
            WHERE bot_id = ${input.botId}
              AND home_machine_id = ${input.expectedHomeMachineId}
            RETURNING switch_id
          `;
          reboundPreparations = updated.length;
        }
      }
      return {
        botId: input.botId,
        previousHomeMachineId: state.home_machine_id,
        homeMachineId: input.homeMachineId,
        reboundPreparations,
      } satisfies RebindHomeAuthorityResult;
    }),
  );
