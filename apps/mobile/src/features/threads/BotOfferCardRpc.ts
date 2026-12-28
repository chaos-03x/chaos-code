import {
  botOfferRpcCalls,
  classifyBotOfferRpcError,
  createBotOfferStore,
  type BotOfferFailure,
  type BotOfferRpcResult,
  type BotOfferRpcTransport,
  type BotOfferStore,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";

import type { BotRpcFailure } from "../bots/botLogic";
import {
  runBotAction,
  subscribeBotOfferChanges,
  type BotCallResult,
  type BotRpcClient,
} from "../bots/useMobileBots";

function toBotOfferFailure(failure: BotRpcFailure): BotOfferFailure {
  if (failure.cause !== undefined) {
    const classified = classifyBotOfferRpcError(failure.cause);
    if (classified.kind !== "unknown" || (!failure.disabled && failure.conflict === null)) {
      return classified;
    }
  }
  if (failure.disabled) return { kind: "disabled", message: failure.message };
  if (failure.conflict !== null) {
    return {
      kind: "conflict",
      message: failure.message,
      ...(failure.conflict.code === null ? {} : { code: failure.conflict.code }),
      ...(failure.cause === undefined ? {} : { cause: failure.cause }),
    };
  }
  return {
    kind: "unknown",
    message: failure.message,
    ...(failure.cause === undefined ? {} : { cause: failure.cause }),
  };
}

async function runBotOfferCall<A>(call: Promise<BotCallResult<A>>): Promise<BotOfferRpcResult<A>> {
  const result = await call;
  if (result.ok) return result;
  return { ok: false, error: toBotOfferFailure(result.error) };
}

async function runBotOfferRpc<A, E>(
  environmentId: EnvironmentId,
  use: (client: BotRpcClient) => Effect.Effect<A, E, never>,
): Promise<BotOfferRpcResult<A>> {
  return runBotOfferCall(runBotAction(environmentId, use));
}

const transport: BotOfferRpcTransport = {
  get: (environmentId, input) =>
    runBotOfferRpc(environmentId, (client) => botOfferRpcCalls.get(client, input)),
  preview: (environmentId, input) =>
    runBotOfferRpc(environmentId, (client) => botOfferRpcCalls.preview(client, input)),
  confirm: (environmentId, input) =>
    runBotOfferRpc(environmentId, (client) => botOfferRpcCalls.confirm(client, input)),
  dismiss: (environmentId, input) =>
    runBotOfferRpc(environmentId, (client) => botOfferRpcCalls.dismiss(client, input)),
};

const botOfferStore = createBotOfferStore({ transport });

subscribeBotOfferChanges((environmentId, changes) => {
  void botOfferStore.applyChanges(environmentId, changes);
});

export const getBotOfferStore = (): BotOfferStore => botOfferStore;
