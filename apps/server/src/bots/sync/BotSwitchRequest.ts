import * as Schema from "effect/Schema";

/**
 * The cross-machine bot-switch protocol version. Requests are unsigned structured execution
 * requests: origin is proven by the authenticated peer-link session whose `penv` claim must equal
 * the request's `issuer`. A peer speaking another version is refused with a specific message
 * instead of a generic auth failure; there is no signed compatibility path.
 */
export const BOT_SWITCH_REQUEST_VERSION = 2;

/**
 * The synthetic switch a worker stop carries when the bot has no active coordinator switch. A
 * receiver authorizes it only for the worker thread it names, never as a general switch.
 */
export const BOT_WORKER_STOP_SWITCH_ID = "worker-stop";

/** Command ids of owner-initiated worker stops; a thread-scoped run-status scan carries it too. */
export const BOT_WORKER_STOP_COMMAND_PREFIX = "bot-worker-stop:";

export const BotSwitchRequestPurpose = Schema.Literals([
  "transfer-snapshot",
  "execute-turn",
  "revoke",
  "home-write",
  "home-mcp",
  "ensure-chat",
  "run-status",
  "interrupt-run",
  "provision-worker",
]);
export type BotSwitchRequestPurpose = typeof BotSwitchRequestPurpose.Type;

export const BotSwitchRequest = Schema.Struct({
  v: Schema.Literal(BOT_SWITCH_REQUEST_VERSION),
  purpose: BotSwitchRequestPurpose,
  issuer: Schema.String,
  targetMachineId: Schema.String,
  botId: Schema.String,
  epoch: Schema.Int,
  switchId: Schema.String,
  /** Epoch milliseconds after which the receiver must refuse the request. */
  expiresAt: Schema.Number,
  commandId: Schema.optionalKey(Schema.String),
  textSha256: Schema.optionalKey(Schema.String),
  /** The exact thread the request is about, so a routed request cannot be replayed elsewhere. */
  threadId: Schema.optionalKey(Schema.String),
  /** The exact native run the request is about (interrupt-run). */
  runId: Schema.optionalKey(Schema.String),
});
export type BotSwitchRequest = typeof BotSwitchRequest.Type;

const decodeRequest = Schema.decodeUnknownOption(BotSwitchRequest);

export const makeBotSwitchRequest = (fields: {
  readonly purpose: BotSwitchRequestPurpose;
  readonly issuer: string;
  readonly targetMachineId: string;
  readonly botId: string;
  readonly epoch: number;
  readonly switchId: string;
  readonly expiresAt: number;
  readonly commandId?: string;
  readonly textSha256?: string;
  readonly threadId?: string;
  readonly runId?: string;
}): BotSwitchRequest => ({
  v: BOT_SWITCH_REQUEST_VERSION,
  purpose: fields.purpose,
  issuer: fields.issuer,
  targetMachineId: fields.targetMachineId,
  botId: fields.botId,
  epoch: fields.epoch,
  switchId: fields.switchId,
  expiresAt: fields.expiresAt,
  ...(fields.commandId === undefined ? {} : { commandId: fields.commandId }),
  ...(fields.textSha256 === undefined ? {} : { textSha256: fields.textSha256 }),
  ...(fields.threadId === undefined ? {} : { threadId: fields.threadId }),
  ...(fields.runId === undefined ? {} : { runId: fields.runId }),
});

export type BotSwitchRequestRejectionCode =
  | "protocol_version_mismatch"
  | "request_invalid"
  | "issuer_mismatch"
  | "request_expired"
  | "request_scope_mismatch";

export type BotSwitchRequestVerification =
  | { readonly ok: true; readonly request: BotSwitchRequest }
  | {
      readonly ok: false;
      readonly code: BotSwitchRequestRejectionCode;
      readonly message: string;
    };

/**
 * Checks one structured execution request: protocol version, origin from the link session's
 * `penv` claim, expiry, and the route's scope against the request body's own fields.
 */
export const verifyBotSwitchRequest = (input: {
  readonly raw: unknown;
  readonly sessionIssuer: string | undefined;
  readonly expected: {
    readonly purpose: BotSwitchRequestPurpose;
    readonly targetMachineId: string;
    readonly botId: string;
    readonly epoch: number;
    readonly switchId?: string;
    readonly commandId?: string;
    readonly textSha256?: string;
    readonly threadId?: string;
    readonly runId?: string;
  };
  readonly nowMs: number;
}): BotSwitchRequestVerification => {
  const raw = input.raw;
  if (raw === undefined || raw === null) {
    return {
      ok: false,
      code: "request_invalid",
      message: "This route needs a structured bot-switch execution request.",
    };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const version = (raw as Record<string, unknown>)["v"];
    if (version !== BOT_SWITCH_REQUEST_VERSION) {
      return {
        ok: false,
        code: "protocol_version_mismatch",
        message: `This machine accepts bot-switch protocol v${BOT_SWITCH_REQUEST_VERSION}, but the other machine sent v${String(version)}. Update both machines to the same Chaos Code version.`,
      };
    }
  }
  const decoded = decodeRequest(raw);
  if (decoded._tag === "None") {
    return {
      ok: false,
      code: "request_invalid",
      message: "The structured bot-switch execution request is malformed.",
    };
  }
  const request = decoded.value;
  if (input.sessionIssuer === undefined) {
    return {
      ok: false,
      code: "issuer_mismatch",
      message:
        "This peer link session carries no recorded environment id, so it cannot prove a request's origin. Link that machine again with a new pairing code.",
    };
  }
  if (request.issuer !== input.sessionIssuer) {
    return {
      ok: false,
      code: "issuer_mismatch",
      message: `The request claims to come from ${request.issuer}, but this peer link session belongs to ${input.sessionIssuer}. If that machine was reinstalled or its environment id changed, link it again with a new pairing code.`,
    };
  }
  if (request.expiresAt <= input.nowMs) {
    return {
      ok: false,
      code: "request_expired",
      message: "The structured bot-switch execution request has expired.",
    };
  }
  const expected = input.expected;
  if (
    request.purpose !== expected.purpose ||
    request.targetMachineId !== expected.targetMachineId ||
    request.botId !== expected.botId ||
    request.epoch !== expected.epoch ||
    request.switchId.trim().length === 0
  ) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request does not match this operation's scope.",
    };
  }
  if (expected.switchId !== undefined && request.switchId !== expected.switchId) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request names another switch.",
    };
  }
  if (expected.commandId !== undefined && request.commandId !== expected.commandId) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request names another command.",
    };
  }
  if (expected.textSha256 !== undefined && request.textSha256 !== expected.textSha256) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request names another text digest.",
    };
  }
  if (expected.threadId !== undefined && request.threadId !== expected.threadId) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request names another thread.",
    };
  }
  if (expected.runId !== undefined && request.runId !== expected.runId) {
    return {
      ok: false,
      code: "request_scope_mismatch",
      message: "The structured bot-switch execution request names another run.",
    };
  }
  return { ok: true, request };
};
