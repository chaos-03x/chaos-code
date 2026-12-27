import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { requestConfirmDialog } from "~/confirmDialog";

export interface BotDraftScope {
  readonly environmentId?: string | null | undefined;
  readonly botId?: string | undefined;
}

interface BotDraftEntry {
  /** `undefined` is the legacy unscoped registration, which applies to every environment. */
  readonly environmentId: string | null | undefined;
  readonly botId: string;
  readonly kind: string;
}

const dirtyDrafts = new Map<string, BotDraftEntry>();
const discardRevisions = new Map<string, number>();
const knownScopeBots = new Map<string, string>();
const listeners = new Set<() => void>();
let nextDraftToken = 0;

function allocateDraftToken(): string {
  nextDraftToken += 1;
  return `bot-draft:${nextDraftToken}`;
}

function normalizeEnvironmentId(environmentId: string | null | undefined): string | null {
  return environmentId ?? null;
}

function scopeKeyOf(environmentId: string | null, botId: string): string {
  return `${environmentId ?? ""}:${botId}`;
}

function notifyDiscard() {
  for (const listener of listeners) listener();
}

function subscribeBotDraftChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function matchingDraftEntries(scope?: BotDraftScope): Array<[string, BotDraftEntry]> {
  const matches: Array<[string, BotDraftEntry]> = [];
  for (const [token, entry] of dirtyDrafts) {
    if (scope?.botId !== undefined && entry.botId !== String(scope.botId)) continue;
    if (
      scope?.environmentId !== undefined &&
      entry.environmentId !== undefined &&
      entry.environmentId !== normalizeEnvironmentId(scope.environmentId)
    ) {
      continue;
    }
    matches.push([token, entry]);
  }
  return matches;
}

function discardMatchingDrafts(scope?: BotDraftScope): void {
  const matches = matchingDraftEntries(scope);
  if (matches.length === 0) return;
  const affectedScopes = new Set<string>();
  for (const [token, entry] of matches) {
    dirtyDrafts.delete(token);
    if (entry.environmentId === undefined) {
      affectedScopes.add(scopeKeyOf(null, entry.botId));
      for (const [scopeKey, botId] of knownScopeBots) {
        if (botId === entry.botId) affectedScopes.add(scopeKey);
      }
    } else {
      affectedScopes.add(scopeKeyOf(entry.environmentId, entry.botId));
    }
  }
  for (const scopeKey of affectedScopes) {
    discardRevisions.set(scopeKey, (discardRevisions.get(scopeKey) ?? 0) + 1);
  }
  notifyDiscard();
}

/** Registers one staged editor's unsaved state for leave confirmation. */
export function useBotDraftRegistration(input: {
  readonly environmentId: string | null | undefined;
  readonly botId: string;
  readonly kind: string;
  readonly dirty: boolean;
}): void {
  const [token] = useState(allocateDraftToken);
  const environmentId = normalizeEnvironmentId(input.environmentId);
  const botId = String(input.botId);
  const { kind, dirty } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the module draft registry in sync with this editor's local state
  useEffect(() => {
    knownScopeBots.set(scopeKeyOf(environmentId, botId), botId);
    if (dirty) {
      dirtyDrafts.set(token, { environmentId, botId, kind });
    } else {
      dirtyDrafts.delete(token);
    }
    return () => {
      dirtyDrafts.delete(token);
    };
  }, [token, environmentId, botId, kind, dirty]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warns the browser before closing the tab while this draft is unsaved
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
}

function useBotDraftDiscardVersion(
  environmentId: string | null | undefined,
  botId: string,
): number {
  const scopeKey = scopeKeyOf(normalizeEnvironmentId(environmentId), String(botId));
  return useSyncExternalStore(
    subscribeBotDraftChanges,
    () => discardRevisions.get(scopeKey) ?? 0,
    () => 0,
  );
}

/** Runs `onDiscard` after the user explicitly discards a draft for this environment and Bot. */
export function useBotDraftDiscard(
  environmentId: string | null | undefined,
  botId: string,
  onDiscard: () => void,
): void {
  const version = useBotDraftDiscardVersion(environmentId, botId);
  const discard = useEffectEvent(onDiscard);
  const seenVersionRef = useRef(version);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets this staged editor after the user confirms discarding its draft
  useEffect(() => {
    if (seenVersionRef.current === version) return;
    seenVersionRef.current = version;
    discard();
  }, [version]);
}

function hasBotDraft(scope?: BotDraftScope): boolean {
  return matchingDraftEntries(scope).length > 0;
}

export function hasNonProfileBotDraft(scope?: BotDraftScope): boolean {
  return matchingDraftEntries(scope).some(([, entry]) => entry.kind !== "profile");
}

export function isBotProfileDraftDirty(botId?: string, environmentId?: string | null): boolean {
  return hasBotDraft({
    ...(botId === undefined ? {} : { botId }),
    ...(environmentId === undefined ? {} : { environmentId }),
  });
}

export function clearBotProfileDraftDirty(): void {
  dirtyDrafts.clear();
}

/** Returns true when there is no draft in scope or the owner confirmed discarding it. */
export async function confirmDiscardBotDraft(
  message: string,
  scope?: BotDraftScope,
): Promise<boolean> {
  if (!hasBotDraft(scope)) return true;
  const confirmed = (await requestConfirmDialog(message, { variant: "destructive" })) === true;
  if (!confirmed) return false;
  discardMatchingDrafts(scope);
  return true;
}
