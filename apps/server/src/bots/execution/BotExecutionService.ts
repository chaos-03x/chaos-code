import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import type * as ThreadControlStore from "../control/ThreadControlStore.ts";
import type * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";

export const BOT_EXECUTION_DISPATCH_DISPOSITIONS = [
  "pre_send_failed",
  "target_rejected",
  "ambiguous_transport",
] as const;

/**
 * A dispatch failure the sender classified. The disposition states how far the command got:
 * the target refused it, it provably never reached the wire, or its fate is unknown.
 */
export type BotExecutionDispatchDisposition = (typeof BOT_EXECUTION_DISPATCH_DISPOSITIONS)[number];

export class BotExecutionDispatchError extends Schema.TaggedError<BotExecutionDispatchError>()(
  "BotExecutionDispatchError",
  {
    reason: Schema.String,
    /** Absent means ambiguous: an unclassified failure may still have reached the target. */
    disposition: Schema.optional(Schema.Literals(BOT_EXECUTION_DISPATCH_DISPOSITIONS)),
    /** Only meaningful for `pre_send_failed`; a retry needs a provably unsent command. */
    retryable: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    return `Bot action dispatch failed: ${this.reason}`;
  }
}

/** What the target's own command receipt store says happened, never what a send call returned. */
export type BotTargetReceipt =
  | {
      readonly kind: "found";
      readonly receipt: CommandReceiptStore.CommandReceiptV2;
    }
  | { readonly kind: "absent"; readonly reason: string }
  /** The target confirmed it never accepted this command, so re-dispatching is safe. */
  | { readonly kind: "absent_confirmed"; readonly reason: string }
  | { readonly kind: "unreachable"; readonly reason: string };

export type BotExecutionTarget =
  | {
      readonly kind: "target";
      readonly threadId: string;
      readonly text: string;
      /**
       * The resolver already verified the action against live target state (a native decision
       * against a still-pending request), so this replaces the generic send. It receives the one
       * stable command id the target must record its receipt under.
       */
      readonly dispatch?:
        | ((
            commandId: string,
          ) => Effect.Effect<BotExecutionDispatchResult, BotExecutionDispatchError>)
        | undefined;
    }
  /** The action already reached a terminal state in the resolver; no command may be sent. */
  | { readonly kind: "settled"; readonly reason: string }
  | { readonly kind: "rejected"; readonly reason: string }
  /** A transient precondition is absent; release the claim back to pending after the backoff. */
  | { readonly kind: "retry"; readonly reason: string };

export interface BotExecutionActiveBot {
  readonly botId: string;
  readonly activeEpoch: number;
  readonly activeMachineId?: string | undefined;
  readonly isHomeAuthorityOnly?: boolean | undefined;
}

export interface BotExecutionDispatchContext {
  readonly activeMachineId?: string | undefined;
  readonly isHomeAuthorityOnly?: boolean | undefined;
}

export interface BotExecutionDispatchInput {
  readonly action: BotActionOutbox.BotOutboxAction;
  readonly commandId: string;
  readonly targetThreadId: string;
  readonly text: string;
  readonly botControl: ThreadControlStore.ThreadControlBotOrigin | undefined;
  /** A Bot conversation thread is bound by its chat and never carries work control metadata. */
  readonly conversationThread: boolean;
  readonly activeMachineId?: string | undefined;
  readonly isHomeAuthorityOnly?: boolean | undefined;
}

export interface BotExecutionDispatchResult {
  readonly runId?: string | undefined;
}

export interface BotExecutionDrainResult {
  readonly reclaimed: number;
  readonly reconciled: number;
  readonly frozen: number;
  readonly completed: number;
  readonly rejected: number;
}

export interface BotExecutionReconcileResult {
  readonly reconciled: number;
  readonly frozen: number;
}

/** One row of the `operationId -> actionId -> commandId -> runId` trace a client can show. */
export interface BotActionTrace {
  readonly actionId: string;
  readonly operationId: string | null;
  readonly stepKey: string | null;
  readonly commandType: string;
  readonly commandId: string | null;
  readonly runId: string | null;
  readonly targetEnvironmentId: string;
  readonly targetThreadId: string | null;
  readonly status: BotActionOutbox.BotOutboxActionStatus;
  readonly attemptNumber: number;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotActionTraceQuery {
  readonly status?: BotActionOutbox.BotOutboxActionStatus | undefined;
  readonly limit?: number | undefined;
}

export const BOT_ACTION_TRACE_DEFAULT_LIMIT = 50;
export const BOT_ACTION_TRACE_MAX_LIMIT = 200;

/** Delivery evidence a reconciled `handoff.notify` action hands to the handoff ledger. */
export interface BotExecutionHandoffDelivery {
  readonly markHandoffDelivered: (
    handoffId: string,
  ) => Effect.Effect<
    BotHandoffService.MarkHandoffDeliveredResult,
    BotHandoffService.BotHandoffServiceError
  >;
}

export interface BotExecutionServiceOptions {
  /** The environment this service runs in. Any other target is remote and unreadable here. */
  readonly environmentId: EnvironmentId;
  readonly outbox: BotActionOutbox.BotActionOutboxShape;
  /** Present only where the T3 command receipt store is mounted; absent means "cannot verify". */
  readonly receipts?:
    | Pick<CommandReceiptStore.CommandReceiptStoreV2Shape, "getByCommandId">
    | undefined;
  readonly readControl?:
    | ((
        threadId: string,
      ) => Effect.Effect<
        ThreadControlStore.ThreadControlStateRecord,
        ThreadControlStore.ThreadControlError
      >)
    | undefined;
  readonly listActiveBots: () => Effect.Effect<ReadonlyArray<BotExecutionActiveBot>>;
  /**
   * A Bot conversation thread is a chat binding, never a work thread: it has no
   * `bot_thread_control` row and must not need one to receive a chat turn.
   */
  readonly isConversationThread?: ((threadId: string) => Effect.Effect<boolean>) | undefined;
  readonly resolveTarget: (
    action: BotActionOutbox.BotOutboxAction,
  ) => Effect.Effect<BotExecutionTarget>;
  readonly dispatch: (
    input: BotExecutionDispatchInput,
  ) => Effect.Effect<BotExecutionDispatchResult, BotExecutionDispatchError>;
  /**
   * Delivery evidence for a `handoff.notify` action that reached its target: only a real receipt
   * promotes the handoff from `pending_delivery`, never the enqueue that created the action.
   */
  readonly handoffs?: BotExecutionHandoffDelivery | undefined;
  /**
   * Reads a remote target's own run status for a command whose receipt store is not local. A
   * proven acceptance reconciles the row; a proven non-acceptance releases it for replay.
   */
  readonly lookupRemoteReceipt?:
    | ((input: {
        readonly action: BotActionOutbox.BotOutboxAction;
        readonly commandId: string;
        readonly targetEnvironmentId: string;
      }) => Effect.Effect<BotTargetReceipt>)
    | undefined;
  readonly listUnknownLimit?: number | undefined;
}

export interface BotExecutionServiceShape {
  readonly lookupTargetReceipt: (
    environmentId: string,
    commandId: string,
  ) => Effect.Effect<BotTargetReceipt>;
  readonly dispatchAction: (
    action: BotActionOutbox.BotOutboxAction,
    context?: BotExecutionDispatchContext | undefined,
  ) => Effect.Effect<
    Option.Option<BotActionOutbox.BotOutboxAction>,
    BotActionOutbox.BotOutboxError
  >;
  readonly reconcileUnknownActions: () => Effect.Effect<BotExecutionReconcileResult>;
  readonly recheckFrozenAction: (
    actionId: string,
  ) => Effect.Effect<
    Option.Option<BotActionOutbox.BotOutboxAction>,
    BotActionOutbox.BotOutboxError
  >;
  /** Order: newest first, so a UI shows the most recent effects of one operation together. */
  readonly listActionsForBot: (
    botId: string,
    options?: BotActionTraceQuery | undefined,
  ) => Effect.Effect<
    ReadonlyArray<BotActionTrace>,
    BotActionOutbox.BotOutboxStorageError,
    SqlClient.SqlClient
  >;
  readonly drainLocalOutbox: (nowIso: string) => Effect.Effect<BotExecutionDrainResult>;
}

const COMMAND_ID_PREFIX = "command:bot:outbox:";

/** The target sees this command id, so it must be stable before the first dispatch. */
export const commandIdForAction = (
  action: Pick<BotActionOutbox.BotOutboxAction, "actionId" | "commandId">,
): string => action.commandId ?? `${COMMAND_ID_PREFIX}${action.actionId}`;

const encodeReceiptJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const describeCause = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (typeof cause === "object" && cause !== null && "_tag" in cause) {
    const tagged = cause as { readonly _tag: string; readonly message?: unknown };
    return typeof tagged.message === "string" ? tagged.message : tagged._tag;
  }
  return String(cause);
};

const isAcceptedStatus = (status: BotActionOutbox.BotOutboxActionStatus): boolean =>
  status === "accepted" || status === "completed";

const receiptJsonOf = (receipt: CommandReceiptStore.CommandReceiptV2): string =>
  encodeReceiptJson({
    commandId: receipt.commandId,
    threadId: receipt.threadId,
    commandType: receipt.commandType,
    acceptedAt: DateTime.formatIso(receipt.acceptedAt),
    resultSequence: receipt.resultSequence,
    status: receipt.status,
    error: receipt.error,
  });

const parsePayloadRecord = (payloadJson: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/** The handoff a queued `handoff.notify` action belongs to, however the enqueue nested it. */
const handoffIdOf = (payloadJson: string): string | null => {
  const payload = parsePayloadRecord(payloadJson);
  if (payload === null) return null;
  if (typeof payload.handoffId === "string" && payload.handoffId.length > 0) {
    return payload.handoffId;
  }
  const nested = payload.notification;
  if (typeof nested !== "object" || nested === null || Array.isArray(nested)) return null;
  const handoffId = (nested as Record<string, unknown>).handoffId;
  return typeof handoffId === "string" && handoffId.length > 0 ? handoffId : null;
};

interface ActionTraceRow {
  readonly action_id: string;
  readonly operation_id: string | null;
  readonly step_key: string | null;
  readonly command_type: string;
  readonly command_id: string | null;
  readonly run_id: string | null;
  readonly target_environment_id: string;
  readonly target_thread_id: string | null;
  readonly status: string;
  readonly attempt_number: number;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const toActionTraceRow = (row: ActionTraceRow): BotActionTrace => ({
  actionId: row.action_id,
  operationId: row.operation_id,
  stepKey: row.step_key,
  commandType: row.command_type,
  commandId: row.command_id,
  runId: row.run_id,
  targetEnvironmentId: row.target_environment_id,
  targetThreadId: row.target_thread_id,
  status: BotActionOutbox.BOT_OUTBOX_STATUSES.includes(
    row.status as BotActionOutbox.BotOutboxActionStatus,
  )
    ? (row.status as BotActionOutbox.BotOutboxActionStatus)
    : "pending",
  attemptNumber: Number(row.attempt_number),
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * Finishes an accepted `handoff.notify` action: its real receipt is what promotes the handoff out
 * of `pending_delivery`. Forwarded dispatches that record a synthetic acceptance call this too, so
 * a crash between acceptance and promotion cannot strand the handoff.
 */
export const promoteAcceptedHandoffAction = Effect.fn(
  "BotExecutionService.promoteAcceptedHandoffAction",
)(function* (input: {
  readonly outbox: Pick<BotActionOutbox.BotActionOutboxShape, "complete">;
  readonly handoffs?: BotExecutionHandoffDelivery | undefined;
  readonly action: BotActionOutbox.BotOutboxAction;
}): Effect.fn.Return<BotActionOutbox.BotOutboxAction> {
  const result = input.action;
  if (result.commandType !== "handoff.notify" || !isAcceptedStatus(result.status)) {
    return result;
  }
  const completed = yield* input.outbox
    .complete(result.actionId)
    .pipe(Effect.orElseSucceed(() => result));
  const handoffId = handoffIdOf(completed.payloadJson);
  if (handoffId !== null && input.handoffs !== undefined) {
    const promotion = yield* input.handoffs.markHandoffDelivered(handoffId).pipe(
      Effect.map((marked) => ({ ok: marked.delivered, reason: marked.reason })),
      Effect.catch((cause) => Effect.succeed({ ok: false, reason: describeCause(cause) } as const)),
    );
    if (!promotion.ok) {
      yield* Effect.logWarning("Bot execution could not mark a delivered handoff", {
        actionId: completed.actionId,
        handoffId,
        reason: promotion.reason,
      });
    }
  }
  return completed;
});

export const makeBotExecutionService = (
  options: BotExecutionServiceOptions,
): BotExecutionServiceShape => {
  const environmentId = String(options.environmentId);

  const lookupTargetReceipt: BotExecutionServiceShape["lookupTargetReceipt"] = (
    targetEnvironmentId,
    commandId,
  ) => {
    if (targetEnvironmentId !== environmentId) {
      return Effect.succeed({
        kind: "unreachable" as const,
        reason: `Target environment ${targetEnvironmentId} receipt store is unreachable from ${environmentId}.`,
      });
    }
    if (options.receipts === undefined) {
      return Effect.succeed({
        kind: "unreachable" as const,
        reason: "The target command receipt store is not available here.",
      });
    }
    const receipts = options.receipts;
    return receipts.getByCommandId(CommandId.make(commandId)).pipe(
      Effect.map((receipt) =>
        Option.match(receipt, {
          onNone: () =>
            ({
              kind: "absent" as const,
              reason: `Target ${targetEnvironmentId} has no receipt for command ${commandId}; execution cannot be ruled out.`,
            }) satisfies BotTargetReceipt,
          onSome: (found) =>
            ({ kind: "found" as const, receipt: found }) satisfies BotTargetReceipt,
        }),
      ),
      Effect.catch((cause) =>
        Effect.succeed({
          kind: "unreachable" as const,
          reason: `Target ${targetEnvironmentId} receipt lookup failed: ${describeCause(cause)}`,
        }),
      ),
    );
  };

  const lookupRemoteReceipt = (
    action: BotActionOutbox.BotOutboxAction,
    commandId: string,
  ): Effect.Effect<BotTargetReceipt> => {
    if (options.lookupRemoteReceipt === undefined) {
      return lookupTargetReceipt(action.targetEnvironmentId, commandId);
    }
    const lookup = options.lookupRemoteReceipt;
    return lookup({ action, commandId, targetEnvironmentId: action.targetEnvironmentId });
  };

  const toOutboxLookup = (
    action: BotActionOutbox.BotOutboxAction,
    lookup: BotTargetReceipt,
    fallbackReason?: string,
    dispatchRunId?: string | undefined,
  ): BotActionOutbox.TargetReceiptLookup => {
    if (lookup.kind === "absent_confirmed") {
      return {
        state: "absent_confirmed",
        replaySafe: true,
      };
    }
    if (lookup.kind === "found") {
      const receipt = lookup.receipt;
      return {
        state: "found",
        receipt: {
          commandId: receipt.commandId,
          // The outbox records the action kind; the native T3 command type stays in receiptJson.
          commandType: action.commandType,
          targetThreadId: receipt.threadId,
          receiptSequence: receipt.resultSequence,
          status: receipt.status,
          error: receipt.error,
          environmentId: action.targetEnvironmentId,
          acceptedAt: DateTime.formatIso(receipt.acceptedAt),
          receiptJson: receiptJsonOf(receipt),
          runId: dispatchRunId ?? action.runId,
        },
      };
    }
    return { state: "unknown", reason: fallbackReason ?? lookup.reason };
  };

  const reconcileAction = Effect.fn("BotExecutionService.reconcileAction")(function* (
    actionId: string,
    fallbackReason?: string,
    dispatchRunId?: string | undefined,
  ) {
    const action = yield* options.outbox
      .get(actionId)
      .pipe(Effect.orElseSucceed(() => Option.none<BotActionOutbox.BotOutboxAction>()));
    if (Option.isNone(action)) return Option.none<BotActionOutbox.BotOutboxAction>();
    const current = action.value;
    // A legacy or never-dispatched row has no command to verify; freeze it for a human to inspect
    // instead of guessing whether the target ran it.
    const commandId = current.commandId;
    // Reconcile against the action's own target. A remote target has no adapter here, so its
    // lookup says "unreachable" and the row freezes instead of being guessed locally.
    const reconciled = yield* options.outbox
      .reconcileWithTargetReceipt(actionId, current.targetEnvironmentId, (row) =>
        commandId === null
          ? Effect.succeed({
              state: "unknown" as const,
              reason:
                fallbackReason ??
                "Legacy unknown dispatch lacks command receipt reference; inspect target before retrying",
            })
          : (row.targetEnvironmentId === environmentId
              ? lookupTargetReceipt(row.targetEnvironmentId, commandId)
              : lookupRemoteReceipt(current, commandId)
            ).pipe(
              Effect.map((lookup) =>
                toOutboxLookup(current, lookup, fallbackReason, dispatchRunId),
              ),
            ),
      )
      .pipe(Effect.exit);
    if (reconciled._tag === "Failure") {
      yield* Effect.logWarning("Bot execution could not reconcile an outbox action", {
        actionId,
        cause: reconciled.cause,
      });
      return action;
    }
    const result = reconciled.value;
    // A target accepted a delivery means the notification reached it; the action's own
    // completion evidence is that accepted receipt.
    return Option.some(
      yield* promoteAcceptedHandoffAction({
        outbox: options.outbox,
        handoffs: options.handoffs,
        action: result,
      }),
    );
  });

  const dispatchAction: BotExecutionServiceShape["dispatchAction"] = Effect.fn(
    "BotExecutionService.dispatchAction",
  )(function* (action, context) {
    if (action.status !== "claimed") {
      return yield* options.outbox.get(action.actionId);
    }
    const leaseId = action.leaseId ?? undefined;
    const target = yield* options.resolveTarget(action);
    if (target.kind === "settled") {
      // The resolver proved the action already ended (a stale native decision cancelled it), so
      // nothing may be sent and its terminal row is the result.
      return yield* options.outbox.get(action.actionId);
    }
    if (target.kind === "rejected") {
      yield* options.outbox
        .reject(action.actionId, target.reason, { leaseId })
        .pipe(Effect.orElseSucceed(() => undefined));
      return yield* options.outbox.get(action.actionId);
    }
    if (target.kind === "retry") {
      const released = yield* options.outbox
        .releaseClaimForRetry({
          actionId: action.actionId,
          leaseId,
          errorMessage: target.reason,
        })
        .pipe(Effect.exit);
      if (released._tag === "Success") return Option.some(released.value);
      return yield* options.outbox.get(action.actionId);
    }
    const isLocalNativeDecision =
      action.commandType === "native.decision" && action.targetEnvironmentId === environmentId;
    const isRemoteCoordinatorTurn =
      context?.isHomeAuthorityOnly === true ||
      (context?.activeMachineId !== undefined && context.activeMachineId !== environmentId);
    const skipLocalThreadChecks =
      !isLocalNativeDecision &&
      (action.targetEnvironmentId !== environmentId || isRemoteCoordinatorTurn);
    const conversationThread = skipLocalThreadChecks
      ? false
      : options.isConversationThread === undefined
        ? false
        : yield* options
            .isConversationThread(target.threadId)
            .pipe(Effect.orElseSucceed(() => false));
    // A controlled work thread requires the exact credentials the action was created under; never
    // rebind or upgrade to current control. A conversation thread has no control row, a native
    // decision only delivers the verified answer, and a remote target validates its own control.
    const requiresControlCredentials =
      !skipLocalThreadChecks && !conversationThread && action.commandType !== "native.decision";
    if (options.readControl !== undefined && requiresControlCredentials) {
      const control = yield* options
        .readControl(target.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        control !== null &&
        control.state !== "user_owned" &&
        (action.bindingId === null || action.controlVersion === null)
      ) {
        yield* options.outbox
          .reject(
            action.actionId,
            `Thread ${target.threadId} is ${control.state} but the action carries no control metadata.`,
            { leaseId },
          )
          .pipe(Effect.orElseSucceed(() => undefined));
        return yield* options.outbox.get(action.actionId);
      }
    }
    const commandId = commandIdForAction(action);
    // Persist the target command id and the dispatched_unknown state before the call: a crash
    // from here on can only be resolved by the target's own receipt for that command.
    const dispatched = yield* options.outbox
      .markDispatchedUnknown(action.actionId, {
        leaseId,
        commandId,
        targetThreadId: target.threadId,
      })
      .pipe(Effect.exit);
    if (dispatched._tag === "Failure") {
      // A stale claim or a control change cancelled the action before anything was sent.
      return yield* options.outbox.get(action.actionId);
    }
    const botControl: ThreadControlStore.ThreadControlBotOrigin | undefined =
      action.bindingId !== null && action.controlVersion !== null
        ? {
            botId: action.botId,
            bindingId: action.bindingId,
            expectedControlVersion: action.controlVersion,
          }
        : undefined;
    const send =
      target.dispatch === undefined
        ? options.dispatch({
            action,
            commandId,
            targetThreadId: target.threadId,
            text: target.text,
            botControl,
            conversationThread,
            ...(context?.activeMachineId === undefined
              ? {}
              : { activeMachineId: context.activeMachineId }),
            ...(context?.isHomeAuthorityOnly === undefined
              ? {}
              : { isHomeAuthorityOnly: context.isHomeAuthorityOnly }),
          })
        : target.dispatch(commandId);
    const sent = yield* send.pipe(Effect.exit);
    if (sent._tag === "Success") {
      return yield* reconcileAction(action.actionId, undefined, sent.value.runId);
    }
    // The sender's own classification decides what a failure means; an unclassified error stays
    // ambiguous and is only ever resolved by the target's receipt, never by a blind resend.
    const dispatchFailure = Option.getOrUndefined(Cause.findErrorOption(sent.cause));
    const disposition: BotExecutionDispatchDisposition =
      dispatchFailure?.disposition ?? "ambiguous_transport";
    const failureReason = `Dispatch to ${target.threadId} failed: ${
      dispatchFailure?.reason ?? describeCause(sent.cause)
    }`;
    if (disposition === "target_rejected") {
      // The target deterministically refused the command: nothing was executed, so the action is
      // rejected under the same lease guards instead of freezing as an unknown outcome.
      const rejected = yield* options.outbox
        .reject(action.actionId, dispatchFailure?.reason ?? failureReason, { leaseId })
        .pipe(Effect.exit);
      if (rejected._tag === "Success") return Option.some(rejected.value);
    }
    if (disposition === "pre_send_failed") {
      if (dispatchFailure?.retryable === true) {
        const released = yield* options.outbox
          .releasePreSendFailure({
            actionId: action.actionId,
            leaseId,
            errorMessage: failureReason,
          })
          .pipe(Effect.exit);
        if (released._tag === "Success") return Option.some(released.value);
      } else {
        const rejected = yield* options.outbox
          .reject(action.actionId, dispatchFailure?.reason ?? failureReason, { leaseId })
          .pipe(Effect.exit);
        if (rejected._tag === "Success") return Option.some(rejected.value);
      }
    }
    // A refused transition or an unverifiable send stays visible: reconcile, never guess.
    return yield* reconcileAction(action.actionId, failureReason);
  });

  const reconcileUnknownActions: BotExecutionServiceShape["reconcileUnknownActions"] = Effect.fn(
    "BotExecutionService.reconcileUnknownActions",
  )(function* () {
    const unknown = yield* options.outbox
      .listByStatus("dispatched_unknown", options.listUnknownLimit ?? 50)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotActionOutbox.BotOutboxAction>));
    let reconciled = 0;
    let frozen = 0;
    for (const action of unknown) {
      const result = yield* reconcileAction(action.actionId);
      if (Option.isSome(result) && isAcceptedStatus(result.value.status)) reconciled += 1;
      else frozen += 1;
    }
    return { reconciled, frozen };
  });

  const recheckFrozenAction: BotExecutionServiceShape["recheckFrozenAction"] = Effect.fn(
    "BotExecutionService.recheckFrozenAction",
  )(function* (actionId) {
    const action = yield* options.outbox.get(actionId);
    if (Option.isNone(action)) return action;
    if (action.value.status !== "frozen_unknown") return action;
    if (action.value.commandId === null) return action;
    const reconciled = yield* reconcileAction(actionId);
    return Option.isSome(reconciled) && reconciled.value.status !== "frozen_unknown"
      ? reconciled
      : action;
  });

  const drainLocalOutbox: BotExecutionServiceShape["drainLocalOutbox"] = Effect.fn(
    "BotExecutionService.drainLocalOutbox",
  )(function* (nowIso) {
    // A claim that never reached a dispatched state is safe to reclaim; dispatched_unknown is
    // never touched here because only its target receipt can prove what happened.
    const reclaimed = yield* options.outbox
      .reclaimExpiredClaims(nowIso)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotActionOutbox.BotOutboxAction>));
    const unknown = yield* reconcileUnknownActions();
    let completed = 0;
    let rejected = 0;
    const bots = yield* options.listActiveBots();
    for (const bot of bots) {
      const isHomeAuthorityOnly = bot.isHomeAuthorityOnly === true;
      if (!isHomeAuthorityOnly) {
        // A wake row from another epoch or targeted at another machine can never be claimed here;
        // cancel it with a visible reason instead of letting claimPending freeze it as unknown.
        // Only coordinator rows are cancelled: H's own Home deliveries survive a move.
        yield* options.outbox
          .cancelPendingCoordinatorWakeActions({
            botId: bot.botId,
            mismatchedEpoch: bot.activeEpoch,
            mismatchedTargetEnvironmentId: environmentId,
            authority: "coordinator",
            nowIso,
            reason: `Bot ${bot.botId} is coordinated here at epoch ${bot.activeEpoch} on ${environmentId}; a pending local wake from another epoch or machine was cancelled instead of freezing.`,
          })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotActionOutbox.BotOutboxAction>));
      }
      const claimed = yield* options.outbox
        .claimPending(
          { botId: bot.botId, targetEnvironmentId: environmentId },
          bot.activeEpoch,
          isHomeAuthorityOnly ? { includeHomeAuthority: true } : undefined,
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotActionOutbox.BotOutboxAction>));
      for (const action of claimed) {
        const result = yield* dispatchAction(action, bot).pipe(
          Effect.orElseSucceed(() => Option.none<BotActionOutbox.BotOutboxAction>()),
        );
        if (Option.isNone(result)) continue;
        if (isAcceptedStatus(result.value.status)) completed += 1;
        // A cancelled row is a deliberate stop (stale native decision, lost control), not a
        // rejection: the tick's rejection count stays reserved for target refusals.
        else if (result.value.status === "rejected") rejected += 1;
      }
    }
    return {
      reclaimed: reclaimed.length,
      reconciled: unknown.reconciled,
      frozen: unknown.frozen,
      completed,
      rejected,
    };
  });

  const listActionsForBot: BotExecutionServiceShape["listActionsForBot"] = Effect.fn(
    "BotExecutionService.listActionsForBot",
  )(function* (botId: string, query?: BotActionTraceQuery | undefined) {
    const limit = Math.min(
      Math.max(Math.trunc(query?.limit ?? BOT_ACTION_TRACE_DEFAULT_LIMIT), 1),
      BOT_ACTION_TRACE_MAX_LIMIT,
    );
    const sql = yield* SqlClient.SqlClient;
    const selectTrace = (effect: Effect.Effect<ReadonlyArray<ActionTraceRow>, SqlError.SqlError>) =>
      effect.pipe(
        Effect.catchIf(
          (error): error is SqlError.SqlError => SqlError.isSqlError(error),
          (cause) =>
            Effect.fail(
              new BotActionOutbox.BotOutboxStorageError({
                operation: "listActionsForBot",
                cause,
              }),
            ),
        ),
      );
    const rows = yield* selectTrace(
      query?.status === undefined
        ? sql<ActionTraceRow>`
            SELECT
              action_id,
              operation_id,
              step_key,
              command_type,
              command_id,
              run_id,
              target_environment_id,
              target_thread_id,
              status,
              attempt_number,
              last_error,
              created_at,
              updated_at
            FROM bot_outbox_actions
            WHERE bot_id = ${botId}
            ORDER BY created_at DESC, action_id DESC
            LIMIT ${limit}
          `
        : sql<ActionTraceRow>`
            SELECT
              action_id,
              operation_id,
              step_key,
              command_type,
              command_id,
              run_id,
              target_environment_id,
              target_thread_id,
              status,
              attempt_number,
              last_error,
              created_at,
              updated_at
            FROM bot_outbox_actions
            WHERE bot_id = ${botId} AND status = ${query.status}
            ORDER BY created_at DESC, action_id DESC
            LIMIT ${limit}
          `,
    );
    return rows.map(toActionTraceRow);
  });

  return {
    lookupTargetReceipt,
    dispatchAction,
    reconcileUnknownActions,
    recheckFrozenAction,
    listActionsForBot,
    drainLocalOutbox,
  };
};

/** Resolves the action's own message text; callers own the chat and thread lookup. */
export const outboxTextOf = (action: BotActionOutbox.BotOutboxAction): string | null => {
  try {
    const payload: unknown = JSON.parse(action.payloadJson);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
    const record = payload as Record<string, unknown>;
    for (const key of ["text", "message", "prompt"] as const) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0) return value.trim();
    }
    return null;
  } catch {
    return null;
  }
};
