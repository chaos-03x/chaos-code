import { describe, expect, it } from "@effect/vitest";

import { memoryFactDigest } from "./memoryGuard.ts";
import {
  BOT_MEMORY_SEARCH_LIMITS,
  isSearchableMemoryPath,
  searchBotMemory,
} from "./memorySearch.ts";

const files = [
  { path: "SOUL.md", content: "- deploy notes in soul must never match\n" },
  { path: "memory/journal/nested.md", content: "- deploy notes nested must never match\n" },
  { path: "memory/archive.md", content: "- 2026-11-01 deploy old plan\n- 2026-11-02 other note\n" },
  { path: "MEMORY.md", content: "- 2026-11-01 deploy at noon\n- 2026-11-02 lunch\n" },
  { path: "memory/release.md", content: "- deploy checks list\n" },
];

describe("bounded bot memory search", () => {
  it("searches only MEMORY.md and direct memory/*.md in deterministic order", () => {
    expect(isSearchableMemoryPath("MEMORY.md")).toBe(true);
    expect(isSearchableMemoryPath("memory/release.md")).toBe(true);
    expect(isSearchableMemoryPath("memory/journal/nested.md")).toBe(false);
    expect(isSearchableMemoryPath("SOUL.md")).toBe(false);
    expect(isSearchableMemoryPath(".chaos-memory-state.json")).toBe(false);

    const result = searchBotMemory({ files, query: "deploy", tombstones: [] });
    expect(result.results.map((match) => [match.path, match.line])).toEqual([
      ["MEMORY.md", 1],
      ["memory/archive.md", 1],
      ["memory/release.md", 1],
    ]);
    expect(result.scannedFiles).toBe(3);
  });

  it("requires every query term on the same line and honors the result limit", () => {
    const result = searchBotMemory({ files, query: "deploy noon", tombstones: [] });
    expect(result.results).toEqual([
      { path: "MEMORY.md", line: 1, text: "- 2026-11-01 deploy at noon" },
    ]);
    expect(result.truncated).toBe(false);
    const limited = searchBotMemory({ files, query: "deploy", tombstones: [], limit: 1 });
    expect(limited.results).toEqual([
      { path: "MEMORY.md", line: 1, text: "- 2026-11-01 deploy at noon" },
    ]);
    expect(limited.truncated).toBe(true);
  });

  it("never returns forgotten lines and bounds scanned bytes and file count", () => {
    const forgotten = [{ digest: memoryFactDigest("deploy at noon") }];
    const result = searchBotMemory({ files, query: "deploy noon", tombstones: forgotten });
    expect(result.results).toEqual([]);

    const many = Array.from({ length: BOT_MEMORY_SEARCH_LIMITS.maxFiles + 5 }, (_, index) => ({
      path: `memory/note-${index}.md`,
      content: "- deploy fact\n",
    }));
    const bounded = searchBotMemory({ files: many, query: "deploy", tombstones: [] });
    expect(bounded.scannedFiles).toBeLessThanOrEqual(BOT_MEMORY_SEARCH_LIMITS.maxFiles);
    expect(bounded.truncated).toBe(true);
    expect(bounded.results.length).toBeLessThanOrEqual(BOT_MEMORY_SEARCH_LIMITS.defaultResults);

    const longLine = "deploy " + "x".repeat(BOT_MEMORY_SEARCH_LIMITS.maxSnippetChars + 50);
    const huge = `${longLine}\n${"y".repeat(BOT_MEMORY_SEARCH_LIMITS.maxFileBytes)}\n`;
    const clipped = searchBotMemory({
      files: [{ path: "MEMORY.md", content: huge }],
      query: "deploy",
      tombstones: [],
    });
    expect(clipped.truncated).toBe(true);
    expect(clipped.scannedBytes).toBeLessThanOrEqual(BOT_MEMORY_SEARCH_LIMITS.maxFileBytes);
    expect(clipped.results[0]?.text.length).toBeLessThanOrEqual(
      BOT_MEMORY_SEARCH_LIMITS.maxSnippetChars,
    );
  });
});
