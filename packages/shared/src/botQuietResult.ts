// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Ported quiet-result parsing with the inline marker scanner and Markdown fence tracker inlined.

/** A bot's whole final reply can be this marker to stay silent. */
export const BOT_QUIET_MARKER = "NO_REPLY";

/** Markdown dressing, or the few stray characters some models fuse onto the marker (`NO_REPLYgm`,
 *  `NO_REPLY志`): one short glued token is still the marker, but a following word makes it prose and
 *  a leading `_` an identifier like `NO_REPLY_TOKEN`. */
const MARKER_TAIL = "(?:[`*_.!]*|[^\\s_]\\S{0,15})";
/** The tail is checked in a lookahead (atomic in JS) because its two alternatives overlap (`**`):
 *  matched directly, a stack of such lines followed by prose backtracks exponentially. */
const MARKER_LINE = `[\`*_]*${BOT_QUIET_MARKER}(?=${MARKER_TAIL}(?!\\S))\\S*`;
const ONLY_MARKER_LINES = new RegExp(
  `^\\s*${MARKER_LINE}(?:[^\\S\\n]*\\n\\s*${MARKER_LINE})*\\s*$`,
  "u",
);

/** A standalone marker, including the model's usual Markdown dressing. A stack of marker-only
 *  lines (`NO_REPLYgm` over `NO_REPLY`) reads quiet like repeated marker-only blocks; prose
 *  between marker lines keeps the message non-quiet. */
export function isQuietBotResult(message: string): boolean {
  return ONLY_MARKER_LINES.test(message);
}

const INLINE_MARKER_START = new RegExp(`^${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]+`, "u");
const LEADING_MARKER_LINES = new RegExp(
  `^(?:[ \\t]*[\`*_]*${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*)+`,
  "u",
);

function withoutLeadingMarker(message: string): string {
  const start = message.trimStart();
  const prefix = LEADING_MARKER_LINES.exec(start) ?? INLINE_MARKER_START.exec(start);
  return prefix ? start.slice(prefix[0].length) : message;
}

function isIndentedCodeLine(line: string): boolean {
  let col = 0;
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (code === 32) {
      col += 1;
    } else if (code === 9) {
      col += 4 - (col % 4);
    } else {
      return false;
    }
    if (col >= 4) {
      return true;
    }
  }
  return false;
}

// Indented code cannot interrupt a paragraph: require start of message or a blank line above the run.
function isIndentedCodeBlock(message: string, start: number, line: string): boolean {
  if (!isIndentedCodeLine(line)) {
    return false;
  }
  let pos = start;
  while (pos > 0) {
    const prevEnd = pos - 1;
    const prevStart = message.lastIndexOf("\n", prevEnd - 1) + 1;
    const prev = message.slice(prevStart, prevEnd).trimEnd();
    if (!prev) {
      return true;
    }
    if (!isIndentedCodeLine(prev)) {
      return false;
    }
    pos = prevStart;
  }
  return true;
}

const FENCE_LINE = /[ ]{0,3}(`{3,}|~{3,})/y;

function hasClosingFenceSuffix(content: string, start: number, end: number): boolean {
  let sawWhitespace = false;
  for (let index = start; index < end; index += 1) {
    const character = content.charCodeAt(index);
    if (character === 32) {
      sawWhitespace = true;
      continue;
    }
    if ((character === 126 || character === 96) && !sawWhitespace) {
      continue;
    }
    return false;
  }
  return true;
}

function hasBacktick(content: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    if (content.charCodeAt(index) === 96) {
      return true;
    }
  }
  return false;
}

type MarkdownFenceTracker = {
  readonly insideFence: boolean;
  // Returns true when the line was consumed as a fence delimiter.
  readonly consume: (line: string) => boolean;
  readonly consumeRange: (content: string, lineStart: number, lineEnd: number) => boolean;
};

class MarkdownFenceTrackerImpl implements MarkdownFenceTracker {
  private marker = "";
  private length = 0;
  insideFence = false;

  consume(line: string): boolean {
    return this.consumeRange(line, 0, line.length);
  }

  consumeRange(content: string, lineStart: number, lineEnd: number): boolean {
    FENCE_LINE.lastIndex = lineStart;
    const match = FENCE_LINE.exec(content);
    if (!match || match.index !== lineStart || match[0].length > lineEnd - lineStart) {
      return false;
    }
    const lineMarker = match[1]![0]!;
    const lineLength = match[1]!.length;
    const suffixStart = lineStart + match[0].length;

    if (this.length > 0) {
      if (
        lineMarker === this.marker &&
        lineLength >= this.length &&
        hasClosingFenceSuffix(content, suffixStart, lineEnd)
      ) {
        this.marker = "";
        this.length = 0;
        this.insideFence = false;
      }
      return true;
    }

    if (lineMarker === "`" && hasBacktick(content, suffixStart, lineEnd)) {
      return false;
    }
    this.marker = lineMarker;
    this.length = lineLength;
    this.insideFence = true;
    return true;
  }
}

/** Tracks fenced blocks using the editor parser's closing rules. */
function createMarkdownFenceTracker(): MarkdownFenceTracker {
  return new MarkdownFenceTrackerImpl();
}

// Native scan: these run over whole documents, so per-character JS is too costly.
const LINE_BREAK = /[\n\r]/g;

/** Honor lone CR line breaks because marked normalizes CR and CRLF before parsing. */
function findMarkdownLineEnd(content: string, start: number): number {
  LINE_BREAK.lastIndex = start;
  return LINE_BREAK.exec(content)?.index ?? content.length;
}

/** Start of the line following the terminator at `lineEnd`. */
function skipMarkdownLineBreak(content: string, lineEnd: number): number {
  if (content.charCodeAt(lineEnd) === 13 && content.charCodeAt(lineEnd + 1) === 10) {
    return lineEnd + 2;
  }
  return lineEnd < content.length ? lineEnd + 1 : lineEnd;
}

function isLineInCodeBlock(message: string, start: number, line: string): boolean {
  if (isIndentedCodeBlock(message, start, line)) {
    return true;
  }
  if (!message.includes("```") && !message.includes("~~~")) {
    return false;
  }
  const fences = createMarkdownFenceTracker();
  for (let pos = 0; pos < start;) {
    const end = findMarkdownLineEnd(message, pos);
    fences.consumeRange(message, pos, Math.min(end, start));
    const next = skipMarkdownLineBreak(message, end);
    if (next <= pos) {
      break;
    }
    pos = next;
  }
  return fences.insideFence || fences.consume(line);
}

const MARKER_DRESSING = /^[`*_]*/;
const MAX_GLUED_OPEN = 8;
// Non-dressing glued tails hold at most 16 Unicode code points (up to 32 UTF-16 code units).
const MAX_GLUED_TAIL_UTF16 = 32;
const MAX_GLUED_TRAILING_PUNCT = 8;
const INLINE_GLUE_CHARS = /^[\p{L}\p{N}_]*$/u;
const GLUED_PREFIX_HAS_WORD = /[\p{L}\p{N}]/u;
const GLUED_PREFIX_CODE = /[/:\\_$@<>{}]|\.[^.]/;
const GLUED_PREFIX_CALL = /[\p{L}\p{N}][([]/u;
const GLUED_PREFIX_OPENERS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  "\u201c": "\u201d",
  "\u2018": "\u2019",
  "(": ")",
  "[": "]",
};

const isSentencePunct = (ch: string | undefined): boolean => ch === "." || ch === "!" || ch === "?";
const isDressingCode = (code: number): boolean => code === 96 || code === 42 || code === 95;
const isTrailingMarkerCode = (code: number): boolean =>
  isDressingCode(code) || code === 46 || code === 33;

function countRun(text: string, from: number, code: number): number {
  let run = 0;
  while (from + run < text.length && text.charCodeAt(from + run) === code) {
    run += 1;
  }
  return run;
}

function endsWithRepeatedCode(text: string, code: number, run: number): boolean {
  if (run * 2 > text.length) {
    return false;
  }
  for (let i = text.length - run; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== code) {
      return false;
    }
  }
  return true;
}

function hasBalancedEdgeRun(text: string, code: number): boolean {
  if (text.charCodeAt(text.length - 1) !== code) {
    return false;
  }
  const run = countRun(text, 0, code);
  return (
    text.length > run * 2 &&
    text.charCodeAt(text.length - run - 1) !== code &&
    endsWithRepeatedCode(text, code, run)
  );
}

function trimTrailing(text: string, allowBang: boolean): string {
  let end = text.length;
  while (
    end > 0 &&
    (text.charCodeAt(end - 1) === 46 || (allowBang && text.charCodeAt(end - 1) === 33))
  ) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

function indexLastBacktickRuns(line: string, from: number): Map<number, number> {
  const last = new Map<number, number>();
  let pos = line.indexOf("`", from);
  while (pos !== -1) {
    const run = countRun(line, pos, 96);
    last.set(run, pos);
    pos = line.indexOf("`", pos + run);
  }
  return last;
}

/** Whether `limit` sits inside a CommonMark inline code span on `line`. */
function insideInlineCode(line: string, limit: number, streamingLine: boolean): boolean {
  let pos = line.indexOf("`");
  if (pos === -1 || pos >= limit) {
    return false;
  }
  let lastByRun: Map<number, number> | undefined;
  while (pos !== -1 && pos < limit) {
    let backslashes = 0;
    while (pos - 1 - backslashes >= 0 && line.charCodeAt(pos - 1 - backslashes) === 92) {
      backslashes += 1;
    }
    if ((backslashes & 1) === 1) {
      pos = line.indexOf("`", pos + 1);
      continue;
    }
    const run = countRun(line, pos, 96);
    const openEnd = pos + run;
    if (openEnd > limit) {
      return false;
    }
    if (lastByRun && (lastByRun.get(run) ?? -1) < openEnd) {
      pos = line.indexOf("`", openEnd);
      continue;
    }
    let closePos = line.indexOf("`", openEnd);
    let matchedCloseEnd = -1;
    while (closePos !== -1) {
      const closeRun = countRun(line, closePos, 96);
      if (closeRun === run) {
        matchedCloseEnd = closePos + closeRun;
        break;
      }
      closePos = line.indexOf("`", closePos + closeRun);
    }
    if (matchedCloseEnd === -1) {
      // Unclosed run: hold conservatively while streaming; literal text per CommonMark when settled.
      if (streamingLine) {
        return true;
      }
      lastByRun ??= indexLastBacktickRuns(line, openEnd);
      pos = line.indexOf("`", openEnd);
      continue;
    }
    if (matchedCloseEnd > limit) {
      return true;
    }
    pos = line.indexOf("`", matchedCloseEnd);
  }
  return false;
}

/** Reject glued trailing markers that close an earlier delimiter or leave unbalanced dressing. */
function isBalancedInlineMarker(token: string, marker: string, streamingLine: boolean): boolean {
  const open = MARKER_DRESSING.exec(token)![0];
  if (open.length > MAX_GLUED_OPEN) {
    return false;
  }
  const bare = token.slice(open.length);
  if (streamingLine && bare.length < marker.length) {
    return marker.startsWith(bare);
  }
  if (!bare.startsWith(marker)) {
    return false;
  }
  const core = trimTrailing(bare.slice(marker.length), true);
  const close = open ? [...open].reverse().join("") : "";
  let inner = core;
  if (close) {
    if (core.endsWith(close)) {
      inner = core.slice(0, -close.length);
    } else if (streamingLine) {
      let matched = 0;
      for (let len = Math.min(close.length - 1, core.length); len > 0; len -= 1) {
        if (core.endsWith(close.slice(0, len))) {
          matched = len;
          break;
        }
      }
      inner = core.slice(0, core.length - matched);
    } else {
      return false;
    }
  }
  const glue = trimTrailing(inner, true);
  return INLINE_GLUE_CHARS.test(glue) && !glue.endsWith("_");
}

function isDressedMarkerWord(word: string, marker: string): boolean {
  if (word === marker) {
    return true;
  }
  const opener = word[0];
  if (opener === "*" || opener === "_") {
    const code = opener.charCodeAt(0);
    if (word.charCodeAt(word.length - 1) !== code) {
      return false;
    }
    const run = countRun(word, 0, code);
    return (
      word.length === marker.length + run * 2 &&
      endsWithRepeatedCode(word, code, run) &&
      word.slice(run, -run) === marker
    );
  }
  const closer = opener ? GLUED_PREFIX_OPENERS[opener] : undefined;
  return (
    closer !== undefined &&
    word.length === marker.length + 2 &&
    word.endsWith(closer) &&
    word.slice(1, -1) === marker
  );
}

/** Whether a punctuation-glued marker (`now.NO_REPLY`) follows sentence text rather than a path,
 *  URL, dotted/code identifier, or unclosed quoted/bracketed token. */
function hasGluedSentencePrefix(
  line: string,
  tokenStart: number,
  punctIndex: number,
  marker: string,
): boolean {
  const punct = line[punctIndex]!;
  const before = line.slice(tokenStart, punctIndex);
  const word = trimTrailing(before, false);
  if (!word) {
    return false;
  }
  const opener = word[0]!;
  if (opener === "`") {
    return hasBalancedEdgeRun(word, 96) && GLUED_PREFIX_HAS_WORD.test(word);
  }
  const closer = GLUED_PREFIX_OPENERS[opener];
  if (
    (opener === "*" && !hasBalancedEdgeRun(word, 42)) ||
    (closer && !word.endsWith(closer)) ||
    (punct === "." && (before.endsWith("?") || before.endsWith("!")))
  ) {
    return false;
  }
  return (
    isDressedMarkerWord(word, marker) ||
    (GLUED_PREFIX_HAS_WORD.test(word) &&
      !GLUED_PREFIX_CODE.test(word) &&
      !(
        punct === "." &&
        (word.includes("(") || word.includes("[")) &&
        GLUED_PREFIX_CALL.test(word)
      ))
  );
}

function lastHorizontalSpace(line: string): number {
  const space = line.lastIndexOf(" ");
  return space === -1
    ? line.lastIndexOf("\t")
    : line.includes("\t", space + 1)
      ? line.lastIndexOf("\t")
      : space;
}

function hasLocalMarkerBoundary(line: string, lastNeedle: number, maxAfterNeedle: number): boolean {
  let local = Math.max(0, lastNeedle - maxAfterNeedle);
  while (local > 0 && isDressingCode(line.charCodeAt(local - 1))) {
    local -= 1;
  }
  for (let i = lastNeedle - 1, floor = local > 0 ? local - 1 : 0; i >= floor; i -= 1) {
    const code = line.charCodeAt(i);
    if (code === 32 || code === 9 || code === 46 || code === 33 || code === 63) {
      return true;
    }
  }
  return false;
}

/** Where a trailing inline marker begins after sentence punctuation (spaced or punctuation-glued),
 *  returning the cut offset that preserves the punctuation, or -1 when none matches. */
function trailingInlineMarkerCut(
  line: string,
  options: {
    marker: string;
    streamingLine: boolean;
    matchesMarker: (text: string) => boolean;
    isCodeLine?: () => boolean;
  },
): number {
  const { marker, streamingLine, matchesMarker, isCodeLine } = options;
  const lastNeedle = line.lastIndexOf(streamingLine ? marker[0]! : marker);
  const maxAfterNeedle = marker.length + MAX_GLUED_TAIL_UTF16;
  if (
    lastNeedle === -1 ||
    (!isTrailingMarkerCode(line.charCodeAt(line.length - 1)) &&
      line.length - lastNeedle > maxAfterNeedle) ||
    !hasLocalMarkerBoundary(line, lastNeedle, maxAfterNeedle)
  ) {
    return -1;
  }
  const lastSpace = lastHorizontalSpace(line);
  const tokenStart = lastSpace + 1;
  if (lastNeedle < tokenStart) {
    return -1;
  }
  if (lastSpace >= 0) {
    let wsStart = lastSpace;
    while (wsStart >= 0 && (line[wsStart] === " " || line[wsStart] === "\t")) {
      wsStart -= 1;
    }
    if (wsStart >= 0 && isSentencePunct(line[wsStart])) {
      const spacedToken = line.slice(tokenStart);
      const lead = MARKER_DRESSING.exec(spacedToken)![0].length;
      if (spacedToken[lead] === marker[0] && matchesMarker(spacedToken)) {
        return wsStart + 1;
      }
    }
  }
  if (line.length - lastNeedle > maxAfterNeedle + MAX_GLUED_OPEN + MAX_GLUED_TRAILING_PUNCT) {
    return -1;
  }
  let scan = line.length - 1;
  while (scan >= tokenStart && isTrailingMarkerCode(line.charCodeAt(scan))) {
    scan -= 1;
  }
  const minPunct = Math.max(tokenStart + 1, scan - (MAX_GLUED_OPEN + maxAfterNeedle));
  if (lastNeedle < minPunct) {
    return -1;
  }
  for (let punctIndex = scan; punctIndex >= minPunct; punctIndex -= 1) {
    if (!isSentencePunct(line[punctIndex])) {
      continue;
    }
    const token = line.slice(punctIndex + 1);
    return matchesMarker(token) &&
      isBalancedInlineMarker(token, marker, streamingLine) &&
      hasGluedSentencePrefix(line, tokenStart, punctIndex, marker) &&
      !insideInlineCode(line, punctIndex, streamingLine) &&
      !isCodeLine?.()
      ? punctIndex + 1
      : -1;
  }
  return -1;
}

function withoutTrailingMarker(message: string, streaming: boolean): string {
  let end = message.trimEnd().length;
  const streamLastLine = streaming && !message.includes("\n", end);
  let skippedMarker = false;
  while (end > 0) {
    const start = message.lastIndexOf("\n", end - 1) + 1;
    const line = message.slice(start, end).trimEnd();
    const words = line.trimStart();
    // A partial marker is only possible on the line the model is still writing.
    const streamingLine = !skippedMarker && streamLastLine;
    const matchesMarker = streamingLine ? isGrowingMarker : isQuietBotResult;
    if (matchesMarker(words) || (skippedMarker && !words)) {
      skippedMarker = true;
      end = start - 1;
      continue;
    }
    const cut = trailingInlineMarkerCut(line, {
      marker: BOT_QUIET_MARKER,
      streamingLine,
      matchesMarker,
      isCodeLine: () => isLineInCodeBlock(message, start, line),
    });
    if (cut !== -1) {
      return message.slice(0, start + cut);
    }
    return skippedMarker ? message.slice(0, start + line.length) : message;
  }
  return skippedMarker ? "" : message;
}

/** Clean mixed replies from older bot contexts after the original reply's silence is decided. */
export function stripQuietBotMarker(message: string): string {
  if (!message.includes(BOT_QUIET_MARKER)) {
    return message;
  }
  const cleaned = withoutTrailingMarker(withoutLeadingMarker(message), false);
  return cleaned.trim() && !isQuietBotResult(cleaned) ? cleaned : message;
}

/** The words a bot can deliver from its reply. */
export function quietBotResultText(message: string): string {
  return isQuietBotResult(message) ? "" : stripQuietBotMarker(message);
}

export type QuietBotAnswerRow = {
  /** An assistant row in a bot's chat. */
  botAnswer: boolean;
  /** Still streaming, so the marker may yet be followed by more. */
  streaming: boolean;
  /** An automation's row opened the turn, which already says what ran. */
  inAutomationTurn: boolean;
  /** The turn changed an item, posted or otherwise did something others see. */
  inActingTurn: boolean;
};

/** A possible whole marker while it is still arriving. */
function isGrowingMarker(words: string): boolean {
  const bare = words.replace(MARKER_DRESSING, "");
  return bare.length > 0 && (BOT_QUIET_MARKER.startsWith(bare) || isQuietBotResult(bare));
}

/** A quiet answer that said nothing reads "Nothing to report" unless its turn acted. */
export function quietBotSaysNothingToReport(
  row: Pick<QuietBotAnswerRow, "inAutomationTurn" | "inActingTurn">,
): boolean {
  return !row.inAutomationTurn && !row.inActingTurn;
}

/** A bot chat's answer never draws its marker; only a settled turn that said and did nothing reads
 *  "Nothing to report", and not under the automation row that opened it. */
export function quietBotAnswer(
  words: string,
  row: QuietBotAnswerRow,
): { quiet: boolean; words: string; nothingToReport: boolean } {
  if (!row.botAnswer) {
    return { quiet: false, words, nothingToReport: false };
  }
  // Still streaming, the marker may be arriving or followed by more: hold back what could be it.
  if (row.streaming) {
    return {
      quiet: false,
      words: withoutTrailingMarker(withoutLeadingMarker(words), true),
      nothingToReport: false,
    };
  }
  if (!isQuietBotResult(words)) {
    return { quiet: false, words: stripQuietBotMarker(words), nothingToReport: false };
  }
  return {
    quiet: true,
    words: "",
    nothingToReport: quietBotSaysNothingToReport(row),
  };
}

/** Minimal structural chat block: text blocks carry `text`; other blocks pass through unchanged. */
export type QuietBotBlock = {
  readonly type: string;
  readonly text?: string | undefined;
};

export type QuietBotTextBlock = QuietBotBlock & {
  readonly type: "text";
  readonly text: string;
};

function isTextBlock(block: QuietBotBlock): block is QuietBotTextBlock {
  return block.type === "text" && typeof block.text === "string";
}

/** A text block with words that are not the quiet marker. */
export function isBotProseBlock(block: QuietBotBlock): boolean {
  return isTextBlock(block) && Boolean(block.text.trim()) && !isQuietBotResult(block.text);
}

/** Whether a message's text blocks are all quiet markers (matches `quietBotAnswerBlocks`). */
export function isQuietBotMessageBlocks(blocks: readonly QuietBotBlock[]): boolean {
  let sawText = false;
  for (const block of blocks) {
    if (!isTextBlock(block) || !block.text.trim()) {
      continue;
    }
    sawText = true;
    if (!isQuietBotResult(block.text)) {
      return false;
    }
  }
  return sawText;
}

/** Keep block order and identity for mobile's paced prose and attachments. */
export function quietBotAnswerBlocks<T extends QuietBotBlock>(
  blocks: T[],
  row: QuietBotAnswerRow,
): { blocks: T[]; nothingToReport: boolean } {
  if (!row.botAnswer) {
    return { blocks, nothingToReport: false };
  }
  const hasText = (block: QuietBotBlock) => isTextBlock(block) && Boolean(block.text.trim());
  const hasMarker = (block: QuietBotBlock) => isTextBlock(block) && isQuietBotResult(block.text);
  const firstText = blocks.findIndex(hasText);
  if (firstText === -1) {
    return { blocks, nothingToReport: false };
  }
  const lastText = blocks.findLastIndex(hasText);
  const multiple = firstText !== lastText;
  const first =
    multiple && hasMarker(blocks[firstText]!) ? blocks.findIndex(isBotProseBlock) : firstText;
  if (first === -1) {
    return {
      blocks: blocks.filter((block) => !hasText(block)),
      nothingToReport: !row.streaming && quietBotSaysNothingToReport(row),
    };
  }
  const last =
    multiple && hasMarker(blocks[lastText]!) ? blocks.findLastIndex(isBotProseBlock) : lastText;
  const firstBlock = blocks[first]!;
  const lastBlock = blocks[last]!;
  if (!isTextBlock(firstBlock) || !isTextBlock(lastBlock)) {
    return { blocks, nothingToReport: false };
  }
  const leading = first === last ? firstBlock.text : withoutLeadingMarker(firstBlock.text);
  const answer = quietBotAnswer(lastBlock.text, row);
  if (
    first === firstText &&
    last === lastText &&
    answer.words === lastBlock.text &&
    leading === firstBlock.text
  ) {
    return { blocks, nothingToReport: false };
  }
  const shown = blocks.flatMap((block, index): T[] => {
    if ((index < first || index > last) && hasText(block)) {
      return [];
    }
    const text = index === last ? answer.words : index === first ? leading : undefined;
    return text === undefined || !isTextBlock(block) || text === block.text
      ? [block]
      : text
        ? [{ ...block, text }]
        : [];
  });
  const hasWords = shown.some((each) => isTextBlock(each) && each.text.trim());
  if (multiple && !row.streaming && !hasWords) {
    return { blocks, nothingToReport: false };
  }
  return {
    blocks: shown,
    nothingToReport: answer.nothingToReport && !hasWords,
  };
}
