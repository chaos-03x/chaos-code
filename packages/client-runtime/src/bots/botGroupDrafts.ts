import {
  createBotGroupMentionDraft,
  detectBotGroupMentionTrigger,
  selectBotGroupMentionToken,
  trackBotGroupMentionDraft,
  type BotGroupMentionDraft,
  type BotGroupMentionTrigger,
} from "./botGroupMentionComposer.ts";

/**
 * Unsent group-chat drafts, keyed by the exact room they were typed in, so a draft follows its
 * own (environment, group, thread) instead of carrying across rooms. The draft atomically holds
 * its text and picker-committed mention ranges. Memory only, like the composer.
 */
export interface BotGroupDraftScope {
  readonly environmentId: string;
  readonly groupId: string;
  readonly threadId: string;
}

export interface BotGroupDrafts {
  /** The room's complete draft, or the stable empty draft for an unselected/untouched room. */
  getDraft(scope: BotGroupDraftScope | null): BotGroupMentionDraft;
  /** Atomically replaces the room's text, tracks committed ranges, and drops empty drafts. */
  setText(scope: BotGroupDraftScope, text: string): BotGroupMentionDraft;
  /** Atomically commits a picker selection into the room's current draft. */
  selectMention(
    scope: BotGroupDraftScope,
    trigger: BotGroupMentionTrigger,
    token: string,
  ): { readonly draft: BotGroupMentionDraft; readonly cursor: number } | null;
  /** Drops the room's draft, for a message the server accepted. */
  clear(scope: BotGroupDraftScope): void;
  subscribe(listener: () => void): () => void;
}

const EMPTY_DRAFT = createBotGroupMentionDraft();

function sameCommits(
  left: BotGroupMentionDraft["commits"],
  right: BotGroupMentionDraft["commits"],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (commit, index) => commit.start === right[index]?.start && commit.end === right[index]?.end,
    )
  );
}

function draftsAt<V>(map: Map<string, V>, key: string, create: () => V): V {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const created = create();
  map.set(key, created);
  return created;
}

export function createBotGroupDrafts(): BotGroupDrafts {
  // Nested maps rather than one joined key: server ids never have to avoid a separator.
  const byEnvironment = new Map<string, Map<string, Map<string, BotGroupMentionDraft>>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const getDraft = (scope: BotGroupDraftScope | null): BotGroupMentionDraft =>
    (scope === null
      ? undefined
      : byEnvironment.get(scope.environmentId)?.get(scope.groupId)?.get(scope.threadId)) ??
    EMPTY_DRAFT;

  const clear = (scope: BotGroupDraftScope) => {
    const groups = byEnvironment.get(scope.environmentId);
    const threads = groups?.get(scope.groupId);
    if (groups === undefined || threads === undefined || !threads.delete(scope.threadId)) return;
    if (threads.size === 0) groups.delete(scope.groupId);
    if (groups.size === 0) byEnvironment.delete(scope.environmentId);
    notify();
  };

  const writeDraft = (
    scope: BotGroupDraftScope,
    draft: BotGroupMentionDraft,
  ): BotGroupMentionDraft => {
    if (draft.text.length === 0) {
      clear(scope);
      return EMPTY_DRAFT;
    }
    const current = getDraft(scope);
    if (current.text === draft.text && sameCommits(current.commits, draft.commits)) return current;
    draftsAt(
      draftsAt(byEnvironment, scope.environmentId, () => new Map()),
      scope.groupId,
      () => new Map<string, BotGroupMentionDraft>(),
    ).set(scope.threadId, draft);
    notify();
    return draft;
  };

  return {
    getDraft,
    setText: (scope: BotGroupDraftScope, text: string): BotGroupMentionDraft => {
      const current = getDraft(scope);
      if (current.text === text) return current;
      return writeDraft(scope, trackBotGroupMentionDraft(current, text));
    },
    selectMention: (scope: BotGroupDraftScope, trigger: BotGroupMentionTrigger, token: string) => {
      const current = getDraft(scope);
      const detected = detectBotGroupMentionTrigger(
        current.text,
        trigger.rangeEnd,
        current.commits,
      );
      if (
        detected === null ||
        detected.rangeStart !== trigger.rangeStart ||
        detected.rangeEnd !== trigger.rangeEnd ||
        detected.query !== trigger.query
      ) {
        return null;
      }
      const selected = selectBotGroupMentionToken({ draft: current, trigger: detected, token });
      return {
        draft: writeDraft(scope, selected.draft),
        cursor: selected.cursor,
      };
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
