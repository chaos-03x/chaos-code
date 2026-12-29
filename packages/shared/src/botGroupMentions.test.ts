import { describe, expect, it } from "vite-plus/test";

import {
  BOT_GROUP_MENTION_END,
  BOT_GROUP_MENTION_GLUED_END,
  BOT_GROUP_REPLY_MENTION_END,
  keepsBotGroupMentionBoundary,
  keepsBotGroupMentionStartBoundary,
} from "./botGroupMentions.ts";

describe("bot group mention boundaries", () => {
  it("classifies the character before @ with the server start guard", () => {
    for (const prefix of [
      "",
      " ",
      "\t",
      "\n",
      "\u3000",
      ",",
      ":",
      ";",
      "!",
      "?",
      "(",
      ")",
      "，",
      "。",
      "！",
      "~",
      "-",
      "😀",
      "\u0301",
    ]) {
      expect(keepsBotGroupMentionStartBoundary(prefix), prefix).toBe(true);
    }
    for (const prefix of ["请", "é", "a", "Z", "1", "_", ".", "@", "/", "=", "#"]) {
      expect(keepsBotGroupMentionStartBoundary(prefix), prefix).toBe(false);
    }
  });

  const acceptedSuffixes = [
    "",
    " ",
    "\t",
    "\n",
    "\u3000",
    ",",
    ":",
    ";",
    "!",
    "?",
    ")",
    ".",
    ". ",
    ".\n",
    ", then",
    ". end",
    ") done",
    "中文",
    "中",
    "あ",
    "ア",
    "한",
    "，",
    "、",
    "。",
    "：",
    "；",
    "！",
    "？",
    "）",
  ];
  const rejectedSuffixes = [
    "(wait)",
    '"quoted"',
    ".then",
    ".x",
    ".,",
    "]",
    "[",
    "@other",
    "_tail",
    "alpha",
    "1",
    "（wait）",
    "x，",
  ];

  it("accepts whitespace, sentence punctuation, and glued CJK script", () => {
    for (const suffix of acceptedSuffixes) {
      expect(keepsBotGroupMentionBoundary(suffix), suffix).toBe(true);
      expect(
        BOT_GROUP_MENTION_END.test(suffix) || BOT_GROUP_MENTION_GLUED_END.test(suffix),
        suffix,
      ).toBe(true);
    }
  });

  it("rejects suffixes that would glue onto the mention token", () => {
    for (const suffix of rejectedSuffixes) {
      expect(keepsBotGroupMentionBoundary(suffix), suffix).toBe(false);
      expect(BOT_GROUP_MENTION_END.test(suffix), suffix).toBe(false);
      expect(BOT_GROUP_MENTION_GLUED_END.test(suffix), suffix).toBe(false);
    }
  });

  it("keeps the reply handoff boundary limited to non-word characters", () => {
    for (const suffix of ["", " ", "!", ",", "(", "。", "）"]) {
      expect(BOT_GROUP_REPLY_MENTION_END.test(suffix), suffix).toBe(true);
    }
    for (const suffix of ["a", "Z", "0", "_", "中", "あ", "한"]) {
      expect(BOT_GROUP_REPLY_MENTION_END.test(suffix), suffix).toBe(false);
    }
  });
});
