import type {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { ThreadControlBotOrigin } from "../control/ThreadControlStore.ts";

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
  /** False for background automation or other non-owner sends that must not start first run. */
  readonly firstRunEligible?: boolean | undefined;
}

export interface BotTurnContextDeliveredInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: ProviderThreadId;
}

export interface BotTurnCompletedInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly status: string;
  /** True only for a completed run answering a real owner user turn. */
  readonly ownerTurn: boolean;
  readonly hasAssistantReply: boolean;
}

export interface BotCompactionCompletedInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Whether a bot session's mode allows a tool it is about to use. */
export interface BotSessionToolPolicyDecision {
  readonly allowed: boolean;
  readonly reason?: string | undefined;
}

export class BotTurnContextHook extends Context.Service<
  BotTurnContextHook,
  {
    readonly resolveTurnContext: (input: BotTurnContextHookInput) => Effect.Effect<string | null>;
    readonly onTurnContextDelivered: (input: BotTurnContextDeliveredInput) => Effect.Effect<void>;
    readonly onTurnCompleted?: (input: BotTurnCompletedInput) => Effect.Effect<void>;
    readonly onCompactionCompleted?: (input: BotCompactionCompletedInput) => Effect.Effect<void>;
    /** Fast check so ordinary terminal runs never read thread records for bot hooks. */
    readonly isBotThread?: (input: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<boolean>;
    /**
     * Whether a bot thread's session mode lets a provider tool run. Upstream asks before a live
     * approval reaches a person, so a headless thread never waits on a tool it may not use.
     */
    readonly checkProviderToolUse?: (input: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly toolName: string;
      readonly toolInput?: unknown;
    }) => Effect.Effect<BotSessionToolPolicyDecision>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotTurnContextHook") {}

/**
 * The gate every MCP tool call passes inside a bot session, so a look-around or reply-only thread
 * cannot write through a tool its session mode refuses.
 */
export class BotSessionToolPolicy extends Context.Service<
  BotSessionToolPolicy,
  {
    readonly checkMcpToolCall: (input: {
      readonly environmentId?: EnvironmentId | undefined;
      readonly threadId?: ThreadId | undefined;
      readonly providerSessionId?: ProviderSessionId | undefined;
      readonly toolName: string;
      readonly toolInput?: unknown;
    }) => Effect.Effect<BotSessionToolPolicyDecision>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotSessionToolPolicy") {}

export const layerBotSessionToolPolicyNoop: Layer.Layer<BotSessionToolPolicy> = Layer.succeed(
  BotSessionToolPolicy,
  BotSessionToolPolicy.of({
    checkMcpToolCall: Effect.fn("BotSessionToolPolicy.checkMcpToolCall")(() =>
      Effect.succeed({ allowed: true }),
    ),
  }),
);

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

export const BOT_ORCHESTRATION_CONTROL_REJECTION_CODES = [
  "thread_not_bot_managed",
  "stale_control",
  "quarantined",
  "missing_bot_control",
  "control_unavailable",
] as const;
export type BotOrchestrationControlRejectionCode =
  (typeof BOT_ORCHESTRATION_CONTROL_REJECTION_CODES)[number];

export class BotOrchestrationControlRejectedError extends Schema.TaggedError<BotOrchestrationControlRejectedError>()(
  "BotOrchestrationControlRejectedError",
  {
    threadId: Schema.String,
    commandId: Schema.String,
    reason: Schema.String,
    code: Schema.Literals(BOT_ORCHESTRATION_CONTROL_REJECTION_CODES),
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} rejected bot control for ${this.commandId}: ${this.reason}`;
  }
}

export const isBotOrchestrationControlRejectedError = Schema.is(
  BotOrchestrationControlRejectedError,
);

/** The exact control a bot send was created under; upstream never builds or edits one. */
export type BotOrchestrationControlOrigin = ThreadControlBotOrigin;

/**
 * The bot control origin a send carries into the Orchestrator's serial dispatch lock. Supplying it
 * as a context reference keeps the upstream `message.dispatch` contract free of bot metadata.
 */
export const CurrentBotControlOrigin = Context.Reference<ThreadControlBotOrigin | undefined>(
  "t3/bots/CurrentBotControlOrigin",
  { defaultValue: () => undefined },
);

export interface BotOrchestrationDispatchInput {
  readonly commandType: string;
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly messageId?: MessageId | undefined;
  readonly createdBy?: "user" | "agent" | "system" | undefined;
  readonly botControl?: ThreadControlBotOrigin | undefined;
}

export interface BotOrchestrationQueuedRunInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly createdBy?: "user" | "agent" | "system" | undefined;
}

/**
 * The target environment decides who may start work, inside T3's own thread lock. Upstream only
 * calls these seams; every bot table stays behind the Bot module's own services.
 */
export class BotOrchestrationControlHook extends Context.Service<
  BotOrchestrationControlHook,
  {
    /**
     * Runs inside the target thread's dispatch lock, after its command receipt replay and before
     * any queued run starts. A user send takes over a bot-managed work thread here; a bot send is
     * verified and its queued-command guard registered before the native send.
     */
    readonly beforeDispatchInsideLock: (
      input: BotOrchestrationDispatchInput,
    ) => Effect.Effect<void, BotOrchestrationControlRejectedError>;
    /**
     * Re-checked before a queued run starts, is started manually, or is promoted to Steer, so a
     * command a takeover quarantined can never start through a later queue path.
     */
    readonly canStartQueuedRun: (
      input: BotOrchestrationQueuedRunInput,
    ) => Effect.Effect<boolean, BotOrchestrationControlRejectedError>;
    /**
     * A send the Orchestrator refused before commit never reached the target, so its queued
     * command guard is dropped again. A guard a takeover already quarantined stays on record.
     */
    readonly onDispatchRejected: (input: {
      readonly threadId: ThreadId;
      readonly commandId: CommandId;
    }) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotOrchestrationControlHook") {}

export const layerBotTurnContextHookNoop: Layer.Layer<BotTurnContextHook> = Layer.succeed(
  BotTurnContextHook,
  BotTurnContextHook.of({
    resolveTurnContext: Effect.fn("BotTurnContextHook.resolveTurnContext")(() =>
      Effect.succeed(null),
    ),
    onTurnContextDelivered: Effect.fn("BotTurnContextHook.onTurnContextDelivered")(
      () => Effect.void,
    ),
    onTurnCompleted: Effect.fn("BotTurnContextHook.onTurnCompleted")(() => Effect.void),
    onCompactionCompleted: Effect.fn("BotTurnContextHook.onCompactionCompleted")(() => Effect.void),
    isBotThread: Effect.fn("BotTurnContextHook.isBotThread")(() => Effect.succeed(false)),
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

export type BotPrWatchEventKind =
  | "ci_pending"
  | "ci_passed"
  | "ci_failed"
  | "changes_requested"
  | "approved"
  | "merged"
  | "closed";

export interface BotPrWatchEvent {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: BotPrWatchEventKind;
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Optional seam from the upstream pull-request watcher to Bot PR watches. Invocations are
 * best-effort: the watcher catches every failure so ordinary PR watching is never disrupted.
 */
export class BotPrWatchEventHook extends Context.Service<
  BotPrWatchEventHook,
  {
    readonly onPullRequestEvent: (event: BotPrWatchEvent) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotPrWatchEventHook") {}

export const layerBotPrWatchEventHookNoop: Layer.Layer<BotPrWatchEventHook> = Layer.succeed(
  BotPrWatchEventHook,
  BotPrWatchEventHook.of({
    onPullRequestEvent: Effect.fn("BotPrWatchEventHook.onPullRequestEvent")(() => Effect.void),
  }),
);

/** Structural bridge slice so this seam stays free of bot storage imports. */
export interface BotPrWatchEventBridge<E> {
  readonly listWatches: (filter: {
    readonly prKey: string;
    readonly status: "active";
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly botId: string;
      readonly prKey: string;
      readonly headSha: string;
    }>,
    E
  >;
  readonly ingestPrEvent: (input: {
    readonly botId: string;
    readonly prKey: string;
    readonly headSha: string;
    readonly eventKind: BotPrWatchEventKind;
    readonly source: "t3_watch";
    readonly detail?: unknown;
  }) => Effect.Effect<unknown, E>;
}

/**
 * Forwards each observed upstream PR transition to every active Bot PR watch registered for
 * that pull request. Failures are logged per watch and never fail the caller.
 */
export const makeBotPrWatchEventHookLayer = <E>(
  bridge: BotPrWatchEventBridge<E>,
): Layer.Layer<BotPrWatchEventHook> =>
  Layer.succeed(
    BotPrWatchEventHook,
    BotPrWatchEventHook.of({
      onPullRequestEvent: Effect.fn("BotPrWatchEventHook.onPullRequestEvent")(function* (event) {
        const watches = yield* bridge.listWatches({ prKey: event.prKey, status: "active" }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Bot PR watch hook could not list watches", {
                  prKey: event.prKey,
                  eventKind: event.eventKind,
                  cause,
                }).pipe(Effect.as([])),
          ),
        );
        const detail: Record<string, unknown> = {
          threadId: String(event.threadId),
          ...(event.projectId === null ? {} : { projectId: String(event.projectId) }),
          ...event.detail,
        };
        for (const watch of watches) {
          yield* bridge
            .ingestPrEvent({
              botId: watch.botId,
              prKey: event.prKey,
              headSha: event.headSha,
              eventKind: event.eventKind,
              source: "t3_watch",
              detail,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Bot PR watch hook failed to ingest an event", {
                      botId: watch.botId,
                      prKey: event.prKey,
                      headSha: event.headSha,
                      eventKind: event.eventKind,
                      cause,
                    }),
              ),
            );
        }
      }),
    }),
  );

export interface BotOrchestrationModelSelectionInput {
  readonly threadId: ThreadId;
  readonly createdBy: "user" | "agent" | "system";
}

/**
 * Resolves the effective Bot conversation selection for an inherited owner composer send.
 * The target environment supplies its own environment id and checks the bound conversation role.
 */
export class BotOrchestrationModelSelectionHook extends Context.Service<
  BotOrchestrationModelSelectionHook,
  {
    readonly resolveDispatchModelSelection: (
      input: BotOrchestrationModelSelectionInput,
    ) => Effect.Effect<ModelSelection | undefined>;
    readonly rememberExplicitConversationModelSelection: (input: {
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<void>;
  }
>()("t3/bots/runtime/BotUpstreamHooks/BotOrchestrationModelSelectionHook") {}

export const layerBotOrchestrationModelSelectionHookNoop: Layer.Layer<BotOrchestrationModelSelectionHook> =
  Layer.succeed(
    BotOrchestrationModelSelectionHook,
    BotOrchestrationModelSelectionHook.of({
      resolveDispatchModelSelection: Effect.fn(
        "BotOrchestrationModelSelectionHook.resolveDispatchModelSelection",
      )(() => Effect.undefined),
      rememberExplicitConversationModelSelection: Effect.fn(
        "BotOrchestrationModelSelectionHook.rememberExplicitConversationModelSelection",
      )(() => Effect.void),
    }),
  );

export const layerBotOrchestrationControlHookNoop: Layer.Layer<BotOrchestrationControlHook> =
  Layer.succeed(
    BotOrchestrationControlHook,
    BotOrchestrationControlHook.of({
      beforeDispatchInsideLock: Effect.fn("BotOrchestrationControlHook.beforeDispatchInsideLock")(
        (input): Effect.Effect<void, BotOrchestrationControlRejectedError> =>
          // Without a bot control store an identified bot send can never be verified, so it is
          // refused instead of degrading into an ordinary send. Ordinary sends pass untouched.
          input.botControl === undefined
            ? Effect.void
            : Effect.fail(
                new BotOrchestrationControlRejectedError({
                  threadId: String(input.threadId),
                  commandId: String(input.commandId),
                  reason: "Bot control is unavailable on this server.",
                  code: "control_unavailable",
                }),
              ),
      ),
      canStartQueuedRun: Effect.fn("BotOrchestrationControlHook.canStartQueuedRun")(() =>
        Effect.succeed(true),
      ),
      onDispatchRejected: Effect.fn("BotOrchestrationControlHook.onDispatchRejected")(
        () => Effect.void,
      ),
    }),
  );

export const layerBotUpstreamHooksNoop: Layer.Layer<
  | BotTurnContextHook
  | BotMcpIdentityHook
  | BotOrchestrationControlHook
  | BotOrchestrationModelSelectionHook
> = Layer.mergeAll(
  layerBotTurnContextHookNoop,
  layerBotMcpIdentityHookNoop,
  layerBotOrchestrationControlHookNoop,
  layerBotOrchestrationModelSelectionHookNoop,
);
