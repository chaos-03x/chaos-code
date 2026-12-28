import {
  classifyBotOfferRpcError,
  createBotOfferStore,
  type BotOfferFailure,
  type BotOfferRpcResult,
  type BotOfferRpcTransport,
  type BotOfferStore,
} from "@t3tools/client-runtime/bots";

import {
  resolveBotRpcInvoker,
  subscribeBotOfferChanges,
  type BotFailureInfo,
  type BotRpcResult,
} from "./useBotsController";

const botOfferFailureFromBotFailure = (failure: BotFailureInfo): BotOfferFailure => {
  if (failure.cause !== undefined) {
    const classified = classifyBotOfferRpcError(failure.cause);
    if (classified.kind !== "unknown" || failure.kind === "unknown") return classified;
  }
  return {
    kind: failure.kind,
    message: failure.message,
    ...(failure.code === undefined ? {} : { code: failure.code }),
    ...(failure.kind === "unavailable" ? { outcomeUnknown: true } : {}),
    ...(failure.cause === undefined ? {} : { cause: failure.cause }),
  };
};

async function runBotOfferCall<A>(call: Promise<BotRpcResult<A>>): Promise<BotOfferRpcResult<A>> {
  const result = await call;
  if (result.ok) return result;
  return { ok: false, error: botOfferFailureFromBotFailure(result.error) };
}

const transport: BotOfferRpcTransport = {
  get: (environmentId, input) =>
    runBotOfferCall(resolveBotRpcInvoker(environmentId).botOffersGet(input)),
  preview: (environmentId, input) =>
    runBotOfferCall(resolveBotRpcInvoker(environmentId).botOffersPreview(input)),
  confirm: (environmentId, input) =>
    runBotOfferCall(resolveBotRpcInvoker(environmentId).botOffersConfirm(input)),
  dismiss: (environmentId, input) =>
    runBotOfferCall(resolveBotRpcInvoker(environmentId).botOffersDismiss(input)),
};

const botOfferStore = createBotOfferStore({ transport });

subscribeBotOfferChanges((environmentId, changes) => {
  void botOfferStore.applyChanges(environmentId, changes);
});

export const getBotOfferStore = (): BotOfferStore => botOfferStore;
