/**
 * Pure group member mention and identity policy shared by the server and both clients.
 *
 * Canonical identity is `(machineId, botId)`. Stored handles can be legacy bot ids, while the
 * readable label prefers a verified Bot catalog name or a custom nickname and keeps every
 * accepted mention spelling as an alias so shorthand ambiguity is never silently resolved.
 */
export interface BotGroupMemberHandleLike {
  readonly handle: string;
  readonly botId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly mentionKey?: string | undefined;
}

export interface BotGroupMemberMentionLike {
  readonly handle: string;
  readonly mentionKey?: string | undefined;
}

export interface BotGroupIdentityMember extends BotGroupMemberHandleLike {
  readonly botId: string;
  readonly machineId: string;
  readonly active?: boolean | undefined;
}

export interface BotGroupCatalogEntry {
  readonly botId: string;
  readonly name: string;
  /** When omitted, the catalog is machine-local and matches its own botId seats. */
  readonly machineId?: string | undefined;
}

export interface BotGroupResolvedMemberLabel<TMember extends BotGroupIdentityMember> {
  readonly member: TMember;
  readonly identity: string;
  readonly stableKey: string;
  readonly canonicalHandle: string;
  readonly canonicalMention: string;
  readonly botName: string | null;
  readonly aliases: ReadonlyArray<string>;
}

const LOCAL_GROUP_MACHINE_ID = "local";
const UUID_HANDLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Server-recognized start of an `@` token: text start or a character outside word, dot and `@`. */
export const BOT_GROUP_MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu;
// The server also skips `@` after slash-like prefixes even though the start regex matches them.
export const BOT_GROUP_MENTION_SKIPPED_PREFIX = /[/=#]/u;
const BOT_GROUP_MENTION_START_TEST = new RegExp(BOT_GROUP_MENTION_START.source, "u");

/**
 * Server-accepted boundary after an `@member` token: whitespace, sentence punctuation (a period
 * only before whitespace or end), and glued CJK script.
 */
export const BOT_GROUP_MENTION_END = /^(?:$|[\s,:;!?)]|\.(?:\s|$))/u;
export const BOT_GROUP_MENTION_GLUED_END =
  /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u;
/** Reply handoff ends a mention before anything that is not a word character. */
export const BOT_GROUP_REPLY_MENTION_END = /^(?![\p{L}\p{N}_])/u;

/** Whether the character before `@` (`""` at text start) passes the server's start guard. */
export function keepsBotGroupMentionStartBoundary(prefixCharacter: string): boolean {
  if (prefixCharacter.length === 0) return true;
  if (BOT_GROUP_MENTION_SKIPPED_PREFIX.test(prefixCharacter)) return false;
  const match = BOT_GROUP_MENTION_START_TEST.exec(`${prefixCharacter}@`);
  return match !== null && match[1] === prefixCharacter;
}

/** Whether text immediately after an inserted mention keeps the server token boundary intact. */
export function keepsBotGroupMentionBoundary(suffix: string): boolean {
  return BOT_GROUP_MENTION_END.test(suffix) || BOT_GROUP_MENTION_GLUED_END.test(suffix);
}

const trimMentionToken = (value: string): string => value.trim().replace(/^@+/u, "").trim();

/**
 * A legacy room member stores its botId as the handle when no nickname was supplied. Keep the
 * accepted mention text intact, but do not show that raw id as the member's name.
 */
export function meaningfulBotGroupMemberHandle(member: BotGroupMemberHandleLike): string | null {
  const handle = member.handle.trim();
  if (handle.length === 0) return null;
  const lower = handle.toLowerCase();
  const botId = member.botId?.trim() ?? "";
  if (botId.length > 0 && lower === botId.toLowerCase()) return null;
  const machineId = member.machineId?.trim() ?? "";
  if (machineId.length > 0 && lower === machineId.toLowerCase()) return null;
  const mentionKey = member.mentionKey?.trim() ?? "";
  if (mentionKey.length > 0 && !mentionKey.startsWith("@") && lower === mentionKey.toLowerCase()) {
    return null;
  }
  if (UUID_HANDLE.test(handle)) return null;
  return handle;
}

/** Stable composite identity: the same bot id may be a member on two machines. */
export function botGroupMemberIdentity(
  member: Pick<BotGroupIdentityMember, "machineId" | "botId">,
): string {
  return `${member.machineId.trim()}\u0000${member.botId.trim()}`;
}

/** Legacy mention/audience key: local by botId, remote by machine and botId. */
export function botGroupMemberStableKey(
  member: Pick<BotGroupIdentityMember, "machineId" | "botId">,
): string {
  const machineId = member.machineId.trim();
  const botId = member.botId.trim();
  return machineId === LOCAL_GROUP_MACHINE_ID ? botId : `remote:${machineId}:${botId}`;
}

const compactBotDisambiguator = (botId: string): string => {
  const compact = botId.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return compact.length <= 4 ? compact || "bot" : compact.slice(-4);
};

const addAlias = (aliases: Array<string>, seen: Set<string>, value: string | null | undefined) => {
  const normalized = trimMentionToken(value ?? "");
  if (normalized.length === 0) return;
  const lower = normalized.toLowerCase();
  if (seen.has(lower)) return;
  seen.add(lower);
  aliases.push(normalized);
};

/**
 * Shared readable-label and mention-alias policy for a room roster. Canonical identity remains
 * `(machineId, botId)`; colliding canonical names get deterministic machine/bot suffixes, while
 * stale handles, custom handles, botIds and the collision base stay aliases (duplicates make
 * shorthand ambiguous instead of picking one member).
 */
export function resolveBotGroupMemberLabels<TMember extends BotGroupIdentityMember>(input: {
  readonly members: ReadonlyArray<TMember>;
  readonly bots?: ReadonlyArray<BotGroupCatalogEntry> | undefined;
}): ReadonlyArray<BotGroupResolvedMemberLabel<TMember>> {
  const catalog = input.bots ?? [];
  const catalogNameFor = (member: TMember): string | null => {
    const machineId = member.machineId.trim();
    const botId = member.botId.trim();
    const exact = catalog.find(
      (entry) =>
        entry.botId.trim() === botId &&
        entry.machineId !== undefined &&
        entry.machineId.trim() === machineId,
    );
    const unscoped = catalog.find(
      (entry) =>
        entry.botId.trim() === botId &&
        (entry.machineId === undefined || entry.machineId.trim().length === 0),
    );
    const name = trimMentionToken(exact?.name ?? unscoped?.name ?? "");
    return name.length > 0 ? name : null;
  };

  interface Candidate {
    readonly member: TMember;
    readonly identity: string;
    readonly stableKey: string;
    readonly machineId: string;
    readonly botId: string;
    readonly custom: string | null;
    readonly botName: string | null;
    readonly base: string;
    readonly aliasSeeds: ReadonlyArray<string>;
    canonicalHandle: string;
  }

  const candidates: Candidate[] = input.members.map((member) => {
    const machineId = member.machineId.trim();
    const botId = member.botId.trim();
    const stableKey = botGroupMemberStableKey(member);
    const rawHandle = member.handle.trim();
    const customRaw = meaningfulBotGroupMemberHandle({
      handle: rawHandle,
      botId,
      machineId,
      mentionKey: member.mentionKey ?? stableKey,
    });
    const custom = customRaw === null ? null : trimMentionToken(customRaw) || null;
    const botName = catalogNameFor(member);
    const base = trimMentionToken(custom ?? botName ?? "Bot") || "Bot";
    const aliasSeeds = [rawHandle, botId, custom, botName, base].filter(
      (value): value is string => value !== null && trimMentionToken(value).length > 0,
    );
    return {
      member,
      identity: botGroupMemberIdentity(member),
      stableKey,
      machineId,
      botId,
      custom,
      botName,
      base,
      aliasSeeds,
      canonicalHandle: base,
    };
  });

  const used = new Set<string>();
  const assignCandidate = (candidate: Candidate, collision: boolean, repeatMachine: boolean) => {
    if (!collision && !used.has(candidate.base.toLowerCase())) {
      candidate.canonicalHandle = candidate.base;
      used.add(candidate.base.toLowerCase());
      return;
    }
    const machine = candidate.machineId;
    const compact = compactBotDisambiguator(candidate.botId);
    const suffixed: Array<string> = [];
    const machineAndCompatibleBot: Array<string> = machine.length > 0 ? [machine] : [];
    if (!machine.length || repeatMachine) machineAndCompatibleBot.push(compact);
    if (machineAndCompatibleBot.length > 0) {
      suffixed.push(`${candidate.base} (${machineAndCompatibleBot.join(" ")})`);
    }
    if (machine.length > 0) suffixed.push(`${candidate.base} (${machine} ${compact})`);
    suffixed.push(`${candidate.base} (${compact})`);
    suffixed.push(`${candidate.base} (${candidate.botId})`);
    if (machine.length > 0) {
      suffixed.push(`${candidate.base} (${machine} ${candidate.botId})`);
    }
    let chosen = suffixed.find((label) => !used.has(label.toLowerCase()));
    if (chosen === undefined) {
      let counter = 2;
      while (used.has(`${candidate.base} (${candidate.botId} ${counter})`.toLowerCase())) {
        counter += 1;
      }
      chosen = `${candidate.base} (${candidate.botId} ${counter})`;
    }
    candidate.canonicalHandle = chosen;
    used.add(chosen.toLowerCase());
  };

  const byIdentity = (left: Candidate, right: Candidate) =>
    left.identity < right.identity ? -1 : left.identity > right.identity ? 1 : 0;
  const sortedByIdentity = (list: ReadonlyArray<Candidate>) => [...list].sort(byIdentity);
  const active = candidates.filter((candidate) => candidate.member.active !== false);
  const inactive = candidates.filter((candidate) => candidate.member.active === false);

  const activeByBase = new Map<string, Array<Candidate>>();
  for (const candidate of active) {
    const key = candidate.base.toLowerCase();
    const group = activeByBase.get(key) ?? [];
    group.push(candidate);
    activeByBase.set(key, group);
  }
  const uniqueActive = [...activeByBase.values()]
    .filter((group) => group.length === 1)
    .map((group) => group[0]!);
  const collidingActive = sortedByIdentity(
    [...activeByBase.values()].filter((group) => group.length > 1).flatMap((group) => group),
  );
  for (const candidate of sortedByIdentity(uniqueActive)) {
    // Reserve every unique readable name before generated suffixes so a suffix can never steal it.
    assignCandidate(candidate, false, false);
  }
  for (const candidate of collidingActive) {
    const group = activeByBase.get(candidate.base.toLowerCase()) ?? [];
    const machineCounts = new Map<string, number>();
    for (const entry of group) {
      machineCounts.set(entry.machineId, (machineCounts.get(entry.machineId) ?? 0) + 1);
    }
    const repeatMachine = [...machineCounts.values()].some((count) => count > 1);
    assignCandidate(candidate, true, repeatMachine);
  }
  for (const candidate of sortedByIdentity(inactive)) {
    assignCandidate(candidate, used.has(candidate.base.toLowerCase()), false);
  }

  return candidates.map((candidate) => {
    const aliases: Array<string> = [];
    const seen = new Set<string>();
    addAlias(aliases, seen, candidate.canonicalHandle);
    for (const seed of candidate.aliasSeeds) addAlias(aliases, seen, seed);
    // The colliding base is an alias too, so shorthand reports ambiguous instead of disappearing.
    addAlias(aliases, seen, candidate.base);
    return {
      member: candidate.member,
      identity: candidate.identity,
      stableKey: candidate.stableKey,
      canonicalHandle: candidate.canonicalHandle,
      canonicalMention: `@${candidate.canonicalHandle}`,
      botName: candidate.botName,
      aliases,
    } satisfies BotGroupResolvedMemberLabel<TMember>;
  });
}

/**
 * The `@` text the server accepts for a member: server-provided canonical mentions or readable
 * handles first; legacy stored handles remain accepted as a compatibility fallback.
 */
export function botGroupMemberMentionKey(member: BotGroupMemberMentionLike): string {
  const mentionKey = member.mentionKey?.trim() ?? "";
  if (mentionKey.startsWith("@")) return mentionKey;
  const handle = meaningfulBotGroupMemberHandle(member) ?? member.handle.trim();
  return handle.startsWith("@") ? handle : `@${handle}`;
}
