import { memoryFactDigest, type MemoryTombstoneLike } from "./memoryGuard.ts";

export const BOT_MEMORY_SEARCH_LIMITS = {
  maxFiles: 64,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 1024 * 1024,
  maxResults: 50,
  defaultResults: 10,
  maxQueryTerms: 8,
  maxSnippetChars: 500,
} as const;

export interface BotMemorySearchFile {
  readonly path: string;
  readonly content: string;
  /** True when the database clipped this file before it reached the search. */
  readonly clipped?: boolean | undefined;
}

export interface BotMemorySearchMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface SearchBotMemoryInput {
  readonly files: ReadonlyArray<BotMemorySearchFile>;
  readonly query: string;
  readonly limit?: number | undefined;
  readonly tombstones: ReadonlyArray<MemoryTombstoneLike>;
  readonly inventoryTruncated?: boolean | undefined;
}

export interface SearchBotMemoryResult {
  readonly results: ReadonlyArray<BotMemorySearchMatch>;
  readonly truncated: boolean;
  readonly scannedFiles: number;
  readonly scannedBytes: number;
}

/** Only the bot's root MEMORY.md and direct memory/<topic>.md notes are searchable. */
export function isSearchableMemoryPath(path: string): boolean {
  return path === "MEMORY.md" || /^memory\/[^/]+\.md$/.test(path);
}

const queryTerms = (query: string): ReadonlyArray<string> => {
  const terms: string[] = [];
  for (const term of query.trim().toLowerCase().split(/\s+/)) {
    if (term.length > 0 && !terms.includes(term)) {
      terms.push(term);
      if (terms.length >= BOT_MEMORY_SEARCH_LIMITS.maxQueryTerms) break;
    }
  }
  return terms;
};

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

const snippet = (line: string): string => {
  const trimmed = line.trim();
  return trimmed.length <= BOT_MEMORY_SEARCH_LIMITS.maxSnippetChars
    ? trimmed
    : `${trimmed.slice(0, BOT_MEMORY_SEARCH_LIMITS.maxSnippetChars - 3)}...`;
};

/**
 * Bounded, deterministic substring search over a bot's own memory notes. Every query term must
 * appear on the same line; forgotten lines are skipped by fingerprint before matching.
 */
export function searchBotMemory(input: SearchBotMemoryInput): SearchBotMemoryResult {
  const terms = queryTerms(input.query);
  const limit = Math.max(
    1,
    Math.min(
      input.limit ?? BOT_MEMORY_SEARCH_LIMITS.defaultResults,
      BOT_MEMORY_SEARCH_LIMITS.maxResults,
    ),
  );
  if (terms.length === 0) {
    return { results: [], truncated: false, scannedFiles: 0, scannedBytes: 0 };
  }
  const forgotten = new Set(input.tombstones.map((tombstone) => tombstone.digest));
  const ordered = [...input.files]
    .filter((file) => isSearchableMemoryPath(file.path))
    .toSorted((left, right) =>
      left.path === right.path
        ? 0
        : left.path === "MEMORY.md"
          ? -1
          : right.path === "MEMORY.md"
            ? 1
            : left.path < right.path
              ? -1
              : 1,
    );
  const results: BotMemorySearchMatch[] = [];
  let truncated =
    input.inventoryTruncated === true || ordered.length > BOT_MEMORY_SEARCH_LIMITS.maxFiles;
  let scannedFiles = 0;
  let scannedBytes = 0;
  const files = ordered.slice(0, BOT_MEMORY_SEARCH_LIMITS.maxFiles);
  for (const file of files) {
    if (file.clipped === true) {
      truncated = true;
    }
    if (scannedBytes >= BOT_MEMORY_SEARCH_LIMITS.maxTotalBytes) {
      truncated = true;
      break;
    }
    const remainingBytes = BOT_MEMORY_SEARCH_LIMITS.maxTotalBytes - scannedBytes;
    const fileBudget = Math.min(BOT_MEMORY_SEARCH_LIMITS.maxFileBytes, remainingBytes);
    const content = file.content;
    const contentBytes = byteLength(content);
    if (contentBytes > fileBudget) {
      truncated = true;
    }
    const lines = content.split(/\r?\n/);
    let fileBytes = 0;
    let limitExceeded = false;
    scannedFiles += 1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const lineBytes = byteLength(line) + (index < lines.length - 1 ? 1 : 0);
      if (fileBytes + lineBytes > fileBudget) {
        truncated = true;
        break;
      }
      fileBytes += lineBytes;
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      if (forgotten.has(memoryFactDigest(line))) continue;
      const haystack = trimmed.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) continue;
      if (results.length >= limit) {
        truncated = true;
        limitExceeded = true;
        break;
      }
      results.push({ path: file.path, line: index + 1, text: snippet(line) });
    }
    scannedBytes += fileBytes;
    if (limitExceeded) break;
  }
  return { results, truncated, scannedFiles, scannedBytes };
}
