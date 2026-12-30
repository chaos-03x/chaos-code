#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const SCRIPT_PATH = NodeURL.fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = NodePath.resolve(NodePath.dirname(SCRIPT_PATH), "..");

export const WEB_BOTS_DIR = "apps/web/src/components/bots";
export const MOBILE_BOTS_DIR = "apps/mobile/src/features/bots";
export const MIN_MOBILE_BOTTOM_INSET_BUFFER = 32;
export const BOT_UI_SURFACES = ["web", "mobile", "all"];

const WEB_REQUIRED_PRIMITIVE_GROUPS = [
  {
    label: "ThreadDetailsSection, ThreadDetailsControl, or threadDetailsPanelStyles",
    symbols: ["ThreadDetailsSection", "ThreadDetailsControl", "threadDetailsPanelStyles"],
  },
  { label: "InputGroup", symbols: ["InputGroup"] },
  { label: "Empty", symbols: ["Empty"] },
  { label: "useSaveFeedback or SaveMark", symbols: ["useSaveFeedback", "SaveMark"] },
  {
    label: "McpCatalogPicker or useMcpCatalogServerDialog",
    symbols: ["McpCatalogPicker", "useMcpCatalogServerDialog"],
  },
];

const MOBILE_REQUIRED_PRIMITIVE_GROUPS = [
  {
    label: "ListSection or SettingsSection",
    symbols: ["ListSection", "SettingsSection"],
  },
  { label: "ListInputRow", symbols: ["ListInputRow"] },
  { label: "SearchField", symbols: ["SearchField"] },
  { label: "EmptyState", symbols: ["EmptyState"] },
  { label: "SegmentedControl", symbols: ["SegmentedControl"] },
  { label: "Menu", symbols: ["Menu"] },
];

const TEMPLATE_COPY_SYMBOLS = new Set([
  "botTemplateCopy",
  "resolveBotTemplatePreview",
  "resolveBotTemplateCopy",
  "getBotTemplateCopy",
  "BOT_TEMPLATE_COPY",
]);

const TEMPLATE_COPY_PACKAGE = "@t3tools/client-runtime/bots";
const LEGACY_WEB_SAVE_IDS = ["bot-general-save", "bot-model-defaults-save"];
const MOBILE_SAVE_BUTTON_LABELS = ["Save changes", "Save model defaults"];
const MOBILE_SAVE_BUTTON_FILES = [
  "apps/mobile/src/features/bots/sections/BotProfileSection.tsx",
  "apps/mobile/src/features/bots/sections/BotModelDefaultsEditor.tsx",
];
const WEB_RIGHT_PANEL_FILES = new Set([
  `${WEB_BOTS_DIR}/BotHomePanel.tsx`,
  `${WEB_BOTS_DIR}/BotMachineSwitcher.tsx`,
]);
export const WEB_SETTINGS_MODAL_FILE = `${WEB_BOTS_DIR}/settings/BotSettingsModal.tsx`;
const WEB_DIALOG_FILES = [
  `${WEB_BOTS_DIR}/BotCreateDialog.tsx`,
  `${WEB_BOTS_DIR}/HandToBotDialog.tsx`,
];
const WEB_SIDEBAR_FILES = [
  `${WEB_BOTS_DIR}/BotSidebarSection.tsx`,
  `${WEB_BOTS_DIR}/BotTopBar.tsx`,
];
const MOBILE_TOP_LEVEL_SCREENS = [
  `${MOBILE_BOTS_DIR}/BotHomeScreen.tsx`,
  `${MOBILE_BOTS_DIR}/BotCreateScreen.tsx`,
  `${MOBILE_BOTS_DIR}/BotSettingsScreen.tsx`,
];
const OUTLINE_VARIANT_PATTERN = /\bvariant\s*=\s*(?:"outline"|'outline'|\{\s*["']outline["']\s*\})/;

export function normalizeBotUiSurface(value = "all") {
  if (BOT_UI_SURFACES.includes(value)) return value;
  throw new Error(`Invalid --surface "${value}"; expected one of: ${BOT_UI_SURFACES.join(", ")}`);
}

function listSourceFiles(repoRoot, relativeDir) {
  const directory = NodePath.join(repoRoot, relativeDir);
  let stats;
  try {
    stats = NodeFS.statSync(directory);
  } catch {
    return null;
  }
  if (!stats.isDirectory()) return null;

  const files = [];
  const walk = (absoluteDir) => {
    const entries = NodeFS.readdirSync(absoluteDir, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    );
    for (const entry of entries) {
      const absolutePath = NodePath.join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        walk(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;
      if (/\.(?:test|spec|story)\.(?:ts|tsx)$/.test(entry.name)) continue;
      files.push(NodePath.relative(repoRoot, absolutePath).split(NodePath.sep).join("/"));
    }
  };
  walk(directory);
  return files;
}

function readSourceFiles(repoRoot, relativePaths) {
  return relativePaths.map((relativePath) => ({
    relativePath,
    text: stripComments(NodeFS.readFileSync(NodePath.join(repoRoot, relativePath), "utf8")),
  }));
}

function isWordCharacter(char) {
  return char !== undefined && /[A-Za-z0-9_$]/.test(char);
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "typeof",
  "void",
  "delete",
  "throw",
  "case",
  "in",
  "of",
  "instanceof",
  "new",
  "do",
  "else",
  "yield",
  "await",
]);

function skipRegexLiteral(source, start) {
  let cursor = start + 1;
  let inCharacterClass = false;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "\n" || char === "\r") return cursor;
    if (inCharacterClass) {
      if (char === "]") inCharacterClass = false;
      cursor += 1;
      continue;
    }
    if (char === "[") {
      inCharacterClass = true;
      cursor += 1;
      continue;
    }
    if (char === "/") {
      cursor += 1;
      while (cursor < source.length && /[A-Za-z]/.test(source[cursor])) cursor += 1;
      return cursor;
    }
    cursor += 1;
  }
  return cursor;
}

function stripComments(source) {
  const characters = source.split("");
  let cursor = 0;
  let quote = null;
  let expectRegex = true;
  const blank = (start, end) => {
    for (let index = start; index < end; index += 1) {
      const character = source[index];
      if (character !== "\n" && character !== "\r") characters[index] = " ";
    }
  };

  while (cursor < source.length) {
    const char = source[cursor];
    if (quote !== null) {
      if (char === "\\") {
        cursor += 2;
        continue;
      }
      if (char === quote) {
        quote = null;
        cursor += 1;
        expectRegex = false;
        continue;
      }
      if ((quote === '"' || quote === "'") && (char === "\n" || char === "\r")) {
        quote = null;
        cursor += 1;
        expectRegex = false;
        continue;
      }
      cursor += 1;
      continue;
    }
    if (
      char === "'" &&
      isWordCharacter(source[cursor - 1]) &&
      isWordCharacter(source[cursor + 1])
    ) {
      expectRegex = false;
      cursor += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      cursor += 1;
      continue;
    }
    if (char === "/" && source[cursor + 1] === "/") {
      const newline = source.indexOf("\n", cursor + 2);
      const end = newline === -1 ? source.length : newline;
      blank(cursor, end);
      cursor = end;
      continue;
    }
    if (char === "/" && source[cursor + 1] === "*") {
      const close = source.indexOf("*/", cursor + 2);
      const end = close === -1 ? source.length : close + 2;
      blank(cursor, end);
      cursor = end;
      continue;
    }
    if (char === "/" && expectRegex && source[cursor - 1] !== "<") {
      cursor = skipRegexLiteral(source, cursor);
      expectRegex = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = cursor;
      cursor += 1;
      while (cursor < source.length && /[A-Za-z0-9_$]/.test(source[cursor])) cursor += 1;
      expectRegex = REGEX_PRECEDING_KEYWORDS.has(source.slice(start, cursor));
      continue;
    }
    if (/[0-9]/.test(char)) {
      cursor += 1;
      while (cursor < source.length && /[A-Za-z0-9_.]/.test(source[cursor])) cursor += 1;
      expectRegex = false;
      continue;
    }
    if (/\s/.test(char)) {
      cursor += 1;
      continue;
    }
    if (char === "=" && source[cursor + 1] === ">") {
      cursor += 2;
      expectRegex = true;
      continue;
    }
    if (char === "<" && source[cursor + 1] === "/") {
      cursor += 2;
      expectRegex = false;
      continue;
    }
    if ("=(,:![&|?{};+-*%^~<>".includes(char)) {
      cursor += 1;
      expectRegex = true;
      continue;
    }
    cursor += 1;
    expectRegex = false;
  }
  return characters.join("");
}

function lineAt(text, index) {
  let line = 1;
  const end = Math.min(index, text.length);
  for (let cursor = 0; cursor < end; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

function visitMatches(text, pattern, callback) {
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    callback(match);
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
}

function parseImportedSymbols(clause) {
  const symbols = new Set();
  const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) symbols.add(namespace[1]);

  const braces = clause.match(/\{([\s\S]*?)\}/);
  if (braces) {
    for (const rawPart of braces[1].split(",")) {
      let part = rawPart.trim();
      if (!part || /^type\s+/.test(part)) continue;
      part = part.replace(/^typeof\s+/, "");
      const importedName = part.split(/\s+as\s+/)[0]?.trim();
      if (importedName && /^[A-Za-z_$][\w$]*$/.test(importedName)) {
        symbols.add(importedName);
      }
    }
  }

  const beforeBraces = clause.split("{")[0]?.trim() ?? "";
  const defaultImport = beforeBraces.split(",")[0]?.trim() ?? "";
  if (/^[A-Za-z_$][\w$]*$/.test(defaultImport)) symbols.add(defaultImport);
  return symbols;
}

function parseImportRecords(text) {
  const records = [];
  const pattern = /(?:^|[\n;])\s*import\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g;
  visitMatches(text, pattern, (match) => {
    const typeOnly = Boolean(match[1]);
    const clause = match[2] ?? "";
    const source = match[3] ?? "";
    records.push({
      source,
      symbols: typeOnly ? new Set() : parseImportedSymbols(clause),
    });
  });
  return records;
}

function collectImportedSymbols(files) {
  const symbols = new Set();
  for (const file of files) {
    for (const record of parseImportRecords(file.text)) {
      for (const symbol of record.symbols) symbols.add(symbol);
    }
  }
  return symbols;
}

function isRelativeImport(source) {
  return source.startsWith("./") || source.startsWith("../");
}

function collectQuotedStrings(text) {
  const strings = [];
  let cursor = 0;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "/" && text[cursor + 1] === "/") {
      const newline = text.indexOf("\n", cursor + 2);
      cursor = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (char === "/" && text[cursor + 1] === "*") {
      const end = text.indexOf("*/", cursor + 2);
      cursor = end === -1 ? text.length : end + 2;
      continue;
    }
    if (char !== '"' && char !== "'" && char !== "`") {
      cursor += 1;
      continue;
    }
    const quote = char;
    const start = cursor;
    let value = "";
    cursor += 1;
    while (cursor < text.length) {
      const current = text[cursor];
      if (current === "\\") {
        value += current;
        cursor += 1;
        if (cursor < text.length) {
          value += text[cursor];
          cursor += 1;
        }
        continue;
      }
      if (current === quote) {
        cursor += 1;
        break;
      }
      value += current;
      cursor += 1;
    }
    strings.push({ value, index: start });
  }
  return strings;
}

function findJsxOpeningTagEnd(text, start) {
  let braceDepth = 0;
  let quote = null;
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (quote !== null) {
      if (char === "\\") {
        cursor += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") {
      braceDepth += 1;
      continue;
    }
    if (char === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      continue;
    }
    if (char === ">" && braceDepth === 0) {
      const previousNonSpace = text.slice(start, cursor).trimEnd().at(-1);
      return { end: cursor, selfClosing: previousNonSpace === "/" };
    }
  }
  return null;
}

function skipQuotedSource(source, start) {
  const quote = source[start];
  let cursor = start + 1;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === quote) return cursor + 1;
    cursor += 1;
  }
  return source.length;
}

function skipBalancedBraces(source, start) {
  let cursor = start + 1;
  let depth = 1;
  while (cursor < source.length && depth > 0) {
    const char = source[cursor];
    if (char === '"' || char === "'" || char === "`") {
      cursor = skipQuotedSource(source, cursor);
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    cursor += 1;
  }
  return cursor;
}

function parseJsxAttributes(source) {
  const attributes = [];
  let end = source.length;
  while (end > 0 && /\s/.test(source[end - 1])) end -= 1;
  if (end > 0 && source[end - 1] === "/") end -= 1;
  let cursor = 0;
  while (cursor < end) {
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
    if (cursor >= end) break;
    if (source[cursor] === "{") {
      const next = Math.min(skipBalancedBraces(source, cursor), end);
      attributes.push({ name: null, kind: "spread", value: source.slice(cursor, next) });
      cursor = next;
      continue;
    }
    const nameStart = cursor;
    while (cursor < end && !/[\s=/>]/.test(source[cursor])) cursor += 1;
    const name = source.slice(nameStart, cursor);
    if (name.length === 0) {
      cursor += 1;
      continue;
    }
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
    let kind = "boolean";
    let value = null;
    if (cursor < end && source[cursor] === "=") {
      cursor += 1;
      while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
      if (cursor >= end) {
        kind = "missing";
        value = "";
      } else if (source[cursor] === '"' || source[cursor] === "'") {
        const quote = source[cursor];
        const valueStart = cursor + 1;
        cursor += 1;
        while (cursor < end) {
          if (source[cursor] === "\\") {
            cursor += 2;
            continue;
          }
          if (source[cursor] === quote) break;
          cursor += 1;
        }
        value = source.slice(valueStart, Math.min(cursor, end));
        if (cursor < end) cursor += 1;
        kind = "string";
      } else if (source[cursor] === "{") {
        const next = Math.min(skipBalancedBraces(source, cursor), end);
        value = source.slice(cursor + 1, Math.max(cursor + 1, next - 1));
        cursor = next;
        kind = "expression";
      } else {
        const valueStart = cursor;
        while (cursor < end && !/\s/.test(source[cursor])) cursor += 1;
        value = source.slice(valueStart, cursor);
        kind = "unquoted";
      }
    }
    attributes.push({ name, kind, value });
  }
  return attributes;
}

function isPrimaryToneTag(tagText) {
  return /tone\s*=\s*(?:"primary"|'primary'|\{\s*["']primary["']\s*\})/.test(tagText);
}

function findMobilePrimarySaveViolations(text) {
  const violations = [];
  const buttonPattern = /<Button\b/g;
  visitMatches(text, buttonPattern, (match) => {
    const start = match.index;
    const opening = findJsxOpeningTagEnd(text, start + match[0].length);
    if (opening === null) return;
    if (!isPrimaryToneTag(text.slice(start, opening.end + 1))) return;

    let contentEnd = opening.end + 1;
    if (!opening.selfClosing) {
      const closingIndex = text.indexOf("</Button>", opening.end + 1);
      if (closingIndex === -1) return;
      contentEnd = closingIndex + "</Button>".length;
    }
    const buttonText = text.slice(start, contentEnd);
    for (const label of MOBILE_SAVE_BUTTON_LABELS) {
      if (!buttonText.includes(label)) continue;
      const labelIndex = text.indexOf(label, start);
      violations.push({
        line: lineAt(text, labelIndex === -1 ? start : labelIndex),
        message: `primary Save button "${label}" must not exist; use inline auto-save feedback instead`,
      });
    }
  });
  return violations;
}

function extractPaddingBottomExpressions(text) {
  const expressions = [];
  const pattern = /paddingBottom\s*:\s*/g;
  visitMatches(text, pattern, (match) => {
    const start = match.index + match[0].length;
    let cursor = start;
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let expression = "";
    while (cursor < text.length) {
      const char = text[cursor];
      if (char === "(") parenDepth += 1;
      else if (char === ")") {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (char === "{") braceDepth += 1;
      else if (char === "}") {
        if (braceDepth === 0) break;
        braceDepth -= 1;
      } else if (char === "[") bracketDepth += 1;
      else if (char === "]") {
        if (bracketDepth === 0) break;
        bracketDepth -= 1;
      } else if (
        (char === "," || char === ";") &&
        parenDepth === 0 &&
        braceDepth === 0 &&
        bracketDepth === 0
      ) {
        break;
      }
      expression += char;
      cursor += 1;
    }
    expressions.push({
      line: lineAt(text, match.index),
      expression: expression.trim(),
      raw: match[0],
    });
  });
  return expressions;
}

function minimumBottomInsetBuffer(expression) {
  const text = expression.trim();
  const state = { cursor: 0 };

  const skipWhitespace = () => {
    while (state.cursor < text.length && /\s/.test(text[state.cursor])) state.cursor += 1;
  };

  const parseNumericLiteral = () => {
    const match = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(text.slice(state.cursor));
    if (match === null) return null;
    return { value: Number.parseFloat(match[0]), length: match[0].length };
  };

  const parseTerm = () => {
    skipWhitespace();
    if (state.cursor >= text.length) return null;
    const char = text[state.cursor];
    if (char === "(") {
      state.cursor += 1;
      const inner = parseSum();
      if (inner === null) return null;
      skipWhitespace();
      if (text[state.cursor] !== ")") return null;
      state.cursor += 1;
      return inner;
    }
    const insetToken = "insets.bottom";
    if (text.startsWith(insetToken, state.cursor)) {
      const next = text[state.cursor + insetToken.length];
      if (!isWordCharacter(next)) {
        state.cursor += insetToken.length;
        return { buffer: 0, usesInset: true };
      }
    }
    const mathMaxToken = "Math.max(";
    if (text.startsWith(mathMaxToken, state.cursor)) {
      state.cursor += mathMaxToken.length;
      const args = [];
      while (true) {
        skipWhitespace();
        const arg = parseSum();
        if (arg === null) return null;
        args.push(arg);
        skipWhitespace();
        const next = text[state.cursor];
        if (next === ",") {
          state.cursor += 1;
          continue;
        }
        if (next === ")") {
          state.cursor += 1;
          break;
        }
        return null;
      }
      const insetArgs = args.filter((arg) => arg.usesInset);
      if (insetArgs.length > 0) {
        // Math.max(insets.bottom, C) adds no guaranteed buffer above insets.bottom itself.
        return {
          buffer: Math.max(...insetArgs.map((arg) => arg.buffer)),
          usesInset: true,
        };
      }
      return {
        buffer: Math.max(...args.map((arg) => arg.buffer)),
        usesInset: false,
      };
    }
    const numeric = parseNumericLiteral();
    if (numeric !== null) {
      state.cursor += numeric.length;
      return { buffer: numeric.value, usesInset: false };
    }
    return null;
  };

  const parseSum = () => {
    skipWhitespace();
    let result = parseTerm();
    if (result === null) return null;
    while (true) {
      skipWhitespace();
      const operator = text[state.cursor];
      if (operator !== "+" && operator !== "-") break;
      state.cursor += 1;
      skipWhitespace();
      const term = parseTerm();
      if (term === null) return null;
      if (operator === "-") {
        if (term.usesInset) return null;
        result.buffer -= term.buffer;
      } else {
        result.buffer += term.buffer;
      }
      result.usesInset = result.usesInset || term.usesInset;
    }
    return result;
  };

  const parsed = parseSum();
  if (parsed === null || !parsed.usesInset) return null;
  skipWhitespace();
  if (state.cursor !== text.length) return null;
  return parsed.buffer;
}

function findOutlineVariantMatches(text) {
  const matches = [];
  visitMatches(text, new RegExp(OUTLINE_VARIANT_PATTERN.source, "g"), (match) => {
    matches.push({ line: lineAt(text, match.index) });
  });
  return matches;
}

function findBadgeOutlineMatches(text) {
  const matches = [];
  visitMatches(text, /<Badge(?=[\s/>])/g, (match) => {
    const opening = findJsxOpeningTagEnd(text, match.index + match[0].length);
    const tagEnd = opening === null ? text.length : opening.end + 1;
    const tagText = text.slice(match.index, tagEnd);
    if (OUTLINE_VARIANT_PATTERN.test(tagText)) {
      matches.push({ line: lineAt(text, match.index) });
    }
  });
  return matches;
}

function findAppModalPopupRanges(text) {
  const ranges = [];
  visitMatches(text, /<DialogPrimitive\.Popup(?=[\s/>])/g, (match) => {
    const sourceStart = match.index + match[0].length;
    const opening = findJsxOpeningTagEnd(text, sourceStart);
    if (opening === null) return;
    const attributes = parseJsxAttributes(text.slice(sourceStart, opening.end));
    if (!attributes.some((attribute) => attribute.name === "data-app-modal")) return;
    ranges.push({ start: match.index, end: opening.end + 1 });
  });
  return ranges;
}

function indexInsideRanges(index, ranges) {
  return ranges.some((range) => index >= range.start && index < range.end);
}

function findShadowClassMatches(text) {
  const matches = [];
  visitMatches(text, /(?<![\w-])shadow-(?!none\b)[A-Za-z0-9_()[\].,%/#-]+/g, (match) => {
    matches.push({ line: lineAt(text, match.index), index: match.index, token: match[0] });
  });
  return matches;
}

function findAdhocCardBorderMatches(text) {
  const matches = [];
  const pattern = /rounded-(?:lg|xl|2xl)[^"\n]*\bborder\b|\bborder\b[^"\n]*rounded-(?:lg|xl|2xl)/g;
  visitMatches(text, pattern, (match) => {
    matches.push({ line: lineAt(text, match.index), index: match.index, token: match[0] });
  });
  return matches;
}

function tagHasSelfStartClass(tagText) {
  return /(?:^|[\s"'{`])self-start(?:$|[\s"'}`])/.test(tagText);
}

function findSelfStartSegmentedControlMatches(text) {
  const matches = [];
  const stack = [];
  let cursor = 0;
  while (cursor < text.length) {
    const lt = text.indexOf("<", cursor);
    if (lt === -1) break;
    if (text.startsWith("<!--", lt)) {
      const commentEnd = text.indexOf("-->", lt + 4);
      cursor = commentEnd === -1 ? text.length : commentEnd + 3;
      continue;
    }
    const next = text[lt + 1];
    if (next === "/") {
      const gt = text.indexOf(">", lt + 2);
      if (gt === -1) break;
      const closingName = text
        .slice(lt + 2, gt)
        .trim()
        .split(/\s/)[0];
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index].name === closingName) {
          stack.length = index;
          break;
        }
      }
      cursor = gt + 1;
      continue;
    }
    if (next === undefined || !/[A-Za-z]/.test(next)) {
      cursor = lt + 1;
      continue;
    }
    const opening = findJsxOpeningTagEnd(text, lt + 1);
    if (opening === null) {
      cursor = lt + 1;
      continue;
    }
    const tagText = text.slice(lt, opening.end + 1);
    const name = /^<([A-Za-z][\w.$-]*)/.exec(tagText)?.[1] ?? "";
    if (name === "SegmentedControl") {
      if (
        tagHasSelfStartClass(tagText) ||
        stack.some((entry) => tagHasSelfStartClass(entry.tagText))
      ) {
        matches.push({ line: lineAt(text, lt) });
      }
    }
    if (!opening.selfClosing && name.length > 0) {
      stack.push({ name, tagText });
    }
    cursor = opening.end + 1;
  }
  return matches;
}

function findRawScrollViewMatches(text) {
  const matches = [];
  visitMatches(text, /<ScrollView(?=[\s/>])/g, (match) => {
    const opening = findJsxOpeningTagEnd(text, match.index + match[0].length);
    const tagEnd = opening === null ? text.length : opening.end + 1;
    const attributes = parseJsxAttributes(
      text.slice(match.index + match[0].length, opening === null ? tagEnd : opening.end),
    );
    const horizontal = attributes.some(
      (attribute) =>
        attribute.name === "horizontal" &&
        (attribute.kind === "boolean" ||
          (attribute.kind === "expression" && attribute.value?.trim() === "true")),
    );
    if (!horizontal) matches.push({ line: lineAt(text, match.index) });
  });
  return matches;
}

function findPlatformOsMatches(text) {
  const matches = [];
  visitMatches(text, /\bPlatform\.OS\b/g, (match) => {
    matches.push({ line: lineAt(text, match.index) });
  });
  return matches;
}

function addCheck(checks, id, title) {
  const check = { id, title, ok: true, violations: [] };
  checks.push(check);
  return check;
}

function addViolation(check, file, message, line) {
  check.ok = false;
  const violation = { file, message };
  if (line !== undefined) violation.line = line;
  check.violations.push(violation);
}

function readFile(repoRoot, relativePath) {
  const absolutePath = NodePath.join(repoRoot, relativePath);
  try {
    return stripComments(NodeFS.readFileSync(absolutePath, "utf8"));
  } catch {
    return null;
  }
}

export function checkBotUiGrammar(options = {}) {
  const repoRoot = NodePath.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const surface = normalizeBotUiSurface(options.surface ?? "all");
  const checkWeb = surface === "web" || surface === "all";
  const checkMobile = surface === "mobile" || surface === "all";
  const checks = [];

  const webListing = checkWeb ? listSourceFiles(repoRoot, WEB_BOTS_DIR) : [];
  const mobileListing = checkMobile ? listSourceFiles(repoRoot, MOBILE_BOTS_DIR) : [];
  const webFiles = webListing === null ? [] : readSourceFiles(repoRoot, webListing);
  const mobileFiles = mobileListing === null ? [] : readSourceFiles(repoRoot, mobileListing);

  if (checkWeb) {
    checkWebSurface({ repoRoot, checks, webListing, webFiles });
  }
  if (checkMobile) {
    checkMobileSurface({ repoRoot, checks, mobileListing, mobileFiles });
  }

  const violations = checks.flatMap((check) =>
    check.violations.map((violation) => ({ rule: check.id, ...violation })),
  );
  const summary = {
    checks: checks.length,
    passed: checks.filter((check) => check.ok).length,
    failed: checks.filter((check) => !check.ok).length,
    violations: violations.length,
    webFiles: webFiles.length,
    mobileFiles: mobileFiles.length,
  };
  return {
    ok: violations.length === 0,
    summary,
    checks,
    violations,
  };
}

function checkWebSurface({ repoRoot, checks, webListing, webFiles }) {
  const webTreeCheck = addCheck(checks, "web/source-tree", "Web Bot source tree is present");
  if (webListing === null) addViolation(webTreeCheck, WEB_BOTS_DIR, "directory is missing");

  const rawInputCheck = addCheck(checks, "web/no-raw-input", "Web raw <input> elements === 0");
  for (const file of webFiles) {
    visitMatches(file.text, /<input(?=[\s/>])/g, (match) => {
      addViolation(
        rawInputCheck,
        file.relativePath,
        "raw <input> element; use Input or InputGroupInput",
        lineAt(file.text, match.index),
      );
    });
  }

  const dashedCheck = addCheck(
    checks,
    "web/no-border-dashed",
    "Web border-dashed occurrences === 0",
  );
  for (const file of webFiles) {
    visitMatches(file.text, /border-dashed/g, (match) => {
      addViolation(
        dashedCheck,
        file.relativePath,
        "border-dashed placeholder styling is forbidden; use Empty or plain spacing",
        lineAt(file.text, match.index),
      );
    });
  }

  const legacySaveCheck = addCheck(
    checks,
    "web/no-legacy-save-buttons",
    "Web legacy primary Save button ids are absent",
  );
  for (const relativePath of [
    "apps/web/src/components/bots/settings/BotMachineAuthorityPanel.tsx",
    "apps/web/src/components/bots/settings/BotModelDefaultsEditor.tsx",
  ]) {
    const text = readFile(repoRoot, relativePath);
    if (text === null) {
      addViolation(legacySaveCheck, relativePath, "required file is missing");
      continue;
    }
    for (const legacyId of LEGACY_WEB_SAVE_IDS) {
      visitMatches(text, new RegExp(legacyId, "g"), (match) => {
        addViolation(
          legacySaveCheck,
          relativePath,
          `legacy primary Save button "${legacyId}" must not exist`,
          lineAt(text, match.index),
        );
      });
    }
  }

  const webPrimitivesCheck = addCheck(
    checks,
    "web/required-primitives",
    "Web required T3 native primitives are imported",
  );
  const webImportedSymbols = collectImportedSymbols(webFiles);
  for (const group of WEB_REQUIRED_PRIMITIVE_GROUPS) {
    if (group.symbols.some((symbol) => webImportedSymbols.has(symbol))) continue;
    addViolation(
      webPrimitivesCheck,
      WEB_BOTS_DIR,
      `missing required T3 native primitive import: ${group.label}`,
    );
  }

  const webTemplateCopyCheck = addCheck(
    checks,
    "web/template-copy-import",
    "BotCreateDialog imports template copy from @t3tools/client-runtime/bots",
  );
  const webCreateDialogPath = `${WEB_BOTS_DIR}/BotCreateDialog.tsx`;
  const webCreateDialogText = readFile(repoRoot, webCreateDialogPath);
  if (webCreateDialogText === null) {
    addViolation(webTemplateCopyCheck, webCreateDialogPath, "required file is missing");
  } else {
    const imports = parseImportRecords(webCreateDialogText);
    for (const record of imports) {
      if (
        isRelativeImport(record.source) &&
        /botTemplateCopy|packages\/client-runtime|packages\//.test(record.source)
      ) {
        addViolation(
          webTemplateCopyCheck,
          webCreateDialogPath,
          `template copy must not be imported from relative path "${record.source}"; import from ${TEMPLATE_COPY_PACKAGE}`,
        );
      }
    }
    const hasPackageImport = imports.some(
      (record) =>
        record.source === TEMPLATE_COPY_PACKAGE &&
        [...record.symbols].some((symbol) => TEMPLATE_COPY_SYMBOLS.has(symbol)),
    );
    if (!hasPackageImport) {
      addViolation(
        webTemplateCopyCheck,
        webCreateDialogPath,
        `must import botTemplateCopy helpers (botTemplateCopy or resolveBotTemplatePreview) from ${TEMPLATE_COPY_PACKAGE}`,
      );
    }
  }

  const narrowRightPanelFiles = webFiles.filter(
    (file) =>
      WEB_RIGHT_PANEL_FILES.has(file.relativePath) ||
      file.relativePath.startsWith(`${WEB_BOTS_DIR}/settings/`),
  );

  const settingsGroupCheck = addCheck(
    checks,
    "web/right-panel-no-settings-group",
    "Narrow right panels do not use <SettingsGroup>",
  );
  for (const file of narrowRightPanelFiles) {
    visitMatches(file.text, /<SettingsGroup(?=[\s/>])/g, (match) => {
      addViolation(
        settingsGroupCheck,
        file.relativePath,
        "<SettingsGroup> is forbidden in narrow right panels; compose BotPanelSection/BotPanelList",
        lineAt(file.text, match.index),
      );
    });
  }

  const pickerTriggerCheck = addCheck(
    checks,
    "web/right-panel-no-settings-picker-trigger",
    "Narrow right panels do not use SETTINGS_PICKER_TRIGGER_CLASSNAME",
  );
  for (const file of narrowRightPanelFiles) {
    visitMatches(file.text, /SETTINGS_PICKER_TRIGGER_CLASSNAME/g, (match) => {
      addViolation(
        pickerTriggerCheck,
        file.relativePath,
        "SETTINGS_PICKER_TRIGGER_CLASSNAME is forbidden in narrow right panels",
        lineAt(file.text, match.index),
      );
    });
  }

  const shadowCheck = addCheck(
    checks,
    "web/right-panel-no-shadow",
    "Narrow right panels have no visual shadow-* classes",
  );
  for (const file of narrowRightPanelFiles) {
    const exemptRanges =
      file.relativePath === WEB_SETTINGS_MODAL_FILE ? findAppModalPopupRanges(file.text) : [];
    for (const match of findShadowClassMatches(file.text)) {
      if (indexInsideRanges(match.index, exemptRanges)) continue;
      addViolation(
        shadowCheck,
        file.relativePath,
        `visual shadow class "${match.token}" is forbidden in narrow right panels; only shadow-none is allowed`,
        match.line,
      );
    }
  }

  const outlineVariantCheck = addCheck(
    checks,
    "web/right-panel-no-outline-variant",
    'Narrow right panels do not use variant="outline"',
  );
  for (const file of narrowRightPanelFiles) {
    for (const match of findOutlineVariantMatches(file.text)) {
      addViolation(
        outlineVariantCheck,
        file.relativePath,
        'variant="outline" is forbidden in narrow right panels',
        match.line,
      );
    }
  }

  const outlineBadgeCheck = addCheck(
    checks,
    "web/right-panel-no-outline-badge",
    'Narrow right panels do not use <Badge variant="outline">',
  );
  for (const file of narrowRightPanelFiles) {
    for (const match of findBadgeOutlineMatches(file.text)) {
      addViolation(
        outlineBadgeCheck,
        file.relativePath,
        '<Badge variant="outline"> is forbidden in narrow right panels',
        match.line,
      );
    }
  }

  const adhocCardCheck = addCheck(
    checks,
    "web/right-panel-no-adhoc-card-border",
    "Narrow right panels avoid ad-hoc rounded-* border card wrappers",
  );
  for (const file of narrowRightPanelFiles) {
    const exemptRanges =
      file.relativePath === WEB_SETTINGS_MODAL_FILE ? findAppModalPopupRanges(file.text) : [];
    for (const match of findAdhocCardBorderMatches(file.text)) {
      if (indexInsideRanges(match.index, exemptRanges)) continue;
      addViolation(
        adhocCardCheck,
        file.relativePath,
        `ad-hoc rounded border card wrapper "${match.token.trim()}" is forbidden in narrow right panels`,
        match.line,
      );
    }
  }

  const dialogFiles = webFiles.filter((file) => WEB_DIALOG_FILES.includes(file.relativePath));

  const dialogToggleCheck = addCheck(
    checks,
    "web/dialog-no-toggle-group",
    "Bot dialogs do not use <ToggleGroup>",
  );
  for (const file of dialogFiles) {
    visitMatches(file.text, /<ToggleGroup(?=[\s/>])/g, (match) => {
      addViolation(
        dialogToggleCheck,
        file.relativePath,
        "<ToggleGroup> is forbidden in Bot dialogs; use BotUnderlineTabs or BotSegmentedChoice",
        lineAt(file.text, match.index),
      );
    });
  }

  const dialogBadgeCheck = addCheck(
    checks,
    "web/dialog-no-outline-badge",
    'Bot dialogs do not use <Badge variant="outline">',
  );
  for (const file of dialogFiles) {
    for (const match of findBadgeOutlineMatches(file.text)) {
      addViolation(
        dialogBadgeCheck,
        file.relativePath,
        '<Badge variant="outline"> is forbidden in Bot dialogs',
        match.line,
      );
    }
  }

  const integrationLabelCheck = addCheck(
    checks,
    "web/create-dialog-integration-labels",
    "BotCreateDialog formats connector labels with formatBotIntegrationLabel",
  );
  if (webCreateDialogText === null) {
    addViolation(integrationLabelCheck, webCreateDialogPath, "required file is missing");
  } else {
    const imports = parseImportRecords(webCreateDialogText);
    const hasImport = imports.some((record) => record.symbols.has("formatBotIntegrationLabel"));
    if (!hasImport) {
      addViolation(
        integrationLabelCheck,
        webCreateDialogPath,
        "BotCreateDialog must import formatBotIntegrationLabel",
      );
    }
    if (!/\bformatBotIntegrationLabel\s*\(/.test(webCreateDialogText)) {
      addViolation(
        integrationLabelCheck,
        webCreateDialogPath,
        "BotCreateDialog must call formatBotIntegrationLabel for connector labels",
      );
    }
    visitMatches(webCreateDialogText, /(?<![=:]){\s*connector\s*}/g, (match) => {
      addViolation(
        integrationLabelCheck,
        webCreateDialogPath,
        "raw {connector} JSX expression is forbidden; format it with formatBotIntegrationLabel",
        lineAt(webCreateDialogText, match.index),
      );
    });
  }

  const sidebarFiles = webFiles.filter((file) => WEB_SIDEBAR_FILES.includes(file.relativePath));

  const collapsibleHeaderCheck = addCheck(
    checks,
    "web/sidebar-no-collapsible-header",
    "Bot sidebar and top bar do not use CollapsibleSectionHeader",
  );
  for (const file of sidebarFiles) {
    visitMatches(file.text, /CollapsibleSectionHeader/g, (match) => {
      addViolation(
        collapsibleHeaderCheck,
        file.relativePath,
        "CollapsibleSectionHeader is forbidden in the Bot sidebar and top bar",
        lineAt(file.text, match.index),
      );
    });
  }

  const legacySearchIdCheck = addCheck(
    checks,
    "web/sidebar-no-legacy-search-id",
    "Bot sidebar and top bar have no bot-sidebar-nav-search id",
  );
  for (const file of sidebarFiles) {
    visitMatches(file.text, /bot-sidebar-nav-search/g, (match) => {
      addViolation(
        legacySearchIdCheck,
        file.relativePath,
        "bot-sidebar-nav-search must not exist in the Bot sidebar or top bar",
        lineAt(file.text, match.index),
      );
    });
  }

  const legacyProjectsIdCheck = addCheck(
    checks,
    "web/sidebar-no-legacy-projects-id",
    "Bot sidebar and top bar have no bot-sidebar-projects id",
  );
  for (const file of sidebarFiles) {
    visitMatches(file.text, /bot-sidebar-projects/g, (match) => {
      addViolation(
        legacyProjectsIdCheck,
        file.relativePath,
        "bot-sidebar-projects must not exist in the Bot sidebar or top bar",
        lineAt(file.text, match.index),
      );
    });
  }
}

function checkMobileSurface({ repoRoot, checks, mobileListing, mobileFiles }) {
  const mobileTreeCheck = addCheck(
    checks,
    "mobile/source-tree",
    "Mobile Bot source tree is present",
  );
  if (mobileListing === null)
    addViolation(mobileTreeCheck, MOBILE_BOTS_DIR, "directory is missing");

  const mobileBotCardCheck = addCheck(
    checks,
    "mobile/no-heavy-bot-card",
    "Mobile BotCard wrapper has no rounded-[18px] border shell",
  );
  const mobilePrimitivesPath = `${MOBILE_BOTS_DIR}/sections/botSectionPrimitives.tsx`;
  const mobilePrimitivesText = readFile(repoRoot, mobilePrimitivesPath);
  if (mobilePrimitivesText === null) {
    addViolation(mobileBotCardCheck, mobilePrimitivesPath, "required file is missing");
  } else {
    const strings = collectQuotedStrings(mobilePrimitivesText);
    const roundedStrings = strings.filter((entry) => entry.value.includes("rounded-[18px]"));
    const hasBorderToken = strings.some((entry) =>
      entry.value.split(/\s+/).some((token) => token === "border" || token.startsWith("border-")),
    );
    if (roundedStrings.length > 0 && hasBorderToken) {
      addViolation(
        mobileBotCardCheck,
        mobilePrimitivesPath,
        "BotCard must not restore the heavy rounded-[18px] border wrapper",
        lineAt(mobilePrimitivesText, roundedStrings[0].index),
      );
    }
  }

  const mobileSaveCheck = addCheck(
    checks,
    "mobile/no-primary-save-buttons",
    "Mobile legacy primary Save buttons are absent",
  );
  for (const relativePath of MOBILE_SAVE_BUTTON_FILES) {
    const text = readFile(repoRoot, relativePath);
    if (text === null) {
      addViolation(mobileSaveCheck, relativePath, "required file is missing");
      continue;
    }
    for (const violation of findMobilePrimarySaveViolations(text)) {
      addViolation(mobileSaveCheck, relativePath, violation.message, violation.line);
    }
  }

  const mobileFrameCheck = addCheck(
    checks,
    "mobile/bottom-safe-area-buffer",
    `Mobile BotSectionFrame keeps >= ${MIN_MOBILE_BOTTOM_INSET_BUFFER}px bottom safe-area buffer`,
  );
  const mobileFramePath = `${MOBILE_BOTS_DIR}/sections/BotSectionFrame.tsx`;
  const mobileFrameText = readFile(repoRoot, mobileFramePath);
  if (mobileFrameText === null) {
    addViolation(mobileFrameCheck, mobileFramePath, "required file is missing");
  } else {
    const paddingExpressions = extractPaddingBottomExpressions(mobileFrameText);
    const passes = paddingExpressions.some((entry) => {
      const minBuffer = minimumBottomInsetBuffer(entry.expression);
      return minBuffer !== null && minBuffer >= MIN_MOBILE_BOTTOM_INSET_BUFFER;
    });
    if (!passes) {
      const detail =
        paddingExpressions.length === 0
          ? "missing paddingBottom expression"
          : `paddingBottom must account for insets.bottom with at least ${MIN_MOBILE_BOTTOM_INSET_BUFFER}px guaranteed extra padding`;
      addViolation(mobileFrameCheck, mobileFramePath, detail, paddingExpressions[0]?.line);
    }
  }

  const mobileTemplateCopyCheck = addCheck(
    checks,
    "mobile/template-copy-import",
    "Mobile BotCreateScreen imports template copy from @t3tools/client-runtime/bots",
  );
  const mobileCreateScreenPath = `${MOBILE_BOTS_DIR}/BotCreateScreen.tsx`;
  const mobileCreateScreenText = readFile(repoRoot, mobileCreateScreenPath);
  if (mobileCreateScreenText === null) {
    addViolation(mobileTemplateCopyCheck, mobileCreateScreenPath, "required file is missing");
  } else {
    const imports = parseImportRecords(mobileCreateScreenText);
    for (const record of imports) {
      if (
        isRelativeImport(record.source) &&
        /botTemplateCopy|packages\/client-runtime|packages\//.test(record.source)
      ) {
        addViolation(
          mobileTemplateCopyCheck,
          mobileCreateScreenPath,
          `template copy must not be imported from relative path "${record.source}"; import from ${TEMPLATE_COPY_PACKAGE}`,
        );
      }
    }
    const hasPackageImport = imports.some(
      (record) =>
        record.source === TEMPLATE_COPY_PACKAGE &&
        [...record.symbols].some((symbol) => TEMPLATE_COPY_SYMBOLS.has(symbol)),
    );
    if (!hasPackageImport) {
      addViolation(
        mobileTemplateCopyCheck,
        mobileCreateScreenPath,
        `must import resolveBotTemplatePreview or botTemplateCopy from ${TEMPLATE_COPY_PACKAGE}`,
      );
    }
  }

  const mobilePrimitivesCheck = addCheck(
    checks,
    "mobile/required-primitives",
    "Mobile native primitives are imported",
  );
  const mobileImportedSymbols = collectImportedSymbols(mobileFiles);
  for (const group of MOBILE_REQUIRED_PRIMITIVE_GROUPS) {
    if (group.symbols.some((symbol) => mobileImportedSymbols.has(symbol))) continue;
    addViolation(
      mobilePrimitivesCheck,
      MOBILE_BOTS_DIR,
      `missing required native Mobile primitive import: ${group.label}`,
    );
  }

  const rawScrollViewCheck = addCheck(
    checks,
    "mobile/no-raw-scroll-view",
    "Mobile Bot top-level screens do not use raw <ScrollView>",
  );
  for (const relativePath of MOBILE_TOP_LEVEL_SCREENS) {
    const text = readFile(repoRoot, relativePath);
    if (text === null) {
      addViolation(rawScrollViewCheck, relativePath, "required file is missing");
      continue;
    }
    for (const match of findRawScrollViewMatches(text)) {
      addViolation(
        rawScrollViewCheck,
        relativePath,
        "raw <ScrollView> is forbidden in top-level Mobile Bot screens; use NativeScrollView or SheetScrollView",
        match.line,
      );
    }
  }

  const platformCheck = addCheck(
    checks,
    "mobile/no-platform-branching",
    "Mobile Bot feature code does not branch on Platform.OS",
  );
  for (const file of mobileFiles) {
    for (const match of findPlatformOsMatches(file.text)) {
      addViolation(
        platformCheck,
        file.relativePath,
        "Platform.OS branching is forbidden in Mobile Bot feature code; move platform splits to layout or design-system layers",
        match.line,
      );
    }
  }

  const segmentedSelfStartCheck = addCheck(
    checks,
    "mobile/no-self-start-segmented-control",
    "Mobile SegmentedControl wrappers do not use self-start",
  );
  for (const file of mobileFiles) {
    for (const match of findSelfStartSegmentedControlMatches(file.text)) {
      addViolation(
        segmentedSelfStartCheck,
        file.relativePath,
        "self-start on a SegmentedControl tag or wrapper collapses it vertically on Android",
        match.line,
      );
    }
  }
}

export function formatBotUiGrammarReport(result) {
  const lines = [];
  lines.push(`Bot UI grammar check — ${result.ok ? "PASS" : "FAIL"}`);
  for (const check of result.checks) {
    const status = check.ok ? "PASS" : "FAIL";
    const suffix =
      check.violations.length === 0 ? "" : ` — ${check.violations.length} violation(s)`;
    lines.push(`[${status}] ${check.title}${suffix}`);
    for (const violation of check.violations) {
      const location =
        violation.line === undefined ? violation.file : `${violation.file}:${violation.line}`;
      lines.push(`  - ${location}: ${violation.message}`);
    }
  }
  lines.push(
    `Summary: ${result.summary.passed}/${result.summary.checks} rules passed, ${result.summary.violations} violation(s) across ${result.summary.webFiles} Web + ${result.summary.mobileFiles} Mobile files.`,
  );
  lines.push(`Result: ${result.ok ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}

function parseCliArgs(argv) {
  const options = { json: false, help: false, repoRoot: DEFAULT_REPO_ROOT, surface: "all" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      options.json = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--surface") {
      const value = argv[index + 1];
      if (!value) throw new Error("--surface requires web, mobile, or all");
      options.surface = normalizeBotUiSurface(value);
      index += 1;
    } else if (arg.startsWith("--surface=")) {
      options.surface = normalizeBotUiSurface(arg.slice("--surface=".length));
    } else if (arg === "--root") {
      const value = argv[index + 1];
      if (!value) throw new Error("--root requires a directory");
      options.repoRoot = NodePath.resolve(value);
      index += 1;
    } else if (arg.startsWith("--root=")) {
      options.repoRoot = NodePath.resolve(arg.slice("--root=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export function runBotUiGrammarCli(argv, io = process) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (options.help) {
    io.stdout.write(
      "Usage: node scripts/check-bot-ui-grammar.mjs [--json] [--surface web|mobile|all] [--root <repo-root>]\n",
    );
    return 0;
  }
  const result = checkBotUiGrammar({ repoRoot: options.repoRoot, surface: options.surface });
  if (options.json) {
    io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    io.stdout.write(`${formatBotUiGrammarReport(result)}\n`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === NodePath.resolve(SCRIPT_PATH)) {
  process.exitCode = runBotUiGrammarCli(process.argv.slice(2));
}
