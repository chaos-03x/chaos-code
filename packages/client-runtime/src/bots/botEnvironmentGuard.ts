/**
 * Monotonic environment, bot and request-sequence guard for asynchronous bot reads.
 * Pure TypeScript: no React, no Effect runtime, so web, mobile and Node tests share it.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { BotResourceChangeView } from "@t3tools/contracts/rpc";

export const BOT_RESOURCE_KIND = {
  bot: "bot",
  chat: "chat",
  item: "item",
} as const;

export interface BotEnvironmentState {
  readonly environmentId: EnvironmentId | null;
  /** Increments on every environment selection; only the current value may write. */
  readonly epoch: number;
  readonly selectedBotId: BotId | null;
  /** Increments on every bot selection; a delayed answer from another bot never applies. */
  readonly botSelectionSeq: number;
}

export interface BotEnvironmentSwitch {
  readonly environmentId: EnvironmentId | null;
  readonly epoch: number;
}

export interface BotSelection {
  readonly botId: BotId | null;
  readonly selectionSeq: number;
}

export interface BotRequestToken {
  readonly environmentId: EnvironmentId;
  readonly epoch: number;
  readonly requestSeq: number;
  readonly selectionSeq: number;
  readonly botId?: BotId;
  /** Requests sharing a key apply in `requestSeq` order, so a late answer cannot win. */
  readonly resourceKey?: string;
}

export interface BotBeginRequestInput {
  readonly environmentId: EnvironmentId;
  readonly botId?: BotId | undefined;
  readonly resourceKey?: string | undefined;
}

export interface BotDeletedResources {
  readonly bots: readonly string[];
  readonly chats: readonly string[];
  readonly items: readonly string[];
}

export interface BotChangeApplyResult {
  readonly applied: readonly BotResourceChangeView[];
  /** Already applied or older than the recorded version for that resource. */
  readonly skipped: readonly BotResourceChangeView[];
  readonly latestSeq: number;
  readonly deleted: BotDeletedResources;
}

/** The record fields `pruneSnapshot` needs; both clients' snapshot state already has them. */
export interface BotWorkspaceSnapshotRecords {
  readonly bot?: { readonly botId: string } | null | undefined;
  readonly chats?: ReadonlyArray<{ readonly chatId: string }> | undefined;
  readonly items?: ReadonlyArray<{ readonly itemId: string }> | undefined;
}

export interface BotEnvironmentController {
  readonly state: () => BotEnvironmentState;
  /** A new environment starts a new epoch and drops the previous bot selection. */
  readonly selectEnvironment: (environmentId: EnvironmentId | null) => BotEnvironmentSwitch;
  readonly selectBot: (botId: BotId | null) => BotSelection;
  readonly beginRequest: (input: BotBeginRequestInput) => BotRequestToken;
  readonly canApplyResult: (token: BotRequestToken) => boolean;
  /** Records an applied result; refuses a token `canApplyResult` would reject. */
  readonly markApplied: (token: BotRequestToken) => boolean;
  readonly latestAppliedSeq: (resourceKey: string) => number;
  readonly markResourceDeleted: (kind: string, id: string, seq?: number, version?: number) => void;
  readonly isDeleted: (kind: string, id: string) => boolean;
  readonly applyBotChanges: (changes: ReadonlyArray<BotResourceChangeView>) => BotChangeApplyResult;
  /** Highest applied change sequence, the cursor for the next `bots.changes.list` poll. */
  readonly latestSeq: () => number;
  /**
   * Seeds the monotonic change baseline from a `bots.workspace.get` snapshot without clearing
   * any ordering guards: changes at or below the snapshot are already present in it.
   */
  readonly observeSnapshotSeq: (seq: number) => void;
  /**
   * Drops records the change index already deleted, so a stale snapshot cannot resurrect them.
   * Returns `null` when the snapshot's bot itself was deleted.
   */
  readonly pruneSnapshot: <T extends BotWorkspaceSnapshotRecords>(snapshot: T) => T | null;
}

interface ResourceMark {
  seq: number;
  version: number;
}

const resourceKeyOf = (kind: string, id: string): string => `${kind}:${id}`;

export function createBotEnvironmentController(): BotEnvironmentController {
  let environmentId: EnvironmentId | null = null;
  let epoch = 0;
  let selectedBotId: BotId | null = null;
  let botSelectionSeq = 0;
  let requestSeq = 0;
  let latestAppliedGlobalSeq = 0;

  const appliedSeqByKey = new Map<string, number>();
  const latestIssuedSeqByKey = new Map<string, number>();
  const versionByResource = new Map<string, ResourceMark>();
  const deletedKeys = new Set<string>();

  const state = (): BotEnvironmentState => ({
    environmentId,
    epoch,
    selectedBotId,
    botSelectionSeq,
  });

  const selectEnvironment = (next: EnvironmentId | null): BotEnvironmentSwitch => {
    epoch += 1;
    environmentId = next;
    selectedBotId = null;
    botSelectionSeq += 1;
    // Sync state is environment-scoped: env-A's cursor or tombstone must not drop env-B's first
    // changes or prune env-B's live records.
    latestAppliedGlobalSeq = 0;
    appliedSeqByKey.clear();
    latestIssuedSeqByKey.clear();
    versionByResource.clear();
    deletedKeys.clear();
    return { environmentId, epoch };
  };

  const selectBot = (next: BotId | null): BotSelection => {
    botSelectionSeq += 1;
    selectedBotId = next;
    return { botId: selectedBotId, selectionSeq: botSelectionSeq };
  };

  const beginRequest = (input: BotBeginRequestInput): BotRequestToken => {
    requestSeq += 1;
    if (input.resourceKey !== undefined) latestIssuedSeqByKey.set(input.resourceKey, requestSeq);
    return {
      environmentId: input.environmentId,
      epoch,
      requestSeq,
      selectionSeq: botSelectionSeq,
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.resourceKey === undefined ? {} : { resourceKey: input.resourceKey }),
    };
  };

  const canApplyResult = (token: BotRequestToken): boolean => {
    if (environmentId === null) return false;
    if (token.environmentId !== environmentId) return false;
    if (token.epoch !== epoch) return false;
    // A bot-scoped answer only applies to the selection that asked for it, so leaving a bot and
    // coming back cannot let the first attempt land on the second.
    if (token.botId !== undefined && token.selectionSeq !== botSelectionSeq) return false;
    if (token.botId !== undefined && token.botId !== selectedBotId) return false;
    if (token.resourceKey !== undefined) {
      const latestIssued = latestIssuedSeqByKey.get(token.resourceKey);
      if (latestIssued !== undefined && token.requestSeq < latestIssued) return false;
      const applied = appliedSeqByKey.get(token.resourceKey);
      if (applied !== undefined && token.requestSeq < applied) return false;
    }
    return true;
  };

  const markApplied = (token: BotRequestToken): boolean => {
    if (!canApplyResult(token)) return false;
    if (token.resourceKey === undefined) return true;
    const applied = appliedSeqByKey.get(token.resourceKey) ?? 0;
    if (token.requestSeq > applied) appliedSeqByKey.set(token.resourceKey, token.requestSeq);
    return true;
  };

  const latestAppliedSeq = (resourceKey: string): number => appliedSeqByKey.get(resourceKey) ?? 0;

  const recordDeleted = (kind: string, id: string, mark: ResourceMark): void => {
    const key = resourceKeyOf(kind, id);
    const existing = versionByResource.get(key);
    if (existing !== undefined && existing.seq > mark.seq) return;
    versionByResource.set(key, mark);
    deletedKeys.add(key);
    if (mark.seq > latestAppliedGlobalSeq) latestAppliedGlobalSeq = mark.seq;
  };

  const markResourceDeleted = (kind: string, id: string, seq?: number, version?: number): void => {
    recordDeleted(kind, id, {
      seq: seq ?? latestAppliedGlobalSeq,
      version: version ?? 0,
    });
  };

  const isDeleted = (kind: string, id: string): boolean => deletedKeys.has(resourceKeyOf(kind, id));

  const applyBotChanges = (changes: ReadonlyArray<BotResourceChangeView>): BotChangeApplyResult => {
    const applied: BotResourceChangeView[] = [];
    const skipped: BotResourceChangeView[] = [];
    const bots: string[] = [];
    const chats: string[] = [];
    const items: string[] = [];
    // Server order is `seq ASC`; sorting keeps a caller that batched two polls correct.
    const ordered = [...changes].sort((left, right) => left.seq - right.seq);
    for (const change of ordered) {
      const key = resourceKeyOf(change.resourceKind, change.resourceId);
      const mark = versionByResource.get(key);
      if (
        change.seq <= latestAppliedGlobalSeq ||
        (mark !== undefined && (change.seq <= mark.seq || change.version < mark.version))
      ) {
        skipped.push(change);
        continue;
      }
      versionByResource.set(key, { seq: change.seq, version: change.version });
      latestAppliedGlobalSeq = Math.max(latestAppliedGlobalSeq, change.seq);
      if (change.deleted) {
        deletedKeys.add(key);
        if (change.resourceKind === BOT_RESOURCE_KIND.bot) bots.push(change.resourceId);
        else if (change.resourceKind === BOT_RESOURCE_KIND.chat) chats.push(change.resourceId);
        else if (change.resourceKind === BOT_RESOURCE_KIND.item) items.push(change.resourceId);
      } else {
        deletedKeys.delete(key);
      }
      applied.push(change);
    }
    return {
      applied,
      skipped,
      latestSeq: latestAppliedGlobalSeq,
      deleted: { bots, chats, items },
    };
  };

  const latestSeq = (): number => latestAppliedGlobalSeq;

  const observeSnapshotSeq = (seq: number): void => {
    if (!Number.isFinite(seq)) return;
    const normalized = Math.max(0, Math.trunc(seq));
    if (normalized > latestAppliedGlobalSeq) latestAppliedGlobalSeq = normalized;
  };

  const pruneSnapshot = <T extends BotWorkspaceSnapshotRecords>(snapshot: T): T | null => {
    const botId = snapshot.bot?.botId;
    if (botId !== undefined && isDeleted(BOT_RESOURCE_KIND.bot, botId)) return null;
    const chats =
      snapshot.chats === undefined
        ? undefined
        : snapshot.chats.filter((chat) => !isDeleted(BOT_RESOURCE_KIND.chat, chat.chatId));
    const items =
      snapshot.items === undefined
        ? undefined
        : snapshot.items.filter((item) => !isDeleted(BOT_RESOURCE_KIND.item, item.itemId));
    const chatsUnchanged = chats === undefined || chats.length === snapshot.chats?.length;
    const itemsUnchanged = items === undefined || items.length === snapshot.items?.length;
    if (chatsUnchanged && itemsUnchanged) return snapshot;
    return {
      ...snapshot,
      ...(chats === undefined ? {} : { chats }),
      ...(items === undefined ? {} : { items }),
    } as T;
  };

  return {
    state,
    selectEnvironment,
    selectBot,
    beginRequest,
    canApplyResult,
    markApplied,
    latestAppliedSeq,
    markResourceDeleted,
    isDeleted,
    applyBotChanges,
    latestSeq,
    observeSnapshotSeq,
    pruneSnapshot,
  };
}
