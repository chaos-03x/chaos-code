import { describe, expect, it } from "vite-plus/test";

import {
  createBotGroupMentionDraft,
  detectBotGroupMentionTrigger,
  filterAndRankBotGroupMentionCandidates,
  filterBotGroupMentionCandidates,
  insertBotGroupMentionToken,
  rankBotGroupMentionCandidates,
  selectBotGroupMentionToken,
  trackBotGroupMentionDraft,
  type BotGroupMentionSearchCandidate,
} from "./botGroupMentionComposer.ts";

const candidate = (
  overrides: Partial<BotGroupMentionSearchCandidate> & {
    readonly name: string;
  },
): BotGroupMentionSearchCandidate => ({
  mentionKey: `@${overrides.name}`,
  mentionLabel: `@${overrides.name}`,
  machineLabel: "Studio Mac",
  ...overrides,
});

describe("detectBotGroupMentionTrigger", () => {
  it("finds the @ token at a collapsed caret and keeps the query range", () => {
    expect(detectBotGroupMentionTrigger("Check @ then", 7)).toEqual({
      query: "",
      rangeStart: 6,
      rangeEnd: 7,
    });
    expect(detectBotGroupMentionTrigger("Check @Be then", 9)).toEqual({
      query: "Be",
      rangeStart: 6,
      rangeEnd: 9,
    });
    expect(detectBotGroupMentionTrigger("Hi @Al there", 6)).toEqual({
      query: "Al",
      rangeStart: 3,
      rangeEnd: 6,
    });
  });

  it("only opens for typed @ tokens, not emails, prose spaces, or mid-word carets", () => {
    expect(detectBotGroupMentionTrigger("alice@example.com", 7)).toBeNull();
    expect(detectBotGroupMentionTrigger("Check @ then", 15)).toBeNull();
    expect(detectBotGroupMentionTrigger("Hello @ ", 8)).toBeNull();
    expect(detectBotGroupMentionTrigger("Hello @Al there", 12)).toBeNull();
    expect(detectBotGroupMentionTrigger("Hello @Al", 0)).toBeNull();
    expect(detectBotGroupMentionTrigger("Hello @Al", 5)).toBeNull();
    expect(detectBotGroupMentionTrigger("(@Al", 4)).toEqual({
      query: "Al",
      rangeStart: 1,
      rangeEnd: 4,
    });
    expect(detectBotGroupMentionTrigger("请@Be", 4)).toEqual({
      query: "Be",
      rangeStart: 1,
      rangeEnd: 4,
    });
    expect(detectBotGroupMentionTrigger("é@Be", 4)).toEqual({
      query: "Be",
      rangeStart: 1,
      rangeEnd: 4,
    });
    expect(detectBotGroupMentionTrigger("/@Be", 4)).toEqual({
      query: "Be",
      rangeStart: 1,
      rangeEnd: 4,
    });
    expect(detectBotGroupMentionTrigger("#@Be", 4)).toEqual({
      query: "Be",
      rangeStart: 1,
      rangeEnd: 4,
    });
  });

  it("continues a multi-word search across spaces without reopening after @ prose", () => {
    expect(detectBotGroupMentionTrigger("Check @Alpha Bot", 16)).toEqual({
      query: "Alpha Bot",
      rangeStart: 6,
      rangeEnd: 16,
    });
    expect(detectBotGroupMentionTrigger("Check @ Alpha", 14)).toBeNull();
    expect(detectBotGroupMentionTrigger("Check @Alpha Bot, then", 16)).toEqual({
      query: "Alpha Bot",
      rangeStart: 6,
      rangeEnd: 16,
    });
  });
});

describe("bot group mention search", () => {
  const candidates = [
    candidate({
      name: "Éclair",
      mentionKey: "@eclair",
      mentionLabel: "@Éclair",
      machineLabel: "München",
    }),
    candidate({ name: "Echo", mentionKey: "@echo", mentionLabel: "@Echo" }),
    candidate({ name: "Alpha", mentionKey: "@alpha", mentionLabel: "@Alpha" }),
    candidate({ name: "Alpine", mentionKey: "@remote:mac:alpine", mentionLabel: "@Alpine" }),
  ];

  it("normalizes case and diacritics across labels, names, keys and machines", () => {
    expect(
      filterBotGroupMentionCandidates(candidates, "ECLAIR").map((entry) => entry.name),
    ).toEqual(["Éclair"]);
    expect(
      filterBotGroupMentionCandidates(candidates, "eCLaiR").map((entry) => entry.name),
    ).toEqual(["Éclair"]);
    expect(
      filterBotGroupMentionCandidates(candidates, "munchen").map((entry) => entry.name),
    ).toEqual(["Éclair"]);
    expect(
      filterBotGroupMentionCandidates(candidates, "remote").map((entry) => entry.name),
    ).toEqual(["Alpine"]);
  });

  it("ranks prefixes first and preserves roster order for ties", () => {
    expect(rankBotGroupMentionCandidates(candidates, "al").map((entry) => entry.name)).toEqual([
      "Alpha",
      "Alpine",
      "Éclair",
      "Echo",
    ]);
    const tieCandidates = [
      candidate({ name: "Zulu", mentionKey: "@z", machineLabel: "Alpha host" }),
      candidate({ name: "Beta", mentionKey: "@b", machineLabel: "Zulu host" }),
      candidate({ name: "Alpha", mentionKey: "@a" }),
      candidate({ name: "Alpine", mentionKey: "@p" }),
    ];
    expect(
      filterAndRankBotGroupMentionCandidates(tieCandidates, "a").map((entry) => entry.name),
    ).toEqual(["Alpha", "Alpine", "Zulu", "Beta"]);
    expect(
      filterAndRankBotGroupMentionCandidates(candidates, "").map((entry) => entry.name),
    ).toEqual(["Éclair", "Echo", "Alpha", "Alpine"]);
  });
});

describe("insertBotGroupMentionToken", () => {
  const trigger = { query: "Be", rangeStart: 6, rangeEnd: 9 };

  it("adds one trailing space at the end of the draft", () => {
    expect(insertBotGroupMentionToken("Check @Be", trigger, "@Beta")).toEqual({
      text: "Check @Beta ",
      cursor: 12,
    });
  });

  it("retains a suffix and reuses its leading space without doubling it", () => {
    expect(insertBotGroupMentionToken("Check @Be then", trigger, "@Beta")).toEqual({
      text: "Check @Beta then",
      cursor: 12,
    });
    expect(insertBotGroupMentionToken("Check @Be\tthen", trigger, "@Beta")).toEqual({
      text: "Check @Beta\tthen",
      cursor: 12,
    });
  });

  it("keeps punctuation immediately after the inserted mention", () => {
    expect(insertBotGroupMentionToken("Check @Be, then", trigger, "@Beta")).toEqual({
      text: "Check @Beta, then",
      cursor: 11,
    });
  });

  it("separates a boundary-breaking suffix while keeping it and placing the caret before it", () => {
    expect(
      insertBotGroupMentionToken(
        "Ping @Be(wait)",
        { query: "Be", rangeStart: 5, rangeEnd: 8 },
        "@Beta",
      ),
    ).toEqual({
      text: "Ping @Beta (wait)",
      cursor: 11,
    });
    expect(
      insertBotGroupMentionToken(
        'Ping @Be"quoted"',
        { query: "Be", rangeStart: 5, rangeEnd: 8 },
        "@Beta",
      ),
    ).toEqual({
      text: 'Ping @Beta "quoted"',
      cursor: 11,
    });
    expect(
      insertBotGroupMentionToken(
        "Ping @Be.then",
        { query: "Be", rangeStart: 5, rangeEnd: 8 },
        "@Beta",
      ),
    ).toEqual({
      text: "Ping @Beta .then",
      cursor: 11,
    });
  });

  it("separates a prefix the server would skip while keeping it and computing the real token range", () => {
    for (const prefix of ["请", "é", "/", "#", "="]) {
      const inserted = insertBotGroupMentionToken(
        `${prefix}@Be`,
        { query: "Be", rangeStart: prefix.length, rangeEnd: prefix.length + 3 },
        "@Beta",
      );
      expect(inserted, prefix).toEqual({
        text: `${prefix} @Beta `,
        cursor: prefix.length + 1 + "@Beta ".length,
      });
    }

    expect(
      insertBotGroupMentionToken("请(@Be", { query: "Be", rangeStart: 2, rangeEnd: 5 }, "@Beta"),
    ).toEqual({
      text: "请(@Beta ",
      cursor: 8,
    });

    expect(
      insertBotGroupMentionToken(
        "请 (@Be then",
        { query: "Be", rangeStart: 3, rangeEnd: 6 },
        "@Beta",
      ),
    ).toEqual({
      text: "请 (@Beta then",
      cursor: 9,
    });

    expect(
      selectBotGroupMentionToken({
        draft: createBotGroupMentionDraft("请@Be"),
        trigger: { query: "Be", rangeStart: 1, rangeEnd: 4 },
        token: "@Beta",
      }),
    ).toEqual({
      draft: {
        text: "请 @Beta ",
        commits: [{ start: 2, end: 7 }],
      },
      cursor: 8,
    });

    expect(
      selectBotGroupMentionToken({
        draft: createBotGroupMentionDraft("请@Be(ops)"),
        trigger: { query: "Be", rangeStart: 1, rangeEnd: 4 },
        token: "@Beta",
      }),
    ).toEqual({
      draft: {
        text: "请 @Beta (ops)",
        commits: [{ start: 2, end: 7 }],
      },
      cursor: 8,
    });
  });

  it("separates suffixes that break the shared mention boundary while preserving them", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["(wait)", "Ping @Beta (wait)"],
      ['"quoted"', 'Ping @Beta "quoted"'],
      [".then", "Ping @Beta .then"],
      ["]", "Ping @Beta ]"],
      ["@other", "Ping @Beta @other"],
      ["_tail", "Ping @Beta _tail"],
      ["中文", "Ping @Beta中文"],
      [", then", "Ping @Beta, then"],
      [". end", "Ping @Beta. end"],
    ];
    for (const [suffix, expected] of cases) {
      const inserted = insertBotGroupMentionToken(
        `Ping @Be${suffix}`,
        { query: "Be", rangeStart: 5, rangeEnd: 8 },
        "@Beta",
      );
      expect(inserted.text, suffix).toBe(expected);
      expect(inserted.text.endsWith(suffix), suffix).toBe(true);
    }
  });
});

describe("picker-committed bot group mentions", () => {
  const beta = candidate({
    name: "Beta",
    mentionKey: "@Beta",
    mentionLabel: "@Beta",
    handle: "Beta",
    botId: "bot-2",
    machineLabel: "Studio Mac",
  });

  const selectMention = (
    draft: ReturnType<typeof createBotGroupMentionDraft>,
    token: string,
    cursor = draft.text.length,
  ) => {
    const trigger = detectBotGroupMentionTrigger(draft.text, cursor, draft.commits);
    expect(trigger, `expected an open trigger in ${JSON.stringify(draft.text)}`).not.toBeNull();
    return selectBotGroupMentionToken({ draft, trigger: trigger!, token });
  };

  it("keeps a chosen mention protected across prose and caret moves while a new @ opens", () => {
    const selected = selectMention(createBotGroupMentionDraft("Please @Be"), "@Beta");
    expect(selected).toEqual({
      draft: {
        text: "Please @Beta ",
        commits: [{ start: 7, end: 12 }],
      },
      cursor: 13,
    });
    expect(
      detectBotGroupMentionTrigger(selected.draft.text, selected.cursor, selected.draft.commits),
    ).toBeNull();

    const prose = trackBotGroupMentionDraft(selected.draft, "Please @Beta bot-2");
    expect(prose.commits).toEqual(selected.draft.commits);
    // Without commit protection the shared filter matches the member's handle + id metadata.
    expect(filterAndRankBotGroupMentionCandidates([beta], "Beta bot-2")).toHaveLength(1);
    expect(detectBotGroupMentionTrigger(prose.text, prose.text.length)).toEqual({
      query: "Beta bot-2",
      rangeStart: 7,
      rangeEnd: prose.text.length,
    });
    expect(detectBotGroupMentionTrigger(prose.text, prose.text.length, prose.commits)).toBeNull();
    expect(detectBotGroupMentionTrigger(prose.text, 12, prose.commits)).toBeNull();

    const secondQuery = trackBotGroupMentionDraft(prose, `${prose.text} @`);
    expect(secondQuery.commits).toEqual(prose.commits);
    expect(
      detectBotGroupMentionTrigger(secondQuery.text, secondQuery.text.length, secondQuery.commits),
    ).toEqual({
      query: "",
      rangeStart: secondQuery.text.length - 1,
      rangeEnd: secondQuery.text.length,
    });
  });

  it("shifts with surrounding edits but drops protection once the token itself changes or disappears", () => {
    const selected = selectMention(createBotGroupMentionDraft("Check @Be then"), "@Beta", 9);
    expect(selected.draft.commits).toEqual([{ start: 6, end: 11 }]);

    const before = trackBotGroupMentionDraft(selected.draft, "Please Check @Beta then");
    expect(before.commits).toEqual([{ start: 13, end: 18 }]);
    expect(detectBotGroupMentionTrigger(before.text, 18, before.commits)).toBeNull();

    const after = trackBotGroupMentionDraft(selected.draft, "Check @Beta now then");
    expect(after.commits).toEqual([{ start: 6, end: 11 }]);
    expect(detectBotGroupMentionTrigger(after.text, 11)).toEqual({
      query: "Beta",
      rangeStart: 6,
      rangeEnd: 11,
    });
    expect(detectBotGroupMentionTrigger(after.text, 11, after.commits)).toBeNull();

    const edited = trackBotGroupMentionDraft(selected.draft, "Check @Bet then");
    expect(edited.commits).toEqual([]);
    expect(detectBotGroupMentionTrigger(edited.text, 10, edited.commits)).toEqual({
      query: "Bet",
      rangeStart: 6,
      rangeEnd: 10,
    });

    const deleted = trackBotGroupMentionDraft(selected.draft, "Check @ then");
    expect(deleted.commits).toEqual([]);
    expect(detectBotGroupMentionTrigger(deleted.text, 7, deleted.commits)).toEqual({
      query: "",
      rangeStart: 6,
      rangeEnd: 7,
    });
  });

  it("keeps earlier selections protected while a second mention is chosen and prose is edited between them", () => {
    const first = selectMention(createBotGroupMentionDraft("Check @Be"), "@Beta");
    const secondQuery = trackBotGroupMentionDraft(first.draft, "Check @Beta and @Al");
    const second = selectMention(secondQuery, "@Alpha");
    expect(second.draft.text).toBe("Check @Beta and @Alpha ");
    expect(second.draft.commits).toEqual([
      { start: 6, end: 11 },
      { start: 16, end: 22 },
    ]);
    expect(
      detectBotGroupMentionTrigger(second.draft.text, second.cursor, second.draft.commits),
    ).toBeNull();

    const edited = trackBotGroupMentionDraft(second.draft, "Check @Beta please and @Alpha ");
    expect(edited.commits).toEqual([
      { start: 6, end: 11 },
      { start: 23, end: 29 },
    ]);
    expect(
      detectBotGroupMentionTrigger(edited.text, edited.text.length, edited.commits),
    ).toBeNull();
    expect(detectBotGroupMentionTrigger(edited.text, 11, edited.commits)).toBeNull();
    expect(detectBotGroupMentionTrigger(edited.text, 29, edited.commits)).toBeNull();

    const thirdQuery = trackBotGroupMentionDraft(edited, `${edited.text}@`);
    expect(thirdQuery.commits).toEqual(edited.commits);
    expect(
      detectBotGroupMentionTrigger(thirdQuery.text, thirdQuery.text.length, thirdQuery.commits),
    ).toEqual({
      query: "",
      rangeStart: thirdQuery.text.length - 1,
      rangeEnd: thirdQuery.text.length,
    });
  });

  it("does not carry commit protection into a freshly created draft with the same text", () => {
    const fresh = createBotGroupMentionDraft("Please @Beta bot-2");
    expect(fresh.commits).toEqual([]);
    expect(detectBotGroupMentionTrigger(fresh.text, fresh.text.length, fresh.commits)).toEqual({
      query: "Beta bot-2",
      rangeStart: 7,
      rangeEnd: fresh.text.length,
    });
  });
});
