import { useEffect, useRef, useSyncExternalStore } from "react";

export interface SerializedFieldSaveFailure {
  readonly kind?: string | undefined;
  readonly message?: string | undefined;
}

export type SerializedFieldSaveOutcome<T> =
  | { readonly ok: true; readonly saved?: T }
  | ({ readonly ok: false } & SerializedFieldSaveFailure);

export interface SerializedFieldSaveContext {
  readonly scopeKey: string;
  readonly requestSeq: number;
  readonly desiredSeq: number;
}

export interface UseSerializedFieldSaveConfig<T> {
  readonly scopeKey: string;
  readonly initial: T;
  readonly same: (left: T, right: T) => boolean;
  readonly isScopeCurrent: (scopeKey: string) => boolean;
  readonly save: (
    value: T,
    context: SerializedFieldSaveContext,
  ) => Promise<SerializedFieldSaveOutcome<T>>;
  /** Runs immediately after every successful server write, even if a newer intent is queued. */
  readonly onCommitted?: (committed: T, sent: T, context: SerializedFieldSaveContext) => void;
  readonly onSaved?: (saved: T, sent: T, context: SerializedFieldSaveContext) => void;
  readonly onFailed?: (
    sent: T,
    failure: SerializedFieldSaveFailure,
    context: SerializedFieldSaveContext,
  ) => void;
}

interface FieldQueueState<T> {
  readonly scopeKey: string;
  desired: T;
  desiredSeq: number;
  lastCommitted: T;
  lastSeenInitial: T;
  requestSeq: number;
  /** Set when a write fails without proving whether the server applied it. */
  baselineUncertain: boolean;
  /** Local attempts whose echoed props must not be mistaken for an authoritative baseline. */
  attemptedValues: ReadonlyArray<T>;
  drainPromise: Promise<boolean> | null;
}

export interface SerializedFieldSaveQueue<T> {
  readonly needsSave: (value: T) => boolean;
  readonly hasUnsavedChanges: (value: T) => boolean;
  readonly hasPending: () => boolean;
  readonly request: (value: T) => Promise<boolean>;
  readonly reset: (value: T) => void;
  readonly uncertain: boolean;
  readonly baselineUncertain: boolean;
  readonly isUncertain: () => boolean;
}

const MAX_ATTEMPTED_VALUES = 8;

function addAttemptedValue<T>(
  attempted: ReadonlyArray<T>,
  value: T,
  same: (left: T, right: T) => boolean,
): ReadonlyArray<T> {
  if (attempted.some((entry) => same(entry, value))) return attempted;
  const next = [...attempted, value];
  return next.length > MAX_ATTEMPTED_VALUES ? next.slice(next.length - MAX_ATTEMPTED_VALUES) : next;
}

function createState<T>(
  scopeKey: string,
  initial: T,
  desiredSeq = 0,
  requestSeq = 0,
): FieldQueueState<T> {
  return {
    scopeKey,
    desired: initial,
    desiredSeq,
    lastCommitted: initial,
    lastSeenInitial: initial,
    requestSeq,
    baselineUncertain: false,
    attemptedValues: [],
    drainPromise: null,
  };
}

function syncExternalInitial<T>(
  state: FieldQueueState<T>,
  initial: T,
  same: (left: T, right: T) => boolean,
): void {
  if (state.drainPromise !== null || same(state.lastSeenInitial, initial)) return;
  if (same(initial, state.lastCommitted) && !state.baselineUncertain) {
    state.lastSeenInitial = initial;
    state.attemptedValues = [];
    return;
  }
  if (state.attemptedValues.some((entry) => same(entry, initial))) {
    state.lastSeenInitial = initial;
    return;
  }
  const previousLastCommitted = state.lastCommitted;
  state.lastSeenInitial = initial;
  state.lastCommitted = initial;
  state.baselineUncertain = false;
  state.attemptedValues = [];
  if (same(state.desired, previousLastCommitted)) state.desired = initial;
}

async function drainFieldQueue<T>(
  state: FieldQueueState<T>,
  stateRef: { readonly current: FieldQueueState<T> | null },
  configRef: { readonly current: UseSerializedFieldSaveConfig<T> },
  finishDrain: (result: boolean) => void,
  refreshSnapshot: () => void,
): Promise<void> {
  const initialConfig = configRef.current;
  if (!initialConfig.isScopeCurrent(state.scopeKey)) {
    finishDrain(false);
    return;
  }
  while (stateRef.current === state) {
    const activeConfig = configRef.current;
    if (!activeConfig.isScopeCurrent(state.scopeKey)) {
      finishDrain(false);
      return;
    }
    if (!state.baselineUncertain && activeConfig.same(state.desired, state.lastCommitted)) {
      finishDrain(true);
      return;
    }
    const sent = state.desired;
    const sentDesiredSeq = state.desiredSeq;
    const requestSeq = ++state.requestSeq;
    state.attemptedValues = addAttemptedValue(state.attemptedValues, sent, activeConfig.same);
    let outcome: SerializedFieldSaveOutcome<T>;
    try {
      outcome = await activeConfig.save(sent, {
        scopeKey: state.scopeKey,
        requestSeq,
        desiredSeq: sentDesiredSeq,
      });
    } catch {
      outcome = { ok: false };
    }
    if (stateRef.current !== state) {
      finishDrain(false);
      return;
    }
    const latestConfig = configRef.current;
    if (!latestConfig.isScopeCurrent(state.scopeKey)) {
      finishDrain(false);
      return;
    }
    if (!outcome.ok) {
      state.baselineUncertain = true;
      refreshSnapshot();
      if (latestConfig.same(state.desired, sent) && state.desiredSeq === sentDesiredSeq) {
        latestConfig.onFailed?.(sent, outcome, {
          scopeKey: state.scopeKey,
          requestSeq,
          desiredSeq: state.desiredSeq,
        });
      }
      if (state.desiredSeq === sentDesiredSeq) {
        finishDrain(false);
        return;
      }
      continue;
    }
    state.baselineUncertain = false;
    const canonical = outcome.saved ?? sent;
    state.lastCommitted = canonical;
    state.attemptedValues = addAttemptedValue(state.attemptedValues, canonical, latestConfig.same);
    refreshSnapshot();
    latestConfig.onCommitted?.(canonical, sent, {
      scopeKey: state.scopeKey,
      requestSeq,
      desiredSeq: sentDesiredSeq,
    });
    // A callback or a caller microtask can queue a newer value while this write settles;
    // finishDrain only runs synchronously once no newer intent is waiting.
    if (latestConfig.same(state.desired, sent)) {
      latestConfig.onSaved?.(canonical, sent, {
        scopeKey: state.scopeKey,
        requestSeq,
        desiredSeq: state.desiredSeq,
      });
    }
    if (state.desiredSeq === sentDesiredSeq) {
      finishDrain(true);
      return;
    }
    continue;
  }
  finishDrain(false);
}

/**
 * Serializes saves for one auto-saved field. Pending intents are replayed in order, so
 * `A -> B -> A` while `B` is in flight always sends `A` after `B` settles.
 */
export function useSerializedFieldSave<T>(
  config: UseSerializedFieldSaveConfig<T>,
): SerializedFieldSaveQueue<T> {
  const configRef = useRef(config);
  const stateRef = useRef<FieldQueueState<T> | null>(null);
  const snapshotRef = useRef({ pending: false, uncertain: false });
  const listenersRef = useRef<Set<() => void>>(new Set());
  const subscribe = (listener: () => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  };
  const refreshSnapshot = () => {
    const state = stateRef.current;
    const nextPending = state?.drainPromise !== null;
    const nextUncertain = state?.baselineUncertain ?? false;
    const previous = snapshotRef.current;
    if (previous.pending === nextPending && previous.uncertain === nextUncertain) return;
    snapshotRef.current = { pending: nextPending, uncertain: nextUncertain };
    for (const listener of Array.from(listenersRef.current)) listener();
  };
  const snapshot = useSyncExternalStore(
    subscribe,
    () => snapshotRef.current,
    () => snapshotRef.current,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the imperative save queue aligned with the latest callbacks, field scope, and external initial values
  useEffect(() => {
    configRef.current = config;
    if (stateRef.current === null || stateRef.current.scopeKey !== config.scopeKey) {
      stateRef.current = createState(config.scopeKey, config.initial);
      refreshSnapshot();
      return;
    }
    syncExternalInitial(stateRef.current, config.initial, config.same);
    refreshSnapshot();
  });

  const ensureState = (currentConfig?: UseSerializedFieldSaveConfig<T>): FieldQueueState<T> => {
    const activeConfig = currentConfig ?? configRef.current;
    const existing = stateRef.current;
    if (existing !== null && existing.scopeKey === activeConfig.scopeKey) {
      syncExternalInitial(existing, activeConfig.initial, activeConfig.same);
      return existing;
    }
    const created = createState(activeConfig.scopeKey, activeConfig.initial);
    stateRef.current = created;
    return created;
  };

  const startDrain = (state: FieldQueueState<T>): Promise<boolean> => {
    if (state.drainPromise !== null) return state.drainPromise;
    const deferred = Promise.withResolvers<boolean>();
    const drainPromise = deferred.promise;
    state.drainPromise = drainPromise;
    refreshSnapshot();
    let finished = false;
    const finishDrain = (result: boolean) => {
      if (finished) return;
      finished = true;
      if (stateRef.current === state && state.drainPromise === drainPromise) {
        state.drainPromise = null;
      }
      refreshSnapshot();
      deferred.resolve(result);
    };
    void drainFieldQueue(state, stateRef, configRef, finishDrain, refreshSnapshot).catch(() =>
      finishDrain(false),
    );
    return drainPromise;
  };

  const needsSave = (value: T): boolean => {
    const state = ensureState(config);
    if (!config.isScopeCurrent(state.scopeKey)) return false;
    if (state.drainPromise !== null) return true;
    return state.baselineUncertain || !config.same(value, state.lastCommitted);
  };

  const request = (value: T): Promise<boolean> => {
    const state = ensureState(config);
    if (!config.isScopeCurrent(state.scopeKey)) return Promise.resolve(false);
    state.desired = value;
    state.desiredSeq += 1;
    if (
      state.drainPromise === null &&
      !state.baselineUncertain &&
      config.same(value, state.lastCommitted)
    ) {
      refreshSnapshot();
      return Promise.resolve(true);
    }
    state.attemptedValues = addAttemptedValue(state.attemptedValues, value, config.same);
    const pending = startDrain(state);
    refreshSnapshot();
    return pending;
  };

  const reset = (value: T): void => {
    const previous = ensureState(config);
    stateRef.current = createState(
      config.scopeKey,
      value,
      previous.desiredSeq + 1,
      previous.requestSeq,
    );
    refreshSnapshot();
  };

  return {
    needsSave,
    hasUnsavedChanges: needsSave,
    hasPending: () => ensureState(config).drainPromise !== null,
    request,
    reset,
    uncertain: snapshot.uncertain,
    baselineUncertain: snapshot.uncertain,
    isUncertain: () => ensureState(config).baselineUncertain,
  };
}
