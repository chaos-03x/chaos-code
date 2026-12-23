import * as NodeBuffer from "node:buffer";

import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import * as PeerGrantKey from "../../peer/PeerGrantKey.ts";

export const BotSwitchGrantPurpose = Schema.Literals([
  "transfer-snapshot",
  "execute-turn",
  "revoke",
]);
export type BotSwitchGrantPurpose = typeof BotSwitchGrantPurpose.Type;

export const BotSwitchGrant = Schema.Struct({
  v: Schema.Literal(1),
  purpose: BotSwitchGrantPurpose,
  issuer: Schema.String,
  targetMachineId: Schema.String,
  botId: Schema.String,
  epoch: Schema.Int,
  switchId: Schema.String,
  /** Epoch milliseconds after which the receiver must refuse the grant. */
  expiresAt: Schema.Number,
  commandId: Schema.optionalKey(Schema.String),
  textSha256: Schema.optionalKey(Schema.String),
});
export type BotSwitchGrant = typeof BotSwitchGrant.Type;

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(BotSwitchGrant));
const encodeGrant = Schema.encodeSync(Schema.fromJsonString(BotSwitchGrant));
const encodeBase64Url = (value: string): string =>
  NodeBuffer.Buffer.from(value, "utf8").toString("base64url");
const decodeBase64Url = (value: string): string | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const text = NodeBuffer.Buffer.from(value, "base64url").toString("utf8");
    return NodeBuffer.Buffer.from(text, "utf8").toString("base64url") === value ? text : null;
  } catch {
    return null;
  }
};

export class BotSwitchGrantSignError extends Schema.TaggedError<BotSwitchGrantSignError>()(
  "BotSwitchGrantSignError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const signBotSwitchGrant = Effect.fn("BotSwitchGrant.sign")(function* (
  key: PeerGrantKey.EnvironmentGrantKey["Service"],
  fields: {
    readonly purpose: BotSwitchGrantPurpose;
    readonly issuer: string;
    readonly targetMachineId: string;
    readonly botId: string;
    readonly epoch: number;
    readonly switchId: string;
    readonly expiresAt: number;
    readonly commandId?: string;
    readonly textSha256?: string;
  },
): Effect.fn.Return<string, BotSwitchGrantSignError> {
  const payload = encodeBase64Url(
    encodeGrant({
      v: 1,
      purpose: fields.purpose,
      issuer: fields.issuer,
      targetMachineId: fields.targetMachineId,
      botId: fields.botId,
      epoch: fields.epoch,
      switchId: fields.switchId,
      expiresAt: fields.expiresAt,
      ...(fields.commandId === undefined ? {} : { commandId: fields.commandId }),
      ...(fields.textSha256 === undefined ? {} : { textSha256: fields.textSha256 }),
    }),
  );
  const signature = yield* key.sign(payload).pipe(
    Effect.mapError(
      (cause) =>
        new BotSwitchGrantSignError({
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
    ),
  );
  return `${payload}.${signature}`;
});

export type BotSwitchGrantVerification =
  | { readonly ok: true; readonly grant: BotSwitchGrant }
  | { readonly ok: false; readonly reason: string };

export const verifyBotSwitchGrant = (input: {
  readonly token: string | undefined;
  readonly publicKey: string | undefined;
  readonly expected: {
    readonly purpose: BotSwitchGrantPurpose;
    readonly issuer: string;
    readonly targetMachineId: string;
    readonly botId: string;
    readonly epoch: number;
    readonly switchId?: string;
    readonly commandId?: string;
    readonly textSha256?: string;
  };
  readonly nowMs: number;
}): BotSwitchGrantVerification => {
  const token = input.token;
  if (token === undefined || token.trim().length === 0) {
    return { ok: false, reason: "grant_missing" };
  }
  if (input.publicKey === undefined) {
    return { ok: false, reason: "grant_key_missing" };
  }
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) {
    return { ok: false, reason: "grant_malformed" };
  }
  if (!PeerGrantKey.verifyEnvironmentGrantSignature(input.publicKey, payload, signature)) {
    return { ok: false, reason: "grant_signature_invalid" };
  }
  const text = decodeBase64Url(payload);
  if (text === null) return { ok: false, reason: "grant_malformed" };
  const decoded = decodeGrant(text);
  if (decoded._tag === "None") return { ok: false, reason: "grant_malformed" };
  const grant = decoded.value;
  if (grant.expiresAt <= input.nowMs) return { ok: false, reason: "grant_expired" };
  const expected = input.expected;
  if (
    grant.purpose !== expected.purpose ||
    grant.issuer !== expected.issuer ||
    grant.targetMachineId !== expected.targetMachineId ||
    grant.botId !== expected.botId ||
    grant.epoch !== expected.epoch ||
    grant.switchId.trim().length === 0
  ) {
    return { ok: false, reason: "grant_scope_mismatch" };
  }
  if (expected.switchId !== undefined && grant.switchId !== expected.switchId) {
    return { ok: false, reason: "grant_scope_mismatch" };
  }
  if (expected.commandId !== undefined && grant.commandId !== expected.commandId) {
    return { ok: false, reason: "grant_scope_mismatch" };
  }
  if (expected.textSha256 !== undefined && grant.textSha256 !== expected.textSha256) {
    return { ok: false, reason: "grant_scope_mismatch" };
  }
  return { ok: true, grant };
};
