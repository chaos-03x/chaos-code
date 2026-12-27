/**
 * Platform-neutral incremental bot sync driver shared by web and mobile.
 *
 * Polls `bots.changes.list` from the guard's cursor, drains truncated pages, applies changes
 * through the monotonic environment guard, and refreshes current selections when another
 * client edits bots, items, waits or the selected bot's chat/home files.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import {
  WS_METHODS,
  type BotChangesListView,
  type BotResourceChangeView,
} from "@t3tools/contracts/rpc";

import type { BotEnvironmentController } from "./botEnvironmentGuard.ts";
import {
  BOT_CHANGES_DEFAULT_LIMIT,
  botChangesPageHasMore,
  nextBotChangesCursor,
  pollBotChanges,
  shouldResetBotChangesCursor,
  type BotWorkspaceRpcInvoke,
} from "./botWorkspaceLoader.ts";

export const BOT_CHANGES_SYNC_DEFAULT_POLL_INTERVAL_MS = 2000;
export const BOT_CHANGES_SYNC_DEFAULT_MAX_PAGES_PER_POLL = 5;
export const BOT_CHANGES_SYNC_MAX_BACKOFF_MS = 30_000;

export interface BotChangesSyncScope {
  readonly environmentId: EnvironmentId | null;
  readonly selectedBotId?: BotId | null | undefined;
  /** Alternate name for `selectedBotId`; either field is read. */
  readonly botId?: BotId | null | undefined;
}

export interface BotChangesSyncOptions {
  readonly invoke: BotWorkspaceRpcInvoke;
  readonly guard: BotEnvironmentController;
  readonly getScope: () => BotChangesSyncScope;
  readonly onRelevantChanges: (
    changes: ReadonlyArray<BotResourceChangeView>,
  ) => void | Promise<void>;
  readonly onResetRequired: () => void | Promise<void>;
  readonly onError?: ((error: unknown) => void) | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly maxPagesPerPoll?: number | undefined;
  readonly pageLimit?: number | undefined;
}

export interface BotChangesSyncPollResult {
  readonly applied: ReadonlyArray<BotResourceChangeView>;
  readonly skipped: ReadonlyArray<BotResourceChangeView>;
  readonly relevant: ReadonlyArray<BotResourceChangeView>;
  readonly cursor: number;
  readonly latestSeq: number;
  readonly pages: number;
  readonly resetRequired: boolean;
  readonly stale: boolean;
  readonly error?: unknown;
}

export interface BotChangesSync {
  readonly start: () => () => void;
  readonly stop: () => void;
  readonly pollNow: () => Promise<BotChangesSyncPollResult>;
  readonly observeSnapshotSeq: (seq: number) => void;
  readonly resetCursor: () => void;
  readonly getCursor: () => number;
}

const normalizePollInterval = (value: number | undefined): number =>
  value === undefined || !Number.isFinite(value)
    ? BOT_CHANGES_SYNC_DEFAULT_POLL_INTERVAL_MS
    : Math.max(1, Math.trunc(value));

const normalizeMaxPages = (value: number | undefined): number =>
  value === undefined || !Number.isFinite(value)
    ? BOT_CHANGES_SYNC_DEFAULT_MAX_PAGES_PER_POLL
    : Math.max(1, Math.trunc(value));

const normalizePageLimit = (value: number | undefined): number =>
  value === undefined || !Number.isFinite(value)
    ? BOT_CHANGES_DEFAULT_LIMIT
    : Math.min(Math.max(Math.trunc(value), 1), 500);

const isRelevantChange = (change: BotResourceChangeView, selectedBotId: BotId | null): boolean => {
  switch (change.resourceKind) {
    case "bot":
    case "item":
    case "wait":
      return true;
    case "chat":
    case "home_file":
      return (
        selectedBotId !== null &&
        (change.botId === null || String(change.botId) === String(selectedBotId))
      );
    default:
      return false;
  }
};

type ErrorRecord = Readonly<Record<string, unknown>>;

const asErrorRecord = (value: unknown): ErrorRecord | null =>
  typeof value === "object" && value !== null ? (value as ErrorRecord) : null;

const errorStringField = (record: ErrorRecord, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const isTerminalBotSyncErrorMessage = (message: string): boolean =>
  /\b(?:unauthori[sz]ed|forbidden|disabled)\b|authentication|permission denied|environmentauthorizationerror|botruntimeerror|bots? (?:are|is) disabled|disabled for this server|bot persistence is disabled|bot database is unavailable/i.test(
    message,
  );

/** Auth and disabled-runtime failures will not recover on a poll schedule; pause until manual use. */
const isTerminalBotSyncError = (error: unknown): boolean => {
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 4) return false;
    if (typeof value === "string") return isTerminalBotSyncErrorMessage(value);
    const record = asErrorRecord(value);
    if (record === null) {
      return value instanceof Error && isTerminalBotSyncErrorMessage(value.message);
    }
    const tag =
      errorStringField(record, "_tag") ??
      errorStringField(record, "name") ??
      errorStringField(record, "code");
    if (
      tag === "EnvironmentAuthorizationError" ||
      tag === "BotRuntimeError" ||
      tag === "unauthorized" ||
      tag === "forbidden" ||
      tag === "disabled"
    ) {
      return true;
    }
    if (tag === "ConnectionBlockedError") {
      const reason = errorStringField(record, "reason");
      if (reason === "authentication" || reason === "permission") return true;
    }
    const message = errorStringField(record, "message");
    if (message !== undefined && isTerminalBotSyncErrorMessage(message)) return true;
    const reason = errorStringField(record, "reason");
    if (reason === "authentication" || reason === "permission") return true;
    return (
      visit(record["cause"], depth + 1) ||
      visit(record["reason"], depth + 1) ||
      visit(record["error"], depth + 1)
    );
  };
  return visit(error, 0);
};

export interface BotChangesSyncRpcFailure {
  readonly message: string;
  readonly kind?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly cause?: unknown;
}

const terminalSyncFailureCause = (failure: BotChangesSyncRpcFailure): unknown => {
  if (failure.disabled === true || failure.kind === "disabled") {
    return { _tag: "BotRuntimeError", message: failure.message };
  }
  if (failure.kind === "unauthorized") {
    return { _tag: "EnvironmentAuthorizationError", message: failure.message };
  }
  return undefined;
};

/**
 * Raises a classified bot RPC failure without discarding why it failed. The cause lets the sync
 * loop keep a dropped socket transient while auth, permission and disabled-runtime rows pause.
 */
export function botChangesSyncRpcError(failure: BotChangesSyncRpcFailure): Error {
  const cause = failure.cause ?? terminalSyncFailureCause(failure);
  return cause === undefined ? new Error(failure.message) : new Error(failure.message, { cause });
}

const jitteredBackoffDelay = (baseInterval: number, failures: number): number => {
  const ceiling = Math.min(
    BOT_CHANGES_SYNC_MAX_BACKOFF_MS,
    baseInterval * 2 ** Math.max(0, failures - 1),
  );
  const half = ceiling / 2;
  // oxlint-disable-next-line effecttsgo/global-random -- jitter spreads poll retries outside an Effect runtime.
  return Math.max(1, Math.round(half + Math.random() * half));
};

export function createBotChangesSync(options: BotChangesSyncOptions): BotChangesSync {
  const { guard, invoke, getScope } = options;
  const baseInterval = normalizePollInterval(options.pollIntervalMs);
  let cursor = 0;
  let inflight: Promise<BotChangesSyncPollResult> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let paused = false;
  let failures = 0;

  const reportError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // A reporting callback must never break the sync loop.
    }
  };

  const notifyRelevant = async (relevant: ReadonlyArray<BotResourceChangeView>): Promise<void> => {
    if (relevant.length === 0) return;
    try {
      await options.onRelevantChanges(relevant);
    } catch (error) {
      reportError(error);
    }
  };

  const runPoll = async (): Promise<BotChangesSyncPollResult> => {
    const applied: BotResourceChangeView[] = [];
    const skipped: BotResourceChangeView[] = [];
    const relevant: BotResourceChangeView[] = [];
    const maxPages = normalizeMaxPages(options.maxPagesPerPoll);
    const pageLimit = normalizePageLimit(options.pageLimit);
    let pages = 0;
    let latestSeq = cursor;

    while (pages < maxPages) {
      const guardBefore = guard.state();
      const scopeBefore = getScope();
      const requestCursor = cursor;
      let page: BotChangesListView;
      try {
        page = await pollBotChanges(invoke, {
          sinceSeq: requestCursor,
          limit: pageLimit,
        });
      } catch (error) {
        reportError(error);
        await notifyRelevant(relevant);
        return {
          applied,
          skipped,
          relevant,
          cursor,
          latestSeq,
          pages,
          resetRequired: false,
          stale: false,
          error,
        };
      }
      pages += 1;
      latestSeq = page.latestSeq;

      const guardAfter = guard.state();
      const scopeAfter = getScope();
      const stale =
        guardAfter.epoch !== guardBefore.epoch ||
        guardAfter.environmentId !== guardBefore.environmentId ||
        scopeAfter.environmentId !== scopeBefore.environmentId;
      if (stale) {
        return {
          applied,
          skipped,
          relevant,
          cursor,
          latestSeq,
          pages,
          resetRequired: false,
          stale: true,
        };
      }

      if (
        page.resetRequired ||
        shouldResetBotChangesCursor(page, requestCursor) ||
        requestCursor > page.latestSeq
      ) {
        cursor = 0;
        try {
          await options.onResetRequired();
        } catch (error) {
          reportError(error);
          return {
            applied,
            skipped,
            relevant,
            cursor,
            latestSeq,
            pages,
            resetRequired: true,
            stale: false,
            error,
          };
        }
        return {
          applied,
          skipped,
          relevant,
          cursor,
          latestSeq,
          pages,
          resetRequired: true,
          stale: false,
        };
      }

      const applyResult = guard.applyBotChanges(page.changes);
      applied.push(...applyResult.applied);
      skipped.push(...applyResult.skipped);
      const scope = getScope();
      const selectedBotId = scope.selectedBotId ?? scope.botId ?? null;
      for (const change of applyResult.applied) {
        if (isRelevantChange(change, selectedBotId)) relevant.push(change);
      }

      const nextCursor = nextBotChangesCursor(page);
      const hasMore = botChangesPageHasMore(page, requestCursor, pageLimit);
      if (nextCursor <= cursor) break;
      cursor = nextCursor;
      if (!hasMore) break;
    }

    await notifyRelevant(relevant);
    return {
      applied,
      skipped,
      relevant,
      cursor,
      latestSeq,
      pages,
      resetRequired: false,
      stale: false,
    };
  };

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = (delayMs: number): void => {
    if (!running || paused) return;
    clearTimer();
    // oxlint-disable-next-line effecttsgo/global-timers -- React-free sync driver runs outside an Effect runtime.
    timer = setTimeout(
      () => {
        timer = null;
        if (!running || paused) return;
        void pollNow();
      },
      Math.max(1, delayMs),
    );
  };

  const finalizePoll = (result: BotChangesSyncPollResult): BotChangesSyncPollResult => {
    if (result.error !== undefined) {
      failures += 1;
      if (isTerminalBotSyncError(result.error)) {
        paused = true;
        clearTimer();
      } else if (running && !paused) {
        scheduleNext(jitteredBackoffDelay(baseInterval, failures));
      }
    } else {
      failures = 0;
      paused = false;
      if (running) scheduleNext(baseInterval);
    }
    return result;
  };

  const pollNow = (): Promise<BotChangesSyncPollResult> => {
    if (inflight !== null) return inflight;
    clearTimer();
    let current: Promise<BotChangesSyncPollResult>;
    current = runPoll().then(
      (result) => {
        const finalized = finalizePoll(result);
        if (inflight === current) inflight = null;
        return finalized;
      },
      (error) => {
        reportError(error);
        failures += 1;
        if (isTerminalBotSyncError(error)) {
          paused = true;
          clearTimer();
        } else if (running && !paused) {
          scheduleNext(jitteredBackoffDelay(baseInterval, failures));
        }
        if (inflight === current) inflight = null;
        throw error;
      },
    );
    inflight = current;
    return current;
  };

  const stop = (): void => {
    running = false;
    clearTimer();
  };

  const start = (): (() => void) => {
    if (running) return stop;
    running = true;
    failures = 0;
    paused = false;
    scheduleNext(baseInterval);
    return stop;
  };

  const observeSnapshotSeq = (seq: number): void => {
    if (!Number.isFinite(seq)) return;
    const normalized = Math.max(0, Math.trunc(seq));
    guard.observeSnapshotSeq(normalized);
    if (normalized > cursor) cursor = normalized;
  };

  const resetCursor = (): void => {
    cursor = 0;
    failures = 0;
    paused = false;
    if (running) scheduleNext(baseInterval);
  };

  const getCursor = (): number => cursor;

  return {
    start,
    stop,
    pollNow,
    observeSnapshotSeq,
    resetCursor,
    getCursor,
  };
}

/** The wire method the sync driver reads; re-exported for callers that route by name. */
export const BOT_CHANGES_SYNC_METHOD = WS_METHODS.botChangesList;
