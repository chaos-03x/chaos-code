import {
  keepsBotGroupMentionBoundary,
  keepsBotGroupMentionStartBoundary,
} from "@t3tools/shared/botGroupMentions";
import { resolveComposerChipRange } from "@t3tools/shared/composerInlineTokens";
import { replaceTextRange } from "@t3tools/shared/composerTrigger";
import { foldSearchText } from "@t3tools/shared/path";

/**
 * The collapsed `@query` grammar shared by web and native: multi-word queries may cross ordinary
 * spaces after the first character, stop at the query boundary, and ignore email-like `word@`.
 */
export interface BotGroupMentionTrigger {
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

/** A picker-selected mention pinned to its exact token range in one composer draft. */
export interface BotGroupMentionCommit {
  readonly start: number;
  readonly end: number;
}

export interface BotGroupMentionDraft {
  readonly text: string;
  readonly commits: ReadonlyArray<BotGroupMentionCommit>;
}

export function createBotGroupMentionDraft(text = ""): BotGroupMentionDraft {
  return { text, commits: [] };
}

/** Moves committed mentions with edits around them and drops any token that was itself edited. */
export function trackBotGroupMentionDraft(
  draft: BotGroupMentionDraft,
  text: string,
): BotGroupMentionDraft {
  if (draft.text === text) return draft;
  const commits: BotGroupMentionCommit[] = [];
  for (const commit of draft.commits) {
    const resolved = resolveComposerChipRange(draft.text, text, {
      source: draft.text.slice(commit.start, commit.end),
      start: commit.start,
      end: commit.end,
    });
    if (resolved !== null) commits.push({ start: resolved.start, end: resolved.end });
  }
  return { text, commits };
}

export interface BotGroupMentionSearchCandidate {
  readonly name: string;
  readonly mentionKey: string;
  readonly mentionLabel: string;
  readonly machineLabel: string;
  readonly handle?: string | undefined;
  readonly botId?: string | undefined;
}

const MENTION_QUERY_CHARACTER = /[\p{L}\p{M}\p{N}_.-]/u;
// Characters that keep an ASCII `word@` from opening mentions, like an email address.
const ASCII_WORD_BEFORE_MENTION = /[A-Za-z0-9._%+-]/;

function clampCursor(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(cursor)));
}

/** The `@query` token ending at a collapsed caret, bounded by whitespace or punctuation. */
export function detectBotGroupMentionTrigger(
  text: string,
  cursorInput: number,
  commits: ReadonlyArray<BotGroupMentionCommit> = [],
): BotGroupMentionTrigger | null {
  const cursor = clampCursor(text, cursorInput);
  const next = text[cursor] ?? "";
  if (next.length > 0 && (next === "@" || MENTION_QUERY_CHARACTER.test(next))) return null;
  const before = text.slice(0, cursor);
  const atIndex = before.lastIndexOf("@");
  if (atIndex < 0) return null;
  const previous = atIndex > 0 ? (before[atIndex - 1] ?? "") : "";
  if (previous.length > 0 && ASCII_WORD_BEFORE_MENTION.test(previous)) return null;
  const query = before.slice(atIndex + 1);
  for (const [index, character] of [...query].entries()) {
    if (MENTION_QUERY_CHARACTER.test(character)) continue;
    // A typed mention continues across ordinary spaces after its first character, but a space right after @ is prose.
    if (character === " " && index > 0) continue;
    return null;
  }
  if (commits.some((commit) => atIndex < commit.end && cursor > commit.start)) return null;
  return { query, rangeStart: atIndex, rangeEnd: cursor };
}

function searchableText(candidate: BotGroupMentionSearchCandidate): string {
  return [
    candidate.name,
    candidate.mentionKey,
    candidate.mentionLabel,
    candidate.machineLabel,
    candidate.handle ?? "",
    candidate.botId ?? "",
  ].join(" ");
}

function foldedPrefixFields(candidate: BotGroupMentionSearchCandidate): ReadonlyArray<string> {
  return [candidate.name, candidate.mentionLabel, candidate.mentionKey, candidate.handle ?? ""].map(
    (field) => foldSearchText(field.trim().replace(/^@+/u, "")),
  );
}

/** Case- and diacritic-normalized filter over name, mention labels, host and member ids. */
export function filterBotGroupMentionCandidates<T extends BotGroupMentionSearchCandidate>(
  candidates: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = foldSearchText(query.trim());
  if (needle.length === 0) return candidates;
  return candidates.filter((candidate) =>
    foldSearchText(searchableText(candidate)).includes(needle),
  );
}

/** Prefix matches first; ties keep the roster's input order. */
export function rankBotGroupMentionCandidates<T extends BotGroupMentionSearchCandidate>(
  candidates: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = foldSearchText(query.trim());
  if (needle.length === 0) return candidates;
  return candidates
    .map((candidate, index) => ({
      candidate,
      index,
      rank: foldedPrefixFields(candidate).some(
        (field) => field.length > 0 && field.startsWith(needle),
      )
        ? 0
        : 1,
    }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.candidate);
}

/** The picker's complete suggestion pipeline: normalize, filter, then stable prefix rank. */
export function filterAndRankBotGroupMentionCandidates<T extends BotGroupMentionSearchCandidate>(
  candidates: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  return rankBotGroupMentionCandidates(filterBotGroupMentionCandidates(candidates, query), query);
}

interface BotGroupMentionInsertion {
  readonly text: string;
  readonly cursor: number;
  readonly tokenStart: number;
}

function insertBotGroupMentionTokenWithRange(
  text: string,
  trigger: BotGroupMentionTrigger,
  token: string,
): BotGroupMentionInsertion {
  const suffix = text.slice(trigger.rangeEnd);
  const prefixCharacter =
    trigger.rangeStart > 0 ? (Array.from(text.slice(0, trigger.rangeStart)).at(-1) ?? "") : "";
  const leadingSeparator = keepsBotGroupMentionStartBoundary(prefixCharacter) ? "" : " ";
  const tokenStart = trigger.rangeStart + leadingSeparator.length;
  if (suffix.length === 0) {
    const inserted = replaceTextRange(
      text,
      trigger.rangeStart,
      trigger.rangeEnd,
      `${leadingSeparator}${token} `,
    );
    return { ...inserted, tokenStart };
  }
  const following = suffix[0] ?? "";
  const insertsSeparator =
    following !== " " && following !== "\t" && !keepsBotGroupMentionBoundary(suffix);
  const inserted = replaceTextRange(
    text,
    trigger.rangeStart,
    trigger.rangeEnd,
    `${leadingSeparator}${token}${insertsSeparator ? " " : ""}`,
  );
  return {
    text: inserted.text,
    cursor: following === " " || following === "\t" ? inserted.cursor + 1 : inserted.cursor,
    tokenStart,
  };
}

/**
 * Replace the typed `@query` with the member's routable mention key. The prefix and suffix stay
 * in place; a prefix outside the server start guard and a boundary-breaking suffix each get a
 * separating space, and the caret lands after any inserted or existing separator.
 */
export function insertBotGroupMentionToken(
  text: string,
  trigger: BotGroupMentionTrigger,
  token: string,
): { readonly text: string; readonly cursor: number } {
  const { text: insertedText, cursor } = insertBotGroupMentionTokenWithRange(text, trigger, token);
  return { text: insertedText, cursor };
}

/** Inserts a picker selection and records its exact token range in the draft. */
export function selectBotGroupMentionToken(input: {
  readonly draft: BotGroupMentionDraft;
  readonly trigger: BotGroupMentionTrigger;
  readonly token: string;
}): { readonly draft: BotGroupMentionDraft; readonly cursor: number } {
  const inserted = insertBotGroupMentionTokenWithRange(
    input.draft.text,
    input.trigger,
    input.token,
  );
  const tracked = trackBotGroupMentionDraft(input.draft, inserted.text);
  return {
    draft: {
      text: inserted.text,
      commits: [
        ...tracked.commits,
        {
          start: inserted.tokenStart,
          end: inserted.tokenStart + input.token.length,
        },
      ],
    },
    cursor: inserted.cursor,
  };
}
