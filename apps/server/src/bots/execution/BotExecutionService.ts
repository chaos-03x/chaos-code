import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import type * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";

export class BotExecutionDispatchError extends Schema.TaggedError<BotExecutionDispatchError>()(
  "BotExecutionDispatchError",
  { reason: Schema.String },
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
  | { readonly kind: "unreachable"; readonly reason: string };

export type BotExecutionTarget =
  | { readonly kind: "target"; readonly threadId: string; readonly text: string }
  | { readonly kind: "rejected"; readonly reason: string };

export interface BotExecutionActiveBot {
  readonly botId: string;
  readonly activeEpoch: number;
}

export interface BotExecutionDispatchInput {
  readonly action: BotActionOutbox.BotOutboxAction;
  readonly commandId: string;
  readonly targetThreadId: string;
  readonly text: string;
  readonly botControl: ThreadControlStore.ThreadControlBotOrigin | undefined;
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
  readonly resolveTarget: (
    action: BotActionOutbox.BotOutboxAction,
  ) => Effect.Effect<BotExecutionTarget>;
  readonly dispatch: (
    input: BotExecutionDispatchInput,
  ) => Effect.Effect<BotExecutionDispatchResult, BotExecutionDispatchError>;
  readonly listUnknownLimit?: number | undefined;
}

export interface BotExecutionServiceShape {
  readonly lookupTargetReceipt: (
    environmentId: string,
    commandId: string,
  ) => Effect.Effect<BotTargetReceipt>;
  readonly dispatchAction: (
    action: BotActionOutbox.BotOutboxAction,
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

  const toOutboxLookup = (
    action: BotActionOutbox.BotOutboxAction,
    lookup: BotTargetReceipt,
    fallbackReason?: string,
    dispatchRunId?: string | undefined,
  ): BotActionOutbox.TargetReceiptLookup => {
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
          environmentId,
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
          : lookupTargetReceipt(row.targetEnvironmentId, commandId).pipe(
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
    return result.commandType === "handoff.notify" && result.status === "accepted"
      ? Option.some(
          yield* options.outbox.complete(result.actionId).pipe(Effect.orElseSucceed(() => result)),
        )
      : Option.some(result);
  });

  const dispatchAction: BotExecutionServiceShape["dispatchAction"] = Effect.fn(
    "BotExecutionService.dispatchAction",
  )(function* (action) {
    if (action.status !== "claimed") {
      return yield* options.outbox.get(action.actionId);
    }
    const leaseId = action.leaseId ?? undefined;
    const target = yield* options.resolveTarget(action);
    if (target.kind === "rejected") {
      yield* options.outbox
        .reject(action.actionId, target.reason, { leaseId })
        .pipe(Effect.orElseSucceed(() => undefined));
      return yield* options.outbox.get(action.actionId);
    }
    // A controlled thread requires the exact credentials the action was created under. Never
    // rebind or upgrade a command to whatever control happens to be current at dispatch time.
    if (options.readControl !== undefined) {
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
    const sent = yield* options
      .dispatch({
        action,
        commandId,
        targetThreadId: target.threadId,
        text: target.text,
        botControl,
      })
      .pipe(Effect.exit);
    const failureReason =
      sent._tag === "Failure"
        ? `Dispatch to ${target.threadId} failed: ${describeCause(sent.cause)}`
        : undefined;
    const dispatchRunId = sent._tag === "Success" ? sent.value.runId : undefined;
    return yield* reconcileAction(action.actionId, failureReason, dispatchRunId);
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
      const claimed = yield* options.outbox
        .claimPending({ botId: bot.botId, targetEnvironmentId: environmentId }, bot.activeEpoch)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotActionOutbox.BotOutboxAction>));
      for (const action of claimed) {
        const result = yield* dispatchAction(action).pipe(
          Effect.orElseSucceed(() => Option.none<BotActionOutbox.BotOutboxAction>()),
        );
        if (Option.isNone(result)) continue;
        if (isAcceptedStatus(result.value.status)) completed += 1;
        else if (result.value.status === "rejected" || result.value.status === "cancelled") {
          rejected += 1;
        }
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

  return {
    lookupTargetReceipt,
    dispatchAction,
    reconcileUnknownActions,
    recheckFrozenAction,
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
