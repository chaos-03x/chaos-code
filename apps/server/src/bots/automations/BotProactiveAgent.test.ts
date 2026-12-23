import { describe, expect, it } from "@effect/vitest";

import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotLookAroundPrompt from "./botLookAroundPrompt.ts";
import * as BotMemoryTidyUpOps from "./botMemoryTidyUpOps.ts";

const history = (
  input?: Partial<BotLookAroundPrompt.LookAroundHistory>,
): BotLookAroundPrompt.LookAroundHistory => ({
  open: input?.open ?? [],
  started: input?.started ?? [],
  dismissed: input?.dismissed ?? [],
});

describe("Bot look-around prompt", () => {
  it("opens with the Orca opening, asks for bot_suggest and ends on NO_REPLY", () => {
    const prompt = BotLookAroundPrompt.lookAroundPrompt({
      focus: "reviews waiting on me",
      history: history(),
    });
    expect(prompt.startsWith(BotLookAroundPrompt.LOOK_AROUND_PROMPT_OPENING)).toBe(true);
    expect(prompt).toContain("Look for: reviews waiting on me");
    expect(prompt).toContain("This run only reads");
    expect(prompt).toContain("Do not edit MEMORY.md");
    expect(prompt).toContain("call `bot_suggest`");
    expect(prompt).toContain(`At most ${BotLookAroundPrompt.SUGGESTION_LIMITS.perRun} suggestions`);
    expect(prompt).toContain("NO_REPLY");
    expect(prompt).not.toContain("Still listed");
  });

  it("feeds observed open threads and open/started/dismissed history into the prompt", () => {
    const prompt = BotLookAroundPrompt.lookAroundPrompt({
      focus: "",
      history: history({
        open: [{ title: "Review PR #12", link: "https://github.com/o/r/pull/12" }],
        started: [{ title: "Fix CI on main" }],
        dismissed: [{ title: "Tidy stale branches" }],
      }),
      observedThreads: [
        {
          threadId: "thread-1",
          title: "Release notes draft",
          summary: "Waiting on owner review",
          updatedAt: "2027-01-01T09:00:00.000Z",
        },
      ],
    });
    expect(prompt).toContain("Anything waiting on your owner");
    expect(prompt).toContain("Threads open in other projects right now");
    expect(prompt).toContain("Release notes draft (last active 2027-01-01T09:00:00.000Z)");
    expect(prompt).toContain("Waiting on owner review");
    expect(prompt).toContain("Still listed");
    expect(prompt).toContain("- Review PR #12 (https://github.com/o/r/pull/12)");
    expect(prompt).toContain("They already started these recently");
    expect(prompt).toContain("- Fix CI on main");
    expect(prompt).toContain("They dismissed these");
    expect(prompt).toContain("- Tidy stale branches");
  });

  it("keeps the read-only tool policy and refuses mutating MCP tools", () => {
    expect(BotLookAroundPrompt.LOOK_AROUND_REFUSAL).toBe(
      "Looking around can only read. Suggest this as a next step instead.",
    );
    expect(BotLookAroundPrompt.LOOK_AROUND_DISALLOWED_TOOLS).toContain("Write");
    expect(BotLookAroundPrompt.LOOK_AROUND_DISALLOWED_TOOLS).toContain("Edit");
    const allow = (tool: string, input: unknown = {}) =>
      BotAutomationService.lookAroundToolDecision(tool, input).decision;
    expect(allow("Read")).toBe("allow");
    expect(allow("Grep")).toBe("allow");
    expect(allow("Bash", { command: "git status" })).toBe("allow");
    expect(allow("Bash", { command: "gh pr view 1" })).toBe("allow");
    expect(allow("Bash", { command: "git push origin main" })).toBe("deny");
    expect(allow("Bash", { command: "gh pr merge 1" })).toBe("deny");
    expect(allow("Write")).toBe("deny");
    expect(BotLookAroundPrompt.lookAroundMcpToolDecision("bot_suggest").decision).toBe("allow");
    expect(BotLookAroundPrompt.lookAroundMcpToolDecision("bot_memory_read").decision).toBe("allow");
    const denied = BotLookAroundPrompt.lookAroundMcpToolDecision("bot_memory_write");
    expect(denied).toEqual({
      decision: "deny",
      reason: "Looking around can only read. Suggest this as a next step instead.",
    });
  });

  it("refuses secrets in suggestion text and credential-shaped links", () => {
    expect(BotLookAroundPrompt.containsSecretLike("use ghp_abcdefghijklmnopqrstuvwxyz123456")).toBe(
      true,
    );
    expect(BotLookAroundPrompt.containsSecretLike("review the open pull request")).toBe(false);
    expect(
      BotLookAroundPrompt.linkCarriesCredential("https://github.com/o/r/pull/1?access_token=abc"),
    ).toBe(true);
    expect(BotLookAroundPrompt.linkCarriesCredential("https://github.com/o/r/pull/1")).toBe(false);
    expect(BotLookAroundPrompt.linkCarriesCredential("not a link")).toBe(true);
    expect(
      BotLookAroundPrompt.suggestionKey({
        title: "  Review   PR #1 ",
        link: "https://github.com/o/r/pull/1/",
      }),
    ).toBe("link:https://github.com/o/r/pull/1");
    expect(BotLookAroundPrompt.suggestionKey({ title: "Review PR #1" })).toBe("title:review pr #1");
  });
});

describe("Bot memory tidy-up ops", () => {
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
    "- Always ask before merging a pull request",
    "- Prefers: short status replies",
    "- Fact without a date stays",
  ].join("\n");

  it("numbers lines as L<n>#<4hex> refs deterministically", () => {
    const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
    expect(snapshot).toHaveLength(11);
    expect(snapshot[0]?.ref).toMatch(/^L1#[0-9a-f]{4}$/);
    expect(snapshot[1]?.ref).toMatch(/^L2#[0-9a-f]{4}$/);
    expect(snapshot[0]?.ref).toBe(BotMemoryTidyUpOps.memorySnapshot(memory)[0]?.ref);
    expect(snapshot[0]?.ref).not.toBe(snapshot[1]?.ref);
    const text = BotMemoryTidyUpOps.memorySnapshotText(snapshot, (line) =>
      BotMemoryTidyUpOps.isProtectedMemoryLine(line.fact.text),
    );
    expect(text).toContain("Fact alpha");
    expect(text).toContain("[keep: your owner's decision]");
    expect(BotMemoryTidyUpOps.isProtectedMemoryLine("Always ask before merging")).toBe(true);
    expect(BotMemoryTidyUpOps.isProtectedMemoryLine("Prefers: short replies")).toBe(true);
    expect(BotMemoryTidyUpOps.isProtectedMemoryLine("Fact alpha")).toBe(false);
  });

  it("reads only one JSON ops array, [] and MEMORY.md unchanged", () => {
    expect(BotMemoryTidyUpOps.parseTidyUpOpsReply("[]")).toEqual([]);
    expect(BotMemoryTidyUpOps.parseTidyUpOpsReply("MEMORY.md unchanged")).toEqual([]);
    const op = { op: "retire", line: "L1#abcd", reason: "stale" };
    expect(
      BotMemoryTidyUpOps.parseTidyUpOpsReply(`Here:\n\`\`\`json\n${JSON.stringify([op])}\n\`\`\``),
    ).toEqual([op]);
    expect(BotMemoryTidyUpOps.parseTidyUpOpsReply(`no array here`)).toBeNull();
    expect(BotMemoryTidyUpOps.parseTidyUpOpsReply("[1, 2]")).toBeNull();
    expect(
      BotMemoryTidyUpOps.parseTidyUpOpsReply(`[${JSON.stringify(op)}] and [${JSON.stringify(op)}]`),
    ).toBeNull();
  });

  it("merges, retires and demotes by ref while protecting owner lines, loss cap and secrets", () => {
    const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
    const ref = (index: number): string => snapshot[index]!.ref;
    const ownerLine = snapshot.find((line) => line.raw.includes("Always ask"))!;
    const secretMemory = `${memory}\n- 2026-12-02 10:00 Deploy key is ghp_abcdefghijklmnopqrstuvwxyz123456`;
    const secretSnapshot = BotMemoryTidyUpOps.memorySnapshot(secretMemory);
    const secretLine = secretSnapshot[secretSnapshot.length - 1]!;

    // Owner decisions and undated lines are never retired or demoted.
    const ownerAttempt = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      { op: "retire", line: ownerLine.ref, reason: "stale" },
    ]);
    expect(ownerAttempt.plan.removed).toHaveLength(0);
    expect(ownerAttempt.skipped[0]).toContain("only your owner changes");

    // A line marked as the owner deciding is skipped as the guard working, not a failure.
    const exemptAttempt = BotMemoryTidyUpOps.checkTidyUpOps(
      memory,
      [{ op: "retire", line: ref(0), reason: "stale" }],
      (text) => text.includes("Fact alpha"),
    );
    expect(exemptAttempt.plan.removed).toHaveLength(0);
    expect(exemptAttempt.skipped[0]).toContain("owner's decision");

    // Hallucinated or stale refs are skipped.
    const stale = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      { op: "retire", line: "L99#ffff", reason: "stale" },
    ]);
    expect(stale.plan.removed).toHaveLength(0);
    expect(stale.skipped[0]).toContain("no longer has");

    // Merge keeps one line word for word and removes the duplicate.
    const merged = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      { op: "merge", lines: [ref(0), ref(1)], keep: ref(0) },
    ]);
    expect(merged.skipped).toEqual([]);
    expect(merged.plan.removed.map((line) => line.raw)).toEqual([snapshot[1]!.raw]);

    // A secret-looking line is never moved.
    const secretAttempt = BotMemoryTidyUpOps.checkTidyUpOps(secretMemory, [
      { op: "demote", lines: [secretLine.ref], topic: "deploys" },
    ]);
    expect(secretAttempt.plan.removed).toHaveLength(0);
    expect(secretAttempt.skipped[0]).toContain("looks like a secret");

    // merge/retire are capped at 25% of the snapshot; demote is not.
    const overCap = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      { op: "retire", line: ref(0), reason: "stale" },
      { op: "retire", line: ref(1), reason: "stale" },
      { op: "retire", line: ref(2), reason: "stale" },
      { op: "retire", line: ref(3), reason: "stale" },
    ]);
    expect(overCap.plan.removed).toHaveLength(
      Math.max(1, Math.floor(snapshot.length * BotMemoryTidyUpOps.TIDY_UP_OPS_MAX_LOSS)),
    );
    expect(
      overCap.skipped.some((reason) => reason.includes("more lines than one tidy-up may")),
    ).toBe(true);

    const demote = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      {
        op: "demote",
        lines: [ref(4), ref(5), ref(6), ref(7)],
        topic: "release-steps",
      },
    ]);
    expect(demote.skipped).toEqual([]);
    expect(demote.plan.removed).toHaveLength(4);
    expect([...(demote.plan.topics.get("release-steps") ?? [])]).toEqual([
      snapshot[4]!.raw,
      snapshot[5]!.raw,
      snapshot[6]!.raw,
      snapshot[7]!.raw,
    ]);
    expect(demote.plan.topics.get("archive")).toBeUndefined();
    const badTopic = BotMemoryTidyUpOps.checkTidyUpOps(memory, [
      { op: "demote", lines: [ref(4)], topic: "Not A Topic" },
    ]);
    expect(badTopic.plan.removed).toHaveLength(0);
  });

  it("applies ops to MEMORY.md and returns the topic files to write first", () => {
    const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
    const result = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-01",
      topicFiles: {},
      ops: [
        { op: "retire", line: snapshot[0]!.ref, reason: "stale" },
        { op: "merge", lines: [snapshot[1]!.ref, snapshot[2]!.ref], keep: snapshot[1]!.ref },
        { op: "demote", lines: [snapshot[4]!.ref], topic: "release-steps" },
        { op: "retire", line: "L99#ffff", reason: "stale" },
      ],
    });
    expect(result.changed).toBe(true);
    expect(result.nextMemory).not.toContain("Fact alpha");
    expect(result.nextMemory).not.toContain("Fact gamma");
    expect(result.nextMemory).not.toContain("Fact epsilon");
    expect(result.nextMemory).toContain("Fact beta");
    expect(result.appliedCount).toBe(3);
    expect(result.skippedReasons).toHaveLength(1);
    expect(result.demotedFiles["release-steps"]).toContain("# Release Steps");
    expect(result.demotedFiles["release-steps"]).toContain("## 2027-01-01");
    expect(result.demotedFiles["release-steps"]).toContain("Fact epsilon");

    const appended = BotMemoryTidyUpOps.applyTidyUpOps({
      memory,
      today: "2027-01-02",
      topicFiles: { "release-steps": result.demotedFiles["release-steps"]! },
      ops: [{ op: "demote", lines: [snapshot[4]!.ref], topic: "release-steps" }],
    });
    expect(appended.demotedFiles["release-steps"]).toBeUndefined();
  });

  it("builds a tool-free tidy-up prompt on the numbered snapshot", () => {
    const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
    const prompt = BotMemoryTidyUpOps.tidyUpOpsPrompt({
      snapshot,
      files: [{ name: "release-steps", text: "# Release Steps\nsteps" }],
      chats: [{ title: "Home", lines: [{ by: "owner", text: "Retire old facts" }] }],
    });
    expect(prompt.startsWith(BotMemoryTidyUpOps.TIDY_UP_PROMPT_OPENING)).toBe(true);
    expect(prompt).toContain("You have no tools in this run");
    expect(prompt).toContain("Reply [] if nothing should change");
    expect(prompt).toContain(snapshot[0]!.ref);
    expect(prompt).toContain("## memory/release-steps.md");
    expect(prompt).toContain("Owner: Retire old facts");
    expect(prompt).toContain('"op":"merge"');
    expect(prompt).toContain("At most 25% of the lines may leave");
  });
});
