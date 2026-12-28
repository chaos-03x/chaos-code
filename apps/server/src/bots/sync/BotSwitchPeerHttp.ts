import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { CommandId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import {
  BOT_WORKER_STOP_COMMAND_PREFIX,
  BOT_WORKER_STOP_SWITCH_ID,
  verifyBotSwitchRequest,
  type BotSwitchRequestPurpose,
} from "./BotSwitchRequest.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import { BotMaintenanceGate, type BotMaintenanceGateShape } from "../core/BotMaintenanceGate.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotTurnRunner from "../execution/BotTurnRunner.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { BotModelPreferences } from "../store/BotModelPreferences.ts";
import { classifyLocalHomeWriter } from "../store/BotHomeWriterGuard.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import { materializeBotTurnTarget } from "../domain/botTurnTarget.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  BOT_SWITCH_PEER_MAX_BODY_BYTES,
  BOT_SWITCH_TURN_SOURCES,
  botSwitchTurnSourceFromCommandId,
  makeCoordinatorConfirmation,
  type BotSwitchTurnSource,
  type CoordinatorConfirmationRequest,
} from "./BotCoordinatorSwitch.ts";
import {
  BOT_SWITCH_ABORT_PATH,
  BOT_SWITCH_COMMIT_PATH,
  BOT_SWITCH_CONFIRM_COORDINATOR_PATH,
  BOT_SWITCH_DEMOTE_SCHEDULES_PATH,
  BOT_SWITCH_ENSURE_CHAT_PATH,
  BOT_SWITCH_EXECUTE_TURN_PATH,
  BOT_SWITCH_HOME_MCP_PATH,
  BOT_SWITCH_HOME_WRITE_PATH,
  BOT_SWITCH_INTERRUPT_RUN_PATH,
  BOT_SWITCH_PROVISION_WORKER_PATH,
  BOT_SWITCH_RUN_STATUS_PATH,
  BOT_SWITCH_PROBE_PATH,
  BOT_SWITCH_RENEW_LEASE_PATH,
  BOT_SWITCH_RESTORE_SCHEDULES_PATH,
  BOT_SWITCH_REVOKE_PATH,
  BOT_SWITCH_TRANSFER_PATH,
  BotSwitchPeerError,
  decodeBotSwitchTransferWait,
  decodeSnapshotBlobPayload,
  decodeTransferredBotMemoryState,
  isBotSwitchPeerIdSafe,
  sha256Hex,
  validateBotHomePath,
  type BotSwitchAuthenticatedPeer,
  type BotSwitchPeerAbortLocalCoordinatorInput,
  type BotSwitchPeerAbortLocalCoordinatorResult,
  type BotSwitchPeerActivateLocalCoordinatorInput,
  type BotSwitchPeerActivateLocalCoordinatorResult,
  type BotSwitchPeerCommitLocalCoordinatorInput,
  type BotSwitchPeerCommitLocalCoordinatorResult,
  type BotSwitchPeerConfirmCoordinatorInput,
  type BotSwitchPeerConfirmCoordinatorResult,
  type BotSwitchPeerDemoteSchedulesResult,
  type BotSwitchPeerEnsureChatInput,
  type BotSwitchPeerEnsureChatResult,
  type BotSwitchPeerExecuteLocalTurnInput,
  type BotSwitchPeerExecuteLocalTurnOutput,
  type BotSwitchPeerHomeMcpInput,
  type BotSwitchPeerHomeMcpResult,
  type BotSwitchPeerHomeWriteIntentInput,
  type BotSwitchPeerHomeWriteIntentResult,
  type BotSwitchPeerInterruptRunInput,
  type BotSwitchPeerInterruptRunOutput,
  type BotSwitchPeerRunStatusInput,
  type BotSwitchPeerRunStatusOutput,
  type BotSwitchPeerHttpHandler,
  type BotSwitchPeerPrepareLocalCoordinatorInput,
  type BotSwitchPeerPrepareLocalCoordinatorResult,
  type BotSwitchPeerPreparePrecheckInput,
  type BotSwitchPeerProbeCapabilities,
  type BotSwitchPeerProbeInput,
  type BotSwitchPeerProvisionWorkerInput,
  type BotSwitchPeerProvisionWorkerResult,
  type BotSwitchPeerRenewLocalCoordinatorLeaseInput,
  type BotSwitchPeerRenewLocalCoordinatorLeaseResult,
  type BotSwitchPeerResolvedModelSelection,
  type BotSwitchPeerSourceSchedulesInput,
  createBotSwitchPeerHttpHandler,
} from "./BotHomeSnapshot.ts";

/**
 * The largest body a peer may send: a 50 MiB bundle of UTF-8 or base64 blobs plus its manifest,
 * with room for JSON escaping. Anything larger is refused before it is parsed.
 */
export { BOT_SWITCH_PEER_MAX_BODY_BYTES };

const NO_STORE = { "cache-control": "no-store" };

const asRuntimeMode = (value: string | undefined): RuntimeMode | undefined =>
  value === "approval-required" ||
  value === "auto-accept-edits" ||
  value === "auto" ||
  value === "full-access"
    ? value
    : undefined;

const asProviderInteractionMode = (
  value: string | undefined,
): ProviderInteractionMode | undefined =>
  value === "default" || value === "plan" ? value : undefined;

const isProactiveChatMetadata = (metadata: Readonly<Record<string, unknown>>): boolean =>
  metadata["proactiveKind"] !== undefined ||
  metadata["sessionMode"] === "look_around" ||
  metadata["sessionMode"] === "tidy_up";

const refusal = (status: number, error: string, message?: string) =>
  HttpServerResponse.jsonUnsafe(message === undefined ? { error } : { error, message }, {
    status,
    headers: NO_STORE,
  });

/**
 * Admits a peer link's session on a bot switch endpoint, as `/mcp` and the linked-thread routes
 * do: no browser origin, the link's own bearer, and no managed policy turning links off here.
 * Mutating routes default to requiring an operate-capable session that carries the peer's
 * environment id (`penv`), which proves the origin of its structured execution requests.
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
  if (options.requireIdentity !== false && client.value.peerEnvironmentId === undefined) {
    return refusal(403, "peer_identity_required");
  }
  return {
    sessionId: String(client.value.sessionId),
    label: client.value.label,
    ...(client.value.peerEnvironmentId === undefined
      ? {}
      : { peerEnvironmentId: String(client.value.peerEnvironmentId) }),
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
    readonly requestPurpose?: BotSwitchRequestPurpose;
    /** Authorizes a worker-stop request against this machine's bot state. */
    readonly authorizeWorkerStop?: (input: {
      readonly botId: string;
      readonly threadId: string;
      readonly issuer: string;
    }) => Effect.Effect<boolean>;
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
      let verifiedRequest: BotSwitchPeerHttpRequestVerification | undefined;
      if (policy.requestPurpose !== undefined) {
        const requestCheck = yield* verifyExecutionRequest({
          purpose: policy.requestPurpose,
          body: body.value,
          peer: admitted,
        });
        if (HttpServerResponse.isHttpServerResponse(requestCheck)) return requestCheck;
        verifiedRequest = requestCheck;
      }
      let workerStopScope: BotWorkerStopScope | undefined;
      if (
        verifiedRequest !== undefined &&
        (verifiedRequest.purpose === "run-status" || verifiedRequest.purpose === "interrupt-run") &&
        isWorkerStopRequest(verifiedRequest) &&
        verifiedRequest.threadId !== undefined
      ) {
        if (policy.authorizeWorkerStop === undefined) {
          return refusal(403, "worker_stop_unauthorized");
        }
        const authorized = yield* policy.authorizeWorkerStop({
          botId: verifiedRequest.botId,
          threadId: verifiedRequest.threadId,
          issuer: verifiedRequest.issuer,
        });
        if (!authorized) {
          return refusal(
            403,
            "worker_stop_unauthorized",
            "The bot is not homed on this issuer and this thread is not bot-managed here.",
          );
        }
        workerStopScope = {
          botId: verifiedRequest.botId,
          threadId: verifiedRequest.threadId,
        };
      }
      const handled = handler({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: body.value,
        authenticatedPeer: admitted,
        ...(verifiedRequest === undefined ? {} : { verifiedRequest }),
      });
      const answer = yield* workerStopScope === undefined
        ? handled
        : handled.pipe(Effect.provideService(BotWorkerStopAuthorization, workerStopScope));
      return HttpServerResponse.jsonUnsafe(answer.body, {
        status: answer.status,
        headers: NO_STORE,
      });
    }),
  );

type BotSwitchPeerHttpRequestVerification = {
  readonly purpose: BotSwitchRequestPurpose;
  readonly switchId: string;
  readonly issuer: string;
  readonly expiresAt: number;
  /** The verified request's epoch, carried so a run-scoped route is bound to one generation. */
  readonly epoch: number;
  /** The verified request's bot and, for run-scoped routes, the thread and command it names. */
  readonly botId: string;
  readonly threadId?: string | undefined;
  readonly commandId?: string | undefined;
};

/** The worker-stop authorization carried into the handler for the one request it covers. */
interface BotWorkerStopScope {
  readonly botId: string;
  readonly threadId: string;
}

/**
 * Only a worker stop may authorize its own request without a coordinator switch; the receiving
 * route checks the named thread or the bot's recorded home before accepting it.
 */
class BotWorkerStopAuthorization extends Context.Service<
  BotWorkerStopAuthorization,
  BotWorkerStopScope
>()("t3/bots/sync/BotSwitchPeerHttp/BotWorkerStopAuthorization") {}

const isWorkerStopRequest = (request: {
  readonly switchId: string;
  readonly commandId?: string | undefined;
}): boolean =>
  request.switchId === BOT_WORKER_STOP_SWITCH_ID ||
  (request.commandId?.startsWith(BOT_WORKER_STOP_COMMAND_PREFIX) ?? false);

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

const verifyExecutionRequest = Effect.fn("BotSwitchPeerHttp.verifyExecutionRequest")(
  function* (input: {
    readonly purpose: BotSwitchRequestPurpose;
    readonly body: string;
    readonly peer: BotSwitchAuthenticatedPeer;
  }): Effect.fn.Return<
    BotSwitchPeerHttpRequestVerification | HttpServerResponse.HttpServerResponse
  > {
    const record = parseBodyRecord(input.body);
    if (record === null) return refusal(400, "invalid_request");
    const rawRequest = record["request"];
    if (rawRequest === undefined && typeof record["grant"] === "string") {
      // Old peers still send a signed grant token; refuse it with a version-specific message.
      return refusal(
        409,
        "protocol_version_mismatch",
        "The other machine still sends signed bot-switch grants (protocol v1). Update both machines to the same Chaos version; signed grants are no longer accepted.",
      );
    }
    if (rawRequest === undefined) {
      return refusal(
        400,
        "invalid_request",
        "This route needs a structured bot-switch execution request.",
      );
    }
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const reject = (
      verified: Extract<ReturnType<typeof verifyBotSwitchRequest>, { readonly ok: false }>,
    ) =>
      refusal(
        verified.code === "protocol_version_mismatch"
          ? 409
          : verified.code === "request_invalid"
            ? 400
            : 403,
        verified.code,
        verified.message,
      );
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
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch: expectedNewEpoch,
          switchId,
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
          }
        : reject(verified);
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
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch: expectedEpoch,
          commandId,
          textSha256: sha256Hex(new TextEncoder().encode(text)),
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
          }
        : reject(verified);
    }
    if (input.purpose === "home-write") {
      const botId = bodyString(record, "botId");
      const targetMachineId = bodyString(record, "targetMachineId");
      const switchId = bodyString(record, "switchId");
      const clientRequestId = bodyString(record, "clientRequestId");
      const content = typeof record["content"] === "string" ? record["content"] : null;
      const executionEpoch = bodyInteger(record, "executionEpoch");
      if (
        botId === null ||
        targetMachineId === null ||
        switchId === null ||
        clientRequestId === null ||
        content === null ||
        executionEpoch === null
      ) {
        return refusal(400, "invalid_request");
      }
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch: executionEpoch,
          switchId,
          commandId: clientRequestId,
          textSha256: sha256Hex(new TextEncoder().encode(content)),
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
          }
        : reject(verified);
    }
    if (input.purpose === "home-mcp") {
      const botId = bodyString(record, "botId");
      const targetMachineId = bodyString(record, "targetMachineId");
      const switchId = bodyString(record, "switchId");
      const epoch = bodyInteger(record, "epoch");
      const environmentId = bodyString(record, "environmentId");
      if (
        botId === null ||
        targetMachineId === null ||
        switchId === null ||
        epoch === null ||
        environmentId === null
      ) {
        return refusal(400, "invalid_request");
      }
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch,
          switchId,
        },
        nowMs,
      });
      if (!verified.ok) return reject(verified);
      if (environmentId !== verified.request.issuer) {
        return refusal(
          403,
          "request_invalid",
          "The home-mcp environment does not match the verified request issuer.",
        );
      }
      return {
        purpose: input.purpose,
        botId,
        switchId: verified.request.switchId,
        issuer: verified.request.issuer,
        expiresAt: verified.request.expiresAt,
        epoch: verified.request.epoch,
      };
    }
    if (input.purpose === "provision-worker") {
      const botId = bodyString(record, "botId");
      const targetMachineId = bodyString(record, "targetMachineId");
      const switchId = bodyString(record, "switchId");
      const threadId = bodyString(record, "threadId");
      const bindingId = bodyString(record, "bindingId");
      const epoch = bodyInteger(record, "epoch");
      const controlVersion = bodyInteger(record, "controlVersion");
      if (
        botId === null ||
        targetMachineId === null ||
        switchId === null ||
        threadId === null ||
        bindingId === null ||
        epoch === null ||
        controlVersion === null ||
        controlVersion < 0 ||
        !isBotSwitchPeerIdSafe(threadId) ||
        !isBotSwitchPeerIdSafe(bindingId)
      ) {
        return refusal(400, "invalid_request");
      }
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch,
          switchId,
          threadId,
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
            threadId,
          }
        : reject(verified);
    }
    if (input.purpose === "ensure-chat") {
      const botId = bodyString(record, "botId");
      const targetMachineId = bodyString(record, "targetMachineId");
      const switchId = bodyString(record, "switchId");
      const expectedEpoch = bodyInteger(record, "expectedEpoch");
      if (
        botId === null ||
        targetMachineId === null ||
        switchId === null ||
        expectedEpoch === null
      ) {
        return refusal(400, "invalid_request");
      }
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch: expectedEpoch,
          switchId,
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
          }
        : reject(verified);
    }
    if (input.purpose === "run-status" || input.purpose === "interrupt-run") {
      const botId = bodyString(record, "botId");
      const targetMachineId = bodyString(record, "targetMachineId");
      const commandId = bodyString(record, "commandId");
      const threadId = bodyString(record, "threadId");
      const expectedEpoch = bodyInteger(record, "expectedEpoch");
      const switchId = bodyString(record, "switchId");
      const runId = bodyString(record, "runId");
      if (
        botId === null ||
        targetMachineId === null ||
        commandId === null ||
        expectedEpoch === null ||
        switchId === null ||
        (input.purpose === "interrupt-run" && (threadId === null || runId === null))
      ) {
        return refusal(400, "invalid_request");
      }
      // The request must name this bot's execution on this exact thread (and, for an interrupt,
      // this run), so a routed request can never reach an unrelated thread or run. A command-id
      // run-status lookup after a crash may omit the thread; the executor resolves it from its own
      // command receipt and checks ownership before answering.
      const verified = verifyBotSwitchRequest({
        raw: rawRequest,
        sessionIssuer: input.peer.peerEnvironmentId,
        expected: {
          purpose: input.purpose,
          targetMachineId,
          botId,
          epoch: expectedEpoch,
          switchId,
          commandId,
          ...(threadId === null ? {} : { threadId }),
          ...(runId === null ? {} : { runId }),
        },
        nowMs,
      });
      return verified.ok
        ? {
            purpose: input.purpose,
            botId,
            switchId: verified.request.switchId,
            issuer: verified.request.issuer,
            expiresAt: verified.request.expiresAt,
            epoch: verified.request.epoch,
            ...(threadId === null ? {} : { threadId }),
            commandId,
          }
        : reject(verified);
    }
    const botId = bodyString(record, "botId");
    const machineId = bodyString(record, "machineId");
    const switchId = bodyString(record, "switchId");
    const supersededByEpoch = bodyInteger(record, "supersededByEpoch");
    if (botId === null || machineId === null || switchId === null || supersededByEpoch === null) {
      return refusal(400, "invalid_request");
    }
    const verified = verifyBotSwitchRequest({
      raw: rawRequest,
      sessionIssuer: input.peer.peerEnvironmentId,
      expected: {
        purpose: input.purpose,
        targetMachineId: machineId,
        botId,
        epoch: supersededByEpoch,
        switchId,
      },
      nowMs,
    });
    return verified.ok
      ? {
          purpose: input.purpose,
          botId,
          switchId: verified.request.switchId,
          issuer: verified.request.issuer,
          expiresAt: verified.request.expiresAt,
          epoch: verified.request.epoch,
        }
      : reject(verified);
  },
);

type BotSwitchDatabase = Pick<BotPersistence.BotDatabase["Service"], "transaction">;

/** Machine ids the revoke/recovery paths write instead of a real host; a transfer may replace them. */
const SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

const encodeJsonValue = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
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
  }): Effect.Effect<void, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const snapshots = BotRepository.makeBotSnapshotPlane(sql);
          const revokedAtIso = DateTime.formatIso(yield* DateTime.now);
          if (input.homeMachineId !== undefined) {
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            if (!columns.has("home_machine_id")) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "revokeLocalCoordinator",
                reason: "this bot has no recorded home authority",
                code: "home_authority_mismatch",
              });
            }
            const home = yield* snapshots.readCoordinatorState(input.botId);
            // A NULL record means "no authority was ever transferred", which includes this
            // machine being the original Home. Only a record that names a different machine is a
            // mismatch: revoking a superseded coordinator must not fail on an unset column.
            if (home !== null && home.homeMachineId !== null) {
              if (home.homeMachineId !== input.homeMachineId) {
                return yield* new BotSwitchPeerError({
                  machineId: input.machineId,
                  operation: "revokeLocalCoordinator",
                  reason: `bot ${input.botId} is homed on ${home.homeMachineId}, not ${input.homeMachineId}`,
                  code: "home_authority_mismatch",
                });
              }
            }
          }
          yield* snapshots.revokeConversationSessionBindings({
            botId: input.botId,
            environmentId: input.machineId,
            belowEpoch: input.supersededByEpoch,
            updatedAt: revokedAtIso,
          });
          if (yield* tableExists(sql, "chat_bindings")) {
            yield* snapshots.closeReadyChatBindings({
              botId: input.botId,
              updatedAt: revokedAtIso,
            });
          }
          const revoked = yield* snapshots.markCoordinatorStateRevoked({
            botId: input.botId,
            machineId: input.machineId,
            supersededByEpoch: input.supersededByEpoch,
            updatedAt: revokedAtIso,
          });
          if (revoked) {
            const botColumns = yield* tableColumns(sql, "bots");
            if (botColumns.has("active_epoch")) {
              yield* snapshots.updateBotStateEpoch({
                botId: input.botId,
                activeEpoch: input.supersededByEpoch,
                updatedAt: revokedAtIso,
              });
            }
          }
          yield* BotActionOutbox.cancelPendingCoordinatorWakeActions({
            botId: input.botId,
            reason: `Bot coordinator was superseded at epoch ${input.supersededByEpoch}; pending local wake was cancelled on the old coordinator.`,
            authority: "coordinator",
            nowIso: revokedAtIso,
          }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orElseSucceed(() => []),
          );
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

const PREPARE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS bot_switch_prepares (
  switch_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  target_machine_id TEXT NOT NULL,
  expected_epoch INTEGER NOT NULL,
  snapshot_digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('prepared', 'activated', 'aborted', 'failed')),
  lease_expires_at INTEGER NOT NULL,
  manifest_json TEXT NOT NULL,
  blobs_json TEXT NOT NULL,
  bot_profile_json TEXT,
  home_chat_id TEXT,
  open_waits_json TEXT,
  materialized_dir TEXT NOT NULL,
  verified_files INTEGER NOT NULL,
  home_machine_id TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
`.trim();

const ensurePrepareSchema = (sql: SqlClient.SqlClient) =>
  sql.unsafe(PREPARE_TABLE_SQL).pipe(Effect.asVoid);

interface PrepareRow {
  readonly switch_id: string;
  readonly bot_id: string;
  readonly target_machine_id: string;
  readonly expected_epoch: number;
  readonly snapshot_digest: string;
  readonly status: string;
  readonly lease_expires_at: number;
  readonly manifest_json: string;
  readonly blobs_json: string;
  readonly bot_profile_json: string | null;
  readonly home_chat_id: string | null;
  readonly open_waits_json: string | null;
  readonly materialized_dir: string;
  readonly verified_files: number;
  readonly home_machine_id: string | null;
  readonly result_json: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const getPrepareRow = (
  sql: SqlClient.SqlClient,
  switchId: string,
): Effect.Effect<PrepareRow | undefined, import("effect/sql/SqlError").SqlError> =>
  sql<PrepareRow>`
    SELECT switch_id, bot_id, target_machine_id, expected_epoch, snapshot_digest, status,
      lease_expires_at, manifest_json, blobs_json, bot_profile_json, home_chat_id,
      open_waits_json, materialized_dir, verified_files, home_machine_id,
      result_json, created_at, updated_at
    FROM bot_switch_prepares
    WHERE switch_id = ${switchId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const StoredSnapshotFileSchema = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Int,
  revision: Schema.Int,
});
const StoredManifestSchema = Schema.Struct({
  botId: Schema.String,
  version: Schema.Int,
  files: Schema.Array(StoredSnapshotFileSchema),
  manifestDigest: Schema.String,
});
const StoredProfileSchema = Schema.Struct({
  name: Schema.String,
  templateId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mascot: Schema.optionalKey(Schema.NullOr(Schema.String)),
  projectBindings: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  modelPreferences: Schema.optionalKey(BotModelPreferences),
  status: Schema.optionalKey(Schema.String),
  pausedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const StoredBlobsSchema = Schema.Record(Schema.String, Schema.String);
const StoredWaitsSchema = Schema.Array(Schema.Record(Schema.String, Schema.Unknown));
const StoredActivationResultSchema = Schema.Struct({
  activated: Schema.Literal(true),
  homeChatId: Schema.optionalKey(Schema.String),
  homeThreadId: Schema.optionalKey(Schema.String),
  snapshotDigest: Schema.String,
  materializedDir: Schema.String,
  verifiedFiles: Schema.Int,
  leaseExpiresAt: Schema.Number,
  ready: Schema.Boolean,
  activeSessionBindings: Schema.Int,
});

const decodeStoredManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredManifestSchema),
);
const decodeStoredProfile = Schema.decodeUnknownOption(Schema.fromJsonString(StoredProfileSchema));
const decodeStoredBlobs = Schema.decodeUnknownOption(Schema.fromJsonString(StoredBlobsSchema));
const decodeStoredWaits = Schema.decodeUnknownOption(Schema.fromJsonString(StoredWaitsSchema));
const decodeStoredActivationResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredActivationResultSchema),
);

const prepareResultFromRow = (row: PrepareRow): BotSwitchPeerPrepareLocalCoordinatorResult => ({
  prepared: true,
  snapshotDigest: row.snapshot_digest,
  materializedDir: row.materialized_dir,
  verifiedFiles: Number(row.verified_files),
  leaseExpiresAt: Number(row.lease_expires_at),
});

const assertRecordedHomeAuthority = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly machineId: string;
    readonly botId: string;
    readonly homeMachineId?: string;
    readonly operation: string;
  },
) {
  if (!(yield* tableExists(sql, "bot_coordinator_state"))) return;
  const columns = yield* tableColumns(sql, "bot_coordinator_state");
  if (!columns.has("home_machine_id")) return;
  const existing = yield* BotRepository.makeBotSnapshotPlane(sql).readCoordinatorState(input.botId);
  if (existing === null) return;
  const expectedMachine = input.homeMachineId ?? null;
  if (existing.homeMachineId !== null && existing.homeMachineId !== expectedMachine) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `bot ${input.botId} is homed on ${existing.homeMachineId}, not ${expectedMachine ?? "unknown"}`,
      code: "home_authority_mismatch",
    });
  }
});

const assertTargetEpochAcceptable = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly machineId: string;
    readonly botId: string;
    readonly expectedNewEpoch: number;
    readonly operation: string;
  },
) {
  if (!(yield* tableExists(sql, "bot_coordinator_state"))) return;
  const existing = yield* BotRepository.makeBotSnapshotPlane(sql).readCoordinatorState(input.botId);
  if (existing === null) return;
  const activeEpoch = existing.activeEpoch;
  if (activeEpoch > input.expectedNewEpoch) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `this machine already holds a newer coordinator epoch ${activeEpoch} for ${input.botId}`,
      code: "epoch_stale",
    });
  }
  if (
    activeEpoch === input.expectedNewEpoch &&
    existing.activeMachineId !== input.machineId &&
    !SENTINEL_MACHINE_IDS.has(existing.activeMachineId)
  ) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `coordinator epoch ${activeEpoch} of ${input.botId} belongs to ${existing.activeMachineId}, not ${input.machineId}`,
      code: "epoch_stale",
    });
  }
});

const assertPrepareMatches = (
  row: PrepareRow,
  input: {
    readonly machineId: string;
    readonly botId: string;
    readonly switchId: string;
    readonly expectedNewEpoch: number;
    readonly snapshotDigest?: string;
    readonly homeMachineId?: string;
    readonly operation: string;
    readonly allowTerminal?: boolean;
  },
): Effect.Effect<void, BotSwitchPeerError> => {
  const fail = (reason: string, code: string) =>
    Effect.fail(
      new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason,
        code,
      }),
    );
  if (input.snapshotDigest !== undefined && row.snapshot_digest !== input.snapshotDigest) {
    return fail(
      `switch ${input.switchId} was prepared with digest ${row.snapshot_digest}, not ${input.snapshotDigest}`,
      "snapshot_digest_mismatch",
    );
  }
  if (
    row.bot_id !== input.botId ||
    row.target_machine_id !== input.machineId ||
    Number(row.expected_epoch) !== input.expectedNewEpoch
  ) {
    return fail(
      `switch ${input.switchId} belongs to bot ${row.bot_id} target ${row.target_machine_id} epoch ${row.expected_epoch}`,
      "switch_conflict",
    );
  }
  const expectedMachine = input.homeMachineId ?? null;
  if (row.home_machine_id !== null && row.home_machine_id !== expectedMachine) {
    return fail(
      `switch ${input.switchId} was prepared by another home authority`,
      "home_authority_mismatch",
    );
  }
  if ((row.status === "aborted" || row.status === "failed") && input.allowTerminal !== true) {
    return fail(`switch ${input.switchId} preparation is ${row.status}`, "activation_aborted");
  }
  return Effect.void;
};

const peerSwitchFailure = (
  machineId: string,
  operation: string,
  cause: unknown,
  fallbackCode?: string,
): BotSwitchPeerError => {
  if (isBotSwitchPeerError(cause)) return cause;
  const base = peerFailure(machineId, operation, cause, fallbackCode);
  if (fallbackCode !== undefined && base.code === undefined) {
    return new BotSwitchPeerError({
      machineId: base.machineId,
      operation: base.operation,
      reason: base.reason,
      code: fallbackCode,
    });
  }
  return base;
};

const SCHEDULE_DEMOTIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS bot_switch_schedule_demotions (
  switch_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)
`.trim();

const DemotionAutomationSchema = Schema.Struct({
  automationId: Schema.String,
  enabled: Schema.Int,
  status: Schema.String,
  updatedAt: Schema.String,
});
const DemotionProactiveSchema = Schema.Struct({
  lookAroundJson: Schema.Union([Schema.String, Schema.Null]),
  tidyUpJson: Schema.Union([Schema.String, Schema.Null]),
  updatedAt: Schema.String,
});
const DemotionRecordSchema = Schema.Struct({
  botId: Schema.String,
  demoted: Schema.Boolean,
  automations: Schema.Array(DemotionAutomationSchema),
  proactive: Schema.Union([DemotionProactiveSchema, Schema.Null]),
  demotedAt: Schema.String,
});
type DemotionRecord = typeof DemotionRecordSchema.Type;
const decodeDemotionRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(DemotionRecordSchema),
);
const decodeProactiveObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const ensureScheduleDemotionsSchema = (sql: SqlClient.SqlClient) =>
  sql.unsafe(SCHEDULE_DEMOTIONS_TABLE_SQL).pipe(Effect.asVoid);

const readDemotionRecord = (
  sql: SqlClient.SqlClient,
  switchId: string,
): Effect.Effect<Option.Option<DemotionRecord>, SqlError.SqlError> =>
  sql<{ readonly payload_json: string }>`
    SELECT payload_json FROM bot_switch_schedule_demotions
    WHERE switch_id = ${switchId}
    LIMIT 1
  `.pipe(
    Effect.map((rows) =>
      rows[0] === undefined ? Option.none() : decodeDemotionRecord(rows[0].payload_json),
    ),
  );

/**
 * Demotes only enabled/active schedule rows on a non-H source machine and records the exact prior
 * values so a compensated failure restores them byte for byte. H's rows are never touched.
 */
export const makeDemoteSourceSchedules =
  (database: BotSwitchDatabase, localMachineId: string) =>
  (
    input: BotSwitchPeerSourceSchedulesInput,
  ): Effect.Effect<BotSwitchPeerDemoteSchedulesResult, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const fail = (reason: string, code: string) =>
            new BotSwitchPeerError({
              machineId: localMachineId,
              operation: "demoteSourceSchedules",
              reason,
              code,
            });
          if (input.machineId !== localMachineId) {
            return yield* fail(
              `expected local machine ${localMachineId}, got ${input.machineId}`,
              "wrong_machine",
            );
          }
          if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
            return yield* fail(
              `bot ${input.botId} has no recorded home authority on ${localMachineId}`,
              "home_authority_unknown",
            );
          }
          const stateColumns = yield* tableColumns(sql, "bot_coordinator_state");
          if (!stateColumns.has("home_machine_id")) {
            return yield* fail(
              `bot ${input.botId} has no recorded home authority on ${localMachineId}`,
              "home_authority_unknown",
            );
          }
          const state = yield* BotRepository.makeBotSnapshotPlane(sql).readCoordinatorState(
            input.botId,
          );
          if (state === null || state.homeMachineId === null) {
            return yield* fail(
              `bot ${input.botId} has no recorded home authority on ${localMachineId}`,
              "home_authority_unknown",
            );
          }
          if (state.homeMachineId === localMachineId) {
            return { demoted: false } satisfies BotSwitchPeerDemoteSchedulesResult;
          }
          if (
            state.activeMachineId !== localMachineId ||
            state.status !== "active" ||
            state.activeEpoch !== input.expectedEpoch
          ) {
            return yield* fail(
              `bot ${input.botId} is not the active coordinator on ${localMachineId} at epoch ${input.expectedEpoch}`,
              "coordinator_not_active",
            );
          }
          yield* ensureScheduleDemotionsSchema(sql);
          const existing = yield* readDemotionRecord(sql, input.switchId);
          if (Option.isSome(existing)) {
            if (existing.value.botId !== input.botId) {
              return yield* fail(
                `switch ${input.switchId} already demoted another bot`,
                "switch_conflict",
              );
            }
            return { demoted: existing.value.demoted };
          }
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const automations: Array<{
            readonly automationId: string;
            readonly enabled: number;
            readonly status: string;
            readonly updatedAt: string;
          }> = [];
          if (yield* tableExists(sql, "automations")) {
            const cols = yield* tableColumns(sql, "automations");
            if (cols.has("enabled") && cols.has("status") && cols.has("updated_at")) {
              const rows = yield* sql.unsafe<{
                readonly automation_id: string;
                readonly enabled: number;
                readonly status: string;
                readonly updated_at: string;
              }>(
                "SELECT automation_id, enabled, status, updated_at FROM automations " +
                  "WHERE bot_id = ? AND enabled = 1 AND status = 'active' ORDER BY automation_id",
                [input.botId],
              );
              for (const row of rows) {
                automations.push({
                  automationId: row.automation_id,
                  enabled: Number(row.enabled),
                  status: row.status,
                  updatedAt: row.updated_at,
                });
                yield* sql`
                  UPDATE automations
                  SET enabled = 0,
                    status = 'paused',
                    updated_at = ${nowIso}
                  WHERE bot_id = ${input.botId}
                    AND automation_id = ${row.automation_id}
                    AND enabled = 1
                    AND status = 'active'
                `;
              }
            }
          }
          let proactive: {
            readonly lookAroundJson: string | null;
            readonly tidyUpJson: string | null;
            readonly updatedAt: string;
          } | null = null;
          if (yield* tableExists(sql, "bot_proactive_settings")) {
            const rows = yield* sql.unsafe<{
              readonly look_around_json: string | null;
              readonly tidy_up_json: string | null;
              readonly updated_at: string;
            }>(
              "SELECT look_around_json, tidy_up_json, updated_at FROM bot_proactive_settings WHERE bot_id = ? LIMIT 1",
              [input.botId],
            );
            const row = rows[0];
            if (row !== undefined) {
              const lookDecoded =
                row.look_around_json === null
                  ? Option.none()
                  : decodeProactiveObject(row.look_around_json);
              const tidyDecoded =
                row.tidy_up_json === null ? Option.none() : decodeProactiveObject(row.tidy_up_json);
              const pauseLook = Option.isSome(lookDecoded) && lookDecoded.value["on"] === true;
              const pauseTidy = Option.isSome(tidyDecoded) && tidyDecoded.value["on"] === true;
              if (pauseLook || pauseTidy) {
                const nextLook = pauseLook
                  ? encodeJsonValue({ ...lookDecoded.value, on: false })
                  : row.look_around_json;
                const nextTidy = pauseTidy
                  ? encodeJsonValue({ ...tidyDecoded.value, on: false })
                  : row.tidy_up_json;
                proactive = {
                  lookAroundJson: row.look_around_json,
                  tidyUpJson: row.tidy_up_json,
                  updatedAt: row.updated_at,
                };
                yield* sql`
                  UPDATE bot_proactive_settings
                  SET look_around_json = ${nextLook},
                    tidy_up_json = ${nextTidy},
                    updated_at = ${nowIso}
                  WHERE bot_id = ${input.botId}
                `;
              }
            }
          }
          const record: DemotionRecord = {
            botId: input.botId,
            demoted: automations.length > 0 || proactive !== null,
            automations,
            proactive,
            demotedAt: nowIso,
          };
          yield* sql`
            INSERT INTO bot_switch_schedule_demotions (
              switch_id, bot_id, payload_json, created_at
            ) VALUES (
              ${input.switchId}, ${input.botId}, ${encodeJsonValue(record)}, ${nowIso}
            )
          `;
          return { demoted: record.demoted } satisfies BotSwitchPeerDemoteSchedulesResult;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(localMachineId, "demoteSourceSchedules", cause),
        ),
      );

export const makeRestoreSourceSchedules =
  (database: BotSwitchDatabase) =>
  (input: BotSwitchPeerSourceSchedulesInput): Effect.Effect<void, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          if (!(yield* tableExists(sql, "bot_switch_schedule_demotions"))) return;
          const existing = yield* readDemotionRecord(sql, input.switchId);
          if (Option.isNone(existing)) return;
          const record = existing.value;
          if (record.botId !== input.botId) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "restoreSourceSchedules",
              reason: `switch ${input.switchId} demotion record belongs to bot ${record.botId}`,
              code: "switch_conflict",
            });
          }
          if (record.automations.length > 0 && (yield* tableExists(sql, "automations"))) {
            for (const automation of record.automations) {
              yield* sql`
                UPDATE automations
                SET enabled = ${automation.enabled},
                  status = ${automation.status},
                  updated_at = ${automation.updatedAt}
                WHERE bot_id = ${input.botId}
                  AND automation_id = ${automation.automationId}
              `;
            }
          }
          if (record.proactive !== null && (yield* tableExists(sql, "bot_proactive_settings"))) {
            yield* sql`
              UPDATE bot_proactive_settings
              SET look_around_json = ${record.proactive.lookAroundJson},
                tidy_up_json = ${record.proactive.tidyUpJson},
                updated_at = ${record.proactive.updatedAt}
              WHERE bot_id = ${input.botId}
            `;
          }
          yield* sql`
            DELETE FROM bot_switch_schedule_demotions WHERE switch_id = ${input.switchId}
          `;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(input.machineId, "restoreSourceSchedules", cause),
        ),
      );

export const makePrecheckLocalPrepare =
  (database: BotSwitchDatabase) =>
  (
    input: BotSwitchPeerPreparePrecheckInput,
  ): Effect.Effect<BotSwitchPeerPrepareLocalCoordinatorResult | null, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* assertRecordedHomeAuthority(sql, {
            ...input,
            operation: "prepareLocalCoordinator",
          });
          yield* assertTargetEpochAcceptable(sql, {
            machineId: input.machineId,
            botId: input.botId,
            expectedNewEpoch: input.expectedNewEpoch,
            operation: "prepareLocalCoordinator",
          });
          if (!(yield* tableExists(sql, "bot_switch_prepares"))) return null;
          const row = yield* getPrepareRow(sql, input.switchId);
          if (row === undefined) return null;
          yield* assertPrepareMatches(row, {
            ...input,
            operation: "prepareLocalCoordinator",
          });
          return prepareResultFromRow(row);
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(input.machineId, "prepareLocalCoordinator", cause),
        ),
      );

export const makePrepareLocalCoordinator =
  (database: BotSwitchDatabase) =>
  (
    input: BotSwitchPeerPrepareLocalCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerPrepareLocalCoordinatorResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const leaseExpiresAt = Math.floor(Number(input.leaseExpiresAt));
      return yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* assertRecordedHomeAuthority(sql, {
              ...input,
              operation: "prepareLocalCoordinator",
            });
            yield* assertTargetEpochAcceptable(sql, {
              machineId: input.machineId,
              botId: input.botId,
              expectedNewEpoch: input.expectedNewEpoch,
              operation: "prepareLocalCoordinator",
            });
            yield* ensurePrepareSchema(sql);
            const existing = yield* getPrepareRow(sql, input.switchId);
            if (existing !== undefined) {
              yield* assertPrepareMatches(existing, {
                ...input,
                snapshotDigest: input.transfer.snapshotDigest,
                operation: "prepareLocalCoordinator",
              });
              return prepareResultFromRow(existing);
            }
            if (input.transfer.snapshotDigest !== input.manifest.manifestDigest) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "prepareLocalCoordinator",
                reason: "the transfer digest does not match the manifest digest",
                code: "snapshot_digest_mismatch",
              });
            }
            if (!Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= 0) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "prepareLocalCoordinator",
                reason: "the prepare lease expiry is invalid",
                code: "lease_expired",
              });
            }
            const memoryState = decodeTransferredBotMemoryState(input.blobs, input.manifest);
            if (!memoryState.ok) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "prepareLocalCoordinator",
                reason: `the transfer carries an invalid internal memory guard: ${memoryState.reason}`,
                code: "memory_state_invalid",
              });
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              INSERT INTO bot_switch_prepares (
                switch_id, bot_id, target_machine_id, expected_epoch, snapshot_digest, status,
                lease_expires_at, manifest_json, blobs_json, bot_profile_json, home_chat_id,
                open_waits_json, materialized_dir, verified_files, home_machine_id,
                result_json, created_at, updated_at
              ) VALUES (
                ${input.switchId}, ${input.botId}, ${input.machineId},
                ${input.expectedNewEpoch}, ${input.transfer.snapshotDigest}, 'prepared',
                ${leaseExpiresAt}, ${encodeJsonValue(input.manifest)},
                ${encodeJsonValue(input.blobs)},
                ${input.botProfile === undefined ? null : encodeJsonValue(input.botProfile)},
                ${input.homeChatId ?? null},
                ${input.openWaits === undefined ? null : encodeJsonValue(input.openWaits)},
                ${input.transfer.materializedDir}, ${input.transfer.verifiedFiles},
                ${input.homeMachineId ?? null},
                NULL, ${nowIso}, ${nowIso}
              )
            `;
            return {
              prepared: true,
              snapshotDigest: input.transfer.snapshotDigest,
              materializedDir: input.transfer.materializedDir,
              verifiedFiles: input.transfer.verifiedFiles,
              leaseExpiresAt,
            } satisfies BotSwitchPeerPrepareLocalCoordinatorResult;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(input.machineId, "prepareLocalCoordinator", cause),
          ),
        );
    });

const decodePreparedActivation = (
  row: PrepareRow,
  input: BotSwitchPeerCommitLocalCoordinatorInput,
): Effect.Effect<BotSwitchPeerActivateLocalCoordinatorInput, BotSwitchPeerError> => {
  const manifest = decodeStoredManifest(row.manifest_json);
  const blobs = decodeStoredBlobs(row.blobs_json);
  const waits =
    row.open_waits_json === null ? Option.none() : decodeStoredWaits(row.open_waits_json);
  const profile =
    row.bot_profile_json === null ? Option.none() : decodeStoredProfile(row.bot_profile_json);
  if (
    Option.isNone(manifest) ||
    Option.isNone(blobs) ||
    (row.open_waits_json !== null && Option.isNone(waits)) ||
    (row.bot_profile_json !== null && Option.isNone(profile))
  ) {
    return Effect.fail(
      new BotSwitchPeerError({
        machineId: input.machineId,
        operation: "commitLocalCoordinator",
        reason: `switch ${input.switchId} has a malformed prepared payload`,
        code: "activation_prepare_mismatch",
      }),
    );
  }
  return Effect.succeed({
    machineId: input.machineId,
    botId: input.botId,
    switchId: input.switchId,
    expectedNewEpoch: input.expectedNewEpoch,
    transfer: {
      snapshotDigest: row.snapshot_digest,
      materializedDir: row.materialized_dir,
      verifiedFiles: Number(row.verified_files),
    },
    manifest: manifest.value,
    blobs: blobs.value,
    ...(Option.isSome(profile) ? { botProfile: profile.value } : {}),
    ...(row.home_chat_id === null ? {} : { homeChatId: row.home_chat_id }),
    ...(Option.isSome(waits) && waits.value.length > 0 ? { openWaits: waits.value } : {}),
    ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
    leaseExpiresAt: Number(row.lease_expires_at),
  });
};

const readCoordinatorRawRow = Effect.fn("BotSwitchPeerHttp.readCoordinatorRawRow")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  if (!(yield* tableExists(sql, "bot_coordinator_state"))) return null;
  return yield* BotRepository.makeBotSnapshotPlane(sql).readCoordinatorState(botId);
});

const restoreCoordinatorRawRow = Effect.fn("BotSwitchPeerHttp.restoreCoordinatorRawRow")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  row: BotRepository.CoordinatorStateSnapshot | null,
) {
  if (!(yield* tableExists(sql, "bot_coordinator_state"))) return;
  yield* BotRepository.makeBotSnapshotPlane(sql).replaceCoordinatorStateRow(
    botId,
    row?.raw ?? null,
  );
});

export interface ActivateLocalCoordinatorOptions {
  readonly requireReady?: boolean;
  readonly ensureReady?: (input: {
    readonly machineId: string;
    readonly botId: string;
    readonly homeChatId: string;
    readonly expectedNewEpoch: number;
  }) => Effect.Effect<
    { readonly homeChatId: string; readonly homeThreadId?: string },
    BotSwitchPeerError
  >;
}

const decodeChatMetadata = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      modelSelection: Schema.optionalKey(
        Schema.Struct({
          instanceId: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);

const recordReadinessBinding = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly machineId: string;
    readonly botId: string;
    readonly homeChatId: string;
    readonly homeThreadId: string;
    readonly expectedNewEpoch: number;
    readonly nowIso: string;
  },
) {
  const notReady = (reason: string) =>
    new BotSwitchPeerError({
      machineId: input.machineId,
      operation: "activateLocalCoordinator",
      reason,
      code: "target_not_ready",
    });
  const snapshots = BotRepository.makeBotSnapshotPlane(sql);
  if (!(yield* tableExists(sql, "chat_bindings"))) {
    return yield* notReady("the target has no chat binding table");
  }
  const chatBinding = yield* snapshots.readReadyChatBinding({
    chatId: input.homeChatId,
    botId: input.botId,
    environmentId: input.machineId,
  });
  if (chatBinding === null || chatBinding.threadId !== input.homeThreadId) {
    return yield* notReady("the target Home chat is not ready at the new epoch");
  }
  if (!(yield* tableExists(sql, "bot_session_bindings"))) {
    return yield* notReady("the target has no bot session binding table");
  }
  const columns = yield* tableColumns(sql, "bot_session_bindings");
  if (!columns.has("status") || !columns.has("bot_epoch") || !columns.has("environment_id")) {
    return yield* notReady("the target session binding schema cannot prove readiness");
  }
  const requireRevokedAtNull = columns.has("revoked_at");
  const readCount = () =>
    snapshots.countActiveSessionBindings({
      botId: input.botId,
      environmentId: input.machineId,
      botEpoch: input.expectedNewEpoch,
      requireRevokedAtNull,
    });
  const before = yield* readCount();
  if (before === 0) {
    if (!columns.has("session_id"))
      return yield* notReady("session bindings have no identity column");
    const metadataJson = yield* snapshots.readChatMetadataJson(input.homeChatId);
    const decodedMetadata = decodeChatMetadata(metadataJson ?? "{}");
    const providerInstanceId = Option.isSome(decodedMetadata)
      ? (decodedMetadata.value.modelSelection?.instanceId ?? "bot-switch-readiness")
      : "bot-switch-readiness";
    const sessionId = `bot-switch-readiness:${input.botId}:${input.expectedNewEpoch}:${input.homeThreadId}`;
    yield* snapshots.replaceReadinessSessionBinding(columns, {
      botId: input.botId,
      sessionId,
      nowIso: input.nowIso,
      environmentId: input.machineId,
      threadId: input.homeThreadId,
      providerInstanceId,
      expectedNewEpoch: input.expectedNewEpoch,
      bindingId: `chat:${input.homeChatId}:g${chatBinding.generation}`,
    });
  }
  const count = yield* readCount();
  if (count < 1) {
    return yield* notReady("the target has no active bot session binding at the new epoch");
  }
  return count;
});

/**
 * The receiving machine's durable activation for a transferred bot. The coordinator row stays
 * non-active until Home readiness and an active `bot_session_bindings` row at the new epoch are
 * proven; a failure restores the previous coordinator row so the target never looks active.
 */
export const makeActivateLocalCoordinator =
  (database: BotSwitchDatabase, options: ActivateLocalCoordinatorOptions = {}) =>
  (
    input: BotSwitchPeerActivateLocalCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerActivateLocalCoordinatorResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const transferredMemoryState = decodeTransferredBotMemoryState(input.blobs, input.manifest);
      if (!transferredMemoryState.ok) {
        return yield* new BotSwitchPeerError({
          machineId: input.machineId,
          operation: "activateLocalCoordinator",
          reason: `the transfer carries an invalid internal memory guard: ${transferredMemoryState.reason}`,
          code: "memory_state_invalid",
        });
      }
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const nowIso = DateTime.formatIso(now);
      const expectedSwitchHome = {
        machineId: input.machineId,
        botId: input.botId,
        ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
      };

      const early = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* assertRecordedHomeAuthority(sql, {
              ...expectedSwitchHome,
              operation: "activateLocalCoordinator",
            });
            yield* assertTargetEpochAcceptable(sql, {
              machineId: input.machineId,
              botId: input.botId,
              expectedNewEpoch: input.expectedNewEpoch,
              operation: "activateLocalCoordinator",
            });
            if (!(yield* tableExists(sql, "bot_switch_prepares"))) return Option.none();
            const row = yield* getPrepareRow(sql, input.switchId);
            if (row === undefined) return Option.none();
            yield* assertPrepareMatches(row, {
              machineId: input.machineId,
              botId: input.botId,
              switchId: input.switchId,
              expectedNewEpoch: input.expectedNewEpoch,
              snapshotDigest: input.transfer.snapshotDigest,
              ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
              operation: "activateLocalCoordinator",
            });
            if (row.status === "activated") {
              const stored = decodeStoredActivationResult(row.result_json ?? "");
              if (Option.isSome(stored)) return Option.some(stored.value);
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "activateLocalCoordinator",
                reason: `activated switch ${input.switchId} has no stored result`,
                code: "coordinator_unavailable",
              });
            }
            if (row.status === "prepared" && Number(row.lease_expires_at) <= nowMs) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "activateLocalCoordinator",
                reason: `the activation lease for switch ${input.switchId} expired`,
                code: "lease_expired",
              });
            }
            return Option.none();
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(input.machineId, "activateLocalCoordinator", cause),
          ),
        );
      if (Option.isSome(early)) {
        const stored = early.value;
        return {
          activated: stored.activated,
          ...(stored.homeChatId === undefined ? {} : { homeChatId: stored.homeChatId }),
          ...(stored.homeThreadId === undefined ? {} : { homeThreadId: stored.homeThreadId }),
          ready: stored.ready,
          activeSessionBindings: stored.activeSessionBindings,
        };
      }

      let previousCoordinatorRow: BotRepository.CoordinatorStateSnapshot | null = null;
      let staged = false;
      const activation = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            yield* assertRecordedHomeAuthority(sql, {
              ...expectedSwitchHome,
              operation: "activateLocalCoordinator",
            });
            yield* assertTargetEpochAcceptable(sql, {
              machineId: input.machineId,
              botId: input.botId,
              expectedNewEpoch: input.expectedNewEpoch,
              operation: "activateLocalCoordinator",
            });
            const previous = yield* readCoordinatorRawRow(sql, input.botId);
            yield* ensurePrepareSchema(sql);
            const existingPrepare = yield* getPrepareRow(sql, input.switchId);
            if (existingPrepare !== undefined) {
              yield* assertPrepareMatches(existingPrepare, {
                machineId: input.machineId,
                botId: input.botId,
                switchId: input.switchId,
                expectedNewEpoch: input.expectedNewEpoch,
                snapshotDigest: input.transfer.snapshotDigest,
                ...(input.homeMachineId === undefined
                  ? {}
                  : { homeMachineId: input.homeMachineId }),
                operation: "activateLocalCoordinator",
              });
              if (
                existingPrepare.status === "prepared" &&
                Number(existingPrepare.lease_expires_at) <= nowMs
              ) {
                return yield* new BotSwitchPeerError({
                  machineId: input.machineId,
                  operation: "activateLocalCoordinator",
                  reason: `the activation lease for switch ${input.switchId} expired`,
                  code: "lease_expired",
                });
              }
            } else {
              if (input.transfer.snapshotDigest !== input.manifest.manifestDigest) {
                return yield* new BotSwitchPeerError({
                  machineId: input.machineId,
                  operation: "activateLocalCoordinator",
                  reason: "the transfer digest does not match the manifest digest",
                  code: "snapshot_digest_mismatch",
                });
              }
              const leaseExpiresAt = Math.floor(input.leaseExpiresAt ?? nowMs + 5 * 60 * 1000);
              yield* sql`
                INSERT INTO bot_switch_prepares (
                  switch_id, bot_id, target_machine_id, expected_epoch, snapshot_digest, status,
                  lease_expires_at, manifest_json, blobs_json, bot_profile_json, home_chat_id,
                  open_waits_json, materialized_dir, verified_files, home_machine_id,
                  result_json, created_at, updated_at
                ) VALUES (
                  ${input.switchId}, ${input.botId}, ${input.machineId},
                  ${input.expectedNewEpoch}, ${input.transfer.snapshotDigest}, 'prepared',
                  ${leaseExpiresAt}, ${encodeJsonValue(input.manifest)},
                  ${encodeJsonValue(input.blobs)},
                  ${input.botProfile === undefined ? null : encodeJsonValue(input.botProfile)},
                  ${input.homeChatId ?? null},
                  ${input.openWaits === undefined ? null : encodeJsonValue(input.openWaits)},
                  ${input.transfer.materializedDir}, ${input.transfer.verifiedFiles},
                  ${input.homeMachineId ?? null},
                  NULL, ${nowIso}, ${nowIso}
                )
              `;
            }

            // The bot itself: profile, Home pointer and coordinator epoch. Schedules stay on H.
            if (yield* tableExists(sql, "bots")) {
              const columns = yield* tableColumns(sql, "bots");
              const profile = input.botProfile;
              yield* snapshots.upsertActivatedBotState(columns, {
                botId: input.botId,
                name: profile?.name ?? input.botId,
                nowIso,
                templateId: profile?.templateId ?? null,
                mascot: profile?.mascot ?? null,
                defaultMachine: input.machineId,
                projectBindingsJson: encodeJsonValue(profile?.projectBindings ?? []),
                modelPreferences: profile?.modelPreferences,
                activeEpoch: input.expectedNewEpoch,
                status: profile?.status,
                pausedAt: profile?.pausedAt,
                homeVersion: input.manifest.version,
                kickoffStatus: profile?.kickoffStatus,
              });
            }

            // Stage the coordinator row as recovering: nobody treats it as active before readiness.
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
              yield* snapshots.upsertCoordinatorStateRecovering({
                botId: input.botId,
                activeMachineId: input.machineId,
                activeEpoch: input.expectedNewEpoch,
                switchId: input.switchId,
                homeSnapshotVersion: input.manifest.version,
                homeMachineId: input.homeMachineId ?? null,
                updatedAt: nowIso,
              });
            }
            // Any local wake row still pending here predates this activation; it belongs to an
            // older tenure and must not be replayed or frozen under the new epoch.
            yield* BotActionOutbox.cancelPendingCoordinatorWakeActions({
              botId: input.botId,
              reason: `Bot coordinator activation at epoch ${input.expectedNewEpoch} superseded a pending local wake from an older tenure.`,
              authority: "coordinator",
              nowIso,
            }).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.orElseSucceed(() => []),
            );

            // Anything bound to an older epoch here is dead: revoke it before it can act again.
            if (yield* tableExists(sql, "bot_session_bindings")) {
              const columns = yield* tableColumns(sql, "bot_session_bindings");
              if (columns.has("role_kind") && columns.has("bot_epoch") && columns.has("status")) {
                yield* snapshots.revokeConversationSessionBindings({
                  botId: input.botId,
                  belowEpoch: input.expectedNewEpoch,
                  updatedAt: nowIso,
                });
              }
            }

            // Home files first, so MEMORY.md/SOUL.md are readable the moment the bot turns here.
            let homeFilesWritten = 0;
            const activatedFiles = new Map<
              string,
              { readonly sha256: string; readonly bytes: number }
            >();
            if (yield* tableExists(sql, "bot_home_files")) {
              const columns = yield* tableColumns(sql, "bot_home_files");
              const existingMemoryState = yield* BotMemoryState.readBotMemoryState(
                sql,
                input.botId,
              );
              // An old sender that carries no guard state keeps the receiver's local guard; a new
              // sender's state blob is authoritative and replaces stale local tombstones.
              const effectiveMemoryState = transferredMemoryState.state ?? existingMemoryState;
              for (const file of input.manifest.files) {
                yield* validateBotHomePath(file.path);
                const decoded = decodeSnapshotContent(input.blobs[file.sha256]);
                if (decoded === null || decoded.content === null) continue;
                const filtered = BotMemoryGuard.filterForgottenLines(
                  decoded.content,
                  effectiveMemoryState.forgotten,
                );
                const content = filtered.content;
                const bytes =
                  filtered.removedCount > 0 ? new TextEncoder().encode(content) : decoded.bytes;
                const sha256 = filtered.removedCount > 0 ? sha256Hex(bytes) : file.sha256;
                yield* snapshots.upsertHomeFileSnapshot(columns, {
                  botId: input.botId,
                  path: file.path,
                  content,
                  sha256,
                  bytes: bytes.byteLength,
                  minimumRevision: Number(file.revision),
                  nowIso,
                });
                activatedFiles.set(file.path, { sha256, bytes: bytes.byteLength });
                homeFilesWritten += 1;
              }
              const manifestPaths = new Set(input.manifest.files.map((file) => file.path));
              const existingFiles = yield* snapshots.listHomeFilePaths(input.botId);
              for (const existingPath of existingFiles) {
                if (
                  !manifestPaths.has(existingPath) &&
                  !BotMemoryState.isBotMemoryStatePath(existingPath)
                ) {
                  yield* snapshots.deleteHomeFileSnapshot({
                    botId: input.botId,
                    path: existingPath,
                  });
                }
              }
              if (transferredMemoryState.state !== null) {
                // A new sender with no protection state clears any stale local guard without
                // leaving an empty internal row behind; an old sender above keeps it untouched.
                if (BotMemoryState.hasBotMemoryProtection(effectiveMemoryState)) {
                  yield* BotMemoryState.writeBotMemoryState(
                    sql,
                    input.botId,
                    effectiveMemoryState,
                    nowIso,
                  );
                } else {
                  yield* BotMemoryState.deleteBotMemoryState(sql, input.botId);
                }
              }
            }
            if (
              homeFilesWritten > 0 &&
              (yield* tableExists(sql, "bot_home_snapshot_state")) &&
              (yield* tableExists(sql, "bot_home_snapshot_files"))
            ) {
              yield* snapshots.upsertHomeSnapshotState({
                botId: input.botId,
                version: input.manifest.version,
                updatedAt: nowIso,
              });
              for (const file of input.manifest.files) {
                const integrity = activatedFiles.get(file.path);
                yield* snapshots.upsertHomeSnapshotFile({
                  botId: input.botId,
                  path: file.path,
                  revision: file.revision,
                  sha256: integrity?.sha256 ?? file.sha256,
                  bytes: integrity?.bytes ?? file.bytes,
                  updatedAt: nowIso,
                });
              }
              const manifestPaths = new Set(input.manifest.files.map((file) => file.path));
              const staleSnapshotFiles = yield* snapshots.listHomeSnapshotFilePaths(input.botId);
              for (const stalePath of staleSnapshotFiles) {
                if (
                  !manifestPaths.has(stalePath) &&
                  !BotMemoryState.isBotMemoryStatePath(stalePath)
                ) {
                  yield* snapshots.deleteHomeSnapshotFile({
                    botId: input.botId,
                    path: stalePath,
                  });
                }
              }
            }

            // One open Home chat, whichever id H last used there.
            let resolvedHomeChatId = input.homeChatId ?? `home:${input.botId}`;
            if (yield* tableExists(sql, "chats")) {
              const columns = yield* tableColumns(sql, "chats");
              resolvedHomeChatId = yield* snapshots.ensureHomeChatSnapshot(columns, {
                botId: input.botId,
                homeChatId: input.homeChatId,
                expectedNewEpoch: input.expectedNewEpoch,
                nowIso,
              });
            }

            // Outstanding waits, idempotently; ids are only kept when B has the row they point at.
            if (yield* tableExists(sql, "waits")) {
              const columns = yield* tableColumns(sql, "waits");
              for (const record of input.openWaits ?? []) {
                const wait = decodeBotSwitchTransferWait(record);
                if (wait === null) continue;
                const chatId =
                  wait.chatId !== null &&
                  (yield* tableExists(sql, "chats")) &&
                  (yield* snapshots.readChatId(wait.chatId)) !== null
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
                      values.push(nowIso);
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

            previousCoordinatorRow = previous;
            return { homeChatId: resolvedHomeChatId } satisfies {
              readonly homeChatId: string;
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(input.machineId, "activateLocalCoordinator", cause),
          ),
          Effect.tapError(() => Effect.void),
        );
      staged = true;

      const cleanup = database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            const current = yield* readCoordinatorRawRow(sql, input.botId);
            if (
              current !== null &&
              current.activeMachineId === input.machineId &&
              current.activeEpoch === input.expectedNewEpoch &&
              current.status === "recovering"
            ) {
              yield* restoreCoordinatorRawRow(sql, input.botId, previousCoordinatorRow);
            }
            if (yield* tableExists(sql, "bot_session_bindings")) {
              const columns = yield* tableColumns(sql, "bot_session_bindings");
              if (columns.has("status") && columns.has("bot_epoch")) {
                yield* snapshots.revokeEpochSessionBindings({
                  botId: input.botId,
                  environmentId: input.machineId,
                  expectedEpoch: input.expectedNewEpoch,
                  updatedAt: nowIso,
                });
              }
            }
            if (yield* tableExists(sql, "bot_switch_prepares")) {
              yield* sql`
                UPDATE bot_switch_prepares
                SET status = 'failed',
                  updated_at = ${nowIso}
                WHERE switch_id = ${input.switchId}
                  AND status = 'prepared'
              `;
            }
          }),
        )
        .pipe(Effect.ignore);

      return yield* Effect.gen(function* () {
        let resolvedHomeChatId = activation.homeChatId;
        let homeThreadId: string | undefined;
        let ready = false;
        let activeSessionBindings = 0;
        if (options.requireReady === true) {
          if (options.ensureReady === undefined) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "activateLocalCoordinator",
              reason: "the target cannot prove Home readiness",
              code: "target_not_ready",
            });
          }
          const ensured = yield* options
            .ensureReady({
              machineId: input.machineId,
              botId: input.botId,
              homeChatId: resolvedHomeChatId,
              expectedNewEpoch: input.expectedNewEpoch,
            })
            .pipe(
              Effect.mapError((cause) =>
                peerSwitchFailure(
                  input.machineId,
                  "activateLocalCoordinator",
                  cause,
                  "target_not_ready",
                ),
              ),
            );
          resolvedHomeChatId = ensured.homeChatId;
          if (ensured.homeThreadId === undefined || ensured.homeThreadId.trim().length === 0) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "activateLocalCoordinator",
              reason: "the target Home chat has no bound thread",
              code: "target_not_ready",
            });
          }
          const resolvedThreadId = ensured.homeThreadId;
          homeThreadId = resolvedThreadId;
          activeSessionBindings = yield* database
            .transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                recordReadinessBinding(sql, {
                  machineId: input.machineId,
                  botId: input.botId,
                  homeChatId: resolvedHomeChatId,
                  homeThreadId: resolvedThreadId,
                  expectedNewEpoch: input.expectedNewEpoch,
                  nowIso,
                }),
              ),
            )
            .pipe(
              Effect.mapError((cause) =>
                peerSwitchFailure(
                  input.machineId,
                  "activateLocalCoordinator",
                  cause,
                  "target_not_ready",
                ),
              ),
            );
          ready = true;
        }

        const finalized = yield* database
          .transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const snapshots = BotRepository.makeBotSnapshotPlane(sql);
              yield* assertRecordedHomeAuthority(sql, {
                ...expectedSwitchHome,
                operation: "activateLocalCoordinator",
              });
              const current = yield* readCoordinatorRawRow(sql, input.botId);
              if (
                current === null ||
                current.activeMachineId !== input.machineId ||
                current.activeEpoch !== input.expectedNewEpoch ||
                current.status !== "recovering"
              ) {
                return yield* new BotSwitchPeerError({
                  machineId: input.machineId,
                  operation: "activateLocalCoordinator",
                  reason: `coordinator state for ${input.botId} changed before activation completed`,
                  code: "switch_conflict",
                });
              }
              const homeMachine = current.homeMachineId ?? input.homeMachineId ?? null;
              yield* snapshots.markCoordinatorStateActive({
                botId: input.botId,
                activeMachineId: input.machineId,
                activeEpoch: input.expectedNewEpoch,
                switchId: input.switchId,
                homeSnapshotVersion: input.manifest.version,
                homeMachineId: homeMachine,
                updatedAt: nowIso,
              });
              const prepareRow = yield* getPrepareRow(sql, input.switchId);
              if (prepareRow === undefined) {
                return yield* new BotSwitchPeerError({
                  machineId: input.machineId,
                  operation: "activateLocalCoordinator",
                  reason: `prepared switch ${input.switchId} disappeared before activation`,
                  code: "coordinator_unavailable",
                });
              }
              const result: BotSwitchPeerCommitLocalCoordinatorResult = {
                activated: true,
                homeChatId: resolvedHomeChatId,
                ...(homeThreadId === undefined ? {} : { homeThreadId }),
                snapshotDigest: prepareRow.snapshot_digest,
                materializedDir: prepareRow.materialized_dir,
                verifiedFiles: Number(prepareRow.verified_files),
                leaseExpiresAt: Number(prepareRow.lease_expires_at),
                ready,
                activeSessionBindings,
              };
              yield* sql`
                UPDATE bot_switch_prepares
                SET status = 'activated',
                  result_json = ${encodeJsonValue(result)},
                  updated_at = ${nowIso}
                WHERE switch_id = ${input.switchId}
              `;
              return result;
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              peerSwitchFailure(input.machineId, "activateLocalCoordinator", cause),
            ),
          );
        return {
          activated: true,
          homeChatId: finalized.homeChatId ?? resolvedHomeChatId,
          ...(finalized.homeThreadId === undefined ? {} : { homeThreadId: finalized.homeThreadId }),
          ready: finalized.ready,
          activeSessionBindings: finalized.activeSessionBindings,
        } satisfies BotSwitchPeerActivateLocalCoordinatorResult;
      }).pipe(Effect.onError(() => (staged ? cleanup : Effect.void)));
    });

export const makeCommitLocalCoordinator =
  (database: BotSwitchDatabase, options: ActivateLocalCoordinatorOptions = {}) =>
  (
    input: BotSwitchPeerCommitLocalCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerCommitLocalCoordinatorResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const prepared = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* assertRecordedHomeAuthority(sql, {
              machineId: input.machineId,
              botId: input.botId,
              ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
              operation: "commitLocalCoordinator",
            });
            if (!(yield* tableExists(sql, "bot_switch_prepares"))) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: `switch ${input.switchId} was never prepared on this machine`,
                code: "activation_not_prepared",
              });
            }
            const row = yield* getPrepareRow(sql, input.switchId);
            if (row === undefined) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: `switch ${input.switchId} was never prepared on this machine`,
                code: "activation_not_prepared",
              });
            }
            yield* assertPrepareMatches(row, {
              ...input,
              operation: "commitLocalCoordinator",
            });
            if (row.status === "activated") {
              const stored = decodeStoredActivationResult(row.result_json ?? "");
              if (Option.isSome(stored)) return { kind: "replay" as const, result: stored.value };
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: `activated switch ${input.switchId} has no stored result`,
                code: "coordinator_unavailable",
              });
            }
            if (Number(row.lease_expires_at) <= nowMs) {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: `the activation lease for switch ${input.switchId} expired`,
                code: "lease_expired",
              });
            }
            if (row.status !== "prepared") {
              return yield* new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: `switch ${input.switchId} is ${row.status}`,
                code: "activation_aborted",
              });
            }
            return { kind: "prepared" as const, row };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(input.machineId, "commitLocalCoordinator", cause),
          ),
        );
      if (prepared.kind === "replay") return prepared.result;
      const activationInput = yield* decodePreparedActivation(prepared.row, input);
      const activated = yield* makeActivateLocalCoordinator(database, options)(activationInput);
      const stored = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const row = yield* getPrepareRow(sql, input.switchId);
            return row === undefined
              ? Option.none()
              : decodeStoredActivationResult(row.result_json ?? "");
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(input.machineId, "commitLocalCoordinator", cause),
          ),
        );
      if (Option.isSome(stored)) return stored.value;
      return {
        activated: true,
        ...(activated.homeChatId === undefined ? {} : { homeChatId: activated.homeChatId }),
        ...(activated.homeThreadId === undefined ? {} : { homeThreadId: activated.homeThreadId }),
        snapshotDigest: prepared.row.snapshot_digest,
        materializedDir: prepared.row.materialized_dir,
        verifiedFiles: Number(prepared.row.verified_files),
        leaseExpiresAt: Number(prepared.row.lease_expires_at),
        ready: activated.ready === true,
        activeSessionBindings: activated.activeSessionBindings ?? 0,
      };
    });

export const makeAbortLocalCoordinator =
  (database: BotSwitchDatabase) =>
  (
    input: BotSwitchPeerAbortLocalCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerAbortLocalCoordinatorResult, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const snapshots = BotRepository.makeBotSnapshotPlane(sql);
          const changedAt = DateTime.formatIso(yield* DateTime.now);
          yield* assertRecordedHomeAuthority(sql, {
            machineId: input.machineId,
            botId: input.botId,
            ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
            operation: "abortLocalCoordinator",
          });
          if (yield* tableExists(sql, "bot_switch_prepares")) {
            const row = yield* getPrepareRow(sql, input.switchId);
            if (row !== undefined) {
              yield* assertPrepareMatches(row, {
                machineId: input.machineId,
                botId: input.botId,
                switchId: input.switchId,
                expectedNewEpoch: input.expectedNewEpoch,
                ...(input.snapshotDigest === undefined
                  ? {}
                  : { snapshotDigest: input.snapshotDigest }),
                ...(input.homeMachineId === undefined
                  ? {}
                  : { homeMachineId: input.homeMachineId }),
                operation: "abortLocalCoordinator",
                allowTerminal: true,
              });
              if (row.status !== "aborted") {
                yield* sql`
                  UPDATE bot_switch_prepares
                  SET status = 'aborted',
                    updated_at = ${changedAt}
                  WHERE switch_id = ${input.switchId}
                `;
              }
            }
          }
          let clearedCoordinator = false;
          if (yield* tableExists(sql, "bot_coordinator_state")) {
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            const current = yield* readCoordinatorRawRow(sql, input.botId);
            const matches =
              current !== null &&
              current.activeMachineId === input.machineId &&
              current.activeEpoch === input.expectedNewEpoch &&
              ((columns.has("active_switch_id") && current.activeSwitchId === input.switchId) ||
                !columns.has("active_switch_id"));
            if (matches) {
              yield* snapshots.deleteCoordinatorState(input.botId);
              clearedCoordinator = true;
              if (yield* tableExists(sql, "bot_session_bindings")) {
                const bindingColumns = yield* tableColumns(sql, "bot_session_bindings");
                if (
                  bindingColumns.has("status") &&
                  bindingColumns.has("bot_epoch") &&
                  bindingColumns.has("environment_id")
                ) {
                  yield* snapshots.revokeEpochSessionBindings({
                    botId: input.botId,
                    environmentId: input.machineId,
                    expectedEpoch: input.expectedNewEpoch,
                    updatedAt: changedAt,
                  });
                }
              }
              if (yield* tableExists(sql, "chat_bindings")) {
                yield* snapshots.closeReadyChatBindings({
                  botId: input.botId,
                  environmentId: input.machineId,
                  updatedAt: changedAt,
                });
              }
            }
          }
          return {
            aborted: true,
            clearedCoordinator,
          } satisfies BotSwitchPeerAbortLocalCoordinatorResult;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(input.machineId, "abortLocalCoordinator", cause),
        ),
      );

export const makeRenewLocalCoordinatorLease =
  (database: BotSwitchDatabase) =>
  (
    input: BotSwitchPeerRenewLocalCoordinatorLeaseInput,
  ): Effect.Effect<BotSwitchPeerRenewLocalCoordinatorLeaseResult, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const changedAt = DateTime.formatIso(yield* DateTime.now);
          yield* assertRecordedHomeAuthority(sql, {
            machineId: input.machineId,
            botId: input.botId,
            ...(input.homeMachineId === undefined ? {} : { homeMachineId: input.homeMachineId }),
            operation: "renewLocalCoordinatorLease",
          });
          if (!(yield* tableExists(sql, "bot_switch_prepares"))) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "renewLocalCoordinatorLease",
              reason: `switch ${input.switchId} was never prepared on this machine`,
              code: "activation_not_prepared",
            });
          }
          const row = yield* getPrepareRow(sql, input.switchId);
          if (row === undefined) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "renewLocalCoordinatorLease",
              reason: `switch ${input.switchId} was never prepared on this machine`,
              code: "activation_not_prepared",
            });
          }
          yield* assertPrepareMatches(row, {
            ...input,
            operation: "renewLocalCoordinatorLease",
          });
          if (row.status === "activated") {
            return {
              renewed: true,
              leaseExpiresAt: Number(row.lease_expires_at),
            } satisfies BotSwitchPeerRenewLocalCoordinatorLeaseResult;
          }
          if (row.status !== "prepared") {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "renewLocalCoordinatorLease",
              reason: `switch ${input.switchId} is ${row.status}`,
              code: "activation_aborted",
            });
          }
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          const leaseExpiresAt = Math.max(Number(row.lease_expires_at), nowMs + 5 * 60 * 1000);
          if (!Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= 0) {
            return yield* new BotSwitchPeerError({
              machineId: input.machineId,
              operation: "renewLocalCoordinatorLease",
              reason: "the renewed lease expiry is invalid",
              code: "lease_expired",
            });
          }
          yield* sql`
            UPDATE bot_switch_prepares
            SET lease_expires_at = ${leaseExpiresAt},
              updated_at = ${changedAt}
            WHERE switch_id = ${input.switchId}
              AND status = 'prepared'
          `;
          return {
            renewed: true,
            leaseExpiresAt,
          } satisfies BotSwitchPeerRenewLocalCoordinatorLeaseResult;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(input.machineId, "renewLocalCoordinatorLease", cause),
        ),
      );

export const makeConfirmHomeCoordinator =
  (
    database: BotSwitchDatabase,
    localMachineId: string,
    leaseTtlMs = 60_000,
    conversation?: BotConversationService.BotConversationService["Service"],
  ) =>
  (
    input: BotSwitchPeerConfirmCoordinatorInput,
  ): Effect.Effect<BotSwitchPeerConfirmCoordinatorResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const confirmed = yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            const deny = (reason: string, code = "coordinator_not_active") =>
              Effect.fail(
                new BotSwitchPeerError({
                  machineId: localMachineId,
                  operation: "confirmHomeCoordinator",
                  reason,
                  code,
                }),
              );
            if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
              return yield* deny(`bot ${input.botId} has no coordinator state here`);
            }
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            const state = yield* snapshots.readCoordinatorState(input.botId);
            if (
              state === null ||
              state.status !== "active" ||
              state.activeMachineId !== input.machineId ||
              state.activeEpoch !== input.expectedEpoch
            ) {
              return yield* deny(
                `bot ${input.botId} is not active on ${input.machineId} at epoch ${input.expectedEpoch}`,
              );
            }
            if (!columns.has("active_switch_id") || state.activeSwitchId !== input.switchId) {
              return yield* deny(
                `bot ${input.botId} active switch is ${state.activeSwitchId ?? "none"}, not ${input.switchId}`,
              );
            }
            if (yield* tableExists(sql, "bot_switch_log")) {
              const switchRows = yield* sql<{
                readonly switch_id: string;
                readonly status: string;
                readonly to_machine_id: string;
                readonly new_epoch: number | null;
              }>`
                SELECT switch_id, status, to_machine_id, new_epoch
                FROM bot_switch_log
                WHERE switch_id = ${input.switchId}
                LIMIT 1
              `;
              const switchRow = switchRows[0];
              if (
                switchRow === undefined ||
                switchRow.status !== "ready" ||
                switchRow.to_machine_id !== input.machineId ||
                Number(switchRow.new_epoch) !== input.expectedEpoch
              ) {
                return yield* deny(
                  `switch ${input.switchId} is not ready for ${input.machineId} at epoch ${input.expectedEpoch}`,
                );
              }
            }
            if (yield* tableExists(sql, "bots")) {
              const botColumns = yield* tableColumns(sql, "bots");
              if (botColumns.has("status")) {
                const bot = yield* snapshots.readBotState(input.botId);
                const status = bot?.status;
                if (status === "paused" || status === "archived") {
                  return yield* deny(
                    `bot ${input.botId} is ${status}; it takes no turns`,
                    "bot_not_active",
                  );
                }
              }
            }
            return {
              confirmed: true,
              activeMachineId: input.machineId,
              activeEpoch: input.expectedEpoch,
              activeSwitchId: input.switchId,
              leaseExpiresAt: nowMs + leaseTtlMs,
            } satisfies BotSwitchPeerConfirmCoordinatorResult;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(localMachineId, "confirmHomeCoordinator", cause),
          ),
        );
      const resolveChatModelSelection = (
        conversation as
          | Partial<
              Pick<
                BotConversationService.BotConversationService["Service"],
                "resolveChatModelSelection"
              >
            >
          | undefined
      )?.resolveChatModelSelection;
      if (input.chatId === undefined || typeof resolveChatModelSelection !== "function") {
        return confirmed;
      }
      const resolved = yield* resolveChatModelSelection({
        botId: input.botId,
        chatId: input.chatId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new BotSwitchPeerError({
              machineId: localMachineId,
              operation: "confirmHomeCoordinator",
              reason: cause.message,
              code:
                cause._tag === "BotNotFoundError"
                  ? "chat_not_found"
                  : "model_selection_unavailable",
            }),
        ),
      );
      return {
        ...confirmed,
        resolvedModelSelection: {
          ...(resolved.modelSelection === undefined
            ? {}
            : { modelSelection: resolved.modelSelection }),
          source: resolved.source,
          inherited: resolved.inherited,
        },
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
  },
): Effect.Effect<
  {
    readonly activeMachineId: string;
    readonly activeEpoch: number;
    readonly status: string;
    readonly activeSwitchId: string | null;
    readonly homeMachineId: string | null;
  },
  BotSwitchPeerError
> =>
  database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const snapshots = BotRepository.makeBotSnapshotPlane(sql);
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
        const stateColumns = yield* tableColumns(sql, "bot_coordinator_state");
        const row = yield* snapshots.readCoordinatorState(input.botId);
        if (row === null) {
          return yield* notActive(`bot ${input.botId} is not registered here`);
        }
        const activeMachineId = row.activeMachineId;
        const activeEpoch = row.activeEpoch;
        const status = row.status;
        const activeSwitchId = stateColumns.has("active_switch_id") ? row.activeSwitchId : null;
        const homeMachineId = stateColumns.has("home_machine_id") ? row.homeMachineId : null;
        if (activeMachineId !== localMachineId) {
          return yield* notActive(
            `bot ${input.botId} is coordinated by ${activeMachineId}, not ${localMachineId}`,
          );
        }
        if (status !== "active") {
          return yield* notActive(`bot ${input.botId} is ${status}, not active`);
        }
        if (activeEpoch !== input.expectedEpoch) {
          return yield* notActive(
            `bot ${input.botId} is at epoch ${activeEpoch}, not ${input.expectedEpoch}`,
          );
        }
        if (yield* tableExists(sql, "bots")) {
          const botColumns = yield* tableColumns(sql, "bots");
          if (botColumns.has("status")) {
            const bot = yield* snapshots.readBotState(input.botId);
            const botStatus = bot?.status;
            if (botStatus === "paused" || botStatus === "archived") {
              return yield* notActive(
                `bot ${input.botId} is ${botStatus}; it takes no forwarded turns`,
                "bot_not_active",
              );
            }
          }
        }
        if (input.expectedSwitchId !== undefined) {
          if (!stateColumns.has("active_switch_id")) {
            return yield* notActive(
              `bot ${input.botId} has no recorded active switch for ${input.expectedSwitchId}`,
            );
          }
          if (activeSwitchId !== input.expectedSwitchId) {
            return yield* notActive(
              `bot ${input.botId} active switch is ${activeSwitchId ?? "none"}, not ${input.expectedSwitchId}`,
            );
          }
        }
        if (input.expectedHomeMachineId !== undefined) {
          if (!stateColumns.has("home_machine_id")) {
            return yield* notActive(
              `bot ${input.botId} has no recorded home authority`,
              "home_authority_mismatch",
            );
          }
          if (homeMachineId !== input.expectedHomeMachineId) {
            return yield* notActive(
              `bot ${input.botId} is not homed on ${input.expectedHomeMachineId}`,
              "home_authority_mismatch",
            );
          }
        }
        return {
          activeMachineId,
          activeEpoch,
          status,
          activeSwitchId,
          homeMachineId,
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
 * Runs a turn H forwarded to this active coordinator: resolves the explicitly named target chat,
 * sends the prompt through the orchestrator, waits for its reply, and returns the turn's history
 * events for H to order. A missing or closed target is refused with a specific code; it is never
 * redirected to the Home chat, and no Home file is written back — H is the single writer.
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
      const targetChatId = input.target?.chatId;
      const localBindingGeneration =
        targetChatId === undefined
          ? null
          : yield* options.conversation.getChatLocation(targetChatId).pipe(
              Effect.map((location) =>
                Option.isSome(location) && location.value.state === "ready"
                  ? Number(location.value.generation)
                  : null,
              ),
              Effect.orElseSucceed(() => null),
            );
      const resolved = yield* materializeBotTurnTarget({
        botId: input.botId,
        target: input.target,
        chats,
        createChat: options.repository.createChat,
        localBindingGeneration,
      }).pipe(Effect.mapError((cause) => failure(errorText(cause), "chat_lookup_failed")));
      if (!resolved.ok) {
        return yield* failure(resolved.reason, resolved.code);
      }
      const chat = resolved.chat;
      const proactiveTarget = isProactiveChatMetadata(chat.metadata);
      const ready = yield* options.conversation
        .ensureChatReady(
          input.botId,
          chat.chatId,
          proactiveTarget
            ? { runtimeMode: "approval-required", interactionMode: "plan" }
            : undefined,
        )
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "chat_not_ready")));
      if (ready.threadId === null) {
        return yield* failure(
          `Chat ${ready.chat.chatId} has no bound Chaos thread yet`,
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
      const resolveChatModelSelection = (
        options.conversation as Partial<
          Pick<
            BotConversationService.BotConversationService["Service"],
            "resolveChatModelSelection"
          >
        >
      ).resolveChatModelSelection;
      const resolvedModelSelection: BotSwitchPeerResolvedModelSelection | undefined =
        input.resolvedModelSelection ??
        (typeof resolveChatModelSelection !== "function"
          ? undefined
          : yield* resolveChatModelSelection({ botId: input.botId, chatId: chat.chatId }).pipe(
              Effect.map((resolved): BotSwitchPeerResolvedModelSelection => ({
                ...(resolved.modelSelection === undefined
                  ? {}
                  : { modelSelection: resolved.modelSelection }),
                source: resolved.source,
                inherited: resolved.inherited,
              })),
              Effect.mapError((cause) => failure(errorText(cause), "model_selection_unavailable")),
            ));
      const userMessageId = `bot-switch-user-message:${input.commandId}`;
      const source: BotSwitchTurnSource =
        input.source !== undefined &&
        input.source !== null &&
        (BOT_SWITCH_TURN_SOURCES as ReadonlyArray<string>).includes(input.source)
          ? input.source
          : botSwitchTurnSourceFromCommandId(input.commandId);
      // The intent's session mode lands on this machine before the turn is sent, so a moved bot
      // keeps its per-turn tool restrictions (#7).
      if (input.sessionMode !== undefined && input.sessionMode !== null) {
        yield* BotTurnRunner.applyBotTurnSessionMode(
          yield* Effect.serviceOption(BotPersistence.BotDatabase).pipe(
            Effect.flatMap((option) =>
              Option.isSome(option) && option.value.enabled
                ? Effect.succeed(option.value)
                : Effect.fail(failure("bot persistence is unavailable", "storage_unavailable")),
            ),
          ),
          {
            botId: input.botId,
            environmentId: options.localMachineId,
            threadId: String(threadId),
            chatId: ready.chat.chatId,
            mode: input.sessionMode,
          },
        ).pipe(Effect.mapError((cause) => failure(errorText(cause), "session_mode_failed")));
      }
      // The same runner H's local path uses: it owns the timeout-interrupt rule and decides what
      // the run actually produced, so a failed or partial remote run is never reported as success.
      const turn = yield* BotTurnRunner.runBotTurn({
        threadManagement: options.threadManagement,
        projectId: String(shell.projectId),
        threadId: String(threadId),
        commandId: input.commandId,
        // The runner applies the documented turn ceiling; a forwarded tidy-up keeps its 10 minutes.
        timeoutMs: input.timeoutMs,
        send: () =>
          options.threadManagement
            .sendToThread({
              projectId: shell.projectId,
              commandId: CommandId.make(input.commandId),
              threadId,
              messageId: MessageId.make(userMessageId),
              text: input.text,
              attachments: [],
              ...(resolvedModelSelection?.modelSelection === undefined
                ? {}
                : { modelSelection: resolvedModelSelection.modelSelection }),
              mode: "queue",
              createdBy: source === "owner" ? "user" : "agent",
              creationSource: "server",
            })
            .pipe(
              Effect.map((sent) => ({ runId: String(sent.run.id) })),
              Effect.mapError(
                (cause) => new BotTurnRunner.BotTurnSendFailure({ reason: errorText(cause) }),
              ),
            ),
      });
      if (turn.status === "rejected") {
        return yield* failure(turn.reason, turn.code);
      }
      if (turn.runId === null) {
        return yield* failure(`Turn ${input.commandId} started without a run`, "turn_send_failed");
      }
      const runId = turn.runId;
      const projection = yield* options.threadManagement
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => failure(errorText(cause), "projection_failed")));
      const occurredAt = DateTime.formatIso(yield* DateTime.now);
      const reply = [...projection.messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            message.streaming !== true &&
            message.runId !== null &&
            String(message.runId) === runId,
        );
      const events: ReadonlyArray<Record<string, unknown>> = [
        {
          originEventId: `${input.commandId}:user`,
          originSeq: 0,
          role: "user",
          source,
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
          source,
          commandId: input.commandId,
          messageId: reply === undefined ? `${input.commandId}:assistant` : String(reply.id),
          text: turn.settlement.finalText,
          status: "complete",
          occurredAt,
        },
      ];
      const generation = ready.generation ?? 1;
      // The run's own end, as this machine's projection holds it: H only ever uses it as a lower
      // bound for its delivery grace, so it travels as an ISO instant — never `DateTime.Utc(...)`,
      // which a peer's `Date.parse` reads as NaN.
      const settledRun = projection.runs.find((run) => String(run.id) === runId);
      return {
        chatId: ready.chat.chatId,
        threadId: String(threadId),
        generation,
        runId,
        replyText: turn.settlement.finalText,
        settlement: turn.settlement.kind,
        settlementCompletedAt: isoInstantOrNull(settledRun?.completedAt),
        events,
      };
    });

/**
 * H's side of a Home write intent: the sender must be the bot's active coordinator at that epoch and
 * the bot must be homed here. A stale `baseVersion` is refused and never overwrites; the intent
 * stays recoverable on the executor when H is unreachable.
 */
export const makeCommitHomeWriteIntent =
  (options: { readonly localMachineId: string; readonly database: BotSwitchDatabase }) =>
  (
    input: BotSwitchPeerHomeWriteIntentInput,
  ): Effect.Effect<BotSwitchPeerHomeWriteIntentResult, BotSwitchPeerError> =>
    options.database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const snapshots = BotRepository.makeBotSnapshotPlane(sql);
          const reject = (code: string, detail: string) =>
            Effect.succeed({
              committed: false as const,
              reason: "authority_rejected" as const,
              detail: `${code}: ${detail}`,
            });
          if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
            return yield* reject(
              "coordinator_unavailable",
              "this machine has no coordinator state for any bot",
            );
          }
          const columns = yield* tableColumns(sql, "bot_coordinator_state");
          const row = yield* snapshots.readCoordinatorState(input.botId);
          if (row === null) {
            return yield* reject(
              "coordinator_unavailable",
              `bot ${input.botId} is not registered here`,
            );
          }
          const activeMachineId = row.activeMachineId;
          const activeEpoch = row.activeEpoch;
          const status = row.status;
          if (status !== "active") {
            const code =
              status === "paused_switching"
                ? "coordinator_switching"
                : status === "recovering"
                  ? "coordinator_recovering"
                  : "coordinator_unavailable";
            return yield* reject(code, `bot ${input.botId} coordinator is ${status}, not active`);
          }
          if (activeMachineId !== input.sourceMachineId) {
            return yield* reject(
              "coordinator_unavailable",
              `bot ${input.botId} is coordinated by ${activeMachineId}, not ${input.sourceMachineId}`,
            );
          }
          if (activeEpoch !== input.executionEpoch) {
            return yield* reject(
              "epoch_mismatch",
              `bot ${input.botId} is at epoch ${activeEpoch}, not ${input.executionEpoch}`,
            );
          }
          if (input.switchId !== undefined && columns.has("active_switch_id")) {
            const activeSwitch = row.activeSwitchId;
            if (activeSwitch !== input.switchId) {
              return yield* reject(
                "switch_mismatch",
                `bot ${input.botId} active switch is ${activeSwitch ?? "none"}, not ${input.switchId}`,
              );
            }
          }
          if (columns.has("home_machine_id")) {
            const home = row.homeMachineId;
            if (home !== null && home !== options.localMachineId) {
              return yield* reject(
                "not_home",
                `bot ${input.botId} is homed on ${home}, not ${options.localMachineId}`,
              );
            }
          }
          const botColumns = yield* tableColumns(sql, "bots");
          if (botColumns.has("status")) {
            const bot = yield* snapshots.readBotState(input.botId);
            const botStatus = bot?.status;
            if (botStatus === "paused") {
              return yield* reject(
                "bot_paused",
                `bot ${input.botId} is paused; refusing a Home write`,
              );
            }
            if (botStatus === "archived") {
              return yield* reject(
                "bot_archived",
                `bot ${input.botId} is archived; refusing a Home write`,
              );
            }
          }
          const outcome = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
            botId: input.botId,
            path: input.path,
            clientRequestId: input.clientRequestId,
            baseVersion: input.baseVersion,
            content: input.content,
          });
          if (outcome.status === "conflict") {
            const current = yield* snapshots.readHomeFileSnapshot({
              botId: input.botId,
              path: input.path,
              hasRevision: true,
            });
            return {
              committed: false as const,
              reason: "version_conflict" as const,
              currentVersion: outcome.currentVersion,
              currentRevision: current?.revision ?? outcome.currentVersion,
              ...(current === null ? {} : { currentContent: current.content }),
            };
          }
          if (outcome.status === "rejected") {
            return {
              committed: false as const,
              reason: "authority_rejected" as const,
              detail: outcome.detail,
            };
          }
          return {
            committed: true as const,
            revision: outcome.revision,
            replayed: outcome.replayed,
          };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(input.sourceMachineId, "commitHomeWriteIntent", cause),
        ),
      );

/**
 * H's side of a proxied Home MCP operation: this machine must be the bot's recorded Home writer
 * and either the active coordinator at this exact epoch/switch, or (for an in-flight worker
 * report only) the worker's thread must still be bot-managed on H.
 */
export interface BotHomeMcpServices {
  readonly mcp?: BotMcpService.BotMcpService["Service"] | undefined;
  readonly threadLaunch?: ThreadLaunchService.ThreadLaunchService["Service"] | undefined;
  readonly managedProjectFolders?:
    | ManagedProjectFolders.ManagedProjectFolders["Service"]
    | undefined;
  readonly threadManagement?:
    | ThreadManagementService.ThreadManagementService["Service"]
    | undefined;
  readonly providerRegistry?: ProviderRegistry.ProviderRegistry["Service"] | undefined;
  readonly peerForwarding?: PeerForwarding.PeerForwarding["Service"] | undefined;
  readonly repository?: BotRepository.BotRepository["Service"] | undefined;
  readonly projectService?: ProjectService.ProjectService["Service"] | undefined;
  readonly gitVcsDriver?: GitVcsDriver.GitVcsDriver["Service"] | undefined;
  readonly pullRequestWatch?:
    | PullRequestWatchService.PullRequestWatchService["Service"]
    | undefined;
  readonly orchestrator?: Orchestrator.OrchestratorV2["Service"] | undefined;
  readonly handoff?: BotHandoffService.BotHandoffService["Service"] | undefined;
  readonly automation?: BotAutomationService.BotAutomationService["Service"] | undefined;
  readonly conversation?: BotConversationService.BotConversationService["Service"] | undefined;
  readonly gate?: BotMaintenanceGateShape | undefined;
}

export const makeExecuteHomeMcp =
  (options: {
    readonly localMachineId: string;
    readonly database: BotSwitchDatabase;
    readonly services?: BotHomeMcpServices | undefined;
  }) =>
  (
    input: BotSwitchPeerHomeMcpInput,
  ): Effect.Effect<BotSwitchPeerHomeMcpResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const fail = (code: string, reason: string) =>
        Effect.fail(
          new BotSwitchPeerError({
            machineId: options.localMachineId,
            operation: "executeHomeMcp",
            reason,
            code,
          }),
        );
      const verdict = yield* options.database
        .transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            classifyLocalHomeWriter(sql, {
              botId: input.botId,
              localMachineId: options.localMachineId,
            }),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(options.localMachineId, "executeHomeMcp", cause),
          ),
        );
      if (verdict.kind === "unmigrated") {
        return yield* fail(
          "home_authority_unknown",
          `bot ${input.botId} has no recorded Home authority column on this machine`,
        );
      }
      if (verdict.kind === "not_home") {
        return yield* fail(
          "not_home",
          `bot ${input.botId} is homed on ${verdict.homeMachineId}, not ${options.localMachineId}`,
        );
      }
      const authority = yield* options.database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
              return {
                ok: false as const,
                reason: "this machine has no coordinator state for any bot",
              };
            }
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            const row = yield* snapshots.readCoordinatorState(input.botId);
            if (row !== null) {
              const status = row.status;
              const activeMachineId = row.activeMachineId;
              const activeEpoch = row.activeEpoch;
              const activeSwitchId = columns.has("active_switch_id") ? row.activeSwitchId : null;
              if (
                status === "active" &&
                activeMachineId === input.environmentId &&
                activeEpoch === input.epoch &&
                activeSwitchId === input.switchId
              ) {
                return { ok: true as const };
              }
            }
            if (
              input.roleKind === "work" &&
              (input.operation === "worker.report" || input.operation === "memory.read")
            ) {
              const bindingId = input.bindingId?.trim() ?? "";
              if (bindingId.length === 0) {
                return { ok: false as const, reason: "worker report has no binding id" };
              }
              if (
                !(yield* tableExists(sql, "bot_workers")) ||
                !(yield* tableExists(sql, "bot_thread_control"))
              ) {
                return { ok: false as const, reason: "worker authority tables are unavailable" };
              }
              const workers = yield* sql<{ readonly worker_id: string }>`
                SELECT w.worker_id
                FROM bot_workers w
                JOIN bot_thread_control c
                  ON c.thread_id = w.worker_thread_id
                 AND c.bot_id = w.bot_id
                 AND c.binding_id = w.binding_id
                 AND (
                   c.environment_id = w.worker_environment_id
                   OR c.environment_id = w.target_environment_id
                 )
                WHERE w.bot_id = ${input.botId}
                  AND w.binding_id = ${bindingId}
                  AND w.worker_thread_id = ${input.threadId}
                  AND (
                    w.worker_environment_id = ${input.environmentId}
                    OR w.target_environment_id = ${input.environmentId}
                  )
                  AND c.state = 'bot_managed'
                  AND c.bot_id = ${input.botId}
                  AND c.binding_id = ${bindingId}
                LIMIT 1
              `;
              if (workers.length > 0) return { ok: true as const };
              return {
                ok: false as const,
                reason: `no active worker thread control matches bot ${input.botId} on ${input.environmentId}/${input.threadId}`,
              };
            }
            return {
              ok: false as const,
              reason:
                row === null
                  ? `bot ${input.botId} is not registered here`
                  : `bot ${input.botId} is not coordinated by ${input.environmentId} at epoch ${input.epoch} switch ${input.switchId}`,
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(options.localMachineId, "executeHomeMcp", cause),
          ),
        );
      if (!authority.ok) {
        return yield* fail("authority_rejected", authority.reason);
      }
      const captured = options.services;
      const mcp =
        captured?.mcp ??
        Option.getOrUndefined(yield* Effect.serviceOption(BotMcpService.BotMcpService));
      if (mcp === undefined) {
        return yield* fail(
          "home_mcp_handler_not_configured",
          "BotMcpService is unavailable on this machine",
        );
      }
      const threadLaunch =
        captured?.threadLaunch ??
        Option.getOrUndefined(yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService));
      const managedProjectFolders =
        captured?.managedProjectFolders ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
        );
      const threadManagement =
        captured?.threadManagement ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService),
        );
      const providerRegistry =
        captured?.providerRegistry ??
        Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry));
      const peerForwarding =
        captured?.peerForwarding ??
        Option.getOrUndefined(yield* Effect.serviceOption(PeerForwarding.PeerForwarding));
      const repository =
        captured?.repository ??
        Option.getOrUndefined(yield* Effect.serviceOption(BotRepository.BotRepository));
      const projectService =
        captured?.projectService ??
        Option.getOrUndefined(yield* Effect.serviceOption(ProjectService.ProjectService));
      const gitVcsDriver =
        captured?.gitVcsDriver ??
        Option.getOrUndefined(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));
      const pullRequestWatch =
        captured?.pullRequestWatch ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(PullRequestWatchService.PullRequestWatchService),
        );
      const orchestrator =
        captured?.orchestrator ??
        Option.getOrUndefined(yield* Effect.serviceOption(Orchestrator.OrchestratorV2));
      const service = BotMcpService.withWorkerDispatchServices(mcp, {
        ...(threadLaunch === undefined ? {} : { threadLaunch }),
        ...(managedProjectFolders === undefined ? {} : { managedProjectFolders }),
        ...(threadManagement === undefined ? {} : { threadManagement }),
        ...(providerRegistry === undefined ? {} : { providerRegistry }),
        ...(peerForwarding === undefined ? {} : { peerForwarding }),
        ...(repository === undefined ? {} : { repository }),
        ...(projectService === undefined ? {} : { projectService }),
        ...(gitVcsDriver === undefined ? {} : { gitVcsDriver }),
        ...(pullRequestWatch === undefined ? {} : { pullRequestWatch }),
        ...(orchestrator === undefined ? {} : { orchestrator }),
      });
      let effect = service.executeTrustedHomeMcp({
        ...input,
        authorityFence: {
          issuer: input.environmentId,
          epoch: input.epoch,
          switchId: input.switchId,
          operation: input.operation,
          roleKind: input.roleKind,
          bindingId: input.bindingId ?? "",
        },
      });
      const handoff =
        captured?.handoff ??
        Option.getOrUndefined(yield* Effect.serviceOption(BotHandoffService.BotHandoffService));
      if (handoff !== undefined) {
        effect = effect.pipe(Effect.provideService(BotHandoffService.BotHandoffService, handoff));
      }
      const automation =
        captured?.automation ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(BotAutomationService.BotAutomationService),
        );
      if (automation !== undefined) {
        effect = effect.pipe(
          Effect.provideService(BotAutomationService.BotAutomationService, automation),
        );
      }
      const conversation =
        captured?.conversation ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(BotConversationService.BotConversationService),
        );
      if (conversation !== undefined) {
        effect = effect.pipe(
          Effect.provideService(BotConversationService.BotConversationService, conversation),
        );
      }
      const gate =
        captured?.gate ?? Option.getOrUndefined(yield* Effect.serviceOption(BotMaintenanceGate));
      if (gate !== undefined) {
        effect = effect.pipe(Effect.provideService(BotMaintenanceGate, gate));
      }
      return yield* effect;
    });

/**
 * Makes one logical chat ready on this machine for a bot whose active coordinator is here. The
 * chats row is created or refreshed without touching an existing active thread binding.
 */
export const makeEnsureLocalChat =
  (options: {
    readonly localMachineId: string;
    readonly database: BotSwitchDatabase;
    readonly conversation?: BotConversationService.BotConversationService["Service"] | undefined;
  }) =>
  (
    input: BotSwitchPeerEnsureChatInput,
  ): Effect.Effect<BotSwitchPeerEnsureChatResult, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const fail = (code: string, reason: string) =>
        Effect.fail(
          new BotSwitchPeerError({
            machineId: options.localMachineId,
            operation: "ensureLocalChat",
            reason,
            code,
          }),
        );
      const prepared = yield* options.database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            if (!(yield* tableExists(sql, "bot_coordinator_state"))) {
              return {
                ok: false as const,
                code: "coordinator_not_active",
                reason: "this machine has no coordinator state for any bot",
              };
            }
            const columns = yield* tableColumns(sql, "bot_coordinator_state");
            const row = yield* snapshots.readCoordinatorState(input.botId);
            if (row === null) {
              return {
                ok: false as const,
                code: "coordinator_not_active",
                reason: `bot ${input.botId} is not registered here`,
              };
            }
            const status = row.status;
            const activeMachineId = row.activeMachineId;
            const activeEpoch = row.activeEpoch;
            const activeSwitchId = columns.has("active_switch_id") ? row.activeSwitchId : null;
            if (
              status !== "active" ||
              activeMachineId !== options.localMachineId ||
              activeEpoch !== input.expectedEpoch ||
              activeSwitchId !== input.switchId
            ) {
              return {
                ok: false as const,
                code: "coordinator_not_active",
                reason: `bot ${input.botId} is not the active coordinator here at epoch ${input.expectedEpoch} switch ${input.switchId}`,
              };
            }
            const bot = yield* snapshots.readBotState(input.botId);
            if (bot === null) {
              return {
                ok: false as const,
                code: "target_not_ready",
                reason: `bot ${input.botId} is not present on this machine`,
              };
            }
            const existing = yield* snapshots.readChatSnapshot(input.chatId);
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            if (existing === null) {
              const title =
                input.title === undefined
                  ? input.chatKind === "home"
                    ? "Home"
                    : "Side chat"
                  : input.title;
              const metadataJson = encodeJsonValue(input.metadata ?? {});
              yield* snapshots.insertChatSnapshot({
                chatId: input.chatId,
                botId: input.botId,
                kind: input.chatKind,
                title,
                metadataJson,
                createdEpoch: input.expectedEpoch,
                nowIso,
              });
              return { ok: true as const };
            }
            if (existing.botId !== input.botId) {
              return {
                ok: false as const,
                code: "authority_rejected",
                reason: `chat ${input.chatId} belongs to another bot on this machine`,
              };
            }
            if (existing.kind !== input.chatKind) {
              return {
                ok: false as const,
                code: "authority_rejected",
                reason: `chat ${input.chatId} is ${existing.kind}, not ${input.chatKind}`,
              };
            }
            if (existing.status !== "open") {
              return {
                ok: false as const,
                code: "target_not_ready",
                reason: `chat ${input.chatId} is ${existing.status}; only an open chat can be made ready`,
              };
            }
            const latestBinding = (yield* tableExists(sql, "chat_bindings"))
              ? yield* snapshots.readLatestChatBinding({
                  chatId: input.chatId,
                  botId: input.botId,
                })
              : null;
            const generationIncremented =
              latestBinding !== null && input.generation > latestBinding.generation;
            const activeThread =
              latestBinding !== null &&
              latestBinding.status === "ready" &&
              latestBinding.isCurrent &&
              latestBinding.threadId.trim().length > 0;
            if (generationIncremented && latestBinding !== null) {
              yield* snapshots.supersedeChatBinding({
                chatId: input.chatId,
                botId: input.botId,
                generation: latestBinding.generation,
                updatedAt: nowIso,
              });
            }
            const nextTitle = input.title === undefined ? existing.title : input.title;
            let nextMetadataJson = existing.metadataJson;
            if (input.metadata !== undefined) {
              const decoded = decodeJsonRecord(existing.metadataJson);
              const existingMetadata = Option.isSome(decoded) ? decoded.value : {};
              const merged: Record<string, unknown> = {
                ...existingMetadata,
                ...input.metadata,
                ...(activeThread && !generationIncremented && latestBinding !== null
                  ? {
                      environmentId: latestBinding.environmentId,
                      threadId: latestBinding.threadId,
                      generation: latestBinding.generation,
                      locationState: existingMetadata["locationState"] ?? "ready",
                    }
                  : {}),
              };
              nextMetadataJson = encodeJsonValue(merged);
            }
            if (nextTitle !== existing.title || nextMetadataJson !== existing.metadataJson) {
              yield* snapshots.updateChatSnapshotDetails({
                chatId: input.chatId,
                botId: input.botId,
                title: nextTitle,
                metadataJson: nextMetadataJson,
                updatedAt: nowIso,
              });
            }
            return { ok: true as const };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            peerSwitchFailure(options.localMachineId, "ensureLocalChat", cause),
          ),
        );
      if (!prepared.ok) {
        return yield* fail(prepared.code, prepared.reason);
      }
      if (options.conversation === undefined) {
        return yield* fail(
          "target_not_ready",
          "no conversation service is available to open the chat",
        );
      }
      const runtimeMode = asRuntimeMode(input.runtimeMode);
      const interactionMode = asProviderInteractionMode(input.interactionMode);
      const ready = yield* options.conversation
        .ensureChatReady(
          input.botId,
          input.chatId,
          runtimeMode === undefined && interactionMode === undefined
            ? undefined
            : {
                ...(runtimeMode === undefined ? {} : { runtimeMode }),
                ...(interactionMode === undefined ? {} : { interactionMode }),
              },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotSwitchPeerError({
                machineId: options.localMachineId,
                operation: "ensureLocalChat",
                reason: `chat ${input.chatId} could not be made ready: ${cause.message}`,
                code: "target_not_ready",
              }),
          ),
        );
      const threadId = ready.threadId === null ? "" : String(ready.threadId).trim();
      if (threadId.length === 0) {
        return yield* fail("target_not_ready", `chat ${input.chatId} has no bound thread`);
      }
      if (ready.environmentId === null || String(ready.environmentId) !== options.localMachineId) {
        return yield* fail(
          "target_not_ready",
          `chat ${input.chatId} is bound to ${
            ready.environmentId === null ? "no environment" : String(ready.environmentId)
          }, not ${options.localMachineId}`,
        );
      }
      return {
        chatId: ready.chat.chatId,
        environmentId: options.localMachineId,
        threadId,
        generation: Number(ready.generation ?? input.generation),
      };
    });

export const makeProvisionLocalWorker =
  (database: BotSwitchDatabase, localMachineId: string) =>
  (
    input: BotSwitchPeerProvisionWorkerInput,
  ): Effect.Effect<BotSwitchPeerProvisionWorkerResult, BotSwitchPeerError> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const snapshots = BotRepository.makeBotSnapshotPlane(sql);
          const fail = (reason: string, code: string) =>
            Effect.fail(
              new BotSwitchPeerError({
                machineId: localMachineId,
                operation: "provisionLocalWorker",
                reason,
                code,
              }),
            );
          if (input.targetMachineId !== localMachineId) {
            return yield* fail(
              `expected local machine ${localMachineId}, got ${input.targetMachineId}`,
              "wrong_machine",
            );
          }
          if (
            input.peerEnvironmentId === undefined ||
            input.peerEnvironmentId !== input.homeMachineId
          ) {
            return yield* fail(
              `provision issuer ${input.homeMachineId} does not match this peer link session`,
              "home_authority_mismatch",
            );
          }
          if (
            !isBotSwitchPeerIdSafe(input.threadId) ||
            !isBotSwitchPeerIdSafe(input.bindingId) ||
            input.switchId.trim().length === 0 ||
            !Number.isInteger(input.epoch) ||
            input.epoch < 1 ||
            !Number.isInteger(input.controlVersion) ||
            input.controlVersion < 0
          ) {
            return yield* fail("invalid provision-worker request", "request_invalid");
          }
          if (
            !(yield* tableExists(sql, "bot_thread_control")) ||
            !(yield* tableExists(sql, "bot_session_bindings"))
          ) {
            return yield* fail(
              "this machine has no bot thread control or session binding tables",
              "target_not_ready",
            );
          }
          const nowIso = DateTime.formatIso(yield* DateTime.now);

          // Ensure the target can resolve this bot: a minimal bots row when the bot never lived
          // here (a worker dispatched to a third machine), without touching an existing row.
          if (yield* tableExists(sql, "bots")) {
            const bot = yield* snapshots.readBotState(input.botId);
            if (bot === null) {
              const botColumns = yield* tableColumns(sql, "bots");
              yield* snapshots.insertBotPlaceholderIfAbsent(botColumns, {
                botId: input.botId,
                activeEpoch: input.epoch,
                nowIso,
              });
            }
          }

          if (yield* tableExists(sql, "bot_coordinator_state")) {
            const coordinatorColumns = yield* tableColumns(sql, "bot_coordinator_state");
            if (!coordinatorColumns.has("home_machine_id")) {
              yield* sql`ALTER TABLE bot_coordinator_state ADD COLUMN home_machine_id TEXT`;
              coordinatorColumns.add("home_machine_id");
            }
            const state = yield* snapshots.readCoordinatorState(input.botId);
            if (state !== null) {
              const recordedHome =
                state.homeMachineId !== null && state.homeMachineId.trim().length > 0
                  ? state.homeMachineId
                  : null;
              if (recordedHome !== null && recordedHome !== input.homeMachineId) {
                return yield* fail(
                  `bot ${input.botId} is homed on ${recordedHome}, not ${input.homeMachineId}`,
                  "home_authority_mismatch",
                );
              }
              if (recordedHome === null) {
                yield* snapshots.updateCoordinatorHomeMachineId({
                  botId: input.botId,
                  homeMachineId: input.homeMachineId,
                  updatedAt: nowIso,
                });
              }
            } else {
              yield* snapshots.insertCoordinatorStateIfAbsent(coordinatorColumns, {
                botId: input.botId,
                activeMachineId: input.homeMachineId,
                activeEpoch: input.epoch,
                status: "active",
                activeSwitchId: input.switchId,
                pendingSwitchId: null,
                homeMachineId: input.homeMachineId,
                updatedAt: nowIso,
              });
            }
          }

          const controlRows = yield* sql<{
            readonly state: string;
            readonly bot_id: string | null;
            readonly binding_id: string | null;
          }>`
            SELECT state, bot_id, binding_id
            FROM bot_thread_control
            WHERE environment_id = ${localMachineId} AND thread_id = ${input.threadId}
            LIMIT 1
          `;
          const existingControl = controlRows[0];
          if (existingControl !== undefined) {
            if (
              existingControl.state === "user_taken_over" ||
              (existingControl.bot_id !== null && existingControl.bot_id !== input.botId) ||
              (existingControl.binding_id !== null &&
                existingControl.binding_id !== input.bindingId)
            ) {
              return yield* fail(
                `thread ${input.threadId} is already controlled by another owner on ${localMachineId}`,
                "target_binding_stale",
              );
            }
            yield* sql`
              UPDATE bot_thread_control
              SET state = 'bot_managed',
                bot_id = ${input.botId},
                binding_id = ${input.bindingId},
                control_version = ${input.controlVersion},
                updated_at = ${nowIso}
              WHERE environment_id = ${localMachineId} AND thread_id = ${input.threadId}
            `;
          } else {
            yield* sql`
              INSERT INTO bot_thread_control (
                environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
              ) VALUES (
                ${localMachineId}, ${input.threadId}, 'bot_managed', ${input.botId},
                ${input.bindingId}, ${input.controlVersion}, ${nowIso}
              )
            `;
          }

          const sessionColumns = yield* tableColumns(sql, "bot_session_bindings");
          const existingBindings = yield* snapshots.listThreadSessionBindings({
            botId: input.botId,
            environmentId: localMachineId,
            threadId: input.threadId,
          });
          const matching = existingBindings.find(
            (row) =>
              row.roleKind === "work" &&
              row.bindingId === input.bindingId &&
              row.status !== "revoked",
          );
          if (matching !== undefined) {
            yield* snapshots.revokeThreadSessionBindings({
              botId: input.botId,
              environmentId: localMachineId,
              threadId: input.threadId,
              updatedAt: nowIso,
              excludeSessionId: matching.sessionId,
            });
            yield* snapshots.reactivateWorkSessionBinding({
              botId: input.botId,
              sessionId: matching.sessionId,
              bindingId: input.bindingId,
              controlVersion: input.controlVersion,
              epoch: input.epoch,
              updatedAt: nowIso,
            });
          } else {
            yield* snapshots.revokeThreadSessionBindings({
              botId: input.botId,
              environmentId: localMachineId,
              threadId: input.threadId,
              updatedAt: nowIso,
            });
            const sessionId = `provision:${input.bindingId}:${localMachineId}:${input.threadId}`;
            yield* snapshots.upsertWorkSessionBinding(sessionColumns, {
              botId: input.botId,
              sessionId,
              environmentId: localMachineId,
              threadId: input.threadId,
              epoch: input.epoch,
              bindingId: input.bindingId,
              controlVersion: input.controlVersion,
              nowIso,
            });
          }
          return {
            provisioned: true,
            machineId: localMachineId,
            botId: input.botId,
            threadId: input.threadId,
            bindingId: input.bindingId,
            controlVersion: input.controlVersion,
            homeMachineId: input.homeMachineId,
          } satisfies BotSwitchPeerProvisionWorkerResult;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          peerSwitchFailure(localMachineId, "provisionLocalWorker", cause),
        ),
      );

/**
 * Runs the local turn executor behind the coordinator check, so a revoked or replaced process can
 * never execute a turn even when a session was already prepared for it.
 */
export const makeExecuteLocalTurnGate =
  (options: {
    readonly database: BotSwitchDatabase;
    readonly localMachineId: string;
    readonly confirmCoordinator?: (request: CoordinatorConfirmationRequest) => Effect.Effect<
      {
        readonly leaseExpiresAt: number;
        readonly resolvedModelSelection?: BotSwitchPeerResolvedModelSelection | undefined;
      },
      BotSwitchPeerError
    >;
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
      ...(input.issuer === undefined ? {} : { expectedHomeMachineId: input.issuer }),
    }).pipe(
      Effect.flatMap((active) => {
        const homeMachineId = active.homeMachineId;
        if (homeMachineId === null || homeMachineId === options.localMachineId) {
          return Effect.succeed<BotSwitchPeerResolvedModelSelection | undefined>(undefined);
        }
        const switchId = input.switchId ?? active.activeSwitchId;
        if (switchId === null || switchId.trim().length === 0) {
          return Effect.fail(
            new BotSwitchPeerError({
              machineId: options.localMachineId,
              operation: "executeLocalTurn",
              reason: `bot ${input.botId} has no switch authorizing its coordinator lease`,
              code: "coordinator_not_active",
            }),
          );
        }
        if (options.confirmCoordinator === undefined) {
          return Effect.fail(
            new BotSwitchPeerError({
              machineId: options.localMachineId,
              operation: "executeLocalTurn",
              reason: `bot ${input.botId} cannot re-confirm its coordinator lease with ${homeMachineId}`,
              code: "coordinator_unconfirmed",
            }),
          );
        }
        return options
          .confirmCoordinator({
            homeMachineId,
            botId: input.botId,
            expectedEpoch: input.expectedEpoch,
            switchId,
            ...(input.target?.chatId === undefined ? {} : { chatId: input.target.chatId }),
          })
          .pipe(Effect.map((confirmed) => confirmed.resolvedModelSelection));
      }),
      Effect.flatMap((resolvedModelSelection) =>
        options.execute === undefined
          ? Effect.fail(
              new BotSwitchPeerError({
                machineId: options.localMachineId,
                operation: "executeLocalTurn",
                reason: "no local turn executor is configured on this machine",
                code: "execute_handler_not_configured",
              }),
            )
          : options.execute({
              ...input,
              ...(resolvedModelSelection === undefined ? {} : { resolvedModelSelection }),
            }),
      ),
    );

/**
 * Answers H's pull for one run's native projection (spec §18.1). This machine only reports what its
 * own orchestrator sees: a projection it cannot read is `unreadable`, never a failed run, and a
 * thread it does not host is `not_here`.
 */
/**
 * Whether a thread is one this bot's own execution is bound to. A bound conversation thread or a
 * bot-managed work thread counts; anything else — another bot's chat, an ordinary thread — does not.
 */
const makeThreadBelongsToBot =
  (database: BotSwitchDatabase, localMachineId: string) =>
  (input: { readonly botId: string; readonly threadId: string }): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      // A verified worker stop that already passed this machine's worker-stop authorization names
      // the one thread it may act on; every other request still proves ownership from the DB.
      const workerStop = yield* Effect.serviceOption(BotWorkerStopAuthorization);
      if (
        Option.isSome(workerStop) &&
        workerStop.value.botId === input.botId &&
        workerStop.value.threadId === input.threadId
      ) {
        return true;
      }
      return yield* database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const snapshots = BotRepository.makeBotSnapshotPlane(sql);
            // Only a binding on this machine counts: the same thread id elsewhere is another copy.
            const boundConversation = yield* snapshots.hasReadyChatBinding({
              botId: input.botId,
              threadId: input.threadId,
              environmentId: localMachineId,
            });
            if (boundConversation) return true;
            const managedThread = yield* sql<{ readonly one: number }>`
              SELECT 1 AS one
              FROM bot_thread_control
              WHERE bot_id = ${input.botId}
                AND thread_id = ${input.threadId}
                AND environment_id = ${localMachineId}
                AND state IN ('bot_managed', 'user_taken_over')
              LIMIT 1
            `;
            return managedThread.length > 0;
          }),
        )
        .pipe(Effect.catchCause(() => Effect.succeed(false)));
    });

/**
 * A native instant as the wire carries it: an ISO string, never `String(DateTime.Utc)`. The
 * projection holds `DateTime.Utc` values, and the executor's `String()` form (`DateTime.Utc(...)`)
 * parses to NaN on the caller, which silently loses timer B's anchor and its run ordering.
 */
const isoInstantOrNull = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? DateTime.formatIso(DateTime.makeUnsafe(value)) : null;
  }
  if (typeof value === "object" && "epochMilliseconds" in value) {
    const millis = Number((value as { readonly epochMilliseconds: unknown }).epochMilliseconds);
    return Number.isFinite(millis) ? DateTime.formatIso(DateTime.makeUnsafe(millis)) : null;
  }
  return null;
};

export const makeReadRunStatus =
  (options: {
    readonly localMachineId: string;
    readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  }) =>
  (
    input: BotSwitchPeerRunStatusInput,
  ): Effect.Effect<BotSwitchPeerRunStatusOutput, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const failure = (reason: string): BotSwitchPeerError =>
        new BotSwitchPeerError({
          machineId: options.localMachineId,
          operation: "readRunStatus",
          reason,
        });
      const threadId = input.threadId;
      if (threadId === undefined || threadId.trim().length === 0) {
        return {
          state: "unreadable" as const,
          reason: "a run-status read needs a thread id or a resolvable command id",
        };
      }
      const shell = yield* options.threadManagement
        .getThreadShell(ThreadId.make(threadId))
        .pipe(
          Effect.mapError((cause) =>
            failure(cause instanceof Error ? cause.message : String(cause)),
          ),
        );
      if (shell === null) {
        return { state: "not_here" as const, reason: `thread ${threadId} is not here` };
      }
      const projection = yield* options.threadManagement
        .getThreadProjection(ThreadId.make(threadId))
        .pipe(
          Effect.mapError((cause) =>
            failure(cause instanceof Error ? cause.message : String(cause)),
          ),
          Effect.catch((cause) =>
            Effect.succeed({
              readable: false as const,
              reason: cause.reason,
            }),
          ),
        );
      if ("readable" in projection) {
        return { state: "unreadable" as const, reason: projection.reason };
      }
      const wireRun = (run: (typeof projection.runs)[number]) => ({
        id: String(run.id),
        status: String(run.status),
        userMessageId: run.userMessageId === undefined ? null : String(run.userMessageId),
        completedAt: isoInstantOrNull(run.completedAt),
        requestedAt: isoInstantOrNull(run.requestedAt),
        startedAt: isoInstantOrNull(run.startedAt),
        restartContinuationOfRunId:
          run.restartContinuationOfRunId === undefined
            ? null
            : String(run.restartContinuationOfRunId),
        usageLimitContinuationOfRunId:
          run.usageLimitContinuationOfRunId === undefined
            ? null
            : String(run.usageLimitContinuationOfRunId),
        manualContinuationOfRunId:
          run.manualContinuationOfRunId === undefined
            ? null
            : String(run.manualContinuationOfRunId),
      });
      const requestedRunId = input.runId ?? null;
      // A worker stop with no recorded run id (or a stale one) names only the thread and asks which
      // runs are live there now; it gets the run statuses and never the thread's transcript.
      const workerStopThreadScan =
        requestedRunId === null &&
        (input.switchId === BOT_WORKER_STOP_SWITCH_ID ||
          (input.commandId?.startsWith(BOT_WORKER_STOP_COMMAND_PREFIX) ?? false));
      if (workerStopThreadScan) {
        return {
          state: "readable" as const,
          threadId,
          runs: projection.runs.map(wireRun),
          messages: [],
        };
      }
      // The answer is one business execution's own runs and their messages, never the whole
      // thread: another turn in the same thread is not this caller's result to read.
      const anchorRunId = requestedRunId;
      const anchorUserMessageId =
        input.userMessageId === undefined || input.userMessageId === null
          ? null
          : String(input.userMessageId);
      // A caller that never recorded the run id (a send that crashed before recording it) still
      // names the execution's user message, so the answer stays scoped to that one turn.
      const anchorRun =
        anchorRunId !== null
          ? projection.runs.find((run) => String(run.id) === anchorRunId)
          : anchorUserMessageId === null
            ? undefined
            : projection.runs.find(
                (run) =>
                  run.userMessageId !== undefined &&
                  run.userMessageId !== null &&
                  String(run.userMessageId) === anchorUserMessageId,
              );
      if (anchorRunId !== null && anchorRun === undefined) {
        // The caller named a run this thread does not have: answer about nothing, not everything.
        return {
          state: "not_here" as const,
          reason: `thread ${threadId} has no run ${anchorRunId}`,
        };
      }
      if (anchorRun === undefined) {
        // No run and no user message to anchor on: answering with the whole thread would hand a
        // caller another turn's result, so answer about nothing.
        return {
          state: "not_here" as const,
          reason: `thread ${threadId} has no run for user message ${anchorUserMessageId ?? "(none)"}`,
        };
      }
      const chainIds = new Set<string>([String(anchorRun.id)]);
      for (;;) {
        const before = chainIds.size;
        for (const run of projection.runs) {
          const id = String(run.id);
          if (!chainIds.has(id)) continue;
          for (const child of [
            run.restartContinuationOfRunId,
            run.usageLimitContinuationOfRunId,
            run.manualContinuationOfRunId,
          ]) {
            if (child !== undefined && child !== null) chainIds.add(String(child));
          }
        }
        for (const run of projection.runs) {
          const id = String(run.id);
          for (const parent of [
            run.restartContinuationOfRunId,
            run.usageLimitContinuationOfRunId,
            run.manualContinuationOfRunId,
          ]) {
            if (parent !== undefined && parent !== null && chainIds.has(String(parent))) {
              chainIds.add(id);
            }
          }
        }
        if (chainIds.size === before) break;
      }
      chainIds.delete("");
      const scopedRuns = projection.runs.filter((run) => chainIds.has(String(run.id)));
      const scopedRunIds = new Set(scopedRuns.map((run) => String(run.id)));
      const byUserMessage =
        input.userMessageId === undefined || input.userMessageId === null
          ? []
          : projection.messages.filter(
              (message) =>
                message.role === "user" &&
                message.id !== undefined &&
                message.id !== null &&
                String(message.id) === input.userMessageId,
            );
      const messages = projection.messages.filter((message) => {
        // Only this execution's own turns: an assistant reply bound to one of the chain's runs, or
        // the one user message that started it.
        if (message.role === "assistant") {
          return (
            message.runId !== undefined &&
            message.runId !== null &&
            scopedRunIds.has(String(message.runId))
          );
        }
        return byUserMessage.includes(message);
      });
      return {
        state: "readable" as const,
        threadId,
        runs: scopedRuns.map(wireRun),
        messages: messages.map((message) => ({
          id: String(message.id),
          role: String(message.role),
          runId:
            message.runId === null || message.runId === undefined ? null : String(message.runId),
          text: typeof message.text === "string" ? message.text : null,
          streaming: message.streaming === true,
        })),
      };
    });

const INTERRUPTIBLE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/**
 * Delivers H's one interrupt request for a run it no longer waits for (spec §18.1). The command id
 * is derived from the run, so repeating the request never interrupts twice.
 */
export const makeInterruptRun =
  (options: {
    readonly localMachineId: string;
    readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  }) =>
  (
    input: BotSwitchPeerInterruptRunInput,
  ): Effect.Effect<BotSwitchPeerInterruptRunOutput, BotSwitchPeerError> =>
    Effect.gen(function* () {
      const shell = yield* options.threadManagement
        .getThreadShell(ThreadId.make(input.threadId))
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotSwitchPeerError({
                machineId: options.localMachineId,
                operation: "interruptRun",
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          ),
        );
      if (shell === null) {
        return {
          state: "unreadable" as const,
          reason: `thread ${input.threadId} is not here`,
        };
      }
      const projection = yield* options.threadManagement
        .getThreadProjection(ThreadId.make(input.threadId))
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      const run =
        projection === null
          ? undefined
          : projection.runs.find((candidate) => String(candidate.id) === input.runId);
      if (projection !== null && run === undefined) {
        // A readable thread that does not hold this run is not this bot's execution to stop.
        return {
          state: "unreadable" as const,
          reason: `thread ${input.threadId} has no run ${input.runId}`,
        };
      }
      if (run !== undefined && !INTERRUPTIBLE_RUN_STATUSES.has(String(run.status))) {
        return {
          state: "already_terminal" as const,
          threadId: input.threadId,
          status: String(run.status),
        };
      }
      yield* options.threadManagement
        .interruptThread({
          projectId: shell.projectId,
          commandId: CommandId.make(`bot-interrupt:${input.runId}`),
          threadId: ThreadId.make(input.threadId),
          runId: RunId.make(input.runId),
          reason: input.reason,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotSwitchPeerError({
                machineId: options.localMachineId,
                operation: "interruptRun",
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          ),
        );
      return { state: "interrupted" as const, threadId: input.threadId };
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
    const conversation = yield* Effect.serviceOption(BotConversationService.BotConversationService);
    const repository = yield* Effect.serviceOption(BotRepository.BotRepository);
    const threadManagement = yield* Effect.serviceOption(
      ThreadManagementService.ThreadManagementService,
    );
    const peerLinks = yield* Effect.serviceOption(PeerLinks.PeerLinks);
    const commandReceipts = yield* Effect.serviceOption(CommandReceiptStore.CommandReceiptStoreV2);
    const homeMcpMcp = yield* Effect.serviceOption(BotMcpService.BotMcpService);
    const homeMcpThreadLaunch = yield* Effect.serviceOption(
      ThreadLaunchService.ThreadLaunchService,
    );
    const homeMcpManagedProjectFolders = yield* Effect.serviceOption(
      ManagedProjectFolders.ManagedProjectFolders,
    );
    const homeMcpProviderRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const homeMcpPeerForwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    const homeMcpProjectService = yield* Effect.serviceOption(ProjectService.ProjectService);
    const homeMcpGitVcsDriver = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
    const homeMcpPullRequestWatch = yield* Effect.serviceOption(
      PullRequestWatchService.PullRequestWatchService,
    );
    const homeMcpOrchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
    const homeMcpHandoff = yield* Effect.serviceOption(BotHandoffService.BotHandoffService);
    const homeMcpAutomation = yield* Effect.serviceOption(
      BotAutomationService.BotAutomationService,
    );
    const homeMcpGate = yield* Effect.serviceOption(BotMaintenanceGate);
    const homeMcpServices: BotHomeMcpServices = {
      ...(Option.isSome(homeMcpMcp) ? { mcp: homeMcpMcp.value } : {}),
      ...(Option.isSome(homeMcpThreadLaunch) ? { threadLaunch: homeMcpThreadLaunch.value } : {}),
      ...(Option.isSome(homeMcpManagedProjectFolders)
        ? { managedProjectFolders: homeMcpManagedProjectFolders.value }
        : {}),
      ...(Option.isSome(threadManagement) ? { threadManagement: threadManagement.value } : {}),
      ...(Option.isSome(homeMcpProviderRegistry)
        ? { providerRegistry: homeMcpProviderRegistry.value }
        : {}),
      ...(Option.isSome(homeMcpPeerForwarding)
        ? { peerForwarding: homeMcpPeerForwarding.value }
        : {}),
      ...(Option.isSome(repository) ? { repository: repository.value } : {}),
      ...(Option.isSome(homeMcpProjectService)
        ? { projectService: homeMcpProjectService.value }
        : {}),
      ...(Option.isSome(homeMcpGitVcsDriver) ? { gitVcsDriver: homeMcpGitVcsDriver.value } : {}),
      ...(Option.isSome(homeMcpPullRequestWatch)
        ? { pullRequestWatch: homeMcpPullRequestWatch.value }
        : {}),
      ...(Option.isSome(homeMcpOrchestrator) ? { orchestrator: homeMcpOrchestrator.value } : {}),
      ...(Option.isSome(homeMcpHandoff) ? { handoff: homeMcpHandoff.value } : {}),
      ...(Option.isSome(homeMcpAutomation) ? { automation: homeMcpAutomation.value } : {}),
      ...(Option.isSome(conversation) ? { conversation: conversation.value } : {}),
      ...(Option.isSome(homeMcpGate) ? { gate: homeMcpGate.value } : {}),
    };
    const usableDatabase =
      Option.isSome(database) && database.value.enabled ? database.value : undefined;
    const revokeLocalCoordinator =
      usableDatabase === undefined ? undefined : makeRevokeLocalCoordinator(usableDatabase);
    const precheckLocalPrepare =
      usableDatabase === undefined ? undefined : makePrecheckLocalPrepare(usableDatabase);
    const prepareLocalCoordinator =
      usableDatabase === undefined ? undefined : makePrepareLocalCoordinator(usableDatabase);
    const abortLocalCoordinator =
      usableDatabase === undefined ? undefined : makeAbortLocalCoordinator(usableDatabase);
    const renewLocalCoordinatorLease =
      usableDatabase === undefined ? undefined : makeRenewLocalCoordinatorLease(usableDatabase);
    const confirmLocalCoordinator =
      usableDatabase === undefined
        ? undefined
        : makeConfirmHomeCoordinator(
            usableDatabase,
            localMachineId,
            undefined,
            Option.getOrUndefined(conversation),
          );
    const demoteSourceSchedules =
      usableDatabase === undefined
        ? undefined
        : makeDemoteSourceSchedules(usableDatabase, localMachineId);
    const restoreSourceSchedules =
      usableDatabase === undefined ? undefined : makeRestoreSourceSchedules(usableDatabase);
    const activationOptions: ActivateLocalCoordinatorOptions = {
      requireReady: true,
      ensureReady: (input) => {
        if (Option.isNone(conversation)) {
          return Effect.fail(
            new BotSwitchPeerError({
              machineId: localMachineId,
              operation: "activateLocalCoordinator",
              reason: "no conversation service is available to open the Home chat",
              code: "target_not_ready",
            }),
          );
        }
        return conversation.value.ensureActivationChatReady(input.botId, input.homeChatId).pipe(
          Effect.mapError(
            (cause) =>
              new BotSwitchPeerError({
                machineId: localMachineId,
                operation: "activateLocalCoordinator",
                reason: `the Home chat could not be made ready: ${cause.message}`,
                code: "target_not_ready",
              }),
          ),
          Effect.flatMap((ready) => {
            const threadId = ready.threadId === null ? null : String(ready.threadId);
            if (threadId === null || threadId.trim().length === 0) {
              return Effect.fail(
                new BotSwitchPeerError({
                  machineId: localMachineId,
                  operation: "activateLocalCoordinator",
                  reason: "the Home chat has no bound thread",
                  code: "target_not_ready",
                }),
              );
            }
            if (Option.isNone(threadManagement)) {
              return Effect.succeed({ homeChatId: ready.chat.chatId, homeThreadId: threadId });
            }
            return threadManagement.value.getThreadShell(ThreadId.make(threadId)).pipe(
              Effect.mapError(
                (cause) =>
                  new BotSwitchPeerError({
                    machineId: localMachineId,
                    operation: "activateLocalCoordinator",
                    reason: `the Home thread could not be read: ${cause.message}`,
                    code: "target_not_ready",
                  }),
              ),
              Effect.flatMap((shell) =>
                shell === null
                  ? Effect.fail(
                      new BotSwitchPeerError({
                        machineId: localMachineId,
                        operation: "activateLocalCoordinator",
                        reason: "the Home thread was not found",
                        code: "target_not_ready",
                      }),
                    )
                  : Effect.succeed({ homeChatId: ready.chat.chatId, homeThreadId: threadId }),
              ),
            );
          }),
        );
      },
    };
    const commitLocalCoordinator =
      usableDatabase === undefined
        ? undefined
        : makeCommitLocalCoordinator(usableDatabase, activationOptions);
    const coordinatorConfirmCache = new Map<string, number>();
    const confirmCoordinator = makeCoordinatorConfirmation({
      cache: coordinatorConfirmCache,
      localMachineId,
      ...(Option.isSome(peerLinks) ? { peerLinks: peerLinks.value } : {}),
    });
    const executeLocalTurn =
      usableDatabase === undefined
        ? undefined
        : makeExecuteLocalTurnGate({
            database: usableDatabase,
            localMachineId,
            confirmCoordinator,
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
    const readRunStatus = Option.isNone(threadManagement)
      ? undefined
      : makeReadRunStatus({ localMachineId, threadManagement: threadManagement.value });
    const resolveRunThread = Option.isNone(commandReceipts)
      ? undefined
      : (input: { readonly botId: string; readonly commandId: string }) =>
          commandReceipts.value.getByCommandId(CommandId.make(input.commandId)).pipe(
            Effect.map((receipt) =>
              Option.match(receipt, {
                onNone: () => ({
                  state: "not_executed" as const,
                  reason: `this machine has no accepted command receipt for ${input.commandId}`,
                }),
                onSome: (found) =>
                  found.status === "rejected"
                    ? {
                        state: "not_executed" as const,
                        reason: `command ${input.commandId} was rejected and never executed`,
                      }
                    : {
                        state: "found" as const,
                        threadId: String(found.threadId),
                      },
              }),
            ),
            Effect.catch((cause) =>
              Effect.succeed({
                state: "unreadable" as const,
                reason: `command receipt lookup failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
            ),
          );
    const interruptRun = Option.isNone(threadManagement)
      ? undefined
      : makeInterruptRun({ localMachineId, threadManagement: threadManagement.value });
    const commitHomeWriteIntent =
      usableDatabase === undefined
        ? undefined
        : makeCommitHomeWriteIntent({
            localMachineId,
            database: usableDatabase,
          });
    const executeHomeMcp =
      usableDatabase === undefined
        ? undefined
        : makeExecuteHomeMcp({
            localMachineId,
            database: usableDatabase,
            services: homeMcpServices,
          });
    const ensureLocalChat =
      usableDatabase === undefined
        ? undefined
        : makeEnsureLocalChat({
            localMachineId,
            database: usableDatabase,
            conversation: Option.getOrUndefined(conversation),
          });
    const provisionLocalWorker =
      usableDatabase === undefined
        ? undefined
        : makeProvisionLocalWorker(usableDatabase, localMachineId);
    const authorizeWorkerStop =
      usableDatabase === undefined
        ? undefined
        : (input: { readonly botId: string; readonly threadId: string; readonly issuer: string }) =>
            usableDatabase
              .transaction(
                Effect.gen(function* () {
                  const sql = yield* SqlClient.SqlClient;
                  const snapshots = BotRepository.makeBotSnapshotPlane(sql);
                  if (yield* tableExists(sql, "bot_coordinator_state")) {
                    const columns = yield* tableColumns(sql, "bot_coordinator_state");
                    if (columns.has("home_machine_id")) {
                      const home = yield* snapshots.readCoordinatorState(input.botId);
                      if (home?.homeMachineId === input.issuer) return true;
                    }
                  }
                  if (!(yield* tableExists(sql, "bot_thread_control"))) return false;
                  const managed = yield* sql<{ readonly one: number }>`
                    SELECT 1 AS one
                    FROM bot_thread_control
                    WHERE environment_id = ${localMachineId}
                      AND thread_id = ${input.threadId}
                      AND bot_id = ${input.botId}
                      AND state = 'bot_managed'
                    LIMIT 1
                  `;
                  return managed.length > 0;
                }),
              )
              .pipe(Effect.catchCause(() => Effect.succeed(false)));
    const handler = createBotSwitchPeerHttpHandler({
      machineId: localMachineId,
      snapshotTarget: { stateDir: BotRuntimeLayer.resolveBotsStateDir(config) },
      probeLocalCapabilities: makeLocalCapabilityProbe(fileSystem, path, registry),
      ...(revokeLocalCoordinator === undefined ? {} : { revokeLocalCoordinator }),
      ...(precheckLocalPrepare === undefined ? {} : { precheckLocalPrepare }),
      ...(prepareLocalCoordinator === undefined ? {} : { prepareLocalCoordinator }),
      ...(commitLocalCoordinator === undefined ? {} : { commitLocalCoordinator }),
      ...(abortLocalCoordinator === undefined ? {} : { abortLocalCoordinator }),
      ...(renewLocalCoordinatorLease === undefined ? {} : { renewLocalCoordinatorLease }),
      ...(confirmLocalCoordinator === undefined ? {} : { confirmLocalCoordinator }),
      ...(demoteSourceSchedules === undefined ? {} : { demoteSourceSchedules }),
      ...(restoreSourceSchedules === undefined ? {} : { restoreSourceSchedules }),
      ...(executeLocalTurn === undefined ? {} : { executeLocalTurn }),
      ...(readRunStatus === undefined ? {} : { readRunStatus }),
      ...(interruptRun === undefined ? {} : { interruptRun }),
      ...(commitHomeWriteIntent === undefined ? {} : { commitHomeWriteIntent }),
      ...(executeHomeMcp === undefined ? {} : { executeHomeMcp }),
      ...(ensureLocalChat === undefined ? {} : { ensureLocalChat }),
      ...(provisionLocalWorker === undefined ? {} : { provisionLocalWorker }),
      ...(usableDatabase === undefined
        ? {}
        : { threadBelongsToBot: makeThreadBelongsToBot(usableDatabase, localMachineId) }),
      ...(resolveRunThread === undefined ? {} : { resolveRunThread }),
    });
    return Layer.mergeAll(
      route(BOT_SWITCH_PROBE_PATH, handler, { allowReadOnly: true, requireIdentity: false }),
      route(BOT_SWITCH_TRANSFER_PATH, handler, { requestPurpose: "transfer-snapshot" }),
      route(BOT_SWITCH_COMMIT_PATH, handler, {}),
      route(BOT_SWITCH_ABORT_PATH, handler, {}),
      route(BOT_SWITCH_RENEW_LEASE_PATH, handler, {}),
      route(BOT_SWITCH_CONFIRM_COORDINATOR_PATH, handler, {}),
      route(BOT_SWITCH_DEMOTE_SCHEDULES_PATH, handler, {}),
      route(BOT_SWITCH_RESTORE_SCHEDULES_PATH, handler, {}),
      route(BOT_SWITCH_REVOKE_PATH, handler, { requestPurpose: "revoke" }),
      route(BOT_SWITCH_EXECUTE_TURN_PATH, handler, { requestPurpose: "execute-turn" }),
      route(BOT_SWITCH_HOME_WRITE_PATH, handler, { requestPurpose: "home-write" }),
      route(BOT_SWITCH_HOME_MCP_PATH, handler, { requestPurpose: "home-mcp" }),
      route(BOT_SWITCH_ENSURE_CHAT_PATH, handler, { requestPurpose: "ensure-chat" }),
      route(BOT_SWITCH_PROVISION_WORKER_PATH, handler, {
        requestPurpose: "provision-worker",
      }),
      route(BOT_SWITCH_RUN_STATUS_PATH, handler, {
        requestPurpose: "run-status",
        ...(authorizeWorkerStop === undefined ? {} : { authorizeWorkerStop }),
      }),
      route(BOT_SWITCH_INTERRUPT_RUN_PATH, handler, {
        requestPurpose: "interrupt-run",
        ...(authorizeWorkerStop === undefined ? {} : { authorizeWorkerStop }),
      }),
    );
  }),
);
