/**
 * React-free serialized field save queue shared by the web and mobile Bot editors.
 * Pending intents are replayed in order, so `A -> B -> A` while `B` is in flight always sends
 * `A` after `B` settles.
 */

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

export interface SerializedFieldSaveConfig<T> {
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

export type UseSerializedFieldSaveConfig<T> = SerializedFieldSaveConfig<T>;

export interface SerializedFieldSaveSnapshot {
  readonly pending: boolean;
  readonly uncertain: boolean;
}

export interface SerializedFieldSaveQueue<T> {
  readonly needsSave: (value: T) => boolean;
  readonly hasUnsavedChanges: (value: T) => boolean;
  readonly hasPending: () => boolean;
  readonly request: (value: T) => Promise<boolean>;
  readonly reset: (value: T) => void;
  readonly uncertain: boolean;
  readonly baselineUncertain: boolean;
  readonly pending: boolean;
  readonly isUncertain: () => boolean;
}

export interface SerializedFieldSaveStore<T> {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => SerializedFieldSaveSnapshot;
  readonly updateConfig: (config: SerializedFieldSaveConfig<T>) => void;
  readonly needsSave: (value: T, currentConfig?: SerializedFieldSaveConfig<T>) => boolean;
  readonly hasPending: (currentConfig?: SerializedFieldSaveConfig<T>) => boolean;
  readonly request: (value: T, currentConfig?: SerializedFieldSaveConfig<T>) => Promise<boolean>;
  readonly reset: (value: T, currentConfig?: SerializedFieldSaveConfig<T>) => void;
  readonly isUncertain: (currentConfig?: SerializedFieldSaveConfig<T>) => boolean;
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
  getState: () => FieldQueueState<T> | null,
  getConfig: () => SerializedFieldSaveConfig<T>,
  finishDrain: (result: boolean) => void,
  refreshSnapshot: () => void,
): Promise<void> {
  const initialConfig = getConfig();
  if (!initialConfig.isScopeCurrent(state.scopeKey)) {
    finishDrain(false);
    return;
  }
  while (getState() === state) {
    const activeConfig = getConfig();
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
    if (getState() !== state) {
      finishDrain(false);
      return;
    }
    const latestConfig = getConfig();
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

export function createSerializedFieldSaveStore<T>(
  initialConfig: SerializedFieldSaveConfig<T>,
): SerializedFieldSaveStore<T> {
  let config = initialConfig;
  let state: FieldQueueState<T> | null = null;
  let snapshot: SerializedFieldSaveSnapshot = { pending: false, uncertain: false };
  const listeners = new Set<() => void>();

  const refreshSnapshot = () => {
    const nextPending = state !== null && state.drainPromise !== null;
    const nextUncertain = state?.baselineUncertain ?? false;
    if (snapshot.pending === nextPending && snapshot.uncertain === nextUncertain) return;
    snapshot = { pending: nextPending, uncertain: nextUncertain };
    for (const listener of Array.from(listeners)) listener();
  };

  const ensureState = (currentConfig?: SerializedFieldSaveConfig<T>): FieldQueueState<T> => {
    const activeConfig = currentConfig ?? config;
    if (state !== null && state.scopeKey === activeConfig.scopeKey) {
      syncExternalInitial(state, activeConfig.initial, activeConfig.same);
      return state;
    }
    const created = createState(activeConfig.scopeKey, activeConfig.initial);
    state = created;
    return created;
  };

  const startDrain = (target: FieldQueueState<T>): Promise<boolean> => {
    if (target.drainPromise !== null) return target.drainPromise;
    const deferred = Promise.withResolvers<boolean>();
    const drainPromise = deferred.promise;
    target.drainPromise = drainPromise;
    refreshSnapshot();
    let finished = false;
    const finishDrain = (result: boolean) => {
      if (finished) return;
      finished = true;
      if (state === target && target.drainPromise === drainPromise) {
        target.drainPromise = null;
      }
      refreshSnapshot();
      deferred.resolve(result);
    };
    void drainFieldQueue(
      target,
      () => state,
      () => config,
      finishDrain,
      refreshSnapshot,
    ).catch(() => finishDrain(false));
    return drainPromise;
  };

  const updateConfig = (nextConfig: SerializedFieldSaveConfig<T>): void => {
    config = nextConfig;
    if (state === null || state.scopeKey !== nextConfig.scopeKey) {
      state = createState(nextConfig.scopeKey, nextConfig.initial);
      refreshSnapshot();
      return;
    }
    syncExternalInitial(state, nextConfig.initial, nextConfig.same);
    refreshSnapshot();
  };

  const needsSave = (value: T, currentConfig?: SerializedFieldSaveConfig<T>): boolean => {
    const activeConfig = currentConfig ?? config;
    const current = ensureState(activeConfig);
    if (!activeConfig.isScopeCurrent(current.scopeKey)) return false;
    if (current.drainPromise !== null) return true;
    return current.baselineUncertain || !activeConfig.same(value, current.lastCommitted);
  };

  const request = (value: T, currentConfig?: SerializedFieldSaveConfig<T>): Promise<boolean> => {
    const activeConfig = currentConfig ?? config;
    if (currentConfig !== undefined) config = currentConfig;
    const current = ensureState(activeConfig);
    if (!activeConfig.isScopeCurrent(current.scopeKey)) return Promise.resolve(false);
    current.desired = value;
    current.desiredSeq += 1;
    if (
      current.drainPromise === null &&
      !current.baselineUncertain &&
      activeConfig.same(value, current.lastCommitted)
    ) {
      refreshSnapshot();
      return Promise.resolve(true);
    }
    current.attemptedValues = addAttemptedValue(current.attemptedValues, value, activeConfig.same);
    const pending = startDrain(current);
    refreshSnapshot();
    return pending;
  };

  const reset = (value: T, currentConfig?: SerializedFieldSaveConfig<T>): void => {
    const activeConfig = currentConfig ?? config;
    if (currentConfig !== undefined) config = currentConfig;
    const previous = ensureState(activeConfig);
    state = createState(activeConfig.scopeKey, value, previous.desiredSeq + 1, previous.requestSeq);
    refreshSnapshot();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    updateConfig,
    needsSave,
    hasPending: (currentConfig) => ensureState(currentConfig ?? config).drainPromise !== null,
    request,
    reset,
    isUncertain: (currentConfig) => ensureState(currentConfig ?? config).baselineUncertain,
  };
}

export function createSerializedFieldSaveQueue<T>(
  store: SerializedFieldSaveStore<T>,
  config: SerializedFieldSaveConfig<T>,
  snapshot: SerializedFieldSaveSnapshot,
): SerializedFieldSaveQueue<T> {
  const needsSave = (value: T): boolean => store.needsSave(value, config);
  return {
    needsSave,
    hasUnsavedChanges: needsSave,
    hasPending: () => store.hasPending(config),
    request: (value) => store.request(value, config),
    reset: (value) => store.reset(value, config),
    uncertain: snapshot.uncertain,
    baselineUncertain: snapshot.uncertain,
    pending: snapshot.pending,
    isUncertain: () => store.isUncertain(config),
  };
}
