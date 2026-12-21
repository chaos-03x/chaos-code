import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const BotId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotId = typeof BotId.Type;

export const BotMemoryPath = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
export type BotMemoryPath = typeof BotMemoryPath.Type;

/** A thread-bound bot session resolved by the server from the MCP invocation scope. */
export const BotSessionBinding = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  epoch: PositiveInt,
});
export type BotSessionBinding = typeof BotSessionBinding.Type;

export const BotMemoryReadInput = Schema.Struct({
  path: BotMemoryPath.annotate({ description: "Home file path to read, such as `memory.md`." }),
  botId: Schema.optionalKey(
    BotId.annotate({
      description:
        "Optional assertion only. The server resolves the bot from this session's binding and rejects a mismatch.",
    }),
  ),
  expectedEpoch: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Optional assertion for the bound bot's current active epoch.",
    }),
  ),
});
export type BotMemoryReadInput = typeof BotMemoryReadInput.Type;

export const BotMemoryReadResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
  epoch: PositiveInt,
});
export type BotMemoryReadResult = typeof BotMemoryReadResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId,
  path: BotMemoryPath.annotate({ description: "Home file path to write." }),
  content: Schema.String.annotate({ description: "Full replacement content for the file." }),
  baseVersion: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "Latest revision the caller has seen for this path. Stale values are rejected with a version conflict.",
    }),
  ),
  expectedEpoch: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Optional assertion for the bound bot's current active epoch.",
    }),
  ),
  botId: Schema.optionalKey(
    BotId.annotate({
      description:
        "Optional assertion only. The server resolves the bot from this session's binding and rejects a mismatch.",
    }),
  ),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  createdAt: IsoDateTime,
  epoch: PositiveInt,
  replayed: Schema.Boolean,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;
