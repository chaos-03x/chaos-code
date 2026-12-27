// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Ported to Chaos Code: MEMORY.md fact lines, change calculation and " · from: " source tags.

const BOT_MEMORY_SOURCE_SEPARATOR = " · from: ";
const BOT_MEMORY_SEED_INTRO =
  "One line per fact, newest first. Longer notes go in memory/<topic>.md.";

export interface BotMemoryFact {
  /** Index into the file's lines. */
  readonly line: number;
  /** `YYYY-MM-DD`, when the line starts with one. */
  readonly date: string | null;
  readonly text: string;
  /** Where Chaos saw it come from; null for the owner's own and the owner's chat. */
  readonly source: string | null;
}

const FACT_LINE = /^(\s*[-*]\s+)(.*)$/;
const NOT_A_FACT = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/;
const DATED_TEXT = /^(\d{4}-\d{2}-\d{2})(?:\s*[:\u2013\u2014-]\s*|\s+)(.*)$/;
const FENCE = /^(?:`{3,}|~{3,})/;

interface FactParts {
  readonly date: string | null;
  readonly text: string;
  readonly source: string | null;
}

function splitLines(text: string): { readonly lines: string[]; readonly eol: string } {
  return { lines: text.split(/\r?\n/), eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

function factParts(raw: string): FactParts | null {
  const plain = raw.trim();
  if (plain === BOT_MEMORY_SEED_INTRO || NOT_A_FACT.test(plain) || FENCE.test(plain)) {
    return null;
  }
  const listed = FACT_LINE.exec(raw);
  const body = listed?.[2]?.trim() ?? plain;
  if (body === "") {
    return null;
  }
  const dated = DATED_TEXT.exec(body);
  const text = dated?.[2]?.trim() ?? body;
  const at = text.lastIndexOf(BOT_MEMORY_SOURCE_SEPARATOR);
  return {
    date: dated?.[1] ?? null,
    text: at > 0 ? text.slice(0, at).trim() : text,
    source: at > 0 ? text.slice(at + BOT_MEMORY_SOURCE_SEPARATOR.length).trim() || null : null,
  };
}

function lineFacts(lines: readonly string[]): readonly (FactParts | null)[] {
  let inFence = false;
  return lines.map((raw) => {
    if (FENCE.test(raw.trim())) {
      inFence = !inFence;
      return null;
    }
    return inFence ? null : factParts(raw);
  });
}

export function parseBotMemoryFacts(text: string): ReadonlyArray<BotMemoryFact> {
  const facts: BotMemoryFact[] = [];
  const { lines } = splitLines(text);
  const parts = lineFacts(lines);
  lines.forEach((_raw, line) => {
    const fact = parts[line];
    if (fact !== null && fact !== undefined) {
      facts.push({ line, date: fact.date, text: fact.text, source: fact.source });
    }
  });
  return facts;
}

const factKey = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A fact's normalized text without date or source marks; used for tombstone digests. */
export function normalizeBotMemoryFactText(text: string): string {
  const parsed = parseBotMemoryFacts(text)[0];
  return factKey(parsed?.text ?? text);
}

function rawFactKey(raw: string): string | null {
  const fact = factParts(raw);
  return fact === null ? null : factKey(fact.text);
}

/** A fact line, and the non-blank line it followed (null: the top of the file). */
export interface BotMemoryLine {
  readonly line: string;
  readonly after: string | null;
}

/** What a write did to MEMORY.md's facts, by their words: dates, marks and spacing aside. */
export interface BotMemoryChange {
  readonly added: ReadonlyArray<BotMemoryLine>;
  readonly removed: ReadonlyArray<BotMemoryLine>;
}

export function isEmptyBotMemoryChange(change: BotMemoryChange): boolean {
  return change.added.length === 0 && change.removed.length === 0;
}

/** The facts `after` has that `before` hasn't, and the reverse. */
export function botMemoryChange(before: string, after: string): BotMemoryChange {
  const afterKeys = new Set<string | null>();
  const only = (from: string, other: string | typeof afterKeys, collect?: typeof afterKeys) => {
    const keys = typeof other === "string" ? new Set(lineKeys(splitLines(other).lines)) : other;
    const lines: BotMemoryLine[] = [];
    let previous: string | null = null;
    const rows = splitLines(from).lines;
    const rowKeys = lineKeys(rows);
    for (let index = 0; index < rows.length; index += 1) {
      const key = rowKeys[index];
      collect?.add(key ?? null);
      if (key !== null && key !== undefined && !keys.has(key)) {
        lines.push({ line: rows[index] ?? "", after: previous });
      }
      previous = (rows[index] ?? "").trim() === "" ? previous : (rows[index] ?? "");
    }
    return lines;
  };
  return { added: only(after, before, afterKeys), removed: only(before, afterKeys) };
}

function lineKeys(lines: readonly string[]): readonly (string | null)[] {
  return lineFacts(lines).map((fact) => (fact === null ? null : factKey(fact.text)));
}

function defusedSeparators(text: string): string {
  const [first = "", ...rest] = text.split("·");
  const parts = [first];
  for (const piece of rest) {
    if (piece.trimStart().slice(0, 5).toLowerCase() === "from:") {
      parts[parts.length - 1] = (parts.at(-1) ?? "").trimEnd();
      parts.push(` - ${piece.trimStart()}`);
    } else {
      parts.push(`·${piece}`);
    }
  }
  return parts.join("");
}

const LINE_BREAK = /[\r\n\v\f\u2028\u2029]/;

function singleLine(fact: string): string {
  return fact.trim().replace(/\s+/g, (run) => (LINE_BREAK.test(run) ? " " : run));
}

function factLine(
  prefix: string,
  date: string | null,
  text: string,
  source: string | null = null,
): string {
  return `${prefix}${date ? `${date} ` : ""}${text}${source ? `${BOT_MEMORY_SOURCE_SEPARATOR}${source}` : ""}`;
}

/**
 * Chaos's marks on the lines `after` has that `before` didn't. A fact `before` already had,
 * however the line was rewritten, keeps its old mark or none; a new one gets `label` (null: the
 * owner's). Whatever source a changed line claims is dropped either way.
 */
export function tagBotMemoryChanges(before: string, after: string, label: string | null): string {
  const earlier = new Map<string, number>();
  const known = new Map<string, string | null>();
  const was = splitLines(before).lines;
  lineFacts(was).forEach((fact, index) => {
    if (fact !== null) {
      earlier.set(was[index] ?? "", (earlier.get(was[index] ?? "") ?? 0) + 1);
    }
    if (fact !== null && !known.has(factKey(fact.text))) {
      known.set(factKey(fact.text), fact.source);
    }
  });
  const { lines, eol } = splitLines(after);
  const facts = lineFacts(lines);
  return lines
    .map((raw, index) => {
      const seen = earlier.get(raw) ?? 0;
      earlier.set(raw, seen - 1);
      const fact = seen > 0 ? null : facts[index];
      // A separator lookalike left in the text would read as a source.
      const text = fact ? singleLine(defusedSeparators(fact.text)) : "";
      if (!fact || !text) {
        return raw;
      }
      const kept = known.get(factKey(fact.text));
      const source = kept === undefined ? label : kept;
      const listed = FACT_LINE.exec(raw);
      const prefix = listed?.[1] ?? /^\s*/.exec(raw)?.[0] ?? "";
      return factLine(prefix, fact.date, text, source);
    })
    .join(eol);
}

/** `text` without the lines stating `fact`, given as its words or as a whole line. */
export function dropBotMemoryFact(
  text: string,
  fact: string,
): { readonly text: string; readonly dropped: number } {
  const wanted = factParts(`- ${fact.trim().replace(/^[-*]\s+/, "")}`);
  const key = wanted === null ? "" : factKey(wanted.text);
  const { lines, eol } = splitLines(text);
  const facts = lineFacts(lines);
  const kept = lines.filter((_raw, index) => {
    const parts = facts[index];
    return key === "" || parts === null || parts === undefined || factKey(parts.text) !== key;
  });
  return { text: kept.join(eol), dropped: lines.length - kept.length };
}

/** `text` with `change` made: removed facts gone, added facts placed after their anchor. */
export function applyBotMemoryChange(text: string, change: BotMemoryChange): string {
  if (isEmptyBotMemoryChange(change)) {
    return text;
  }
  const gone = new Set(change.removed.map(({ line }) => rawFactKey(line)));
  const { lines, eol } = splitLines(text);
  const keys = lineKeys(lines);
  const kept = lines.filter((_raw, index) => {
    const key = keys[index];
    return key === null || key === undefined || !gone.has(key);
  });
  let changed = kept.length !== lines.length;
  const present = new Set(change.added.length > 0 ? lineKeys(kept) : []);
  for (const added of change.added) {
    const key = rawFactKey(added.line);
    if (key === null || present.has(key)) {
      continue;
    }
    present.add(key);
    const anchor =
      added.after === null ? -1 : kept.findIndex((line) => line.trim() === added.after?.trim());
    if (anchor >= 0) {
      kept.splice(anchor + 1, 0, added.line);
    } else {
      kept.push(added.line);
    }
    changed = true;
  }
  return changed ? kept.join(eol) : text;
}
