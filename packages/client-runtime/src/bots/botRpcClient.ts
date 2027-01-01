import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotWsRpcGroup } from "@t3tools/contracts/rpc";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import {
  freshBotSocketAuthorization,
  type BotSocketAuthorization,
} from "./botSocketAuthorization.ts";

export interface BotRpcClientOptions {
  readonly pingInterval?: Duration.Input;
  readonly pingTimeout?: Duration.Input;
  readonly openTimeout?: Duration.Input;
}

export const botProtocolLayer = (
  authorized: BotSocketAuthorization,
  options?: BotRpcClientOptions,
) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      ...(options?.pingInterval === undefined ? {} : { pingInterval: options.pingInterval }),
      ...(options?.pingTimeout === undefined ? {} : { pingTimeout: options.pingTimeout }),
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.unwrap(
          Effect.map(Socket.WebSocketConstructor, (webSocketConstructor) =>
            Socket.layerWebSocket(authorized.socketUrl, {
              openTimeout: options?.openTimeout ?? "15 seconds",
              ...(authorized.socketHeaders === undefined
                ? {}
                : { headers: authorized.socketHeaders }),
            }).pipe(
              Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

/** Opens one Bot RPC socket with fresh authorization for its environment. */
export const openBotRpcClient = Effect.fn("openBotRpcClient")(function* (
  environmentId: EnvironmentId,
  options?: BotRpcClientOptions,
) {
  const authorized = yield* freshBotSocketAuthorization(environmentId);
  const scope = yield* Scope.make("sequential");
  return yield* Effect.gen(function* () {
    const protocolContext = yield* Layer.buildWithScope(
      botProtocolLayer(authorized, options),
      scope,
    );
    const rpcClient = yield* RpcClient.make(BotWsRpcGroup).pipe(
      Effect.provide(protocolContext),
      Scope.provide(scope),
    );
    return { rpcClient, scope };
  }).pipe(
    Effect.catchCause((cause) =>
      Scope.close(scope, Exit.void).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
    ),
  );
});
