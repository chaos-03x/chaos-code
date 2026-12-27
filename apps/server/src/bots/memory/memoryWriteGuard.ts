import { botMemoryChange } from "./botMemoryLines.ts";
import { filterForgottenLines, linesToKeepOut } from "./memoryGuard.ts";
import { isBotMemoryStatePath, type BotMemoryState } from "./memoryState.ts";
import type { BotMemoryWriteSourceKind } from "./memorySource.ts";

export type BotMemoryWriteViolationCode = "reserved_path" | "forgotten_fact" | "tidy_up_guard";

export interface BotMemoryWriteViolation {
  readonly code: BotMemoryWriteViolationCode;
  readonly detail: string;
  readonly blockedCount?: number | undefined;
}

export type BotMemoryWriteGuardResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly violation: BotMemoryWriteViolation };

export interface CheckBotMemoryWriteInput {
  readonly path: string;
  readonly beforeContent: string;
  readonly content: string;
  readonly state: BotMemoryState;
  readonly now: number;
  readonly sourceKind?: BotMemoryWriteSourceKind | undefined;
  readonly ownerWords?: string | undefined;
}

/**
 * Shared guard for manual UI/WS writes, MCP writes and Home write intents: reserved rows,
 * forgotten facts and the 14-day tidy-up guard. Owner manual writes and undo may restore
 * tidy-removed content; only an authorized undo lifts a forgotten fact.
 */
export function checkBotMemoryWrite(input: CheckBotMemoryWriteInput): BotMemoryWriteGuardResult {
  if (isBotMemoryStatePath(input.path)) {
    return {
      allowed: false,
      violation: {
        code: "reserved_path",
        detail: `The internal bot memory state path "${input.path}" is reserved and cannot be written as an ordinary Home file.`,
      },
    };
  }
  const filtered = filterForgottenLines(input.content, input.state.forgotten);
  if (filtered.removedCount > 0) {
    return {
      allowed: false,
      violation: {
        code: "forgotten_fact",
        detail: `The write to "${input.path}" would restore ${filtered.removedCount === 1 ? "a forgotten fact" : `${filtered.removedCount} forgotten facts`}. Forgotten facts stay tombstoned until an authorized undo; read the file again and omit them.`,
        blockedCount: filtered.removedCount,
      },
    };
  }
  const sourceKind = input.sourceKind ?? "agent";
  if (input.path === "MEMORY.md" && input.state.tidyUpRemoved.length > 0) {
    const added = botMemoryChange(input.beforeContent, input.content).added.map(({ line }) => line);
    const keptOut = linesToKeepOut(
      added,
      input.state.tidyUpRemoved,
      input.ownerWords ?? "",
      input.now,
      sourceKind,
    );
    if (keptOut.length > 0) {
      return {
        allowed: false,
        violation: {
          code: "tidy_up_guard",
          detail: `The write to "MEMORY.md" would re-add ${keptOut.length === 1 ? "a line" : "lines"} a Tidy-up removed in the last 14 days without the owner's explicit request. Leave them out or wait for the guard window to pass.`,
          blockedCount: keptOut.length,
        },
      };
    }
  }
  return { allowed: true };
}

/** Deterministic Home-write-intent refusal codes; H prefixes detail with `code: message`. */
export const memoryWriteViolationDetail = (violation: BotMemoryWriteViolation): string =>
  `${violation.code}: ${violation.detail}`;
