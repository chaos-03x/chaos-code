// oxlint-disable effecttsgo/node-builtin-import -- Ed25519 grant signatures use Node's built-in crypto key objects.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const GRANT_SIGNING_SECRET_NAME = "peer-grant-signing-key";
// PKCS#8 prefix for an Ed25519 private key whose 32-byte seed follows.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export class EnvironmentGrantKeyError extends Schema.TaggedError<EnvironmentGrantKeyError>()(
  "EnvironmentGrantKeyError",
  {
    operation: Schema.Literals(["load", "sign"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} the environment grant signing key.`;
  }
}

const privateKeyFromSeed = (seed: Uint8Array) =>
  NodeCrypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed)]),
    format: "der",
    type: "pkcs8",
  });

const publicKeyOf = (privateKey: NodeCrypto.KeyObject): string =>
  NodeCrypto.createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64url");

export const isValidEnvironmentGrantPublicKey = (value: string): boolean => {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(value)) return false;
  try {
    NodeCrypto.createPublicKey({
      key: Buffer.from(value, "base64url"),
      format: "der",
      type: "spki",
    });
    return true;
  } catch {
    return false;
  }
};

/** Verifies an Ed25519 signature over a UTF-8 payload with an SPKI DER base64url public key. */
export const verifyEnvironmentGrantSignature = (
  publicKey: string,
  payload: string,
  signature: string,
): boolean => {
  if (!isValidEnvironmentGrantPublicKey(publicKey)) return false;
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(signature)) return false;
  try {
    const key = NodeCrypto.createPublicKey({
      key: Buffer.from(publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const bytes = Buffer.from(signature, "base64url");
    if (bytes.toString("base64url") !== signature) return false;
    return NodeCrypto.verify(null, Buffer.from(payload, "utf8"), key, bytes);
  } catch {
    return false;
  }
};

export class EnvironmentGrantKey extends Context.Service<
  EnvironmentGrantKey,
  {
    /** SPKI DER, base64url; published in this environment's descriptor and pinned at link approval. */
    readonly publicKey: string;
    readonly sign: (payload: string) => Effect.Effect<string, EnvironmentGrantKeyError>;
  }
>()("t3/peer/PeerGrantKey/EnvironmentGrantKey") {}

const makeFromPrivateKey = Effect.fn("EnvironmentGrantKey.fromPrivateKey")(function* (
  privateKey: NodeCrypto.KeyObject,
) {
  const publicKey = publicKeyOf(privateKey);
  const privateKeyRef = yield* Effect.succeed(privateKey);
  return EnvironmentGrantKey.of({
    publicKey,
    sign: Effect.fn("EnvironmentGrantKey.sign")((payload: string) =>
      Effect.try({
        try: () =>
          NodeCrypto.sign(null, Buffer.from(payload, "utf8"), privateKeyRef).toString("base64url"),
        catch: (cause) => new EnvironmentGrantKeyError({ operation: "sign", cause }),
      }),
    ),
  });
});

/** Stable per-environment signing key, stored in the server secret store. */
export const layer = Layer.effect(
  EnvironmentGrantKey,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const seed = yield* secrets
      .getOrCreateRandom(GRANT_SIGNING_SECRET_NAME, 32)
      .pipe(Effect.mapError((cause) => new EnvironmentGrantKeyError({ operation: "load", cause })));
    return yield* makeFromPrivateKey(privateKeyFromSeed(seed));
  }),
);

/** Ephemeral deterministic key for tests that do not provide a secret store. */
export const layerTest = (seed = new Uint8Array(32).fill(7)) =>
  Layer.effect(EnvironmentGrantKey, makeFromPrivateKey(privateKeyFromSeed(seed)));

/** Loads only the public half from the same persistent secret, for descriptors built at startup. */
export const loadPublicKey = (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
): Effect.Effect<string, EnvironmentGrantKeyError> =>
  secrets.getOrCreateRandom(GRANT_SIGNING_SECRET_NAME, 32).pipe(
    Effect.map((seed) => publicKeyOf(privateKeyFromSeed(seed))),
    Effect.mapError((cause) => new EnvironmentGrantKeyError({ operation: "load", cause })),
  );
