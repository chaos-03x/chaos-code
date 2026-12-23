import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as PeerGrantKey from "./PeerGrantKey.ts";

const PEER_ENVIRONMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,255}$/;

export class PeerLinkPinError extends Schema.TaggedError<PeerLinkPinError>()("PeerLinkPinError", {
  reason: Schema.Literals(["invalid", "conflict", "storage"]),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Adds the pin columns to `peer_environment_links` in the peer schema path we own. */
export const ensurePeerLinkPinSchema = Effect.fn("ensurePeerLinkPinSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'peer_environment_links' LIMIT 1
    `;
  if (tables.length === 0) {
    yield* sql`
        CREATE TABLE IF NOT EXISTS peer_environment_links (
          environment_id TEXT PRIMARY KEY,
          secret_name TEXT NOT NULL,
          label TEXT NOT NULL,
          urls_json TEXT NOT NULL,
          access TEXT NOT NULL,
          linked_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          last_reached_at TEXT,
          last_error TEXT,
          fenced INTEGER NOT NULL DEFAULT 0,
          peer_environment_id TEXT,
          pinned_peer_environment_id TEXT,
          pinned_grant_public_key TEXT,
          inbound INTEGER NOT NULL DEFAULT 0
        )
      `;
    return;
  }
  const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('peer_environment_links')
    `;
  const existing = new Set(columns.map((column) => column.name));
  const add = (name: string, definition: string) =>
    existing.has(name)
      ? Effect.void
      : sql.unsafe(`ALTER TABLE peer_environment_links ADD COLUMN ${name} ${definition}`);
  yield* add("fenced", "INTEGER NOT NULL DEFAULT 0");
  yield* add("peer_environment_id", "TEXT");
  yield* add("pinned_peer_environment_id", "TEXT");
  yield* add("pinned_grant_public_key", "TEXT");
  yield* add("inbound", "INTEGER NOT NULL DEFAULT 0");
  yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS peer_environment_links_pinned_grant_key_idx
      ON peer_environment_links (pinned_grant_public_key)
      WHERE pinned_grant_public_key IS NOT NULL
    `;
});

export interface PinnedPeerLink {
  readonly environmentId: string;
  readonly grantPublicKey: string;
}

export class PeerLinkPins extends Context.Service<
  PeerLinkPins,
  {
    /** Records the claimed id and grant key on the approved link; never rewrites a different pin. */
    readonly pinApprovedLink: (input: {
      readonly peerEnvironmentId: string;
      readonly grantPublicKey: string;
    }) => Effect.Effect<void, PeerLinkPinError>;
    /** True only when the session's claimed id and key equal the immutable pin for that link. */
    readonly verifySession: (input: {
      readonly peerEnvironmentId: string;
      readonly grantPublicKey: string;
    }) => Effect.Effect<boolean, PeerLinkPinError>;
    readonly getPin: (
      environmentId: string,
    ) => Effect.Effect<Option.Option<PinnedPeerLink>, PeerLinkPinError>;
    /** Ensures the peer-link schema columns exist in this database. */
    readonly ensureSchema: Effect.Effect<void, PeerLinkPinError>;
  }
>()("t3/peer/PeerLinkPins") {}

interface PinRow {
  readonly environment_id: string;
  readonly pinned_peer_environment_id: string | null;
  readonly pinned_grant_public_key: string | null;
}

const isPeerLinkPinError = Schema.is(PeerLinkPinError);

const toPinError = (reason: "conflict" | "storage", detail: string) => (cause: unknown) =>
  isPeerLinkPinError(cause) ? cause : new PeerLinkPinError({ reason, detail, cause });

const validateIdentity = (peerEnvironmentId: string, grantPublicKey: string) =>
  PEER_ENVIRONMENT_ID_PATTERN.test(peerEnvironmentId) &&
  PeerGrantKey.isValidEnvironmentGrantPublicKey(grantPublicKey)
    ? Effect.void
    : Effect.fail(
        new PeerLinkPinError({
          reason: "invalid",
          detail: "A peer link needs a valid environment id and grant public key.",
        }),
      );

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const ensureSchema = ensurePeerLinkPinSchema(sql).pipe(
    Effect.mapError(toPinError("storage", "Could not prepare the peer link pin schema.")),
    Effect.asVoid,
  );
  yield* ensureSchema;

  const pinApprovedLink: PeerLinkPins["Service"]["pinApprovedLink"] = Effect.fn(
    "PeerLinkPins.pinApprovedLink",
  )(function* (input) {
    yield* validateIdentity(input.peerEnvironmentId, input.grantPublicKey);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existingRows = yield* sql<PinRow>`
            SELECT environment_id, pinned_peer_environment_id, pinned_grant_public_key
            FROM peer_environment_links
            WHERE environment_id = ${input.peerEnvironmentId}
            LIMIT 1
          `;
          const keyHolder = yield* sql<{ readonly environment_id: string }>`
            SELECT environment_id FROM peer_environment_links
            WHERE pinned_grant_public_key = ${input.grantPublicKey}
              AND environment_id <> ${input.peerEnvironmentId}
            LIMIT 1
          `;
          if (keyHolder.length > 0) {
            return yield* new PeerLinkPinError({
              reason: "conflict",
              detail: "That peer grant key is already pinned to another link.",
            });
          }
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.pinned_grant_public_key !== null &&
              existing.pinned_grant_public_key !== input.grantPublicKey
            ) {
              return yield* new PeerLinkPinError({
                reason: "conflict",
                detail: "This peer link already pins a different grant public key.",
              });
            }
            if (
              existing.pinned_peer_environment_id !== null &&
              existing.pinned_peer_environment_id !== input.peerEnvironmentId
            ) {
              return yield* new PeerLinkPinError({
                reason: "conflict",
                detail: "This peer link already pins a different peer environment id.",
              });
            }
            yield* sql`
              UPDATE peer_environment_links
              SET pinned_peer_environment_id = ${input.peerEnvironmentId},
                pinned_grant_public_key = ${input.grantPublicKey}
              WHERE environment_id = ${input.peerEnvironmentId}
            `;
            return;
          }
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            INSERT INTO peer_environment_links (
              environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
              last_reached_at, last_error, fenced, peer_environment_id,
              pinned_peer_environment_id, pinned_grant_public_key, inbound
            ) VALUES (
              ${input.peerEnvironmentId}, '', ${input.peerEnvironmentId}, '[]', 'read-only',
              ${nowIso}, ${nowIso}, NULL, NULL, 0, NULL,
              ${input.peerEnvironmentId}, ${input.grantPublicKey}, 1
            )
          `;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isPeerLinkPinError(cause)
            ? cause
            : toPinError("storage", "Could not pin the approved peer link.")(cause),
        ),
      );
  });

  const verifySession: PeerLinkPins["Service"]["verifySession"] = Effect.fn(
    "PeerLinkPins.verifySession",
  )(function* (input) {
    if (
      !PEER_ENVIRONMENT_ID_PATTERN.test(input.peerEnvironmentId) ||
      !PeerGrantKey.isValidEnvironmentGrantPublicKey(input.grantPublicKey)
    ) {
      return false;
    }
    const rows = yield* sql<PinRow>`
      SELECT environment_id, pinned_peer_environment_id, pinned_grant_public_key
      FROM peer_environment_links
      WHERE environment_id = ${input.peerEnvironmentId}
      LIMIT 1
    `.pipe(Effect.mapError(toPinError("storage", "Could not verify the peer link pin.")));
    const row = rows[0];
    return (
      row !== undefined &&
      row.pinned_peer_environment_id === input.peerEnvironmentId &&
      row.pinned_grant_public_key === input.grantPublicKey
    );
  });

  const getPin: PeerLinkPins["Service"]["getPin"] = (environmentId) =>
    sql<PinRow>`
      SELECT environment_id, pinned_peer_environment_id, pinned_grant_public_key
      FROM peer_environment_links
      WHERE environment_id = ${environmentId}
      LIMIT 1
    `.pipe(
      Effect.map((rows) => {
        const row = rows[0];
        if (
          row === undefined ||
          row.pinned_peer_environment_id !== environmentId ||
          row.pinned_grant_public_key === null
        ) {
          return Option.none();
        }
        return Option.some({
          environmentId,
          grantPublicKey: row.pinned_grant_public_key,
        } satisfies PinnedPeerLink);
      }),
      Effect.mapError(toPinError("storage", "Could not read the peer link pin.")),
    );

  return PeerLinkPins.of({ pinApprovedLink, verifySession, getPin, ensureSchema });
});

export const layer = Layer.effect(PeerLinkPins, make);
