/**
 * Batched bot reads and the client request keys that keep their retries idempotent.
 * `bots.workspace.get` replaces the per-resource fan-out, comments included, in one round trip.
 */
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  BotChangesListInput,
  BotChangesListView,
  BotWorkspaceGetInput,
  BotWorkspaceSnapshotView,
} from "@t3tools/contracts/rpc";

/** Mirrors the server bound in `apps/server/src/ws.ts`. */
export const BOT_CHANGES_DEFAULT_LIMIT = 200;
export const BOT_CHANGES_MAX_LIMIT = 500;

export function normalizeBotChangesLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return BOT_CHANGES_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), BOT_CHANGES_MAX_LIMIT);
}

/** The one platform call a loader needs: send a bot method, get its decoded result. */
export type BotWorkspaceRpcInvoke = (method: string, payload: unknown) => Promise<unknown>;

/** One `bots.workspace.get` round trip for everything a bot view renders. */
export async function loadBotWorkspaceSnapshot(
  invoke: BotWorkspaceRpcInvoke,
  input: BotWorkspaceGetInput,
): Promise<BotWorkspaceSnapshotView> {
  return (await invoke(WS_METHODS.botWorkspaceGet, input)) as BotWorkspaceSnapshotView;
}

/** The incremental `bot_changes` page after `input.sinceSeq`, bounded like the server. */
export async function pollBotChanges(
  invoke: BotWorkspaceRpcInvoke,
  input: BotChangesListInput,
): Promise<BotChangesListView> {
  return (await invoke(WS_METHODS.botChangesList, {
    ...input,
    limit: normalizeBotChangesLimit(input.limit),
  })) as BotChangesListView;
}

/**
 * The cursor for the next poll: the last delivered change, so a truncated page does not skip the
 * changes between its end and `latestSeq`. `0` asks the caller to reload the snapshot.
 */
export function nextBotChangesCursor(result: BotChangesListView): number {
  if (result.resetRequired) return 0;
  const last = result.changes[result.changes.length - 1];
  return last === undefined ? result.latestSeq : last.seq;
}

/** A cursor ahead of the database means it was restored or replaced; re-pull the snapshot. */
export function shouldResetBotChangesCursor(
  result: BotChangesListView,
  sinceSeq?: number,
): boolean {
  return result.resetRequired || (sinceSeq !== undefined && sinceSeq > result.latestSeq);
}

/** Whether the page was truncated and the next poll should continue from its last change. */
export function botChangesPageHasMore(
  result: BotChangesListView,
  cursor: number,
  pageLimit: number,
): boolean {
  if (result.hasMore === true) return true;
  if (result.changes.length === 0) return false;
  const next = nextBotChangesCursor(result);
  return next > cursor && (next < result.latestSeq || result.changes.length >= pageLimit);
}

export type BotIdempotencyKeyFactory = () => string;

/**
 * One request key per user intent, reused by every retry until the server acknowledges it.
 * A fresh key per attempt would let a retried send create a second Bot, Item or message.
 */
export interface BotIdempotencyRegistry {
  /** Stable key for `(operation, intentKey)`, minted on first use. */
  readonly clientRequestIdFor: (operation: string, intentKey: string) => string;
  readonly peek: (operation: string, intentKey: string) => string | null;
  /** The server accepted this intent; the next identical action is a new one. */
  readonly acknowledge: (operation: string, intentKey: string) => void;
  /** Drop one intent, or everything when called without arguments. */
  readonly clear: (operation?: string, intentKey?: string) => void;
  /** Intents whose key is still live, as `operation:intentKey`. */
  readonly pendingIntents: () => ReadonlyArray<string>;
}

export interface BotIdempotencyRegistryOptions {
  /** Injected for deterministic tests. Defaults to `crypto.randomUUID` or a random fallback. */
  readonly createId?: BotIdempotencyKeyFactory | undefined;
}

const registryKeyOf = (operation: string, intentKey: string): string =>
  `${operation}\u0000${intentKey}`;

let fallbackCounter = 0;

const defaultIdFactory: BotIdempotencyKeyFactory = () => {
  const cryptoApi = (
    globalThis as {
      readonly crypto?: { readonly randomUUID?: () => string } | undefined;
    }
  ).crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  fallbackCounter += 1;
  // oxlint-disable effecttsgo/global-date effecttsgo/global-random -- Only reached when the platform has no `crypto.randomUUID`; callers run outside an Effect runtime.
  return `${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
};

export function createBotIdempotencyRegistry(
  options: BotIdempotencyRegistryOptions = {},
): BotIdempotencyRegistry {
  const createId = options.createId ?? defaultIdFactory;
  const keys = new Map<string, string>();

  const clientRequestIdFor = (operation: string, intentKey: string): string => {
    const key = registryKeyOf(operation, intentKey);
    const existing = keys.get(key);
    if (existing !== undefined) return existing;
    const created = createId();
    keys.set(key, created);
    return created;
  };

  const peek = (operation: string, intentKey: string): string | null =>
    keys.get(registryKeyOf(operation, intentKey)) ?? null;

  const acknowledge = (operation: string, intentKey: string): void => {
    keys.delete(registryKeyOf(operation, intentKey));
  };

  const clear = (operation?: string, intentKey?: string): void => {
    if (operation === undefined) {
      keys.clear();
      return;
    }
    if (intentKey === undefined) {
      const prefix = `${operation}\u0000`;
      for (const key of Array.from(keys.keys())) {
        if (key.startsWith(prefix)) keys.delete(key);
      }
      return;
    }
    keys.delete(registryKeyOf(operation, intentKey));
  };

  const pendingIntents = (): ReadonlyArray<string> =>
    Array.from(keys.keys()).map((key) => key.replace("\u0000", ":"));

  return { clientRequestIdFor, peek, acknowledge, clear, pendingIntents };
}
