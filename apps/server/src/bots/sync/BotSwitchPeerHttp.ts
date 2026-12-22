import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  BOT_SWITCH_PROBE_PATH,
  BOT_SWITCH_REVOKE_PATH,
  BOT_SWITCH_TRANSFER_PATH,
  type BotSwitchPeerHttpHandler,
  type BotSwitchPeerProbeCapabilities,
  type BotSwitchPeerProbeInput,
  createBotSwitchPeerHttpHandler,
} from "./BotHomeSnapshot.ts";

/**
 * The largest body a peer may send: a 50 MiB bundle of UTF-8 or base64 blobs plus its manifest,
 * with room for JSON escaping. Anything larger is refused before it is parsed.
 */
export const BOT_SWITCH_PEER_MAX_BODY_BYTES = 72 * 1024 * 1024;

const NO_STORE = { "cache-control": "no-store" };

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session on a bot switch endpoint, as `/mcp` and the linked-thread routes
 * do: no browser origin, the link's own bearer, and no managed policy turning links off here.
 */
const admitPeer = Effect.gen(function* () {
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
  return undefined;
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

const route = (routePath: `/${string}`, handler: BotSwitchPeerHttpHandler) =>
  HttpRouter.add(
    "POST",
    routePath,
    Effect.gen(function* () {
      const admitted = yield* admitPeer;
      if (admitted !== undefined) return admitted;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* readBoundedBody(request);
      if (Option.isNone(body)) return refusal(413, "body_too_large_or_unreadable");
      const answer = yield* handler({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: body.value,
      });
      return HttpServerResponse.jsonUnsafe(answer.body, {
        status: answer.status,
        headers: NO_STORE,
      });
    }),
  );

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
    const handler = createBotSwitchPeerHttpHandler({
      machineId: String(machineId),
      snapshotTarget: { stateDir: BotRuntimeLayer.resolveBotsStateDir(config) },
      probeLocalCapabilities: makeLocalCapabilityProbe(fileSystem, path, registry),
    });
    return Layer.mergeAll(
      route(BOT_SWITCH_PROBE_PATH, handler),
      route(BOT_SWITCH_TRANSFER_PATH, handler),
      route(BOT_SWITCH_REVOKE_PATH, handler),
    );
  }),
);
