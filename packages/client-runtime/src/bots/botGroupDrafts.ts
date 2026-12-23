/**
 * Unsent group-chat text, keyed by the exact room it was typed in, so a draft follows its own
 * (environment, group, thread) instead of carrying across rooms. Memory only, like the composer.
 */
export interface BotGroupDraftScope {
  readonly environmentId: string;
  readonly groupId: string;
  readonly threadId: string;
}

export interface BotGroupDrafts {
  /** The room's unsent text, or `""` for no selected room and for a room nothing was typed in. */
  get(scope: BotGroupDraftScope | null): string;
  /** Replaces the room's text; empty text drops the room's draft. */
  set(scope: BotGroupDraftScope, text: string): void;
  /** Drops the room's draft, for a message the server accepted. */
  clear(scope: BotGroupDraftScope): void;
  subscribe(listener: () => void): () => void;
}

type ThreadDrafts = Map<string, string>;

function draftsAt<V>(map: Map<string, V>, key: string, create: () => V): V {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const created = create();
  map.set(key, created);
  return created;
}

export function createBotGroupDrafts(): BotGroupDrafts {
  // Nested maps rather than one joined key: server ids never have to avoid a separator.
  const byEnvironment = new Map<string, Map<string, ThreadDrafts>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const get = (scope: BotGroupDraftScope | null): string =>
    (scope === null
      ? undefined
      : byEnvironment.get(scope.environmentId)?.get(scope.groupId)?.get(scope.threadId)) ?? "";

  const clear = (scope: BotGroupDraftScope) => {
    const groups = byEnvironment.get(scope.environmentId);
    const threads = groups?.get(scope.groupId);
    if (groups === undefined || threads === undefined || !threads.delete(scope.threadId)) return;
    if (threads.size === 0) groups.delete(scope.groupId);
    if (groups.size === 0) byEnvironment.delete(scope.environmentId);
    notify();
  };

  return {
    get,
    set: (scope, text) => {
      if (get(scope) === text) return;
      if (text.length === 0) {
        clear(scope);
        return;
      }
      draftsAt(
        draftsAt(byEnvironment, scope.environmentId, () => new Map<string, ThreadDrafts>()),
        scope.groupId,
        () => new Map<string, string>(),
      ).set(scope.threadId, text);
      notify();
    },
    clear,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The one draft store both group-chat surfaces render from. */
export const botGroupDrafts = createBotGroupDrafts();
