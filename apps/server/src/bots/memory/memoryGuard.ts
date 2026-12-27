// oxlint-disable effecttsgo/node-builtin-import -- sha256 fingerprints keep forgotten facts out of durable state.
// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Ported to Chaos Code: 14-day tidy-up readd guard, owner-word coverage and forgotten-line matching.
import * as NodeCrypto from "node:crypto";

import { normalizeBotMemoryFactText, parseBotMemoryFacts } from "./botMemoryLines.ts";

export const READD_GUARD_MS = 14 * 24 * 60 * 60 * 1000;
const SAME_LINE = 0.8;
/** Share of the line's key words the owner's own words must hold for the owner to have asked. */
const OWNER_ASKED = 0.5;
const MAX_KEY_WORDS = 64;

const STOPWORDS = new Set(
  "a an the and or but of to in on at for by with from as is are was were be been being it its this that these those then than so if into over under via per their they them our we you your i he she his her has have had also just there here which who what when where how all any each every one".split(
    " ",
  ),
);

function lineWords(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/\u2019/g, "'")
      .match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []
  );
}

function stem(word: string): string {
  return word.replace(/(?:'s|ing|ed|es|s)$/, "") || word;
}

export const keyWords = (text: string): ReadonlySet<string> =>
  new Set(
    lineWords(text)
      .filter((word) => !STOPWORDS.has(word))
      .map(stem),
  );

function wordSimilarity(x: ReadonlySet<string>, y: ReadonlySet<string>): number {
  if (x.size === 0 || y.size === 0) {
    return 0;
  }
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / (x.size + y.size - shared);
}

export function lineCoverage(line: string, words: string): number {
  const wanted = keyWords(line);
  if (wanted.size === 0) {
    const whole = line.replace(/\s+/g, " ").trim().toLowerCase();
    return whole !== "" && words.replace(/\s+/g, " ").toLowerCase().includes(whole) ? 1 : 0;
  }
  const have = keyWords(words);
  const text = words.toLowerCase();
  const held = (word: string): boolean =>
    have.has(word) || ([...word].some((char) => char.charCodeAt(0) > 127) && text.includes(word));
  return [...wanted].filter(held).length / wanted.size;
}

/** A stable fingerprint of a fact's words, without date, bullet or source mark. */
export function memoryFactDigest(text: string): string {
  const normalized = normalizeBotMemoryFactText(text).toLowerCase();
  return NodeCrypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export interface MemoryTombstoneLike {
  readonly digest: string;
}

export interface TidyUpRemovalLike {
  readonly digest: string;
  readonly words: ReadonlyArray<string>;
  readonly at: number;
}

export interface TidyUpRemoval extends TidyUpRemovalLike {
  readonly at: number;
}

export function tidyUpRemovalFromLine(line: string, at: number): TidyUpRemoval {
  return {
    digest: memoryFactDigest(line),
    words: [...keyWords(normalizeBotMemoryFactText(line))].slice(0, MAX_KEY_WORDS),
    at,
  };
}

function activeTidyUpRemovals(
  removals: ReadonlyArray<TidyUpRemovalLike>,
  now: number,
): ReadonlyArray<TidyUpRemovalLike> {
  const since = now - READD_GUARD_MS;
  return removals.filter((entry) => entry.at >= since);
}

export function filterForgottenLines(
  content: string,
  tombstones: ReadonlyArray<MemoryTombstoneLike>,
): {
  readonly content: string;
  readonly removedLines: ReadonlyArray<string>;
  readonly removedCount: number;
} {
  if (tombstones.length === 0 || content.length === 0) {
    return { content, removedLines: [], removedCount: 0 };
  }
  const digests = new Set(tombstones.map((tombstone) => tombstone.digest));
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  const removedLines: string[] = [];
  for (const line of lines) {
    if (line.trim() !== "" && digests.has(memoryFactDigest(line))) {
      removedLines.push(line);
    } else {
      kept.push(line);
    }
  }
  return removedLines.length === 0
    ? { content, removedLines: [], removedCount: 0 }
    : {
        content: kept.join(eol),
        removedLines,
        removedCount: removedLines.length,
      };
}

const factTextOf = (line: string): string => parseBotMemoryFacts(line)[0]?.text ?? line;

/**
 * The lines of `added` a Tidy-up moved out of MEMORY.md in the last two weeks, by their words or
 * near enough, that `ownerWords` doesn't ask for. Manual owner edits and explicit undo/tidy-up
 * writes are legitimate fresh authors; agent, connector and automation turns are checked.
 */
export function linesToKeepOut(
  added: ReadonlyArray<string>,
  removals: ReadonlyArray<TidyUpRemovalLike>,
  ownerWords: string,
  now: number,
  sourceKind:
    | "owner_manual"
    | "agent"
    | "connector"
    | "automation"
    | "worker"
    | "system"
    | "undo"
    | "tidy_up" = "agent",
): ReadonlyArray<string> {
  if (
    added.length === 0 ||
    sourceKind === "owner_manual" ||
    sourceKind === "undo" ||
    sourceKind === "tidy_up"
  ) {
    return [];
  }
  const active = activeTidyUpRemovals(removals, now);
  if (active.length === 0) {
    return [];
  }
  const digests = new Set(active.map((entry) => entry.digest));
  const movedWords = active.map((entry) => new Set(entry.words));
  const owner = ownerWords.toLowerCase();
  return added.filter((line) => {
    const mine = keyWords(factTextOf(line));
    const matches =
      digests.has(memoryFactDigest(line)) ||
      movedWords.some((old) => wordSimilarity(old, mine) >= SAME_LINE);
    if (!matches) {
      return false;
    }
    if (owner.trim().length > 0 && lineCoverage(factTextOf(line), owner) >= OWNER_ASKED) {
      return false;
    }
    return true;
  });
}
