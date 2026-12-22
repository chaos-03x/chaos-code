import type {
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Narrow optional seams the upstream orchestration graph reads for Bot threads.
 *
 * The interfaces carry no storage or repository imports: an ordinary T3 install provides the
 * no-op layers below, and every upstream call site fails open so a bot database problem never
 * changes ordinary thread behavior.
 */
export interface BotTurnContextHookInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: ProviderThreadId;
  readonly isFreshSession: boolean;
}

export interface BotTurnContextDeliveredInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: ProviderThreadId;
}

export class BotTurnContextHook extends Context.Service<
  BotTurnContextHook,
  {
    readonly resolveTurnContext: (input: BotTurnContextHookInput) => Effect.Effect<string | null>;
    readonly onTurnContextDelivered: (input: BotTurnContextDeliveredInput) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotTurnContextHook") {}

export interface BotMcpIdentitySessionInput {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: ProviderSessionId;
}

export class BotMcpIdentityHook extends Context.Service<
  BotMcpIdentityHook,
  {
    readonly isSessionBindingValid: (input: BotMcpIdentitySessionInput) => Effect.Effect<boolean>;
    readonly onSessionPrepared: (input: BotMcpIdentitySessionInput) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotMcpIdentityHook") {}

export const layerBotTurnContextHookNoop: Layer.Layer<BotTurnContextHook> = Layer.succeed(
  BotTurnContextHook,
  BotTurnContextHook.of({
    resolveTurnContext: Effect.fn("BotTurnContextHook.resolveTurnContext")(() =>
      Effect.succeed(null),
    ),
    onTurnContextDelivered: Effect.fn("BotTurnContextHook.onTurnContextDelivered")(
      () => Effect.void,
    ),
  }),
);

export const layerBotMcpIdentityHookNoop: Layer.Layer<BotMcpIdentityHook> = Layer.succeed(
  BotMcpIdentityHook,
  BotMcpIdentityHook.of({
    isSessionBindingValid: Effect.fn("BotMcpIdentityHook.isSessionBindingValid")(() =>
      Effect.succeed(true),
    ),
    onSessionPrepared: Effect.fn("BotMcpIdentityHook.onSessionPrepared")(() => Effect.void),
  }),
);

export const layerBotUpstreamHooksNoop: Layer.Layer<BotTurnContextHook | BotMcpIdentityHook> =
  Layer.mergeAll(layerBotTurnContextHookNoop, layerBotMcpIdentityHookNoop);
