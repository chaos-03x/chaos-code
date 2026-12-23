import { describe, expect, it } from "@effect/vitest";

import * as BotMemoryTidyUpOps from "./botMemoryTidyUpOps.ts";

const memory = [
  "# Memory",
  "",
  "- 2026-12-01 09:00 Fact alpha",
  "- 2026-12-01 10:00 Fact beta",
  "- 2026-12-01 11:00 Fact gamma",
  "- 2026-12-01 12:00 Fact delta",
  "- 2026-12-01 13:00 Fact epsilon",
  "- 2026-12-01 14:00 Fact zeta",
  "- 2026-12-01 15:00 Fact eta",
  "- 2026-12-01 16:00 Fact theta",
].join("\n");

const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
const ref = (index: number): string => snapshot[index]!.ref;
const raw = (index: number): string => snapshot[index]!.raw.trim();

describe("applyTidyUpOps archive", () => {
  it("keeps a retired line in memory/archive.md as MEMORY.md loses it", () => {
    const result = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      ops: [{ op: "retire", line: ref(0), reason: "stale" }],
    });
    expect(result.changed).toBe(true);
    expect(result.nextMemory).not.toContain("Fact alpha");
    expect(result.archiveContent).toContain("# Memory Archive");
    expect(result.archiveContent).toContain("## 2027-01-01");
    expect(result.archiveContent).toContain(raw(0));
    expect(result.archiveContent).not.toContain("Fact beta");
  });

  it("keeps the lines a merge drops and leaves the kept line in MEMORY.md", () => {
    const result = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      ops: [{ op: "merge", lines: [ref(0), ref(1)], keep: ref(0) }],
    });
    expect(result.changed).toBe(true);
    expect(result.nextMemory).toContain(raw(0));
    expect(result.nextMemory).not.toContain(raw(1));
    expect(result.archiveContent).toContain("# Memory Archive");
    expect(result.archiveContent).toContain(raw(1));
    expect(result.archiveContent).not.toContain(raw(0));
  });

  it("appends under today's heading after what the archive already held", () => {
    const existing = "# Memory Archive\n\n## 2026-12-01\n\n- 2026-12-01 08:00 Fact omega\n";
    const result = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      archiveContent: existing,
      ops: [{ op: "retire", line: ref(2), reason: "done" }],
    });
    expect(result.archiveContent?.startsWith(existing.trimEnd())).toBe(true);
    expect(result.archiveContent).toContain("## 2027-01-01");
    expect(result.archiveContent).toContain(raw(2));
    expect(result.archiveContent).toContain("Fact omega");
  });

  it("writes nothing twice, so a repeated op leaves archive.md alone", () => {
    const first = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      ops: [{ op: "retire", line: ref(0), reason: "stale" }],
    });
    expect(first.archiveContent).not.toBeNull();
    const repeated = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      archiveContent: first.archiveContent ?? "",
      ops: [{ op: "retire", line: ref(0), reason: "stale" }],
    });
    expect(repeated.changed).toBe(true);
    expect(repeated.archiveContent).toBeNull();
  });

  it("leaves archive.md alone when only a demote runs", () => {
    const result = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      ops: [{ op: "demote", lines: [ref(3), ref(4)], topic: "release-steps" }],
    });
    expect(result.archiveContent).toBeNull();
    expect(result.demotedFiles["release-steps"]).toContain(raw(3));
    expect(result.demotedFiles["release-steps"]).toContain(raw(4));
  });
});
