import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";

/** Machines that can never run a bot turn; a coordinator parked on one is inactive. */
export const BOT_COORDINATOR_RESTORE_PENDING_MACHINE_ID = "restore-pending";
export const BOT_COORDINATOR_REVOKED_SUPERSEDED_MACHINE_ID = "revoked-superseded";
export const BOT_COORDINATOR_SENTINEL_MACHINE_IDS = [
  BOT_COORDINATOR_RESTORE_PENDING_MACHINE_ID,
  BOT_COORDINATOR_REVOKED_SUPERSEDED_MACHINE_ID,
] as const;
export type BotCoordinatorSentinelMachineId = (typeof BOT_COORDINATOR_SENTINEL_MACHINE_IDS)[number];

export const isBotCoordinatorSentinelMachineId = (machineId: string): boolean =>
  (BOT_COORDINATOR_SENTINEL_MACHINE_IDS as ReadonlyArray<string>).includes(machineId);

export interface BotCoordinatorStateRow {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status: string;
  readonly activeSwitchId: string | null;
  readonly homeMachineId: string | null;
}

/**
 * Who currently owns a bot's turns, resolved fail-closed from the coordinator row. Only a bot
 * with no coordinator row or an active local coordinator may launch a local thread; every other
 * state either names the remote coordinator to forward to or fails closed as inactive.
 */
export type BotCoordinatorAuthority =
  | {
      readonly kind: "local";
      readonly epoch: number | null;
      readonly switchId: string | null;
    }
  | {
      readonly kind: "remote";
      readonly machineId: string;
      readonly epoch: number;
      readonly switchId: string;
    }
  | {
      readonly kind: "inactive";
      readonly status: string;
      readonly machineId: string;
      readonly epoch: number | null;
      readonly reason: string;
    };

export type BotCoordinatorStateReadError =
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

/**
 * Reads the coordinator row and resolves its active switch id, falling back to the latest
 * committed/ready switch log row when the column is NULL. SQL errors propagate: a store that
 * cannot prove who coordinates a bot never silently looks local.
 */
export const readBotCoordinatorStateFailClosed = Effect.fn(
  "BotTurnRouter.readBotCoordinatorStateFailClosed",
)(function* (
  database: BotPersistence.BotDatabase["Service"],
  botId: string,
): Effect.fn.Return<BotCoordinatorStateRow | null, BotCoordinatorStateReadError> {
  return yield* database.transaction(
    Effect.flatMap(SqlClient.SqlClient, (sql) =>
      Effect.gen(function* () {
        const rows = yield* sql<{
          readonly bot_id: string;
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly active_switch_id: string | null;
          readonly home_machine_id: string | null;
        }>`
          SELECT
            bot_id,
            active_machine_id,
            active_epoch,
            status,
            active_switch_id,
            home_machine_id
          FROM bot_coordinator_state
          WHERE bot_id = ${botId}
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) return null;
        let activeSwitchId =
          typeof row.active_switch_id === "string" && row.active_switch_id.trim().length > 0
            ? row.active_switch_id
            : null;
        if (activeSwitchId === null) {
          const switches = yield* sql<{ readonly switch_id: string }>`
            SELECT switch_id
            FROM bot_switch_log
            WHERE bot_id = ${botId}
              AND to_machine_id = ${row.active_machine_id}
              AND new_epoch = ${Number(row.active_epoch)}
              AND status IN ('committed', 'ready')
            ORDER BY updated_at DESC, switch_id DESC
            LIMIT 1
          `;
          activeSwitchId = switches[0]?.switch_id ?? null;
        }
        return {
          botId: row.bot_id,
          activeMachineId: row.active_machine_id,
          activeEpoch: Number(row.active_epoch),
          status: row.status,
          activeSwitchId,
          homeMachineId:
            typeof row.home_machine_id === "string" && row.home_machine_id.trim().length > 0
              ? row.home_machine_id
              : null,
        } satisfies BotCoordinatorStateRow;
      }),
    ),
  );
});

/** Resolves where a bot's chats and turns must run from this machine's point of view. */
export const resolveAuthoritativeChatTarget = Effect.fn(
  "BotTurnRouter.resolveAuthoritativeChatTarget",
)(function* (input: {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly localEnvironmentId: EnvironmentId;
  readonly botId: string;
}): Effect.fn.Return<BotCoordinatorAuthority, BotCoordinatorStateReadError> {
  const row = yield* readBotCoordinatorStateFailClosed(input.database, input.botId);
  if (row === null) {
    return { kind: "local", epoch: null, switchId: null } satisfies BotCoordinatorAuthority;
  }
  const localMachineId = String(input.localEnvironmentId);
  const machineId = row.activeMachineId.trim();
  const epoch = Number.isInteger(row.activeEpoch) && row.activeEpoch >= 1 ? row.activeEpoch : null;
  if (row.status !== "active") {
    return {
      kind: "inactive",
      status: row.status,
      machineId,
      epoch,
      reason: `bot coordinator is ${row.status} on ${machineId || "unknown"}; it needs reconfirmation or recovery`,
    } satisfies BotCoordinatorAuthority;
  }
  if (machineId.length === 0) {
    return {
      kind: "inactive",
      status: row.status,
      machineId,
      epoch,
      reason: "bot coordinator has no active machine; it needs reconfirmation or recovery",
    } satisfies BotCoordinatorAuthority;
  }
  if (isBotCoordinatorSentinelMachineId(machineId)) {
    return {
      kind: "inactive",
      status: row.status,
      machineId,
      epoch,
      reason: `bot coordinator is on sentinel machine ${machineId}; it needs reconfirmation or recovery`,
    } satisfies BotCoordinatorAuthority;
  }
  if (machineId === localMachineId) {
    return {
      kind: "local",
      epoch,
      switchId: row.activeSwitchId,
    } satisfies BotCoordinatorAuthority;
  }
  if (epoch === null) {
    return {
      kind: "inactive",
      status: row.status,
      machineId,
      epoch: null,
      reason: `bot coordinator on ${machineId} has no valid epoch; it needs reconfirmation or recovery`,
    } satisfies BotCoordinatorAuthority;
  }
  const switchId = row.activeSwitchId?.trim() ?? "";
  if (switchId.length === 0) {
    return {
      kind: "inactive",
      status: row.status,
      machineId,
      epoch,
      reason: `bot coordinator on ${machineId} has no active switch; it needs reconfirmation or recovery`,
    } satisfies BotCoordinatorAuthority;
  }
  return {
    kind: "remote",
    machineId,
    epoch,
    switchId,
  } satisfies BotCoordinatorAuthority;
});
