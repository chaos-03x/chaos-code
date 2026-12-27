// oxlint-disable effecttsgo/node-builtin-import -- sha256 binds the pushed Home write to the intent content.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import { classifyLocalHomeWriter } from "../store/BotHomeWriterGuard.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";
import * as BotSwitchRequest from "./BotSwitchRequest.ts";

/**
 * Where this bot's Home authority is recorded for a write intent. The verdict comes from the
 * shared guard, so MCP writes, RPC retries and every local writer agree on what "this machine may
 * write Home" means: an absent table or row allows the write, a NULL record means this machine is
 * Home, and a store missing the V7 column is refused instead of silently treated as local.
 */
export interface BotHomeWriteAuthority {
  readonly homeMachineId: string | null;
  readonly unmigrated: boolean;
  readonly activeEpoch: number;
  readonly activeSwitchId: string | null;
}

export const readHomeAuthorityWithSql = Effect.fn(
  "BotHomeWriteIntentDelivery.readHomeAuthorityWithSql",
)(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly localMachineId: string | null },
): Effect.fn.Return<BotHomeWriteAuthority | null, SqlError.SqlError> {
  const verdict = yield* classifyLocalHomeWriter(sql, {
    botId: input.botId,
    localMachineId: input.localMachineId,
  });
  if (verdict.kind === "local") return null;
  if (verdict.kind === "unmigrated") {
    return {
      homeMachineId: null,
      unmigrated: true,
      activeEpoch: 0,
      activeSwitchId: null,
    };
  }
  const rows = yield* sql.unsafe<Record<string, unknown>>(
    "SELECT * FROM bot_coordinator_state WHERE bot_id = ? LIMIT 1",
    [input.botId],
  );
  const row = rows[0];
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
  `;
  const names = new Set(columns.map((column) => column.name));
  const activeEpoch = Number(row?.["active_epoch"] ?? 0);
  const activeSwitchId =
    names.has("active_switch_id") && typeof row?.["active_switch_id"] === "string"
      ? (row["active_switch_id"] as string)
      : null;
  return {
    homeMachineId: verdict.homeMachineId,
    unmigrated: false,
    activeEpoch,
    activeSwitchId,
  };
});

export type BotHomeWritePushOutcome =
  | { readonly committed: true; readonly revision: number; readonly replayed: boolean }
  | {
      readonly committed: false;
      readonly reason: "version_conflict";
      readonly currentVersion: number;
      readonly currentRevision?: number;
      readonly currentContent?: string;
    }
  | {
      readonly committed: false;
      readonly reason: "authority_rejected";
      readonly detail: string;
    }
  | { readonly committed: false; readonly reason: "unknown"; readonly detail: string }
  | {
      readonly committed: false;
      readonly reason: "unreachable";
      readonly cause: "no_peer_links" | "no_peer_link" | "transport";
      readonly detail: string;
    };

export interface PushHomeWriteIntentInput {
  readonly intent: BotHomeWriteIntent.BotHomeWriteIntent;
  readonly homeMachineId: string;
  readonly executionEpoch: number;
  readonly switchId: string;
  readonly localMachineId: string;
  /**
   * Overrides the intent's own baseVersion. The status probe in `abandon` passes an impossible
   * version: H checks the `clientRequestId` replay before comparing `baseVersion`, so an already
   * committed write answers `committed`, while an uncommitted one is refused as stale and never
   * written.
   */
  readonly baseVersion?: number | undefined;
}

export const pushHomeWriteIntentToHome = Effect.fn(
  "BotHomeWriteIntentDelivery.pushHomeWriteIntentToHome",
)(function* (input: PushHomeWriteIntentInput) {
  const peerLinks = Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks.PeerLinks));
  if (peerLinks === undefined) {
    return {
      committed: false,
      reason: "unreachable",
      cause: "no_peer_links",
      detail: "this server has no peer link service",
    } as const;
  }
  const peer = yield* peerLinks
    .resolve(EnvironmentId.make(input.homeMachineId))
    .pipe(Effect.orElseSucceed(() => null));
  if (peer === null) {
    return {
      committed: false,
      reason: "unreachable",
      cause: "no_peer_link",
      detail: `no usable peer link to ${input.homeMachineId}`,
    } as const;
  }
  const now = yield* DateTime.now;
  const request = BotSwitchRequest.makeBotSwitchRequest({
    purpose: "home-write",
    issuer: input.localMachineId,
    targetMachineId: input.homeMachineId,
    botId: input.intent.botId,
    epoch: input.executionEpoch,
    switchId: input.switchId,
    expiresAt: DateTime.toEpochMillis(now) + 2 * 60_000,
    commandId: input.intent.clientRequestId,
    textSha256: NodeCrypto.createHash("sha256").update(input.intent.content, "utf8").digest("hex"),
  });
  const answer = yield* BotCoordinatorSwitch.pushHomeWriteIntent(
    {
      url: peer.url,
      token: peer.token,
      fetchImpl: peer.fetchImpl,
      request,
    },
    {
      targetMachineId: input.homeMachineId,
      botId: input.intent.botId,
      path: input.intent.path,
      baseVersion: input.baseVersion ?? input.intent.baseVersion,
      content: input.intent.content,
      clientRequestId: input.intent.clientRequestId,
      executionEpoch: input.executionEpoch,
      switchId: input.switchId,
      ...(input.intent.commandId === null ? {} : { commandId: input.intent.commandId }),
      ...(input.intent.chatId === null ? {} : { chatId: input.intent.chatId }),
    },
  ).pipe(
    Effect.map((result) => ({ ok: true as const, result })),
    Effect.catch((cause) => Effect.succeed({ ok: false as const, cause })),
  );
  if (!answer.ok) {
    return {
      committed: false,
      reason: "unreachable",
      cause: "transport",
      detail: answer.cause.reason,
    } as const;
  }
  const result = answer.result;
  if (result.committed) {
    return { committed: true, revision: result.revision, replayed: result.replayed } as const;
  }
  if (result.reason === "version_conflict") {
    return {
      committed: false,
      reason: "version_conflict",
      currentVersion: result.currentVersion,
      ...(result.currentRevision === undefined ? {} : { currentRevision: result.currentRevision }),
      ...(result.currentContent === undefined ? {} : { currentContent: result.currentContent }),
    } as const;
  }
  if (result.reason === "authority_rejected") {
    return {
      committed: false,
      reason: "authority_rejected",
      detail: result.detail,
    } as const;
  }
  return { committed: false, reason: "unknown", detail: result.detail } as const;
});

export type BotHomeWriteAttemptResult =
  | { readonly status: "committed"; readonly revision: number; readonly replayed: boolean }
  | {
      readonly status: "conflict";
      readonly currentVersion: number;
      readonly currentRevision?: number;
      readonly currentContent?: string;
      readonly conflictReason: string;
    }
  | { readonly status: "rejected"; readonly lastError: string }
  | {
      readonly status: "pending";
      readonly cause:
        | "no_peer_links"
        | "no_peer_link"
        | "transport"
        | "unknown"
        | "authority_rejected";
      readonly detail: string;
      readonly lastError: string;
    };

const PERMANENT_HOME_WRITE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "not_home",
  "bot_archived",
  "forgotten_fact",
  "tidy_up_guard",
  "reserved_path",
]);

/** A transient authority refusal stops retrying an intent once this many attempts have failed. */
export const MAX_TRANSIENT_AUTHORITY_REFUSAL_ATTEMPTS = 5;

/** H prefixes authority refusals with a machine-readable code (`not_home: ...`). */
const homeWriteRefusalCode = (detail: string): string | null => {
  const match = /^([a-z][a-z0-9_]*):/.exec(detail);
  return match?.[1] ?? null;
};

export const isPermanentHomeWriteRefusal = (detail: string): boolean => {
  const code = homeWriteRefusalCode(detail);
  return code !== null && PERMANENT_HOME_WRITE_REFUSAL_CODES.has(code);
};

/** The local coordinator epoch, or null when this store has no recorded coordinator state. */
const readLocalCoordinatorActiveEpoch = (
  database: BotPersistence.BotDatabase["Service"],
  botId: string,
): Effect.Effect<number | null> =>
  database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const table = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name = 'bot_coordinator_state'
          LIMIT 1
        `;
        if (table.length === 0) return null;
        const rows = yield* sql<{ readonly active_epoch: number | null }>`
          SELECT active_epoch FROM bot_coordinator_state WHERE bot_id = ${botId} LIMIT 1
        `;
        const epoch = rows[0]?.active_epoch;
        return typeof epoch === "number" && Number.isFinite(epoch) ? epoch : null;
      }),
    )
    .pipe(Effect.orElseSucceed(() => null));

export interface DeliverHomeWriteIntentInput {
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly intent: BotHomeWriteIntent.BotHomeWriteIntent;
  readonly homeMachineId: string;
  readonly executionEpoch: number;
  readonly switchId: string;
  readonly localMachineId: string;
}

/**
 * Sends one durable write intent to H and records what H answered exactly once. H is the only
 * writer, so the result is either H's committed revision or a refusal: an unreachable Home leaves
 * the intent `pending` (recoverable) and is never reported as a successful write.
 */
export const deliverHomeWriteIntentAttempt = Effect.fn(
  "BotHomeWriteIntentDelivery.deliverHomeWriteIntentAttempt",
)(function* (input: DeliverHomeWriteIntentInput) {
  const intent = input.intent;
  const recordAttempt = (patch: {
    readonly status: BotHomeWriteIntent.BotHomeWriteIntentStatus;
    readonly committedRevision?: number | null;
    readonly conflictReason?: string | null;
    readonly lastError?: string | null;
  }) =>
    input.database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
            intentId: intent.intentId,
            ...patch,
          }),
        ),
      )
      .pipe(Effect.ignore);

  const pushed = yield* pushHomeWriteIntentToHome({
    intent,
    homeMachineId: input.homeMachineId,
    executionEpoch: input.executionEpoch,
    switchId: input.switchId,
    localMachineId: input.localMachineId,
  });

  if (pushed.committed) {
    yield* input.database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
            intentId: intent.intentId,
            status: "committed",
            committedRevision: pushed.revision,
          });
          // Mirror H's committed revision into this machine's read-only snapshot copy so the next
          // read sees what H accepted at the version H assigned. A strict revision guard keeps a
          // replayed old write from rolling back a newer mirrored revision.
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const updated = yield* sql<{ readonly revision: number }>`
            INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
            VALUES (
              ${intent.botId}, ${intent.path}, ${intent.content},
              ${nowIso}, ${pushed.revision}
            )
            ON CONFLICT(bot_id, path) DO UPDATE SET
              content = excluded.content,
              updated_at = excluded.updated_at,
              revision = excluded.revision
            WHERE excluded.revision > bot_home_files.revision
            RETURNING revision
          `;
          if (updated.length > 0) {
            const changeTable = yield* sql<{ readonly name: string }>`
              SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
            `;
            if (changeTable.length > 0) {
              yield* sql`
                INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
                VALUES (
                  'home_file',
                  ${`${intent.botId}:${intent.path}`},
                  ${intent.botId},
                  ${pushed.revision},
                  0,
                  ${nowIso}
                )
              `;
            }
          }
        }),
      ),
    );
    return {
      status: "committed",
      revision: pushed.revision,
      replayed: pushed.replayed,
    } satisfies BotHomeWriteAttemptResult;
  }

  if (pushed.reason === "version_conflict") {
    const conflictReason = `Version conflict for "${intent.path}": baseVersion ${intent.baseVersion} is stale; the latest revision is ${pushed.currentVersion}. Read it again and retry with a new clientRequestId.`;
    const currentRevision = pushed.currentRevision ?? pushed.currentVersion;
    if (pushed.currentContent !== undefined) {
      yield* input.database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const updated = yield* sql<{ readonly revision: number }>`
              INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
              VALUES (
                ${intent.botId}, ${intent.path}, ${pushed.currentContent},
                ${nowIso}, ${currentRevision}
              )
              ON CONFLICT(bot_id, path) DO UPDATE SET
                content = excluded.content,
                updated_at = excluded.updated_at,
                revision = excluded.revision
              WHERE excluded.revision > bot_home_files.revision
              RETURNING revision
            `;
            if (updated.length > 0) {
              const changeTable = yield* sql<{ readonly name: string }>`
                SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
              `;
              if (changeTable.length > 0) {
                yield* sql`
                  INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
                  VALUES (
                    'home_file',
                    ${`${intent.botId}:${intent.path}`},
                    ${intent.botId},
                    ${currentRevision},
                    0,
                    ${nowIso}
                  )
                `;
              }
            }
          }),
        )
        .pipe(Effect.ignore);
    }
    yield* recordAttempt({ status: "conflict", conflictReason });
    return {
      status: "conflict",
      currentVersion: pushed.currentVersion,
      currentRevision,
      ...(pushed.currentContent === undefined ? {} : { currentContent: pushed.currentContent }),
      conflictReason,
    } satisfies BotHomeWriteAttemptResult;
  }

  if (pushed.reason === "authority_rejected") {
    if (isPermanentHomeWriteRefusal(pushed.detail)) {
      yield* recordAttempt({ status: "rejected", lastError: pushed.detail });
      return { status: "rejected", lastError: pushed.detail } satisfies BotHomeWriteAttemptResult;
    }
    const code = homeWriteRefusalCode(pushed.detail);
    if (code === "epoch_mismatch" || code === "switch_mismatch") {
      const localEpoch = yield* readLocalCoordinatorActiveEpoch(input.database, intent.botId);
      if (localEpoch !== null && localEpoch > input.executionEpoch) {
        const lastError = `superseded by switch: ${pushed.detail}`;
        yield* recordAttempt({ status: "rejected", lastError });
        return { status: "rejected", lastError } satisfies BotHomeWriteAttemptResult;
      }
    }
    if (intent.attemptCount + 1 >= MAX_TRANSIENT_AUTHORITY_REFUSAL_ATTEMPTS) {
      const lastError = `transient authority refusals exhausted (${MAX_TRANSIENT_AUTHORITY_REFUSAL_ATTEMPTS}): ${pushed.detail}`;
      yield* recordAttempt({ status: "rejected", lastError });
      return { status: "rejected", lastError } satisfies BotHomeWriteAttemptResult;
    }
    yield* recordAttempt({ status: "pending", lastError: pushed.detail });
    return {
      status: "pending",
      cause: "authority_rejected",
      detail: pushed.detail,
      lastError: pushed.detail,
    } satisfies BotHomeWriteAttemptResult;
  }

  if (pushed.reason === "unknown") {
    const uncertain = `Home machine ${input.homeMachineId} did not answer whether it committed "${intent.path}": ${pushed.detail}. The write was NOT applied here and the intent is kept recoverable; retry with the same clientRequestId (${intent.clientRequestId}).`;
    yield* recordAttempt({ status: "pending", lastError: uncertain });
    return {
      status: "pending",
      cause: "unknown",
      detail: pushed.detail,
      lastError: uncertain,
    } satisfies BotHomeWriteAttemptResult;
  }

  const lastError =
    pushed.cause === "no_peer_links"
      ? "no peer link service is available to reach the Home machine"
      : pushed.cause === "no_peer_link"
        ? `no usable peer link to ${input.homeMachineId}`
        : pushed.detail;
  yield* recordAttempt({ status: "pending", lastError });
  return {
    status: "pending",
    cause: pushed.cause,
    detail: pushed.detail,
    lastError,
  } satisfies BotHomeWriteAttemptResult;
});
