/**
 * Platform-neutral incremental bot sync driver shared by web and mobile.
 *
 * Polls `bots.changes.list` from the guard's cursor, drains truncated pages, applies changes
 * through the monotonic environment guard, and refreshes current selections when another
 * client edits bots, items, waits or the selected bot's chat/home files.
 */
import {
  WS_METHODS,
  type BotChangesListView,
  type BotId,
  type BotResourceChangeView,
  type EnvironmentId,
} from "@t3tools/contracts";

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

export function createBotChangesSync(options: BotChangesSyncOptions): BotChangesSync {
  const { guard, invoke, getScope } = options;
  let cursor = 0;
  let inflight: Promise<BotChangesSyncPollResult> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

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

  const pollNow = (): Promise<BotChangesSyncPollResult> => {
    if (inflight !== null) return inflight;
    let current: Promise<BotChangesSyncPollResult>;
    current = runPoll().finally(() => {
      if (inflight === current) inflight = null;
    });
    inflight = current;
    return current;
  };

  const stop = (): void => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const start = (): (() => void) => {
    if (timer !== null) return stop;
    const interval = normalizePollInterval(options.pollIntervalMs);
    // oxlint-disable-next-line effecttsgo/global-timers -- React-free sync driver runs outside an Effect runtime.
    timer = setInterval(() => {
      void pollNow();
    }, interval);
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
