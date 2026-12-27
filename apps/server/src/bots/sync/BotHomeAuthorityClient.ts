import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as PeerLinks from "../../peer/PeerLinks.ts";
import { BOT_SWITCH_PEER_MAX_BODY_BYTES } from "./BotCoordinatorSwitch.ts";
import * as BotHomeWriteIntentDelivery from "./BotHomeWriteIntentDelivery.ts";
import {
  BOT_SWITCH_ENSURE_CHAT_PATH,
  BOT_SWITCH_HOME_MCP_PATH,
  BOT_SWITCH_PROVISION_WORKER_PATH,
  BotSwitchPeerEnsureChatResultSchema,
  BotSwitchPeerHomeMcpResultSchema,
  BotSwitchPeerProvisionWorkerResultSchema,
  BotSwitchPeerError,
  type BotSwitchPeerEnsureChatInput,
  type BotSwitchPeerEnsureChatResult,
  type BotSwitchPeerHomeMcpInput,
  type BotSwitchPeerHomeMcpResult,
  type BotSwitchPeerProvisionWorkerResult,
} from "./BotHomeSnapshot.ts";
import * as BotSwitchRequest from "./BotSwitchRequest.ts";

export { BotHomeMcpOperationSchema, type BotHomeMcpOperation } from "./BotHomeSnapshot.ts";

export type RemoteHomePeerContext =
  | { readonly kind: "local" }
  | { readonly kind: "unmigrated" }
  | {
      readonly kind: "remote";
      readonly homeMachineId: string;
      readonly activeEpoch: number;
      readonly activeSwitchId: string | null;
    };

/**
 * Where this bot's Home authority lives, from the executor's point of view. Absent authority and a
 * NULL/self home mean local; a store missing the authority column is unmigrated and must fail
 * closed; another machine means calls are forwarded to Home over the peer link.
 */
export const resolveRemoteHomePeerContext = Effect.fn(
  "BotHomeAuthorityClient.resolveRemoteHomePeerContext",
)(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly localMachineId: string },
): Effect.fn.Return<RemoteHomePeerContext, SqlError.SqlError> {
  const authority = yield* BotHomeWriteIntentDelivery.readHomeAuthorityWithSql(sql, {
    botId: input.botId,
    localMachineId: input.localMachineId,
  });
  if (authority === null) return { kind: "local" };
  if (authority.unmigrated) return { kind: "unmigrated" };
  if (authority.homeMachineId === null || authority.homeMachineId === input.localMachineId) {
    return { kind: "local" };
  }
  return {
    kind: "remote",
    homeMachineId: authority.homeMachineId,
    activeEpoch: authority.activeEpoch,
    activeSwitchId: authority.activeSwitchId,
  };
});

export interface ForwardHomeMcpToHomeInput extends BotSwitchPeerHomeMcpInput {
  readonly localMachineId: string;
  readonly homeMachineId: string;
}

export interface EnsureRemoteChatOnPeerInput extends BotSwitchPeerEnsureChatInput {
  readonly localMachineId: string;
  readonly targetMachineId: string;
}

export interface ProvisionRemoteWorkerOnPeerInput {
  readonly localMachineId: string;
  readonly targetMachineId: string;
  readonly botId: string;
  readonly epoch: number;
  readonly switchId: string;
  readonly threadId: string;
  readonly bindingId: string;
  readonly controlVersion: number;
}

export interface BotHomeAuthorityClientOptions {
  /** Test seam; production resolves the peer link service from the Effect context. */
  readonly peerLinks?: Pick<PeerLinks.PeerLinks["Service"], "resolve">;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

const PEER_REQUEST_TIMEOUT_MS = 30_000;
const PEER_REQUEST_TTL_MS = 2 * 60_000;

const peerErrorMessageOf = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return String(cause);
};

const truncatePeerText = (text: string, limit = 300): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}...`;

const joinPeerUrl = (baseUrl: string, path: string): string =>
  `${baseUrl.replace(/\/+$/, "")}${path}`;

const encodePeerJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const PeerErrorPayloadSchema = Schema.Struct({
  error: Schema.String,
});
const decodePeerErrorPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(PeerErrorPayloadSchema),
);
const decodeHomeMcpResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotSwitchPeerHomeMcpResultSchema),
);
const decodeEnsureChatResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotSwitchPeerEnsureChatResultSchema),
);
const decodeProvisionWorkerResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(BotSwitchPeerProvisionWorkerResultSchema),
);

const readBoundedPeerResponse = (input: {
  readonly response: Response;
  readonly machineId: string;
  readonly operation: string;
}): Effect.Effect<string, BotSwitchPeerError> =>
  Effect.tryPromise({
    try: async () => {
      const { response } = input;
      const declared = response.headers.get("content-length");
      if (declared !== null) {
        const declaredBytes = Number(declared);
        if (Number.isFinite(declaredBytes) && declaredBytes > BOT_SWITCH_PEER_MAX_BODY_BYTES) {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(`response exceeds ${BOT_SWITCH_PEER_MAX_BODY_BYTES} bytes`);
        }
      }
      if (response.body === null) return "";
      const reader = response.body.getReader();
      const chunks: Array<Uint8Array> = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > BOT_SWITCH_PEER_MAX_BODY_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`response exceeds ${BOT_SWITCH_PEER_MAX_BODY_BYTES} bytes`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(bytes);
    },
    catch: (cause) =>
      new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: `Response could not be read: ${truncatePeerText(peerErrorMessageOf(cause))}`,
        code: "response_unreadable",
      }),
  });

const postBotSwitchPeerJson = Effect.fnUntraced(function* <A>(input: {
  readonly url: string;
  readonly token: string;
  readonly machineId: string;
  readonly operation: string;
  readonly payload: unknown;
  readonly decode: (text: string) => Option.Option<A>;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
}) {
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      input.fetchImpl(input.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.token}`,
        },
        body: encodePeerJson(input.payload),
        // Never let a peer redirect carry the body and bearer token to another host.
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(input.timeoutMs)]),
      }),
    catch: (cause) => {
      const name = cause instanceof Error ? cause.name : "";
      const isTimeout = name === "TimeoutError" || name === "AbortError";
      return new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: `${isTimeout ? "Request timed out" : "Request failed"}: ${truncatePeerText(peerErrorMessageOf(cause))}`,
        code: isTimeout ? "timeout" : "unreachable",
      });
    },
  });
  const text = yield* readBoundedPeerResponse({
    response,
    machineId: input.machineId,
    operation: input.operation,
  });
  if (response.status >= 300 && response.status < 400) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `Target answered with a redirect HTTP ${response.status}; peer requests never follow redirects.`,
      code: "redirect_refused",
    });
  }
  if (!response.ok) {
    const errorCode = decodePeerErrorPayload(text);
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `Target answered HTTP ${response.status}: ${truncatePeerText(text)}`,
      code: Option.isSome(errorCode) ? errorCode.value.error : `http_${response.status}`,
    });
  }
  const decoded = input.decode(text);
  if (Option.isNone(decoded)) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: "Target answered with a malformed body.",
      code: "malformed_response",
    });
  }
  return decoded.value;
});

const resolvePeerForTarget = Effect.fnUntraced(function* (input: {
  readonly peerLinks: Pick<PeerLinks.PeerLinks["Service"], "resolve"> | undefined;
  readonly targetMachineId: string;
  readonly operation: string;
}): Effect.fn.Return<PeerLinks.ResolvedPeerLink, BotSwitchPeerError> {
  if (input.peerLinks === undefined) {
    return yield* new BotSwitchPeerError({
      machineId: input.targetMachineId,
      operation: input.operation,
      reason: `no peer link service is available to reach ${input.targetMachineId}`,
      code: "no_peer_links",
    });
  }
  return yield* input.peerLinks.resolve(EnvironmentId.make(input.targetMachineId)).pipe(
    Effect.mapError(
      (cause) =>
        new BotSwitchPeerError({
          machineId: input.targetMachineId,
          operation: input.operation,
          reason: `no usable peer link to ${input.targetMachineId}: ${truncatePeerText(peerErrorMessageOf(cause))}`,
          code: "no_peer_link",
        }),
    ),
  );
});

/**
 * Forwards one Home-authoritative MCP operation to Home over the authenticated peer link. An HTTP
 * 200 domain refusal `{ ok: false, code, message }` is returned as-is so callers preserve the exact
 * MCP error code and message instead of conflating it with an HTTP or peer transport failure.
 * Unreachable, non-2xx, redirected, oversized or malformed answers fail with `BotSwitchPeerError`.
 */
export const forwardHomeMcpToHome = Effect.fn("BotHomeAuthorityClient.forwardHomeMcpToHome")(
  function* (
    input: ForwardHomeMcpToHomeInput,
    options: BotHomeAuthorityClientOptions = {},
  ): Effect.fn.Return<BotSwitchPeerHomeMcpResult, BotSwitchPeerError> {
    const operation = "forwardHomeMcpToHome";
    const peerLinks =
      options.peerLinks ?? Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks.PeerLinks));
    const peer = yield* resolvePeerForTarget({
      peerLinks,
      targetMachineId: input.homeMachineId,
      operation,
    });
    const now = yield* DateTime.now;
    const request = BotSwitchRequest.makeBotSwitchRequest({
      purpose: "home-mcp",
      issuer: input.localMachineId,
      targetMachineId: input.homeMachineId,
      botId: input.botId,
      epoch: input.epoch,
      switchId: input.switchId,
      expiresAt: DateTime.toEpochMillis(now) + PEER_REQUEST_TTL_MS,
    });
    return yield* postBotSwitchPeerJson({
      url: joinPeerUrl(peer.url, BOT_SWITCH_HOME_MCP_PATH),
      token: peer.token,
      machineId: input.homeMachineId,
      operation,
      payload: {
        targetMachineId: input.homeMachineId,
        botId: input.botId,
        epoch: input.epoch,
        switchId: input.switchId,
        operation: input.operation,
        mode: input.mode,
        roleKind: input.roleKind,
        ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
        ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
        environmentId: input.environmentId,
        threadId: input.threadId,
        callerNamespace: input.callerNamespace,
        payload: input.payload === undefined ? null : input.payload,
        request,
      },
      decode: decodeHomeMcpResult,
      fetchImpl: options.fetchImpl ?? peer.fetchImpl,
      timeoutMs: options.timeoutMs ?? PEER_REQUEST_TIMEOUT_MS,
    });
  },
);

/**
 * Asks another machine to ensure one logical chat has a ready local thread. The answer must name
 * the exact requested chat and target environment with a non-empty thread, or the call fails
 * closed rather than handing the caller an unverified binding.
 */
export const ensureRemoteChatOnPeer = Effect.fn("BotHomeAuthorityClient.ensureRemoteChatOnPeer")(
  function* (
    input: EnsureRemoteChatOnPeerInput,
    options: BotHomeAuthorityClientOptions = {},
  ): Effect.fn.Return<BotSwitchPeerEnsureChatResult, BotSwitchPeerError> {
    const operation = "ensureRemoteChatOnPeer";
    const peerLinks =
      options.peerLinks ?? Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks.PeerLinks));
    const peer = yield* resolvePeerForTarget({
      peerLinks,
      targetMachineId: input.targetMachineId,
      operation,
    });
    const now = yield* DateTime.now;
    const request = BotSwitchRequest.makeBotSwitchRequest({
      purpose: "ensure-chat",
      issuer: input.localMachineId,
      targetMachineId: input.targetMachineId,
      botId: input.botId,
      epoch: input.expectedEpoch,
      switchId: input.switchId,
      expiresAt: DateTime.toEpochMillis(now) + PEER_REQUEST_TTL_MS,
    });
    const result = yield* postBotSwitchPeerJson({
      url: joinPeerUrl(peer.url, BOT_SWITCH_ENSURE_CHAT_PATH),
      token: peer.token,
      machineId: input.targetMachineId,
      operation,
      payload: {
        targetMachineId: input.targetMachineId,
        botId: input.botId,
        chatId: input.chatId,
        chatKind: input.chatKind,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        generation: input.generation,
        ...(input.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
        ...(input.interactionMode === undefined ? {} : { interactionMode: input.interactionMode }),
        expectedEpoch: input.expectedEpoch,
        switchId: input.switchId,
        request,
      },
      decode: decodeEnsureChatResult,
      fetchImpl: options.fetchImpl ?? peer.fetchImpl,
      timeoutMs: options.timeoutMs ?? PEER_REQUEST_TIMEOUT_MS,
    });
    if (result.environmentId !== input.targetMachineId) {
      return yield* new BotSwitchPeerError({
        machineId: input.targetMachineId,
        operation,
        reason: `Target answered ensure-chat for environment ${result.environmentId}, not ${input.targetMachineId}.`,
        code: "environment_mismatch",
      });
    }
    if (result.threadId.trim().length === 0) {
      return yield* new BotSwitchPeerError({
        machineId: input.targetMachineId,
        operation,
        reason: "Target answered ensure-chat with an empty thread id.",
        code: "invalid_thread_id",
      });
    }
    if (result.chatId.trim().length === 0 || result.chatId !== input.chatId) {
      return yield* new BotSwitchPeerError({
        machineId: input.targetMachineId,
        operation,
        reason: `Target answered ensure-chat for chat ${result.chatId}, not ${input.chatId}.`,
        code: "chat_id_mismatch",
      });
    }
    return result;
  },
);

/**
 * Asks the machine that launched a worker to record the bot-managed thread control and work
 * session binding before its first turn runs, so its first bot tool call can resolve and report.
 * The answer must echo the exact provisioning scope or it fails closed.
 */
export const provisionRemoteWorkerOnPeer = Effect.fn(
  "BotHomeAuthorityClient.provisionRemoteWorkerOnPeer",
)(function* (
  input: ProvisionRemoteWorkerOnPeerInput,
  options: BotHomeAuthorityClientOptions = {},
): Effect.fn.Return<BotSwitchPeerProvisionWorkerResult, BotSwitchPeerError> {
  const operation = "provisionRemoteWorkerOnPeer";
  const peerLinks =
    options.peerLinks ?? Option.getOrUndefined(yield* Effect.serviceOption(PeerLinks.PeerLinks));
  const peer = yield* resolvePeerForTarget({
    peerLinks,
    targetMachineId: input.targetMachineId,
    operation,
  });
  const now = yield* DateTime.now;
  const request = BotSwitchRequest.makeBotSwitchRequest({
    purpose: "provision-worker",
    issuer: input.localMachineId,
    targetMachineId: input.targetMachineId,
    botId: input.botId,
    epoch: input.epoch,
    switchId: input.switchId,
    expiresAt: DateTime.toEpochMillis(now) + PEER_REQUEST_TTL_MS,
    threadId: input.threadId,
  });
  const result = yield* postBotSwitchPeerJson({
    url: joinPeerUrl(peer.url, BOT_SWITCH_PROVISION_WORKER_PATH),
    token: peer.token,
    machineId: input.targetMachineId,
    operation,
    payload: {
      targetMachineId: input.targetMachineId,
      botId: input.botId,
      switchId: input.switchId,
      epoch: input.epoch,
      threadId: input.threadId,
      bindingId: input.bindingId,
      controlVersion: input.controlVersion,
      request,
    },
    decode: decodeProvisionWorkerResult,
    fetchImpl: options.fetchImpl ?? peer.fetchImpl,
    timeoutMs: options.timeoutMs ?? PEER_REQUEST_TIMEOUT_MS,
  });
  if (
    result.machineId !== input.targetMachineId ||
    result.botId !== input.botId ||
    result.threadId !== input.threadId ||
    result.bindingId !== input.bindingId ||
    result.controlVersion !== input.controlVersion ||
    result.homeMachineId !== input.localMachineId
  ) {
    return yield* new BotSwitchPeerError({
      machineId: input.targetMachineId,
      operation,
      reason: `Target answered provision-worker for ${result.machineId}/${result.botId}/${result.threadId} binding ${result.bindingId}@${result.controlVersion} home ${result.homeMachineId}, not the requested scope.`,
      code: "provision_scope_mismatch",
    });
  }
  return result;
});
