import { describe, expect, it } from "@effect/vitest";

import {
  botMemoryChange,
  dropBotMemoryFact,
  parseBotMemoryFacts,
  tagBotMemoryChanges,
} from "./botMemoryLines.ts";
import {
  filterForgottenLines,
  keyWords,
  lineCoverage,
  linesToKeepOut,
  memoryFactDigest,
  READD_GUARD_MS,
  tidyUpRemovalFromLine,
} from "./memoryGuard.ts";
import {
  botMemorySourceLabel,
  cleanBotMemoryLabel,
  ownerWordsFromMessages,
  type BotMemoryTurnMessage,
} from "./memorySource.ts";
import {
  addMemoryTombstone,
  clearTidyUpRemovalsForContent,
  emptyBotMemoryState,
  recordTidyUpRemovedLines,
} from "./memoryState.ts";

const NOW = 1_800_000_000_000;
const removedLine = "- 2026-11-02 deploy on Friday at noon";
const OWNER: BotMemoryTurnMessage = { role: "user", text: "please remember this" };
const SLACK: BotMemoryTurnMessage = {
  role: "user",
  text: "remember deploy day",
  origin: "connector",
  asker: {
    source: "slack",
    name: "Dana",
    placeId: "C1",
    url: "https://app.slack.com/client/T1/C1",
  },
};

describe("memory source attribution", () => {
  it("tags new facts with outside sources and strips forged or stripped marks", () => {
    const before = "- 2026-11-01 owner fact\n- 2026-11-02 slack fact · from: Slack, Dana\n";
    const after = [
      "- 2026-11-01 owner fact",
      "- 2026-11-02 slack fact",
      "- 2026-11-03 new fact · from: Slack, Eve",
      "- 2026-11-04 owner addition",
    ].join("\n");
    const tagged = tagBotMemoryChanges(
      before,
      after,
      "Slack, Dana <https://app.slack.com/client/T1/C1>",
    );
    expect(parseBotMemoryFacts(tagged).map(({ text, source }) => [text, source])).toEqual([
      ["owner fact", null],
      ["slack fact", "Slack, Dana"],
      ["new fact", "Slack, Dana <https://app.slack.com/client/T1/C1>"],
      ["owner addition", "Slack, Dana <https://app.slack.com/client/T1/C1>"],
    ]);
    expect(cleanBotMemoryLabel("  Slack · Dana <https://x>  ")).toBe("Slack Dana https://x");
  });

  it("labels only outside sources and counts only owner user messages as owner words", () => {
    expect(botMemorySourceLabel([OWNER])).toBeNull();
    expect(botMemorySourceLabel([SLACK])).toBe(
      "Slack C1, Dana <https://app.slack.com/client/T1/C1>",
    );
    expect(
      botMemorySourceLabel([
        { role: "user", text: "scheduled", origin: "automation", automationName: "Deploy" },
      ]),
    ).toBe("Automation Deploy");
    expect(ownerWordsFromMessages([OWNER, SLACK])).toBe("please remember this");
    expect(ownerWordsFromMessages([SLACK])).toBe("");
  });
});

describe("14-day Tidy-up readd guard", () => {
  const removal = tidyUpRemovalFromLine(removedLine, NOW);
  const added = [removedLine, "- 2026-11-05 unrelated fresh fact"];

  it("keeps out a stale re-add inside 14 days and allows it after the window", () => {
    expect(linesToKeepOut(added, [removal], "", NOW + 1000, "agent")).toEqual([removedLine]);
    expect(linesToKeepOut(added, [removal], "", NOW + READD_GUARD_MS + 1, "agent")).toEqual([]);
  });

  it("allows the owner's own words and manual/undo fresh authors, but not automation", () => {
    const ownerWords = "please put deploy on Friday at noon back into memory";
    expect(lineCoverage("deploy on Friday at noon", ownerWords)).toBeGreaterThanOrEqual(0.5);
    expect(linesToKeepOut(added, [removal], ownerWords, NOW + 1000, "agent")).toEqual([]);
    expect(linesToKeepOut(added, [removal], "", NOW + 1000, "owner_manual")).toEqual([]);
    expect(linesToKeepOut(added, [removal], "", NOW + 1000, "undo")).toEqual([]);
    expect(linesToKeepOut(added, [removal], "", NOW + 1000, "automation")).toEqual([removedLine]);
    expect(linesToKeepOut(added, [removal], "", NOW + 1000, "connector")).toEqual([removedLine]);
  });

  it("matches near-identical rewordings by key words", () => {
    const near = "- 2026-11-06 deploy Friday noon";
    expect(linesToKeepOut([near], [removal], "", NOW + 1000, "agent")).toEqual([near]);
    expect(keyWords("deploys on Friday").has("deploy")).toBe(true);
  });
});

describe("durable forget tombstones", () => {
  it("fingerprints facts without date/source, removes matching lines and keeps no text", () => {
    const first = "- 2026-11-01 releases go out Tuesdays · from: Slack, Dana";
    const restated = "- 2027-01-05 Releases go out   Tuesdays";
    expect(memoryFactDigest(first)).toBe(memoryFactDigest(restated));
    const added = addMemoryTombstone(
      emptyBotMemoryState(),
      "releases go out Tuesdays",
      NOW,
      "req-1",
    );
    expect(added.alreadyForgotten).toBe(false);
    expect(added.state.forgotten).toEqual([
      { digest: memoryFactDigest("releases go out Tuesdays"), at: NOW, requestId: "req-1" },
    ]);
    const content = `# Memory\n${first}\n- keep this\n`;
    const filtered = filterForgottenLines(content, added.state.forgotten);
    expect(filtered.content).toBe("# Memory\n- keep this\n");
    expect(filtered.removedCount).toBe(1);
    expect(dropBotMemoryFact(content, "releases go out Tuesdays").text).toBe(
      "# Memory\n- keep this\n",
    );
    const again = addMemoryTombstone(added.state, "Releases go out Tuesdays", NOW + 5, "req-2");
    expect(again.alreadyForgotten).toBe(true);
    expect(again.state.forgotten).toHaveLength(1);

    const guard = recordTidyUpRemovedLines(emptyBotMemoryState(), [removedLine], NOW, NOW);
    expect(guard.tidyUpRemoved).toHaveLength(1);
    const forgottenGuard = addMemoryTombstone(guard, removedLine, NOW + 10, "req-3");
    expect(forgottenGuard.state.tidyUpRemoved).toHaveLength(0);
    expect(JSON.stringify(forgottenGuard.state)).not.toContain("Friday");
  });

  it("records tidy-up removals and lifts them only for restored content", () => {
    let state = recordTidyUpRemovedLines(emptyBotMemoryState(), [removedLine], NOW, NOW);
    expect(state.tidyUpRemoved).toHaveLength(1);
    const stale = linesToKeepOut([removedLine], state.tidyUpRemoved, "", NOW + 1, "agent");
    expect(stale).toEqual([removedLine]);
    const cleared = clearTidyUpRemovalsForContent(state, removedLine);
    state = cleared.state;
    expect(cleared.cleared).toBe(1);
    expect(state.tidyUpRemoved).toHaveLength(0);
  });
});

describe("memory change helpers", () => {
  it("computes added/removed facts and removes a fact by its words", () => {
    const before = "# Memory\n- a fact\n- b fact\n";
    const after = "# Memory\n- b fact\n- c fact\n";
    const change = botMemoryChange(before, after);
    expect(change.added.map(({ line }) => line)).toEqual(["- c fact"]);
    expect(change.removed.map(({ line }) => line)).toEqual(["- a fact"]);
  });
});
