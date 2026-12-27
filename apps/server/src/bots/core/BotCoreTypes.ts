// oxlint-disable effecttsgo/node-builtin-import -- computeCanonicalPayloadDigest is a synchronous exported SHA-256 helper; Effect's Digest service is async.
import * as NodeCrypto from "node:crypto";

import {
  EnvironmentId,
  NonNegativeInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { BotChatId, BotId } from "@t3tools/contracts/botMcp";
import * as Schema from "effect/Schema";

/**
 * Internal domain vocabulary for Bot core v2 (architecture §3, storage §1).
 *
 * These types are server-internal: transports, clients and peers keep using
 * `packages/contracts`. A fact is decided by exactly one module, so the types here describe
 * identity and state, not storage.
 */

const identifier = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(256)).pipe(Schema.brand<Brand>(brand));

export const BindingId = identifier("BindingId");
export type BindingId = typeof BindingId.Type;

export const OperationId = identifier("OperationId");
export type OperationId = typeof OperationId.Type;

export const ActionId = identifier("ActionId");
export type ActionId = typeof ActionId.Type;

export const BotRequestNamespace = identifier("BotRequestNamespace");
export type BotRequestNamespace = typeof BotRequestNamespace.Type;

export const ItemId = identifier("ItemId");
export type ItemId = typeof ItemId.Type;

export const PendingId = identifier("PendingId");
export type PendingId = typeof PendingId.Type;

/** A managed thread's control version; 0 is the baseline of a thread no bot controls. */
export const ControlVersion = NonNegativeInt.pipe(Schema.brand("ControlVersion"));
export type ControlVersion = typeof ControlVersion.Type;

/** The coordinator generation of a bot. Never interchangeable with a control version. */
export const Epoch = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.brand("Epoch"));
export type Epoch = typeof Epoch.Type;

export const LifecycleVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(
  Schema.brand("LifecycleVersion"),
);
export type LifecycleVersion = typeof LifecycleVersion.Type;

/** The generation of one logical chat's native binding; monotonic per chat. */
export const ChatGeneration = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(
  Schema.brand("ChatGeneration"),
);
export type ChatGeneration = typeof ChatGeneration.Type;

export const ThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ThreadRef = typeof ThreadRef.Type;

export const BOT_CORE_FAILURE_CODES = [
  "conflict",
  "stale_identity",
  "target_offline",
  "unknown_outcome",
  "version_behind",
  "missing_capability",
  "invalid_request",
  "unauthorized",
] as const;
export const BotCoreFailureCode = Schema.Literals(BOT_CORE_FAILURE_CODES);
export type BotCoreFailureCode = typeof BotCoreFailureCode.Type;

export const BotCoreFailure = Schema.Struct({
  code: BotCoreFailureCode,
  message: Schema.String,
  retryable: Schema.Boolean,
  /** Evidence the caller can act on: expected/actual versions, ids, target. Never credentials. */
  context: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type BotCoreFailure = typeof BotCoreFailure.Type;

export const WorkerControlUserOwned = Schema.Struct({
  state: Schema.Literal("user_owned"),
  version: ControlVersion,
});
export type WorkerControlUserOwned = typeof WorkerControlUserOwned.Type;

export const WorkerControlBotManaged = Schema.Struct({
  state: Schema.Literals(["bot_managed", "user_taken_over"]),
  botId: BotId,
  bindingId: BindingId,
  version: ControlVersion,
});
export type WorkerControlBotManaged = typeof WorkerControlBotManaged.Type;

export const WorkerControl = Schema.Union([WorkerControlUserOwned, WorkerControlBotManaged]);
export type WorkerControl = typeof WorkerControl.Type;

export const ThreadRole = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ordinary") }),
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    botId: BotId,
    chatId: BotChatId,
    generation: ChatGeneration,
  }),
  Schema.Struct({ kind: Schema.Literal("work"), control: WorkerControl }),
]);
export type ThreadRole = typeof ThreadRole.Type;

export const ChatLocation = Schema.Union([
  Schema.Struct({ state: Schema.Literal("preparing"), opId: OperationId }),
  Schema.Struct({ state: Schema.Literal("ready"), ref: ThreadRef, generation: ChatGeneration }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    opId: OperationId,
    reason: BotCoreFailure,
  }),
  Schema.Struct({ state: Schema.Literal("closed"), lastRef: Schema.optionalKey(ThreadRef) }),
]);
export type ChatLocation = typeof ChatLocation.Type;

export const Grant = Schema.Struct({
  home: EnvironmentId,
  botId: BotId,
  executor: EnvironmentId,
  epoch: Epoch,
  lifecycleVersion: LifecycleVersion,
});
export type Grant = typeof Grant.Type;

export const WorkGrant = Schema.Struct({
  ...Grant.fields,
  target: ThreadRef,
  bindingId: BindingId,
  version: ControlVersion,
});
export type WorkGrant = typeof WorkGrant.Type;

export const TurnInput = Schema.Struct({
  text: Schema.String,
  attachmentIds: Schema.optionalKey(Schema.Array(Schema.String)),
  mode: Schema.optionalKey(Schema.Literals(["auto", "queue", "steer", "restart"])),
});
export type TurnInput = typeof TurnInput.Type;

export const WorkTarget = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: Schema.optionalKey(Schema.String),
  workspaceRoot: Schema.optionalKey(Schema.String),
});
export type WorkTarget = typeof WorkTarget.Type;

export const Task = Schema.Struct({
  title: TrimmedNonEmptyString,
  brief: Schema.String,
});
export type Task = typeof Task.Type;

/** The native request a decision answers: its environment, thread, run and request version. */
export const OriginalRequest = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: Schema.optionalKey(RunId),
  requestId: TrimmedNonEmptyString,
  version: ControlVersion,
});
export type OriginalRequest = typeof OriginalRequest.Type;

export const Decision = Schema.Struct({
  kind: Schema.Literals(["approve", "reject", "answer"]),
  text: Schema.optionalKey(Schema.String),
});
export type Decision = typeof Decision.Type;

export const AccountRef = Schema.Struct({
  accountId: TrimmedNonEmptyString,
  platform: TrimmedNonEmptyString,
});
export type AccountRef = typeof AccountRef.Type;

export const ReplyRoute = Schema.Struct({
  inboundEventId: TrimmedNonEmptyString,
  platform: TrimmedNonEmptyString,
  accountId: TrimmedNonEmptyString,
  topicId: Schema.optionalKey(Schema.String),
  messageId: Schema.optionalKey(Schema.String),
});
export type ReplyRoute = typeof ReplyRoute.Type;

export const Reply = Schema.Struct({ text: Schema.String });
export type Reply = typeof Reply.Type;

export const BOT_ACTION_KINDS = [
  "open_chat",
  "chat_turn",
  "delegate",
  "worker_input",
  "answer",
  "external_reply",
] as const;
export const BotActionKind = Schema.Literals(BOT_ACTION_KINDS);
export type BotActionKind = typeof BotActionKind.Type;

/**
 * Fields every action carries: its own retry identity, the operation it belongs to, the business
 * step inside that operation, the owning bot and the digest of the immutable target + payload.
 */
export const BotActionMetadata = Schema.Struct({
  actionId: ActionId,
  operationId: OperationId,
  stepKey: TrimmedNonEmptyString,
  botId: BotId,
  payloadDigest: Schema.String,
});
export type BotActionMetadata = typeof BotActionMetadata.Type;

export const BotActionIntent = Schema.Union([
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("open_chat"),
    chatId: BotChatId,
    generation: ChatGeneration,
    grant: Grant,
  }),
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("chat_turn"),
    chatId: BotChatId,
    generation: ChatGeneration,
    grant: Grant,
    input: TurnInput,
  }),
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("delegate"),
    itemId: ItemId,
    destination: WorkTarget,
    grant: Grant,
    task: Task,
  }),
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("worker_input"),
    grant: WorkGrant,
    input: TurnInput,
  }),
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("answer"),
    pendingId: PendingId,
    origin: OriginalRequest,
    decision: Decision,
  }),
  Schema.Struct({
    ...BotActionMetadata.fields,
    kind: Schema.Literal("external_reply"),
    account: AccountRef,
    route: ReplyRoute,
    body: Reply,
  }),
]);
export type BotActionIntent = typeof BotActionIntent.Type;

/** The dedupe key of one caller action: a retry reuses it, a new action mints one. */
export const BotRequestKey = Schema.Struct({
  callerNamespace: BotRequestNamespace,
  operation: TrimmedNonEmptyString,
  clientRequestId: TrimmedNonEmptyString,
});
export type BotRequestKey = typeof BotRequestKey.Type;

const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`)
    .join(",")}}`;
};

/**
 * Deterministic SHA-256 hex digest of a payload's canonical JSON, so a replay with the same
 * meaningful inputs matches while retry timestamps or key order never change the digest.
 */
export function computeCanonicalPayloadDigest(payload: unknown): string {
  return NodeCrypto.createHash("sha256").update(canonicalizeJson(payload), "utf8").digest("hex");
}
