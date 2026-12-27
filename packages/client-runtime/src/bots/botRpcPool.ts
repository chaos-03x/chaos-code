/**
 * Drain-safe pooled bot RPC client for web and mobile; no DOM or React Native imports.
 * A transport failure evicts at once but closes once, when the last caller leaves.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

const BOT_RPC_TRANSPORT_FAILURE_TAGS: ReadonlySet<string> = new Set([
  "RpcClientError",
  "SocketError",
  "SocketReadError",
  "SocketWriteError",
  "SocketOpenError",
  "SocketUpgradeError",
  "SocketCloseError",
  "HttpClientError",
]);

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : null;

const stringField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

/** Whether a failure means the socket is gone, rather than the call itself being rejected. */
export function isBotRpcTransportFailure(error: unknown): boolean {
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 4) return false;
    const record = asRecord(value);
    if (record === null) return false;
    const tag = stringField(record, "_tag");
    if (tag !== undefined && BOT_RPC_TRANSPORT_FAILURE_TAGS.has(tag)) return true;
    return visit(record.reason, depth + 1) || visit(record.cause, depth + 1);
  };
  return visit(error, 0);
}

/** The socket URL without the per-connection credentials a reconnect mints again. */
export function normalizeBotRpcSocketUrl(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.delete("wsTicket");
  url.searchParams.delete("dpop");
  url.searchParams.sort();
  return url.toString();
}

/**
 * A call whose socket was still opening when the pool disposed. Its `use` never ran, so a caller
 * can treat it as a cancelled read rather than a transport failure worth retrying.
 */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain pool code outside the Effect runtime; thrown and caught in `run`, then classified before any caller sees it.
export class BotRpcPoolDisposedError extends Error {
  readonly _tag = "BotRpcPoolDisposedError" as const;

  constructor() {
    super("The bot RPC pool was disposed before the connection opened.");
    this.name = "BotRpcPoolDisposedError";
  }
}

export type BotRpcClientPoolResult<A, TFailure> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: TFailure };

export interface BotRpcPooledClient<TClient, TScope = unknown> {
  readonly rpcClient: TClient;
  readonly scope?: TScope;
  readonly close: () => Promise<void>;
}

export interface BotRpcResolvedConnection<TConnection> {
  readonly connection: TConnection;
  readonly wsUrl: string;
  readonly authKey?: string;
}

export type BotRpcConnectionResolution<TConnection, TFailure> =
  | ({ readonly ok: true } & BotRpcResolvedConnection<TConnection>)
  | { readonly ok: false; readonly error: TFailure };

/** One pooled connection, as `inspect()` reports it. */
export interface BotRpcPoolEntry<TClient, TScope = unknown> {
  readonly environmentId: EnvironmentId;
  readonly wsUrl: string;
  readonly authKey: string | undefined;
  readonly scope: TScope | undefined;
  readonly rpcClient: TClient;
  readonly close: () => Promise<void>;
  readonly lastUsedAt: number;
  readonly refCount: number;
  readonly evicted: boolean;
  readonly closed: boolean;
}

export interface BotRpcPoolOptions<TConnection, TClient, TFailure, TScope = unknown> {
  readonly resolveConnection: (
    environmentId: EnvironmentId,
  ) => Promise<BotRpcConnectionResolution<TConnection, TFailure>>;
  readonly openClient: (
    environmentId: EnvironmentId,
    connection: TConnection,
  ) => Promise<BotRpcPooledClient<TClient, TScope>>;
  readonly classifyFailure: (error: unknown) => TFailure;
  readonly isTransportFailure: (error: unknown) => boolean;
}

export interface BotRpcClientPool<TClient, TFailure, TScope = unknown> {
  readonly run: <A>(
    environmentId: EnvironmentId,
    use: (client: TClient) => Promise<A>,
  ) => Promise<BotRpcClientPoolResult<A, TFailure>>;
  readonly dispose: () => Promise<void>;
  /** Open entries with their drain state; mostly for tests and diagnostics. */
  readonly inspect: () => ReadonlyArray<BotRpcPoolEntry<TClient, TScope>>;
}

interface PooledBotRpcEntry<TClient, TScope> extends BotRpcPoolEntry<TClient, TScope> {
  lastUsedAt: number;
  refCount: number;
  evicted: boolean;
  closed: boolean;
}

interface PendingBotRpcEntry<TClient, TScope> {
  readonly authKey: string | undefined;
  readonly promise: Promise<PooledBotRpcEntry<TClient, TScope>>;
  /** Set once the open resolved, so an eviction of an idle entry closes it synchronously. */
  entry?: PooledBotRpcEntry<TClient, TScope> | undefined;
  /** Callers that attached while the socket opened; they become the entry's first `refCount`. */
  waiters: number;
}

export function createBotRpcClientPool<TConnection, TClient, TFailure, TScope = unknown>(
  options: BotRpcPoolOptions<TConnection, TClient, TFailure, TScope>,
): BotRpcClientPool<TClient, TFailure, TScope> {
  const entries = new Map<EnvironmentId, Map<string, PendingBotRpcEntry<TClient, TScope>>>();
  const liveEntries = new Set<PooledBotRpcEntry<TClient, TScope>>();
  let disposed = false;

  const disposedFailure = (): BotRpcClientPoolResult<never, TFailure> => ({
    ok: false,
    error: options.classifyFailure(new BotRpcPoolDisposedError()),
  });

  const removeEntry = (
    environmentId: EnvironmentId,
    wsUrl: string,
    expected: PendingBotRpcEntry<TClient, TScope>,
  ): void => {
    const environmentEntries = entries.get(environmentId);
    if (environmentEntries?.get(wsUrl) !== expected) return;
    // Keep the (possibly empty) per-environment map: a caller already iterating it keeps a live
    // reference, and the next entry must land where `run` looks for it.
    environmentEntries.delete(wsUrl);
  };

  const closeEntry = async (entry: PooledBotRpcEntry<TClient, TScope>): Promise<void> => {
    if (entry.closed) return;
    entry.closed = true;
    liveEntries.delete(entry);
    await entry.close();
  };

  const evict = async (
    environmentId: EnvironmentId,
    wsUrl: string,
    expected: PendingBotRpcEntry<TClient, TScope>,
  ): Promise<void> => {
    removeEntry(environmentId, wsUrl, expected);
    const settled = expected.entry;
    if (settled !== undefined) {
      settled.evicted = true;
      if (settled.refCount === 0) {
        await closeEntry(settled);
      }
      return;
    }
    try {
      const entry = await expected.promise;
      entry.evicted = true;
      if (entry.refCount === 0) {
        await closeEntry(entry);
      }
    } catch {
      // A failed open has no live scope to close.
    }
  };

  const run: BotRpcClientPool<TClient, TFailure, TScope>["run"] = async (environmentId, use) => {
    if (disposed) return disposedFailure();
    let resolved: BotRpcConnectionResolution<TConnection, TFailure>;
    try {
      resolved = await options.resolveConnection(environmentId);
    } catch (error) {
      return { ok: false, error: options.classifyFailure(error) };
    }
    if (!resolved.ok) return { ok: false, error: resolved.error };
    // `dispose()` may have run while the connection was resolving; no new socket may open.
    if (disposed) return disposedFailure();
    const { connection, authKey } = resolved;
    const wsUrl = normalizeBotRpcSocketUrl(resolved.wsUrl);

    let environmentEntries = entries.get(environmentId);
    if (environmentEntries === undefined) {
      environmentEntries = new Map();
      entries.set(environmentId, environmentEntries);
    }
    for (const [existingUrl, existingPending] of Array.from(environmentEntries)) {
      if (existingUrl !== wsUrl) {
        void evict(environmentId, existingUrl, existingPending);
      }
    }
    let pending = environmentEntries.get(wsUrl);
    if (pending !== undefined && pending.authKey !== authKey) {
      void evict(environmentId, wsUrl, pending);
      pending = undefined;
    }
    if (pending === undefined) {
      let created!: PendingBotRpcEntry<TClient, TScope>;
      const promise = (async () => {
        const opened = await options.openClient(environmentId, connection);
        let closePromise: Promise<void> | null = null;
        const entry: PooledBotRpcEntry<TClient, TScope> = {
          environmentId,
          wsUrl,
          authKey,
          scope: opened.scope,
          rpcClient: opened.rpcClient,
          // oxlint-disable-next-line effecttsgo/global-date -- pool bookkeeping runs in web and native clients, outside an Effect runtime.
          lastUsedAt: Date.now(),
          refCount: 0,
          evicted: false,
          closed: false,
          close: () => {
            closePromise ??= Promise.resolve().then(() => opened.close());
            return closePromise;
          },
        };
        if (disposed) {
          // The pool closed while this socket opened: close it once and fail the callers that
          // attached, so nobody runs `use` on a client `dispose()` already dropped.
          await closeEntry(entry).catch(() => {});
          throw new BotRpcPoolDisposedError();
        }
        // A caller that attached before the open resolved now holds this entry, so an eviction
        // during the open drains it instead of closing it under that caller.
        entry.refCount = created.waiters;
        liveEntries.add(entry);
        created.entry = entry;
        if (entries.get(environmentId)?.get(wsUrl) !== created) {
          // Rotated to another URL or credentials mid-open: the attached callers still finish on
          // the open client, and the last one to leave closes it exactly once.
          entry.evicted = true;
          if (entry.refCount === 0) await closeEntry(entry).catch(() => {});
        }
        return entry;
      })();
      created = { authKey, promise, waiters: 0 };
      environmentEntries.set(wsUrl, created);
      pending = created;
    }

    let entry: PooledBotRpcEntry<TClient, TScope>;
    const settledEntry = pending.entry;
    if (settledEntry !== undefined) {
      // Never hand a closed socket to `use`; an eviction wins over a caller that arrived late.
      if (settledEntry.closed) return disposedFailure();
      // Count the caller synchronously so a concurrent eviction cannot close the entry first.
      settledEntry.refCount += 1;
      entry = settledEntry;
    } else {
      pending.waiters += 1;
      try {
        entry = await pending.promise;
      } catch (error) {
        pending.waiters -= 1;
        removeEntry(environmentId, wsUrl, pending);
        return { ok: false, error: options.classifyFailure(error) };
      }
    }

    try {
      const value = await use(entry.rpcClient);
      return { ok: true, value };
    } catch (error) {
      if (options.isTransportFailure(error)) {
        await evict(environmentId, wsUrl, pending);
      }
      return { ok: false, error: options.classifyFailure(error) };
    } finally {
      entry.refCount -= 1;
      // oxlint-disable-next-line effecttsgo/global-date -- pool bookkeeping runs in web and native clients, outside an Effect runtime.
      entry.lastUsedAt = Date.now();
      if (entry.evicted && entry.refCount === 0) {
        await closeEntry(entry).catch(() => {});
      }
    }
  };

  const dispose: BotRpcClientPool<TClient, TFailure, TScope>["dispose"] = async () => {
    disposed = true;
    const pendingEntries = Array.from(entries.values()).flatMap((environmentEntries) =>
      Array.from(environmentEntries.values()),
    );
    entries.clear();
    const settled = await Promise.allSettled(pendingEntries.map((pending) => pending.promise));
    const closes: Array<Promise<void>> = [];
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      const entry = result.value;
      entry.evicted = true;
      if (entry.refCount === 0 && !entry.closed) {
        closes.push(closeEntry(entry));
      }
    }
    await Promise.allSettled(closes);
  };

  const inspect: BotRpcClientPool<TClient, TFailure, TScope>["inspect"] = () =>
    Array.from(liveEntries);

  return { run, dispose, inspect };
}
