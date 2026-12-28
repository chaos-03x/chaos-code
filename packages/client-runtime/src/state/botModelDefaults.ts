import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotUpdateInput } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { BOT_WS_METHODS } from "@t3tools/contracts/rpc";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export type BotModelDefaultsUpdateInput = Pick<
  BotUpdateInput,
  "botId" | "botDefaultModelSelection" | "workerDefaultModelSelection"
>;

export interface BotModelDefaults {
  readonly botDefaultModelSelection: ModelSelection | null;
  readonly workerDefaultModelSelection: ModelSelection | null;
}

export interface BotModelDefaultsRecordLike {
  readonly botDefaultModelSelection?: ModelSelection | null | undefined;
  readonly workerDefaultModelSelection?: ModelSelection | null | undefined;
}

export interface BotModelDefaultsEditableInput {
  readonly canOperate: boolean;
  readonly saveConnected: boolean;
  readonly executionConnected: boolean;
  readonly saveCapabilities: { readonly bots?: boolean | undefined } | null | undefined;
  readonly executionCapabilities: { readonly bots?: boolean | undefined } | null | undefined;
}

export function botModelDefaultsFromRecord(record: BotModelDefaultsRecordLike): BotModelDefaults {
  return {
    botDefaultModelSelection: record.botDefaultModelSelection ?? null,
    workerDefaultModelSelection: record.workerDefaultModelSelection ?? null,
  };
}

export function botModelDefaultsFromUpdateValue(value: unknown): BotModelDefaults | null {
  if (typeof value !== "object" || value === null) return null;
  const bot = (value as { readonly bot?: BotModelDefaultsRecordLike | null }).bot;
  return bot === null || bot === undefined ? null : botModelDefaultsFromRecord(bot);
}

export function sameBotModelSelection(
  left: ModelSelection | null,
  right: ModelSelection | null,
): boolean {
  if (left === null || right === null) return left === right;
  return modelSelectionsEqual(left, right);
}

export function canEditBotModelDefaults(input: BotModelDefaultsEditableInput): boolean {
  return (
    input.canOperate &&
    input.saveConnected &&
    input.executionConnected &&
    input.saveCapabilities?.bots === true &&
    input.executionCapabilities?.bots === true
  );
}

export function botModelDefaultsProjectId(bot: {
  readonly projectBindings?: ReadonlyArray<{
    readonly projectId: string;
    readonly isPrimary?: boolean | undefined;
  }>;
}): ProjectId | null {
  const binding =
    bot.projectBindings?.find((candidate) => candidate.isPrimary === true) ??
    bot.projectBindings?.[0];
  if (binding === undefined) return null;
  const trimmed = binding.projectId.trim();
  return trimmed.length === 0 ? null : ProjectId.make(trimmed);
}

export function createBotModelDefaultsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    update: createEnvironmentRpcCommand<
      R,
      E,
      typeof BOT_WS_METHODS.botUpdate,
      BotModelDefaultsUpdateInput
    >(runtime, {
      label: "environment-data:bots:update-model-defaults",
      tag: BOT_WS_METHODS.botUpdate,
    }),
  };
}
