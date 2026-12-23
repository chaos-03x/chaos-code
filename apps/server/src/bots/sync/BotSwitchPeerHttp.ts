import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { verifyBotSwitchGrant } from "./BotSwitchGrant.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotChatHistoryMirror from "../runtime/BotChatHistoryMirror.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { BOT_SWITCH_PEER_MAX_BODY_BYTES } from "./BotCoordinatorSwitch.ts";
import {
  BOT_SWITCH_EXECUTE_TURN_PATH,
  BOT_SWITCH_MIRROR_EVENTS_PATH,
  BOT_SWITCH_PROBE_PATH,
  BOT_SWITCH_REVOKE_PATH,
  BOT_SWITCH_TRANSFER_PATH,
  BotSwitchPeerError,
  decodeBotSwitchTransferWait,
  decodeSnapshotBlobPayload,
  sha256Hex,
  validateBotHomePath,
  type BotSwitchAuthenticatedPeer,
  type BotSwitchPeerActivateLocalCoordinatorInput,
  type BotSwitchPeerActivateLocalCoordinatorResult,
  type BotSwitchPeerExecuteLocalTurnInput,
  type BotSwitchPeerExecuteLocalTurnOutput,
  type BotSwitchPeerHttpHandler,
  type BotSwitchPeerMirrorEventsInput,
  type BotSwitchPeerMirrorEventsResult,
  type BotSwitchPeerProbeCapabilities,
  type BotSwitchPeerProbeInput,
  createBotSwitchPeerHttpHandler,
} from "./BotHomeSnapshot.ts";

/**
 * The largest body a peer may send: a 50 MiB bundle of UTF-8 or base64 blobs plus its manifest,
 * with room for JSON escaping. Anything larger is refused before it is parsed.
 */
export { BOT_SWITCH_PEER_MAX_BODY_BYTES };

const NO_STORE = { "cache-control": "no-store" };

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session on a bot switch endpoint, as `/mcp` and the linked-thread routes
 * do: no browser origin, the link's own bearer, and no managed policy turning links off here.
 * Mutating routes default to requiring an operate-capable session and a pin-verified peer identity.
 */
const admitPeer = Effect.fn("BotSwitchPeerHttp.admitPeer")(function* (
  options: { readonly allowReadOnly?: boolean; readonly requireIdentity?: boolean } = {},
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(client)) return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  if (options.allowReadOnly !== true && client.value.access === "read-only") {
    return refusal(403, "insufficient_scope");
  }
  if (
    options.requireIdentity !== false &&
    (client.value.peerEnvironmentId === undefined || client.value.peerGrantPublicKey === undefined)
  ) {
    return refusal(403, "peer_identity_required");
  }
  return {
    sessionId: String(client.value.sessionId),
    label: client.value.label,
    ...(client.value.peerEnvironmentId === undefined
      ? {}
      : {
          peerEnvironmentId: String(client.value.peerEnvironmentId),
          pinnedPeerEnvironmentId: String(client.value.peerEnvironmentId),
        }),
    ...(client.value.peerGrantPublicKey === undefined
      ? {}
      : { peerGrantPublicKey: client.value.peerGrantPublicKey }),
  } satisfies BotSwitchAuthenticatedPeer;
});

/**
 * What this machine can honestly offer a bot arriving from another machine: a provider that is
 * enabled, installed, authenticated and not in an error state, and every required repo path on
 * disk. Tool guarantees are not made here, so none are advertised.
 */
const makeLocalCapabilityProbe =
  (
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  ) =>
  (input: BotSwitchPeerProbeInput): Effect.Effect<BotSwitchPeerProbeCapabilities> =>
    Effect.gen(function* () {
      const instances = yield* registry.listInstances.pipe(
        Effect.orElseSucceed((): ReadonlyArray<ProviderInstance> => []),
      );
      const snapshots = yield* Effect.forEach(
        instances,
        (instance) => instance.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null)),
        { concurrency: "unbounded" },
      );
      const modelAvailable = snapshots.some(
        (snapshot) =>
          snapshot !== null &&
          snapshot.enabled &&
          snapshot.installed &&
          snapshot.status !== "error" &&
          snapshot.status !== "disabled" &&
          snapshot.auth.status !== "unauthenticated",
      );
      const repoMapped =
        input.requiredRepoPaths.length === 0
          ? true
          : yield* Effect.forEach(
              input.requiredRepoPaths,
              (repoPath) =>
                fileSystem.stat(path.resolve(repoPath)).pipe(
                  Effect.map((info) => info.type === "Directory"),
                  Effect.orElseSucceed(() => false),
                ),
              { concurrency: "unbounded" },
            ).pipe(Effect.map((results) => results.every(Boolean)));
      return {
        modelAvailable,
        repoMapped,
        availableTools: [],
        // Reaching this handler means the caller already proved it holds this environment's link.
        authValid: true,
      } satisfies BotSwitchPeerProbeCapabilities;
    });

/** Reads the body under an explicit cap; `None` means it was unreadable or too large. */
const readBoundedBody = (request: HttpServerRequest.HttpServerRequest) =>
  request.text.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(BOT_SWITCH_PEER_MAX_BODY_BYTES),
    ),
    Effect.option,
  );

const route = (
  routePath: `/${string}`,
  handler: BotSwitchPeerHttpHandler,
  policy: {
    readonly allowReadOnly?: boolean;
    readonly requireIdentity?: boolean;
    readonly grantPurpose?: "transfer-snapshot" | "execute-turn" | "revoke";
  } = {},
) =>
  HttpRouter.add(
    "POST",
    routePath,
    Effect.gen(function* () {
      const admitted = yield* admitPeer({
        ...(policy.allowReadOnly === undefined ? {} : { allowReadOnly: policy.allowReadOnly }),
        ...(policy.requireIdentity === undefined
          ? {}
          : { requireIdentity: policy.requireIdentity }),
      });
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* readBoundedBody(request);
      if (Option.isNone(body)) return refusal(413, "body_too_large_or_unreadable");
      let verifiedGrant: BotSwitchPeerHttpRequestGrant | undefined;
      if (policy.grantPurpose !== undefined) {
        const grantCheck = yield* verifyRequestGrant({
          purpose: policy.grantPurpose,
          body: body.value,
          peer: admitted,
        });
        if (HttpServerResponse.isHttpServerResponse(grantCheck)) return grantCheck;
        verifiedGrant = grantCheck;
      }
      const answer = yield* handler({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: body.value,
        authenticatedPeer: admitted,
        ...(verifiedGrant === undefined ? {} : { verifiedGrant }),
      });
      return HttpServerResponse.jsonUnsafe(answer.body, {
        status: answer.status,
        headers: NO_STORE,
      });
    }),
  );

type BotSwitchPeerHttpRequestGrant = {
  readonly purpose: "transfer-snapshot" | "execute-turn" | "revoke";
  readonly switchId: string;
  readonly issuer: string;
  readonly publicKey: string;
};

const parseBodyRecord = (body: string): Readonly<Record<string, unknown>> | null => {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Readonly<Record<string, unknown>>)
      : null;
  } catch {
    return null;
  }
};

const bodyString = (record: Readonly<Record<string, unknown>>, key: string): string | null => {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

const bodyInteger = (record: Readonly<Record<string, unknown>>, key: string): number | null => {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
};

const verifyRequestGrant = Effect.fn("BotSwitchPeerHttp.verifyRequestGrant")(function* (input: {
  readonly purpose: "transfer-snapshot" | "execute-turn" | "revoke";
  readonly body: string;
  readonly peer: BotSwitchAuthenticatedPeer;
}): Effect.fn.Return<BotSwitchPeerHttpRequestGrant | HttpServerResponse.HttpServerResponse> {
  const record = parseBodyRecord(input.body);
  if (record === null) return refusal(400, "invalid_request");
  const token = typeof record["grant"] === "string" ? record["grant"] : undefined;
  if (token === undefined || token.trim().length === 0) {
    return refusal(403, "grant_required");
  }
  if (input.peer.peerEnvironmentId === undefined || input.peer.peerGrantPublicKey === undefined) {
    return refusal(403, "peer_identity_required");
  }
  const issuer = input.peer.peerEnvironmentId;
  const publicKey = input.peer.peerGrantPublicKey;
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (input.purpose === "transfer-snapshot") {
    const botId = bodyString(record, "botId");
    const targetMachineId = bodyString(record, "targetMachineId");
    const switchId = bodyString(record, "switchId");
    const expectedNewEpoch = bodyInteger(record, "expectedNewEpoch");
    if (
      botId === null ||
      targetMachineId === null ||
      switchId === null ||
      expectedNewEpoch === null
    ) {
      return refusal(400, "invalid_request");
    }
    const verified = verifyBotSwitchGrant({
      token,
      publicKey,
      expected: {
        purpose: input.purpose,
        issuer,
        targetMachineId,
        botId,
        epoch: expectedNewEpoch,
        switchId,
      },
      nowMs,
    });
    return verified.ok
      ? { purpose: input.purpose, switchId: verified.grant.switchId, issuer, publicKey }
      : refusal(403, "grant_invalid");
  }
  if (input.purpose === "execute-turn") {
    const botId = bodyString(record, "botId");
    const targetMachineId = bodyString(record, "targetMachineId");
    const commandId = bodyString(record, "commandId");
    const text = typeof record["text"] === "string" ? record["text"] : null;
    const expectedEpoch = bodyInteger(record, "expectedEpoch");
    if (
      botId === null ||
      targetMachineId === null ||
      commandId === null ||
      text === null ||
      expectedEpoch === null
    ) {
      return refusal(400, "invalid_request");
    }
    const verified = verifyBotSwitchGrant({
      token,
      publicKey,
      expected: {
        purpose: input.purpose,
        issuer,
        targetMachineId,
        botId,
        epoch: expectedEpoch,
        commandId,
        textSha256: sha256Hex(new TextEncoder().encode(text)),
      },
      nowMs,
    });
    return verified.ok
      ? { purpose: input.purpose, switchId: verified.grant.switchId, issuer, publicKey }
      : refusal(403, "grant_invalid");
  }
  const botId = bodyString(record, "botId");
  const machineId = bodyString(record, "machineId");
  const switchId = bodyString(record, "switchId");
  const supersededByEpoch = bodyInteger(record, "supersededByEpoch");
  if (botId === null || machineId === null || switchId === null || supersededByEpoch === null) {
    return refusal(400, "invalid_request");
  }
  const verified = verifyBotSwitchGrant({
    token,
    publicKey,
    expected: {
      purpose: input.purpose,
      issuer,
      targetMachineId: machineId,
      botId,
      epoch: supersededByEpoch,
      switchId,
    },
    nowMs,
  });
  return verified.ok
    ? { purpose: input.purpose, switchId: verified.grant.switchId, issuer, publicKey }
    : refusal(403, "grant_invalid");
});

type BotSwitchDatabase = Pick<BotPersistence.BotDatabase["Service"], "transaction">;

/** Machine ids the revoke/recovery paths write instead of a real host; a transfer may replace them. */
const SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

const encodeJsonValue = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isBotSwitchPeerError = Schema.is(BotSwitchPeerError);

const peerFailure = (
  machineId: string,
  operation: string,
  cause: unknown,
  code?: string,
): BotSwitchPeerError =>
  isBotSwitchPeerError(cause)
    ? cause
    : new BotSwitchPeerError({
        machineId,
        operation,
        reason: cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause),
        ...(code === undefined ? {} : { code }),
      });

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const tableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

export const makeRevokeLocalCoordinator =
  (database: BotSwitchDatabase) =>
  (input: {
    readonly machineId: string;
    readonly botId: string;
    readonly supersededByEpoch: number;
    readonly homeMachineId?: string;
    readonly homeGrantPublicKey?: string;
  }): Effect.Effect<void, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const revokedAtIso = DateTime.formatIso(yield* DateTime.now);
          if (input.homeMachineId !== undefined) {
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            if (!columns.has("home_machine_id") || !columns.has("home_grant_public_key")) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "revokeLocalCoordinator",
                reason: "this bot has no recorded home authority",
                code: "home_authority_mismatch",
              });
            }
            const homeRows = yield* sql<{
              readonly home_machine_id: string | null;
              readonly home_grant_public_key: string | null;
            }>`
              SELECT home_machine_id, home_grant_public_key
              FROM bot_coordinator_state
              WHERE bot_id = ${input.botId}
              LIMIT 1
            `;
            const home = homeRows[0];
            if (
              home === undefined ||
              home.home_machine_id !== input.homeMachineId ||
              home.home_grant_public_key !== (input.homeGrantPublicKey ?? null)
            ) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "revokeLocalCoordinator",
                reason: `bot ${input.botId} is not homed on ${input.homeMachineId}`,
                code: "home_authority_mismatch",
              });
            }
          }
          yield* sql`
            UPDATE bot_session_bindings
            SET status = 'revoked',
              revoked_at = COALESCE(revoked_at, ${revokedAtIso}),
              updated_at = ${revokedAtIso}
            WHERE bot_id = ${input.botId}
              AND environment_id = ${input.machineId}
              AND status = 'active'
              AND role_kind = 'conversation'
              AND bot_epoch < ${input.supersededByEpoch}
          `;
          if (yield* tableExists(sql, "chat_bindings")) {
            yield* sql`
              UPDATE chat_bindings
              SET status = 'closed',
                is_current = 0,
                updated_at = ${revokedAtIso}
              WHERE bot_id = ${input.botId}
                AND status = 'ready'
                AND is_current = 1
            `;
          }
          const revokedStates = yield* sql<{ readonly bot_id: string }>`
            UPDATE bot_coordinator_state
            SET active_machine_id = 'revoked-superseded',
              status = 'recovering',
              active_epoch = ${input.supersededByEpoch},
              pending_switch_id = NULL,
              updated_at = ${revokedAtIso}
            WHERE bot_id = ${input.botId}
              AND active_machine_id = ${input.machineId}
              AND active_epoch < ${input.supersededByEpoch}
            RETURNING bot_id
          `;
          if (revokedStates.length > 0) {
            const botColumns = yield* sql<{ readonly name: string }>`
              SELECT name FROM pragma_table_info(${"bots"})
            `;
            if (botColumns.some((column) => column.name === "active_epoch")) {
              yield* sql`
                UPDATE bots
                SET active_epoch = ${input.supersededByEpoch},
                  updated_at = ${revokedAtIso}
                WHERE bot_id = ${input.botId}
              `;
            }
          }
        }),
      )
      .pipe(
        Effect.asVoid,
        Effect.mapError((cause) => peerFailure(input.machineId, "revokeLocalCoordinator", cause)),
      );

const WAIT_STATUSES = new Set(["active", "resolved", "cancelled", "expired"]);

const waitStatus = (value: string): string => {
  if (value === "open") return "active";
  return WAIT_STATUSES.has(value) ? value : "active";
};

const decodeSnapshotContent = (
  payload: string | undefined,
): { readonly bytes: Uint8Array; readonly content: string | null } | null => {
  if (payload === undefined) return null;
  const bytes = decodeSnapshotBlobPayload(payload);
  if (bytes === null) return null;
  let content: string | null = null;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    content = null;
  }
  return { bytes, content };
};

/**
 * Writes one transferred Home file, bumping the revision only when its content changed so a
 * replayed activation is a no-op and B's `BotMcpService`/`BotTurnContextService` read it at once.
 */
const upsertBotHomeFile = Effect.fn("BotSwitchPeerHttp.upsertBotHomeFile")(function* (
  sql: SqlClient.SqlClient,
  columns: ReadonlySet<string>,
  input: {
    readonly botId: string;
    readonly path: string;
    readonly content: string;
    readonly sha256: string;
    readonly bytes: number;
    readonly minimumRevision: number;
    readonly nowIso: string;
  },
) {
  const existingRows = yield* sql.unsafe<{ readonly content: string; readonly revision: number }>(
    columns.has("revision")
      ? "SELECT content, revision FROM bot_home_files WHERE bot_id = ? AND path = ? LIMIT 1"
      : "SELECT content, 0 AS revision FROM bot_home_files WHERE bot_id = ? AND path = ? LIMIT 1",
    [input.botId, input.path],
  );
  const existing = existingRows[0];
  let revision: number;
  if (existing !== undefined && existing.content === input.content) {
    revision = Math.max(Number(existing.revision), input.minimumRevision);
  } else {
    revision = Math.max(Number(existing?.revision ?? 0) + 1, input.minimumRevision, 1);
  }
  const writable = [
    "bot_id",
    "path",
    "content",
    "updated_at",
    "revision",
    "sha256",
    "bytes",
  ].filter((column) => columns.has(column));
  const values = writable.map((column) => {
    switch (column) {
      case "bot_id":
        return input.botId;
      case "path":
        return input.path;
      case "content":
        return input.content;
      case "updated_at":
        return input.nowIso;
      case "revision":
        return revision;
      case "sha256":
        return input.sha256;
      default:
        return input.bytes;
    }
  });
  const updates = writable
    .filter((column) => column !== "bot_id" && column !== "path")
    .map((column) => `${column} = excluded.${column}`);
  yield* sql.unsafe(
    `INSERT INTO bot_home_files (${writable.join(", ")}) ` +
      `VALUES (${writable.map(() => "?").join(", ")}) ` +
      `ON CONFLICT(bot_id, path) DO UPDATE SET ${updates.join(", ")}`,
    values,
  );
  return revision;
});

/**
 * The receiving machine's durable activation for a transferred bot. Everything happens in one
 * SQLite transaction so a half-materialized bot never becomes the active coordinator.
 */
export const makeActivateLocalCoordinator =
  (database: BotSwitchDatabase) =>
  (
    input: BotSwitchPeerActivateLocalCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerActivateLocalCoordinatorResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const activation = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const activatedAt = DateTime.formatIso(yield* DateTime.now);
            const epochStale = (reason: string) =>
              new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "activateLocalCoordinator",
                reason,
                code: "epoch_stale",
              });

            // 1. Never activate over a newer epoch, or over another live machine at this epoch.
            if (yield* tableExists(sql, "bot_coordinator_state")) {
              const stateRows = yield* sql<{
                readonly active_machine_id: string;
                readonly active_epoch: number;
              }>`
                SELECT active_machine_id, active_epoch
                FROM bot_coordinator_state
                WHERE bot_id = ${input.botId}
                LIMIT 1
              `;
              const existing = stateRows[0];
              if (existing !== undefined) {
                const activeEpoch = Number(existing.active_epoch);
                const activeMachineId = existing.active_machine_id;
                if (activeEpoch > input.expectedNewEpoch) {
                  return yield* epochStale(
                    `this machine already holds a newer coordinator epoch ${activeEpoch} for ${input.botId}`,
                  );
                }
                if (
                  activeEpoch === input.expectedNewEpoch &&
                  activeMachineId !== input.machineId &&
                  !SENTINEL_MACHINE_IDS.has(activeMachineId)
                ) {
                  return yield* epochStale(
                    `coordinator epoch ${activeEpoch} of ${input.botId} belongs to ${activeMachineId}, not ${input.machineId}`,
                  );
                }
              }
            }

            // 2. The bot itself: profile, Home pointer, coordinator epoch. Schedules stay on H.
            if (yield* tableExists(sql, "bots")) {
              const columns = yield* tableColumns(sql, "bots");
              const profile = input.botProfile;
              const values: Record<string, unknown> = {
                bot_id: input.botId,
                name: profile?.name ?? input.botId,
              };
              if (columns.has("created_at")) values["created_at"] = activatedAt;
              values["updated_at"] = activatedAt;
              if (columns.has("template_id")) values["template_id"] = profile?.templateId ?? null;
              if (columns.has("mascot")) values["mascot"] = profile?.mascot ?? null;
              if (columns.has("default_machine")) values["default_machine"] = input.machineId;
              if (columns.has("project_bindings_json")) {
                values["project_bindings_json"] = encodeJsonValue(profile?.projectBindings ?? []);
              }
              if (columns.has("active_epoch")) values["active_epoch"] = input.expectedNewEpoch;
              // This machine is now the bot's only coordinator, so the bot is active here.
              if (columns.has("status")) values["status"] = "active";
              if (columns.has("paused_at")) values["paused_at"] = null;
              if (columns.has("home_version")) values["home_version"] = input.manifest.version;
              // The bot already had its first run on H: never replay kickoff here.
              if (columns.has("kickoff_status")) values["kickoff_status"] = "delivered";
              const writable = Object.keys(values);
              const updates = writable
                .filter((column) => column !== "bot_id" && column !== "created_at")
                .map((column) => `${column} = excluded.${column}`);
              yield* sql.unsafe(
                `INSERT INTO bots (${writable.join(", ")}) ` +
                  `VALUES (${writable.map(() => "?").join(", ")}) ` +
                  `ON CONFLICT(bot_id) DO UPDATE SET ${updates.join(", ")}`,
                writable.map((column) => values[column]),
              );
            }

            // 3. The coordinator row this machine now owns, including the transferred Home version.
            if (yield* tableExists(sql, "bot_coordinator_state")) {
              const columns = yield* tableColumns(sql, "bot_coordinator_state");
              if (!columns.has("home_snapshot_version")) {
                yield* sql`ALTER TABLE bot_coordinator_state ADD COLUMN home_snapshot_version INTEGER`;
              }
              if (!columns.has("active_switch_id")) {
                yield* sql`ALTER TABLE bot_coordinator_state ADD COLUMN active_switch_id TEXT`;
              }
              if (!columns.has("home_machine_id")) {
                yield* sql`ALTER TABLE bot_coordinator_state ADD COLUMN home_machine_id TEXT`;
              }
              if (!columns.has("home_grant_public_key")) {
                yield* sql`ALTER TABLE bot_coordinator_state ADD COLUMN home_grant_public_key TEXT`;
              }
              yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id,
                  active_machine_id,
                  active_epoch,
                  status,
                  pending_switch_id,
                  home_snapshot_version,
                  active_switch_id,
                  home_machine_id,
                  home_grant_public_key,
                  updated_at
                ) VALUES (
                  ${input.botId},
                  ${input.machineId},
                  ${input.expectedNewEpoch},
                  'active',
                  NULL,
                  ${input.manifest.version},
                  ${input.switchId},
                  ${input.homeMachineId ?? null},
                  ${input.homeGrantPublicKey ?? null},
                  ${activatedAt}
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  active_machine_id = excluded.active_machine_id,
                  active_epoch = excluded.active_epoch,
                  status = excluded.status,
                  pending_switch_id = NULL,
                  home_snapshot_version = excluded.home_snapshot_version,
                  active_switch_id = excluded.active_switch_id,
                  home_machine_id = excluded.home_machine_id,
                  home_grant_public_key = excluded.home_grant_public_key,
                  updated_at = excluded.updated_at
              `;
            }

            // 4. Anything bound to an older epoch here is dead: revoke it before it can act again.
            if (yield* tableExists(sql, "bot_session_bindings")) {
              const columns = yield* tableColumns(sql, "bot_session_bindings");
              if (columns.has("role_kind") && columns.has("bot_epoch") && columns.has("status")) {
                yield* sql`
                  UPDATE bot_session_bindings
                  SET status = 'revoked',
                    revoked_at = COALESCE(revoked_at, ${activatedAt}),
                    updated_at = ${activatedAt}
                  WHERE bot_id = ${input.botId}
                    AND role_kind = 'conversation'
                    AND status = 'active'
                    AND bot_epoch < ${input.expectedNewEpoch}
                `;
              }
            }

            // 5. Home files first, so MEMORY.md/SOUL.md are readable the moment the bot turns here.
            let homeFilesWritten = 0;
            if (yield* tableExists(sql, "bot_home_files")) {
              const columns = yield* tableColumns(sql, "bot_home_files");
              for (const file of input.manifest.files) {
                const decoded = decodeSnapshotContent(input.blobs[file.sha256]);
                if (decoded === null || decoded.content === null) continue;
                yield* validateBotHomePath(file.path);
                yield* upsertBotHomeFile(sql, columns, {
                  botId: input.botId,
                  path: file.path,
                  content: decoded.content,
                  sha256: file.sha256,
                  bytes: decoded.bytes.byteLength,
                  minimumRevision: Number(file.revision),
                  nowIso: activatedAt,
                });
                homeFilesWritten += 1;
              }
            }
            if (
              homeFilesWritten > 0 &&
              (yield* tableExists(sql, "bot_home_snapshot_state")) &&
              (yield* tableExists(sql, "bot_home_snapshot_files"))
            ) {
              yield* sql`
                INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
                VALUES (${input.botId}, ${input.manifest.version}, ${activatedAt})
                ON CONFLICT(bot_id) DO UPDATE SET
                  version = MAX(bot_home_snapshot_state.version, excluded.version),
                  updated_at = excluded.updated_at
              `;
              for (const file of input.manifest.files) {
                yield* sql`
                  INSERT INTO bot_home_snapshot_files (
                    bot_id, path, revision, sha256, bytes, updated_at
                  ) VALUES (
                    ${input.botId},
                    ${file.path},
                    ${file.revision},
                    ${file.sha256},
                    ${file.bytes},
                    ${activatedAt}
                  )
                  ON CONFLICT(bot_id, path) DO UPDATE SET
                    revision = MAX(bot_home_snapshot_files.revision, excluded.revision),
                    sha256 = excluded.sha256,
                    bytes = excluded.bytes,
                    updated_at = excluded.updated_at
                `;
              }
            }

            // 6. One open Home chat, whichever id H last used there.
            let resolvedHomeChatId = input.homeChatId ?? `home:${input.botId}`;
            if (yield* tableExists(sql, "chats")) {
              const columns = yield* tableColumns(sql, "chats");
              const openHomeRows = yield* sql<{ readonly chat_id: string }>`
                SELECT chat_id FROM chats
                WHERE bot_id = ${input.botId} AND kind = 'home' AND status = 'open'
                ORDER BY updated_at DESC, chat_id ASC
                LIMIT 1
              `;
              const openHomeChatId = openHomeRows[0]?.chat_id;
              if (input.homeChatId !== undefined) {
                const preferredRows = yield* sql<{ readonly bot_id: string }>`
                  SELECT bot_id FROM chats WHERE chat_id = ${input.homeChatId} LIMIT 1
                `;
                const owner = preferredRows[0]?.bot_id;
                // Never hijack another bot's chat: fall back to this bot's own open Home.
                if (owner !== undefined && owner !== input.botId) {
                  resolvedHomeChatId = openHomeChatId ?? `home:${input.botId}`;
                }
              } else if (openHomeChatId !== undefined) {
                resolvedHomeChatId = openHomeChatId;
              }
              if (openHomeChatId !== undefined && openHomeChatId !== resolvedHomeChatId) {
                yield* sql`
                  UPDATE chats
                  SET status = 'archived', updated_at = ${activatedAt}
                  WHERE chat_id = ${openHomeChatId}
                `;
                if (columns.has("archived_at")) {
                  yield* sql`
                    UPDATE chats
                    SET archived_at = COALESCE(archived_at, ${activatedAt})
                    WHERE chat_id = ${openHomeChatId}
                  `;
                }
              }
              const existingChat = yield* sql<{ readonly chat_id: string }>`
                SELECT chat_id FROM chats WHERE chat_id = ${resolvedHomeChatId} LIMIT 1
              `;
              if (existingChat.length === 0) {
                const insertColumns = [
                  "chat_id",
                  "bot_id",
                  "kind",
                  "status",
                  "created_at",
                  "updated_at",
                  "title",
                  "metadata_json",
                  "created_epoch",
                ].filter((column) => columns.has(column));
                const insertValues = insertColumns.map((column) => {
                  switch (column) {
                    case "chat_id":
                      return resolvedHomeChatId;
                    case "bot_id":
                      return input.botId;
                    case "kind":
                      return "home";
                    case "status":
                      return "open";
                    case "created_at":
                      return activatedAt;
                    case "updated_at":
                      return activatedAt;
                    case "title":
                      return "Home";
                    case "metadata_json":
                      return "{}";
                    default:
                      return input.expectedNewEpoch;
                  }
                });
                yield* sql.unsafe(
                  `INSERT INTO chats (${insertColumns.join(", ")}) ` +
                    `VALUES (${insertColumns.map(() => "?").join(", ")})`,
                  insertValues,
                );
              } else {
                yield* sql`
                  UPDATE chats
                  SET status = 'open', updated_at = ${activatedAt}
                  WHERE chat_id = ${resolvedHomeChatId}
                `;
                if (columns.has("archived_at")) {
                  yield* sql`
                    UPDATE chats SET archived_at = NULL WHERE chat_id = ${resolvedHomeChatId}
                  `;
                }
                if (columns.has("closed_at")) {
                  yield* sql`
                    UPDATE chats SET closed_at = NULL WHERE chat_id = ${resolvedHomeChatId}
                  `;
                }
              }
            }

            // 7. Outstanding waits, idempotently; ids are only kept when B has the row they point at.
            if (yield* tableExists(sql, "waits")) {
              const columns = yield* tableColumns(sql, "waits");
              for (const record of input.openWaits ?? []) {
                const wait = decodeBotSwitchTransferWait(record);
                if (wait === null) continue;
                const chatId =
                  wait.chatId !== null &&
                  (yield* tableExists(sql, "chats")) &&
                  (yield* sql<{ readonly chat_id: string }>`
                    SELECT chat_id FROM chats WHERE chat_id = ${wait.chatId} LIMIT 1
                  `).length > 0
                    ? wait.chatId
                    : null;
                const itemId =
                  wait.itemId !== null &&
                  (yield* tableExists(sql, "items")) &&
                  (yield* sql<{ readonly item_id: string }>`
                    SELECT item_id FROM items WHERE item_id = ${wait.itemId} LIMIT 1
                  `).length > 0
                    ? wait.itemId
                    : null;
                const insertColumns = [
                  "wait_id",
                  "bot_id",
                  "chat_id",
                  "item_id",
                  "kind",
                  "reason",
                  "status",
                  "due_at",
                  "metadata_json",
                  "created_at",
                  "updated_at",
                ].filter((column) => columns.has(column));
                const values: Array<unknown> = [];
                for (const column of insertColumns) {
                  switch (column) {
                    case "wait_id":
                      values.push(wait.waitId);
                      break;
                    case "bot_id":
                      values.push(input.botId);
                      break;
                    case "chat_id":
                      values.push(chatId);
                      break;
                    case "item_id":
                      values.push(itemId);
                      break;
                    case "kind":
                      values.push(wait.kind);
                      break;
                    case "reason":
                      values.push(wait.reason);
                      break;
                    case "status":
                      values.push(waitStatus(wait.status));
                      break;
                    case "due_at":
                      values.push(wait.dueAt);
                      break;
                    case "metadata_json":
                      values.push(encodeJsonValue(wait.metadata));
                      break;
                    default:
                      values.push(activatedAt);
                  }
                }
                yield* sql.unsafe(
                  `INSERT INTO waits (${insertColumns.join(", ")}) ` +
                    `VALUES (${insertColumns.map(() => "?").join(", ")}) ` +
                    `ON CONFLICT(wait_id) DO NOTHING`,
                  values,
                );
              }
            }

            return { homeChatId: resolvedHomeChatId } satisfies {
              readonly homeChatId: string;
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerFailure(input.machineId, "activateLocalCoordinator", cause),
          ),
        );

      // The rows are committed: opening B's Home thread is best effort, never a rollback.
      const conversationService = yield* Effect.serviceOption(
        BotConversationService.BotConversationService,
      );
      if (Option.isNone(conversationService)) {
        yield* Effect.logWarning(
          "Bot activated without launching its Home thread: no conversation service here",
          { botId: input.botId, homeChatId: activation.homeChatId },
        );
        return { activated: true, homeChatId: activation.homeChatId };
      }
      const ready = yield* conversationService.value
        .ensureChatReady(input.botId, activation.homeChatId)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Bot activated, but its Home thread could not be launched", {
              botId: input.botId,
              homeChatId: activation.homeChatId,
              cause: error,
            }).pipe(Effect.as(null)),
          ),
        );
      const threadId = ready === null || ready.threadId === null ? null : String(ready.threadId);
      return {
        activated: true,
        homeChatId: activation.homeChatId,
        ...(threadId === null || threadId.length === 0 ? {} : { homeThreadId: threadId }),
      };
    });

/**
 * This machine may execute a turn only while it is the active coordinator at that exact epoch;
 * anything else (revoked, recovering, replaced) is a conflict the caller must not execute past.
 */
export const checkLocalCoordinatorActive = (
  database: BotSwitchDatabase,
  localMachineId: string,
  input: {
    readonly botId: string;
    readonly expectedEpoch: number;
    readonly expectedSwitchId?: string;
    readonly expectedHomeMachineId?: string;
    readonly expectedHomeGrantPublicKey?: string;
  },
): Effect.Effect<
  {
    readonly activeMachineId: string;
    readonly activeEpoch: number;
    readonly status: string;
  },
  BotSwitchPeerError
> =>
  database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const notActive = (reason: string, code = "coordinator_not_active") =>
          new BotSwitchPeerError({
            machineId: localMachineId,
            operation: "checkLocalCoordinatorActive",
            reason,
            code,
          });
        if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
          return yield* notActive("this machine has no coordinator state for any bot");
        }
        const rows = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
        }>`
          SELECT active_machine_id, active_epoch, status
          FROM bot_coordinator_state
          WHERE bot_id = ${input.botId}
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* notActive(`bot ${input.botId} is not registered here`);
        }
        const activeEpoch = Number(row.active_epoch);
        if (row.active_machine_id !== localMachineId) {
          return yield* notActive(
            `bot ${input.botId} is coordinated by ${row.active_machine_id}, not ${localMachineId}`,
          );
        }
        if (row.status !== "active") {
          return yield* notActive(`bot ${input.botId} is ${row.status}, not active`);
        }
        if (activeEpoch !== input.expectedEpoch) {
          return yield* notActive(
            `bot ${input.botId} is at epoch ${activeEpoch}, not ${input.expectedEpoch}`,
          );
        }
        if (yield* tableExists(sql, "bots")) {
          const botColumns = yield* tableColumns(sql, "bots");
          if (botColumns.has("status")) {
            const botRows = yield* sql<{ readonly status: string }>`
              SELECT status FROM bots WHERE bot_id = ${input.botId} LIMIT 1
            `;
            const botStatus = botRows[0]?.status;
            if (botStatus === "paused" || botStatus === "archived") {
              return yield* notActive(
                `bot ${input.botId} is ${botStatus}; it takes no forwarded turns`,
                "bot_not_active",
              );
            }
          }
        }
        if (input.expectedSwitchId !== undefined) {
          const stateColumns = yield* tableColumns(sql, "bot_coordinator_state");
          if (!stateColumns.has("active_switch_id")) {
            return yield* notActive(
              `bot ${input.botId} has no recorded active switch for grant ${input.expectedSwitchId}`,
            );
          }
          const switchRows = yield* sql<{ readonly active_switch_id: string | null }>`
            SELECT active_switch_id FROM bot_coordinator_state
            WHERE bot_id = ${input.botId}
            LIMIT 1
          `;
          if (switchRows[0]?.active_switch_id !== input.expectedSwitchId) {
            return yield* notActive(
              `bot ${input.botId} active switch is ${switchRows[0]?.active_switch_id ?? "none"}, not ${input.expectedSwitchId}`,
            );
          }
        }
        if (input.expectedHomeMachineId !== undefined) {
          const stateColumns = yield* tableColumns(sql, "bot_coordinator_state");
          if (!stateColumns.has("home_machine_id") || !stateColumns.has("home_grant_public_key")) {
            return yield* notActive(
              `bot ${input.botId} has no recorded home authority`,
              "home_authority_mismatch",
            );
          }
          const homeRows = yield* sql<{
            readonly home_machine_id: string | null;
            readonly home_grant_public_key: string | null;
          }>`
            SELECT home_machine_id, home_grant_public_key
            FROM bot_coordinator_state
            WHERE bot_id = ${input.botId}
            LIMIT 1
          `;
          const home = homeRows[0];
          if (
            home === undefined ||
            home.home_machine_id !== input.expectedHomeMachineId ||
            home.home_grant_public_key !== (input.expectedHomeGrantPublicKey ?? null)
          ) {
            return yield* notActive(
              `bot ${input.botId} is not homed on ${input.expectedHomeMachineId}`,
              "home_authority_mismatch",
            );
          }
        }
        return {
          activeMachineId: row.active_machine_id,
          activeEpoch,
          status: row.status,
        };
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        peerFailure(
          localMachineId,
          "checkLocalCoordinatorActive",
          cause,
          "coordinator_unavailable",
        ),
      ),
    );

/**
 * Runs a turn H forwarded to this active coordinator: resolves the bot's Home chat, sends the
 * prompt through the orchestrator, waits for its reply, and returns deterministic history events
 * plus the current memory files so H can mirror both back.
 */
export const makeExecuteLocalTurn =
  (options: {
    readonly localMachineId: string;
    readonly repository: BotRepository.BotRepository["Service"];
    readonly conversation: BotConversationService.BotConversationService["Service"];
    readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  }) =>
  (
    input: BotSwitchPeerExecuteLocalTurnInput,
  ): Effect.Effect<BotSwitchPeerExecuteLocalTurnOutput, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const failure = (reason: string, code?: string) =>
        new BotSwitchPeerError({
          machineId: options.localMachineId,
          operation: "executeLocalTurn",
          reason,
          ...(code === undefined ? {} : { code }),
        });
      const errorText = (cause: unknown): string =>
        cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause);
      const bot = yield* options.repository
        .getBot(input.botId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "bot_lookup_failed")));
      if (bot.status === "paused" || bot.status === "archived") {
        return yield* failure(
          `Bot ${input.botId} is ${bot.status}; it takes no forwarded turns`,
          "bot_not_active",
        );
      }
      const chats = yield* options.repository
        .listChats(input.botId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "chat_lookup_failed")));
      const chat =
        (input.chatId === undefined
          ? undefined
          : chats.find((candidate) => candidate.chatId === input.chatId)) ??
        chats.find((candidate) => candidate.kind === "home" && candidate.status === "open") ??
        chats.find((candidate) => candidate.kind === "home");
      if (chat === undefined) {
        return yield* failure(
          `Bot ${input.botId} has no Home chat to execute the turn in`,
          "chat_missing",
        );
      }
      const ready = yield* options.conversation
        .ensureChatReady(input.botId, chat.chatId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "chat_not_ready")));
      if (ready.threadId === null) {
        return yield* failure(
          `Chat ${ready.chat.chatId} has no bound T3 thread yet`,
          "chat_not_ready",
        );
      }
      const threadId = ThreadId.make(String(ready.threadId));
      const shell = yield* options.threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "thread_lookup_failed")));
      if (shell === null) {
        return yield* failure(`Thread ${threadId} was not found`, "thread_not_found");
      }
      const userMessageId = `bot-switch-user-message:${input.commandId}`;
      const sent = yield* options.threadManagement
        .sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(input.commandId),
          threadId,
          messageId: MessageId.make(userMessageId),
          text: input.text,
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "turn_send_failed")));
      const runId = String(sent.run.id);
      const waited = yield* options.threadManagement
        .waitForThread({
          projectId: shell.projectId,
          threadId,
          runId: sent.run.id,
          timeoutMs: Math.min(input.timeoutMs ?? 30_000, 60_000),
        })
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "turn_wait_failed")));
      if (waited.timedOut) {
        return yield* failure(
          `Turn ${runId} timed out on ${options.localMachineId}`,
          "turn_timed_out",
        );
      }
      const projection = yield* options.threadManagement
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "projection_failed")));
      const reply = [...projection.messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            message.runId !== null &&
            String(message.runId) === runId,
        );
      const replyText = reply?.text.trim() ?? "";
      const occurredAt = DateTime.formatIso(yield* DateTime.now);
      const events: ReadonlyArray<Record<string, unknown>> = [
        {
          originEventId: `${input.commandId}:user`,
          originSeq: 0,
          role: "user",
          commandId: input.commandId,
          messageId: userMessageId,
          text: input.text,
          status: "complete",
          occurredAt,
        },
        {
          originEventId: `${input.commandId}:assistant`,
          originSeq: 1,
          role: "assistant",
          commandId: input.commandId,
          messageId: reply === undefined ? `${input.commandId}:assistant` : String(reply.id),
          text: replyText,
          status: "complete",
          occurredAt,
        },
      ];
      const memoryFiles: Array<{
        readonly path: string;
        readonly content: string;
        readonly revision: number;
      }> = [];
      for (const path of ["MEMORY.md", "SOUL.md"] as const) {
        const file = yield* options.repository
          .readHomeFile(input.botId, path)
          .pipe(Effect.orElseSucceed(() => null));
        memoryFiles.push({ path, content: file?.content ?? "", revision: file?.revision ?? 0 });
      }
      const generation = ready.generation ?? 1;
      return {
        chatId: ready.chat.chatId,
        threadId: String(threadId),
        generation,
        runId,
        replyText,
        events,
        memoryFiles,
      };
    });

/**
 * Runs the local turn executor behind the coordinator check, so a revoked or replaced process can
 * never execute a turn even when a session was already prepared for it.
 */
export const makeExecuteLocalTurnGate =
  (options: {
    readonly database: BotSwitchDatabase;
    readonly localMachineId: string;
    readonly execute?: (
      input: BotSwitchPeerExecuteLocalTurnInput,
    ) => Effect.Effect<BotSwitchPeerExecuteLocalTurnOutput, BotSwitchPeerError>;
  }) =>
  (
    input: BotSwitchPeerExecuteLocalTurnInput,
  ): Effect.Effect<BotSwitchPeerExecuteLocalTurnOutput, BotSwitchPeerError> =>
    checkLocalCoordinatorActive(options.database, options.localMachineId, {
      botId: input.botId,
      expectedEpoch: input.expectedEpoch,
      ...(input.switchId === undefined ? {} : { expectedSwitchId: input.switchId }),
      ...(input.grantIssuer === undefined ? {} : { expectedHomeMachineId: input.grantIssuer }),
      ...(input.grantPublicKey === undefined
        ? {}
        : { expectedHomeGrantPublicKey: input.grantPublicKey }),
    }).pipe(
      Effect.andThen(
        options.execute === undefined
          ? Effect.fail(
              new BotSwitchPeerError({
                machineId: options.localMachineId,
                operation: "executeLocalTurn",
                reason: "no local turn executor is configured on this machine",
                code: "execute_handler_not_configured",
              }),
            )
          : options.execute(input),
      ),
    );

const readMirrorString = (
  record: Readonly<Record<string, unknown>>,
  ...names: ReadonlyArray<string>
): string | null => {
  for (const name of names) {
    const value = record[name];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
};

const readMirrorNumber = (
  record: Readonly<Record<string, unknown>>,
  ...names: ReadonlyArray<string>
): number | null => {
  for (const name of names) {
    const value = record[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
};

const toMirrorEvent = (
  record: Readonly<Record<string, unknown>>,
): BotChatHistoryMirror.RemoteChatEvent | null => {
  const originEventId = readMirrorString(record, "originEventId", "origin_event_id");
  const originSeq = readMirrorNumber(record, "originSeq", "origin_seq");
  const role = readMirrorString(record, "role");
  const text = typeof record["text"] === "string" ? (record["text"] as string) : null;
  const occurredAt = readMirrorString(record, "occurredAt", "occurred_at");
  if (
    originEventId === null ||
    originSeq === null ||
    role === null ||
    text === null ||
    occurredAt === null ||
    !Number.isInteger(originSeq) ||
    originSeq < 0 ||
    !(BotChatHistoryMirror.CHAT_HISTORY_ROLES as ReadonlyArray<string>).includes(role)
  ) {
    return null;
  }
  const commandId = readMirrorString(record, "commandId", "command_id");
  const messageId = readMirrorString(record, "messageId", "message_id");
  const status = readMirrorString(record, "status");
  const attachmentsValue = record["attachments"];
  const attachments = Array.isArray(attachmentsValue)
    ? (attachmentsValue as ReadonlyArray<BotChatHistoryMirror.RemoteChatAttachmentRef>)
    : undefined;
  return {
    originEventId,
    originSeq,
    role: role as BotChatHistoryMirror.ChatHistoryRole,
    commandId,
    messageId,
    text,
    status: status === "interrupted" ? "interrupted" : "complete",
    occurredAt,
    ...(attachments === undefined ? {} : { attachments }),
  };
};

/**
 * Mirrors an executor's chat events onto the bot's Home, plus optional Home file contents, so H's
 * history and memory survive the executor being killed.
 */
export const makeIngestMirrorEvents =
  (options: {
    readonly mirror: BotChatHistoryMirror.BotChatHistoryMirrorShape;
    readonly database: BotSwitchDatabase;
    readonly localMachineId?: string;
  }) =>
  (
    input: BotSwitchPeerMirrorEventsInput,
  ): Effect.Effect<BotSwitchPeerMirrorEventsResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const events: Array<BotChatHistoryMirror.RemoteChatEvent> = [];
      for (const [index, record] of input.events.entries()) {
        const event = toMirrorEvent(record);
        if (event === null) {
          return yield* new BotSwitchPeerError({
            machineId: input.sourceMachineId,
            operation: "ingestMirrorEvents",
            reason: `mirror event ${index} is missing a safe originEventId, originSeq, role, text or occurredAt`,
            code: "invalid_mirror_event",
          });
        }
        events.push(event);
      }
      const first = input.events[0] ?? {};
      const generation = Math.max(1, Math.floor(readMirrorNumber(first, "generation") ?? 1));
      const environmentId =
        readMirrorString(first, "environmentId", "environment_id") ?? input.sourceMachineId;
      const threadId = readMirrorString(first, "threadId", "thread_id");
      if (threadId === null) {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: "mirror events carry no threadId, so they cannot be attributed to a thread",
          code: "invalid_mirror_scope",
        });
      }
      if (
        options.localMachineId !== undefined &&
        input.sourceMachineId === options.localMachineId
      ) {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: "a peer cannot mirror events as this machine",
          code: "coordinator_not_active",
        });
      }
      const coordinator = yield* options.database
        .transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly active_machine_id: string;
                readonly active_epoch: number;
                readonly status: string;
              }>`
              SELECT active_machine_id, active_epoch, status
              FROM bot_coordinator_state
              WHERE bot_id = ${input.botId}
              LIMIT 1
            `,
          ),
        )
        .pipe(
          Effect.map((rows) => rows[0] ?? null),
          Effect.mapError((cause) =>
            peerFailure(
              input.sourceMachineId,
              "ingestMirrorEvents",
              cause,
              "coordinator_unavailable",
            ),
          ),
        );
      if (coordinator === null) {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: `bot ${input.botId} has no coordinator state on this machine`,
          code: "coordinator_not_active",
        });
      }
      if (coordinator.status !== "active") {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: `bot ${input.botId} coordinator is ${coordinator.status}, not active`,
          code: "coordinator_not_active",
        });
      }
      if (coordinator.active_machine_id !== input.sourceMachineId) {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: `bot ${input.botId} is coordinated by ${coordinator.active_machine_id}, not ${input.sourceMachineId}`,
          code: "coordinator_not_active",
        });
      }
      if (input.epoch !== undefined && Number(coordinator.active_epoch) !== input.epoch) {
        return yield* new BotSwitchPeerError({
          machineId: input.sourceMachineId,
          operation: "ingestMirrorEvents",
          reason: `bot ${input.botId} is at epoch ${Number(coordinator.active_epoch)}, not ${input.epoch}`,
          code: "epoch_stale",
        });
      }
      const ingested = yield* options.mirror
        .ingestRemoteEvents({
          chatId: input.chatId,
          generation,
          environmentId,
          threadId,
          events,
        })
        .pipe(
          Effect.mapError((cause) =>
            peerFailure(input.sourceMachineId, "ingestMirrorEvents", cause),
          ),
        );
      const homeFiles = input.homeFiles ?? [];
      if (homeFiles.length > 0) {
        yield* options.database
          .transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              if (!(yield* tableExists(sql, "bot_home_files"))) return;
              const columns = yield* tableColumns(sql, "bot_home_files");
              const mirroredAt = DateTime.formatIso(yield* DateTime.now);
              for (const file of homeFiles) {
                yield* validateBotHomePath(file.path);
                const bytes = new TextEncoder().encode(file.content);
                yield* upsertBotHomeFile(sql, columns, {
                  botId: input.botId,
                  path: file.path,
                  content: file.content,
                  sha256: sha256Hex(bytes),
                  bytes: bytes.byteLength,
                  minimumRevision: 0,
                  nowIso: mirroredAt,
                });
              }
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              peerFailure(input.sourceMachineId, "mirrorHomeFiles", cause),
            ),
            Effect.asVoid,
          );
      }
      const cursor = Option.isSome(ingested.cursor) ? ingested.cursor.value.lastOriginSeq : null;
      return {
        accepted: ingested.inserted,
        deduplicated: ingested.duplicates + ingested.upgraded,
        cursor,
      } satisfies BotSwitchPeerMirrorEventsResult;
    });

/**
 * The receiving half of the cross-machine switch, mounted beside the linked-thread routes. The
 * peer link authenticates the caller, so the handler itself carries no shared secret.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const machineId = yield* environment.getEnvironmentId;
    const localMachineId = String(machineId);
    const database = yield* Effect.serviceOption(BotPersistence.BotDatabase);
    const mirror = yield* Effect.serviceOption(BotChatHistoryMirror.BotChatHistoryMirror);
    const conversation = yield* Effect.serviceOption(BotConversationService.BotConversationService);
    const repository = yield* Effect.serviceOption(BotRepository.BotRepository);
    const threadManagement = yield* Effect.serviceOption(
      ThreadManagementService.ThreadManagementService,
    );
    const usableDatabase =
      Option.isSome(database) && database.value.enabled ? database.value : undefined;
    const revokeLocalCoordinator =
      usableDatabase === undefined ? undefined : makeRevokeLocalCoordinator(usableDatabase);
    const activateLocalCoordinator =
      usableDatabase === undefined ? undefined : makeActivateLocalCoordinator(usableDatabase);
    const executeLocalTurn =
      usableDatabase === undefined
        ? undefined
        : makeExecuteLocalTurnGate({
            database: usableDatabase,
            localMachineId,
            ...(Option.isSome(conversation) &&
            Option.isSome(repository) &&
            Option.isSome(threadManagement)
              ? {
                  execute: makeExecuteLocalTurn({
                    localMachineId,
                    repository: repository.value,
                    conversation: conversation.value,
                    threadManagement: threadManagement.value,
                  }),
                }
              : {}),
          });
    const ingestMirrorEvents =
      Option.isNone(mirror) || usableDatabase === undefined
        ? undefined
        : makeIngestMirrorEvents({
            mirror: mirror.value,
            database: usableDatabase,
            localMachineId,
          });
    const handler = createBotSwitchPeerHttpHandler({
      machineId: localMachineId,
      snapshotTarget: { stateDir: BotRuntimeLayer.resolveBotsStateDir(config) },
      probeLocalCapabilities: makeLocalCapabilityProbe(fileSystem, path, registry),
      ...(revokeLocalCoordinator === undefined ? {} : { revokeLocalCoordinator }),
      ...(activateLocalCoordinator === undefined ? {} : { activateLocalCoordinator }),
      ...(executeLocalTurn === undefined ? {} : { executeLocalTurn }),
      ...(ingestMirrorEvents === undefined ? {} : { ingestMirrorEvents }),
    });
    return Layer.mergeAll(
      route(BOT_SWITCH_PROBE_PATH, handler, { allowReadOnly: true, requireIdentity: false }),
      route(BOT_SWITCH_TRANSFER_PATH, handler, { grantPurpose: "transfer-snapshot" }),
      route(BOT_SWITCH_REVOKE_PATH, handler, { grantPurpose: "revoke" }),
      route(BOT_SWITCH_EXECUTE_TURN_PATH, handler, { grantPurpose: "execute-turn" }),
      route(BOT_SWITCH_MIRROR_EVENTS_PATH, handler, {}),
    );
  }),
);
