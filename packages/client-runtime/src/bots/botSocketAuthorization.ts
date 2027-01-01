/**
 * Fresh per-socket authorization for the Bot RPC WebSocket: the main socket
 * already spent the prepared one-time ticket/DPoP proof, so each Bot socket
 * re-authorizes through ConnectionResolver on open or reconnect.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotRuntimeError } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  connectionRouteId,
  connectionRoutes,
  ConnectionResolver,
  EnvironmentNotRegisteredError,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  routeEntry,
  type ConnectionAttemptError,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  type ConnectionTarget,
  type PreparedConnection,
} from "../connection/index.ts";
import { normalizeBotRpcSocketUrl } from "./botRpcPool.ts";

export interface BotSocketAuthorization {
  readonly socketUrl: string;
  readonly socketHeaders?: Readonly<Record<string, string>>;
}

/** Stable pool key for a Bot socket: its route URL and credential identity, never a one-time ticket. */
export interface BotSocketPoolTarget {
  readonly wsUrl: string;
  readonly authKey: string;
}

export function orderBotConnectionRoutes(
  entry: ConnectionCatalogEntry,
  preparedTarget: ConnectionTarget | undefined,
): ReadonlyArray<ConnectionRoute> {
  const routes = connectionRoutes(entry);
  if (preparedTarget === undefined) return routes;
  const activeRouteId = connectionRouteId(preparedTarget);
  const activeIndex = routes.findIndex(
    (route) => connectionRouteId(route.target) === activeRouteId,
  );
  if (activeIndex <= 0) return routes;
  const active = routes[activeIndex];
  if (active === undefined) return routes;
  return [active, ...routes.slice(0, activeIndex), ...routes.slice(activeIndex + 1)];
}

export const SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE =
  "SSH environments cannot send bot requests from this device.";
const isBotRuntimeError = Schema.is(BotRuntimeError);

function isSshBotRouteUnsupportedError(error: ConnectionAttemptError | BotRuntimeError): boolean {
  return isBotRuntimeError(error) && error.message === SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE;
}

function socketHeadersKey(headers: Readonly<Record<string, string>> | undefined): string {
  if (headers === undefined) return "";
  return (
    Object.keys(headers)
      // A DPoP upgrade proof is one-time and changes per socket; only the credential identity keys
      // the pool, otherwise a fresh main connection would needlessly evict a healthy Bot socket.
      .filter((key) => key.toLowerCase() !== "dpop")
      .sort()
      .map((key) => `${key}:${headers[key] ?? ""}`)
      .join("\n")
  );
}

/** The main connection's prepared route, used only to key and order pooled Bot sockets. */
export const currentBotSocketConnection = Effect.fn("currentBotSocketConnection")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  return yield* registry
    .run(
      environmentId,
      Effect.flatMap(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
        SubscriptionRef.get(supervisor.prepared),
      ),
    )
    .pipe(
      Effect.orElseSucceed(() => Option.none<PreparedConnection>()),
      Effect.map(Option.getOrNull),
    );
});

function routeWsBaseUrl(route: ConnectionRoute): string | undefined {
  switch (route.target._tag) {
    case "PrimaryConnectionTarget":
      return route.target.wsBaseUrl;
    case "BearerConnectionTarget": {
      const profile = Option.getOrUndefined(route.profile);
      return profile?._tag === "BearerConnectionProfile" ? profile.wsBaseUrl : undefined;
    }
    case "RelayConnectionTarget":
    case "SshConnectionTarget":
      return undefined;
  }
}

/**
 * Computes the pool key without minting a ticket or proof. The actual socket
 * open re-authorizes freshly, so reusing a pooled connection costs no auth.
 */
export const botSocketPoolTarget = Effect.fn("botSocketPoolTarget")(function* (
  environmentId: EnvironmentId,
  preparedInput?: PreparedConnection | null,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  if (entry === undefined) {
    return yield* new EnvironmentNotRegisteredError({ environmentId });
  }
  const prepared =
    preparedInput === undefined ? yield* currentBotSocketConnection(environmentId) : preparedInput;
  if (prepared !== null && prepared.target._tag !== "SshConnectionTarget") {
    return {
      wsUrl: normalizeBotRpcSocketUrl(prepared.socketUrl),
      authKey: socketHeadersKey(prepared.socketHeaders),
    } satisfies BotSocketPoolTarget;
  }
  // SSH routes cannot carry Bot RPCs, so key on the direct/relay route the socket will use.
  const route = orderBotConnectionRoutes(entry, undefined).find(
    (candidate) => candidate.target._tag !== "SshConnectionTarget",
  );
  if (route === undefined) {
    return {
      wsUrl: `wss://bot-route.invalid/${encodeURIComponent(String(environmentId))}/ssh`,
      authKey: "",
    } satisfies BotSocketPoolTarget;
  }
  const wsBaseUrl = routeWsBaseUrl(route);
  if (wsBaseUrl === undefined) {
    return {
      wsUrl: `wss://bot-route.invalid/${encodeURIComponent(String(environmentId))}/${encodeURIComponent(connectionRouteId(route.target))}`,
      authKey: "",
    } satisfies BotSocketPoolTarget;
  }
  const url = new URL(wsBaseUrl);
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/ws";
  return {
    wsUrl: normalizeBotRpcSocketUrl(url.toString()),
    authKey: "",
  } satisfies BotSocketPoolTarget;
});

/**
 * Authorizes one Bot WebSocket on the active route, falling back through the
 * environment's saved routes. Each call mints a fresh ticket/proof so a new
 * socket or reconnect never replays a consumed credential.
 */
export const freshBotSocketAuthorization = Effect.fn("freshBotSocketAuthorization")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  if (entry === undefined) {
    return yield* new EnvironmentNotRegisteredError({ environmentId });
  }
  const prepared = yield* currentBotSocketConnection(environmentId);
  const routes = orderBotConnectionRoutes(entry, prepared?.target);
  const resolver = yield* ConnectionResolver.ConnectionResolver;
  const failures: Array<ConnectionAttemptError | BotRuntimeError> = [];
  for (const route of routes) {
    if (route.target._tag === "SshConnectionTarget") {
      failures.push(new BotRuntimeError({ message: SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE }));
      continue;
    }
    const outcome = yield* resolver.prepare(routeEntry(entry, route)).pipe(
      Effect.flatMap((socket) => ConnectionResolver.withTicket(socket)),
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (authorized) => ({ ok: true as const, authorized }),
      }),
    );
    if (outcome.ok) {
      return {
        socketUrl: outcome.authorized.socketUrl,
        ...(outcome.authorized.socketHeaders === undefined
          ? {}
          : { socketHeaders: outcome.authorized.socketHeaders }),
      } satisfies BotSocketAuthorization;
    }
    failures.push(outcome.error);
  }
  const failure = failures.find((error) => !isSshBotRouteUnsupportedError(error)) ?? failures[0];
  if (failure === undefined) {
    return yield* new BotRuntimeError({
      message: "No connection route is available for this environment.",
    });
  }
  return yield* failure;
});
