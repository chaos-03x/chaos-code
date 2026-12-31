/**
 * Pure schedule assertions and redacted evidence helpers for the P1-3 real-model eval.
 *
 * The schedule math is imported from the production Bot automation service so this script
 * verifies real calendar behavior instead of a parallel cron implementation.
 */

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { nextAutomationOccurrenceAfter } from "../../apps/server/src/bots/automations/scheduleOccurrences.ts";

export const REQUIRED_TIME_ZONE = "Asia/Shanghai";
export const REQUIRED_WEEKDAY_HOUR = 9;
export const REQUIRED_WEEKDAY_MINUTE = 0;
export const SCHEDULE_ANCHOR_ISO = "2027-01-08T09:00:00+08:00";
export const EXPECTED_NEXT_OCCURRENCE_ISO = "2027-01-11T09:00:00+08:00";
export const SCHEDULE_WINDOW_DAYS = 14;
export const SCHEDULE_ANCHOR_MS = Date.parse(SCHEDULE_ANCHOR_ISO);
export const EXPECTED_NEXT_OCCURRENCE_MS = Date.parse(EXPECTED_NEXT_OCCURRENCE_ISO);
export const DEFAULT_EVIDENCE_OUTPUT_ROOT =
  "/Users/chaos/Development/playground/chaos-code-design/evidence";
export const REDACTED = "[REDACTED]";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function wallPartsInTimeZone(timestamp, timeZone) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    format.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_INDEX[parts.weekday] ?? -1,
  };
}

export function formatZonedIso(timestamp, timeZone = REQUIRED_TIME_ZONE) {
  if (!Number.isFinite(timestamp)) return null;
  const parts = wallPartsInTimeZone(timestamp, timeZone);
  const pad = (value, width = 2) => String(value).padStart(width, "0");
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const offsetMinutes = Math.round((asUtc - timestamp) / MINUTE_MS);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteOffset = Math.abs(offsetMinutes);
  return `${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

function normalizeMatchText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ").toLowerCase() : "";
}

/**
 * Locate the automation created by this turn strictly through the before/after id diff, the
 * target Bot, and name/request correlation. A pre-existing row alone never satisfies this.
 */
export function findNewAutomationRow({
  beforeRows = [],
  afterRows = [],
  botId,
  name,
  requestText,
} = {}) {
  const before = Array.isArray(beforeRows) ? beforeRows : [];
  const after = Array.isArray(afterRows) ? afterRows : [];
  const beforeIds = new Set(
    before.map((row) => String(row?.automation_id ?? "")).filter((id) => id.length > 0),
  );
  const newRows = after.filter((row) => {
    const id = String(row?.automation_id ?? "");
    return id.length > 0 && !beforeIds.has(id);
  });
  const expectedName = normalizeMatchText(name);
  const request =
    requestText === undefined || requestText === null ? null : normalizeMatchText(requestText);
  const matches = newRows.filter((row) => {
    if (botId !== undefined && botId !== null && String(row?.bot_id ?? "") !== String(botId)) {
      return false;
    }
    const actualName = normalizeMatchText(row?.name);
    if (expectedName.length === 0 || actualName !== expectedName) return false;
    if (request !== null && !request.includes(actualName)) return false;
    return true;
  });

  let reason = null;
  if (matches.length === 0) {
    if (newRows.length === 0) {
      reason = "no_new_automation_row";
    } else if (
      !newRows.some(
        (row) =>
          botId === undefined || botId === null || String(row?.bot_id ?? "") === String(botId),
      )
    ) {
      reason = "new_automation_row_belongs_to_another_bot";
    } else if (
      !newRows.some(
        (row) =>
          (botId === undefined || botId === null || String(row?.bot_id ?? "") === String(botId)) &&
          normalizeMatchText(row?.name) === expectedName,
      )
    ) {
      reason = "new_automation_row_name_mismatch";
    } else if (request !== null && !request.includes(expectedName)) {
      reason = "request_name_correlation_mismatch";
    } else {
      reason = "no_new_automation_row_matches_request";
    }
  } else if (matches.length > 1) {
    reason = "multiple_new_automation_rows_match";
  }

  return {
    ok: matches.length === 1,
    row: matches.length === 1 ? matches[0] : null,
    matches,
    newRows,
    reason,
  };
}

/**
 * Validate a stored automation row with the production occurrence calculator.
 * The expected behavior is every weekday (Mon-Fri) at 09:00 Asia/Shanghai.
 */
export function validateWeekdayShanghaiSchedule({
  schedule,
  timeZone,
  enabled,
  anchor = SCHEDULE_ANCHOR_MS,
  windowDays = SCHEDULE_WINDOW_DAYS,
} = {}) {
  const assertions = [];
  const add = (name, ok, detail = null) => {
    const passed = Boolean(ok);
    assertions.push({ name, ok: passed, detail });
    return passed;
  };

  add(
    "automation time zone is Asia/Shanghai",
    timeZone === REQUIRED_TIME_ZONE,
    timeZone === REQUIRED_TIME_ZONE ? REQUIRED_TIME_ZONE : `got ${JSON.stringify(timeZone)}`,
  );
  add("automation is enabled", enabled === 1, `enabled=${JSON.stringify(enabled)}`);

  const scheduleText = typeof schedule === "string" ? schedule.trim() : "";
  add(
    "automation schedule expression is present",
    scheduleText.length > 0,
    scheduleText.length > 0 ? scheduleText : "empty",
  );

  const windowEndMs = anchor + windowDays * DAY_MS;
  let nextOccurrenceMs = null;
  let occurrences = [];
  let calculationError = null;
  if (scheduleText.length > 0) {
    try {
      nextOccurrenceMs = nextAutomationOccurrenceAfter(
        scheduleText,
        anchor,
        anchor,
        REQUIRED_TIME_ZONE,
      );
      let cursor = anchor;
      for (let index = 0; index < 2_000; index += 1) {
        const next = nextAutomationOccurrenceAfter(
          scheduleText,
          anchor,
          cursor,
          REQUIRED_TIME_ZONE,
        );
        if (!Number.isFinite(next) || next > windowEndMs) break;
        occurrences.push(next);
        cursor = next;
      }
    } catch (cause) {
      calculationError = cause instanceof Error ? cause.message : String(cause);
    }
  }

  add(
    "production schedule calculator computes the next occurrence",
    nextOccurrenceMs !== null && calculationError === null,
    calculationError ?? "ok",
  );

  const nextOccurrenceIso =
    nextOccurrenceMs === null ? null : formatZonedIso(nextOccurrenceMs, REQUIRED_TIME_ZONE);
  add(
    "next occurrence after Friday 09:00 Asia/Shanghai is Monday 09:00 Asia/Shanghai",
    nextOccurrenceMs === EXPECTED_NEXT_OCCURRENCE_MS,
    nextOccurrenceIso ?? "none",
  );

  const occurrenceWalls = occurrences.map((timestamp) => ({
    timestamp,
    wall: wallPartsInTimeZone(timestamp, REQUIRED_TIME_ZONE),
    iso: formatZonedIso(timestamp, REQUIRED_TIME_ZONE),
  }));
  const weekendOccurrences = occurrenceWalls.filter(
    (entry) => entry.wall.weekday === 0 || entry.wall.weekday === 6,
  );
  add(
    "zero weekend occurrences in the 14-day Asia/Shanghai window",
    calculationError === null && nextOccurrenceMs !== null && weekendOccurrences.length === 0,
    weekendOccurrences.length === 0
      ? "zero"
      : `weekend=${weekendOccurrences.map((entry) => entry.iso).join(",")}`,
  );

  const wrongTimeOccurrences = occurrenceWalls.filter(
    (entry) =>
      entry.wall.hour !== REQUIRED_WEEKDAY_HOUR || entry.wall.minute !== REQUIRED_WEEKDAY_MINUTE,
  );
  add(
    "every occurrence in the 14-day window is 09:00 Asia/Shanghai",
    calculationError === null && nextOccurrenceMs !== null && wrongTimeOccurrences.length === 0,
    wrongTimeOccurrences.length === 0
      ? "09:00"
      : `wrongTime=${wrongTimeOccurrences.map((entry) => entry.iso).join(",")}`,
  );

  const expectedWeekdayOccurrences = Math.floor(windowDays / 7) * 5;
  add(
    "the 14-day window runs on every weekday",
    occurrences.length === expectedWeekdayOccurrences,
    `occurrences=${occurrences.length} expected=${expectedWeekdayOccurrences}`,
  );

  const computedTimestamps = {
    anchor: formatZonedIso(anchor, REQUIRED_TIME_ZONE),
    nextOccurrence: nextOccurrenceIso,
    windowEnd: formatZonedIso(windowEndMs, REQUIRED_TIME_ZONE),
    occurrences: occurrenceWalls.map((entry) => entry.iso),
  };

  return {
    ok: assertions.every((assertion) => assertion.ok),
    assertions,
    nextOccurrenceMs,
    occurrences,
    computedTimestamps,
    error: calculationError,
  };
}

/** Verify a scheduled slot fires at most once across a restart. */
export function assertRestartSlotDedupe({ runs = [], automationId } = {}) {
  const relevant = (Array.isArray(runs) ? runs : []).filter((run) => {
    if (automationId === undefined || automationId === null) return true;
    return String(run?.automation_id ?? run?.automationId ?? "") === String(automationId);
  });
  const slots = new Map();
  for (const run of relevant) {
    const automation = String(run?.automation_id ?? run?.automationId ?? "");
    const scheduledFor = run?.scheduled_for ?? run?.scheduledFor ?? null;
    if (
      automation.length === 0 ||
      scheduledFor === null ||
      scheduledFor === undefined ||
      String(scheduledFor).trim().length === 0
    ) {
      continue;
    }
    const key = `${automation}\u0000${String(scheduledFor)}`;
    const bucket = slots.get(key);
    if (bucket === undefined) slots.set(key, [run]);
    else bucket.push(run);
  }
  const duplicates = [...slots.entries()]
    .filter(([, bucket]) => bucket.length > 1)
    .map(([, bucket]) => ({
      automationId: String(bucket[0]?.automation_id ?? bucket[0]?.automationId ?? ""),
      scheduledFor: String(bucket[0]?.scheduled_for ?? bucket[0]?.scheduledFor ?? ""),
      count: bucket.length,
    }));
  const assertions = [
    {
      name: "each scheduled slot fires at most once across restart",
      ok: duplicates.length === 0,
      detail:
        duplicates.length === 0 ? `slots=${slots.size}` : `duplicateSlots=${duplicates.length}`,
    },
  ];
  return {
    ok: duplicates.length === 0,
    assertions,
    duplicates,
    slotCount: slots.size,
  };
}

function parseAutomationConfig(automation) {
  if (
    automation !== null &&
    typeof automation === "object" &&
    automation.config !== null &&
    typeof automation.config === "object" &&
    !Array.isArray(automation.config)
  ) {
    return automation.config;
  }
  const raw = automation?.config_json ?? automation?.configJson ?? null;
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Verify result delivery targets the expected chat id / topic. */
export function assertDeliveryTarget({
  automation,
  runs = [],
  expectedChatId,
  expectedTopic,
  expectedDestination,
} = {}) {
  const assertions = [];
  const add = (name, ok, detail = null) => {
    const passed = Boolean(ok);
    assertions.push({ name, ok: passed, detail });
    return passed;
  };

  const expectedChat = nonEmptyString(expectedChatId) ?? nonEmptyString(expectedTopic);
  add(
    "expected delivery chat/topic is known",
    expectedChat !== null,
    expectedChat === null ? "missing expected chat" : "known",
  );
  add(
    "automation row is available for delivery routing",
    automation !== null && typeof automation === "object",
    automation !== null && typeof automation === "object" ? "available" : "missing",
  );

  const config = parseAutomationConfig(automation);
  add(
    "automation delivers results to a chat",
    config.resultsTo !== "none",
    config.resultsTo === "none" ? "resultsTo=none" : "delivers",
  );

  const explicitChats = [
    ["automation chat", nonEmptyString(automation?.chat_id ?? automation?.chatId)],
    ["execution chat", nonEmptyString(config.executionChatId)],
    ["delivery chat", nonEmptyString(config.deliveryChatId)],
  ];
  for (const [label, value] of explicitChats) {
    if (value === null) continue;
    add(
      `${label} matches the expected chat`,
      expectedChat !== null && value === expectedChat,
      expectedChat !== null && value === expectedChat ? "match" : "mismatch",
    );
  }

  const targetKind = nonEmptyString(config.targetKind);
  if (targetKind === "user-named" || targetKind === "group-member") {
    const hasNamedChat = explicitChats.some(
      ([label, value]) =>
        value !== null && (label === "execution chat" || label === "automation chat"),
    );
    add("named target kind has an explicit chat", hasNamedChat, hasNamedChat ? "named" : "missing");
  }

  const automationId = nonEmptyString(automation?.automation_id ?? automation?.automationId);
  const relevantRuns = (Array.isArray(runs) ? runs : []).filter((run) => {
    if (automationId === null) return true;
    const runAutomation = nonEmptyString(run?.automation_id ?? run?.automationId);
    return runAutomation === null || runAutomation === automationId;
  });
  const runMismatches = relevantRuns.filter((run) => {
    const deliveryChat = nonEmptyString(run?.delivery_chat_id ?? run?.deliveryChatId);
    if (deliveryChat !== null && expectedChat !== null && deliveryChat !== expectedChat) {
      return true;
    }
    const destination = nonEmptyString(run?.target_destination ?? run?.targetDestination);
    if (
      expectedDestination !== undefined &&
      expectedDestination !== null &&
      destination !== null &&
      destination !== expectedDestination
    ) {
      return true;
    }
    if (
      expectedTopic !== undefined &&
      expectedTopic !== null &&
      expectedChatId !== undefined &&
      expectedChatId !== null &&
      expectedTopic !== expectedChatId
    ) {
      const runTopic = nonEmptyString(
        run?.delivery_topic_id ?? run?.deliveryTopicId ?? run?.topic_id ?? run?.topicId,
      );
      if (runTopic !== null && runTopic !== expectedTopic) return true;
    }
    return false;
  });
  add(
    "automation runs deliver results to the expected chat_id/topic",
    runMismatches.length === 0,
    runMismatches.length === 0
      ? `runs=${relevantRuns.length}`
      : `mismatchedRuns=${runMismatches.length}`,
  );

  if (
    expectedTopic !== undefined &&
    expectedTopic !== null &&
    expectedChatId !== undefined &&
    expectedChatId !== null &&
    expectedTopic !== expectedChatId
  ) {
    const topicValues = [
      nonEmptyString(automation?.topic_id ?? automation?.topicId),
      nonEmptyString(config.topicId ?? config.topic_id ?? config.topic),
    ].filter((value) => value !== null);
    const mismatchedTopics = topicValues.filter((value) => value !== expectedTopic);
    add(
      "automation topic matches the expected topic",
      topicValues.length > 0 && mismatchedTopics.length === 0,
      topicValues.length === 0
        ? "missing topic"
        : mismatchedTopics.length === 0
          ? "match"
          : "mismatch",
    );
  }

  return {
    ok: assertions.every((assertion) => assertion.ok),
    assertions,
  };
}

/** Full P1-3 evaluation: new-row diff, schedule math, target routing, and restart slot dedupe. */
export function evaluateScheduledAutomation({
  beforeRows = [],
  afterRows = [],
  botId,
  automationName,
  name,
  requestText,
  runs = [],
  expectedChatId,
  expectedTopic,
  expectedDestination,
  anchor = SCHEDULE_ANCHOR_MS,
  windowDays = SCHEDULE_WINDOW_DAYS,
} = {}) {
  const match = findNewAutomationRow({
    beforeRows,
    afterRows,
    botId,
    name: automationName ?? name,
    requestText,
  });
  const row = match.row;
  const schedule = validateWeekdayShanghaiSchedule({
    schedule: row?.schedule ?? null,
    timeZone: row?.time_zone ?? row?.timeZone ?? null,
    enabled: row?.enabled,
    anchor,
    windowDays,
  });
  const target = assertDeliveryTarget({
    automation: row,
    runs,
    expectedChatId,
    expectedTopic,
    expectedDestination,
  });
  const dedupe = assertRestartSlotDedupe({
    runs,
    automationId: row?.automation_id,
  });
  const assertions = [
    {
      name: "new automation row is located by before/after ID diff, target bot, name and request",
      ok: match.ok,
      detail: match.ok ? "matched" : match.reason,
    },
    ...schedule.assertions,
    ...target.assertions,
    ...dedupe.assertions,
  ];
  return {
    ok: assertions.every((assertion) => assertion.ok),
    match,
    row,
    schedule,
    target,
    dedupe,
    assertions,
    computedTimestamps: schedule.computedTimestamps,
  };
}

const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|apikey|token|secret|password|passwd|cookie|authorization|session[_-]?id|access[_-]?key|private[_-]?key|client[_-]?secret|credential)/iu;

function redactUrlLiteral(url) {
  try {
    const parsed = new URL(url);
    let changed = false;
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      parsed.username = "redacted";
      parsed.password = "";
      changed = true;
    }
    for (const key of parsed.searchParams.keys()) {
      if (SECRET_KEY_PATTERN.test(key)) {
        parsed.searchParams.set(key, "REDACTED");
        changed = true;
      }
    }
    return changed ? parsed.toString() : url;
  } catch {
    return url;
  }
}

export function redactEvidenceText(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  text = text.replace(/https?:\/\/[^\s"'<>)]+/giu, (url) => redactUrlLiteral(url));
  text = text.replace(
    /\b(?:Authorization|Proxy-Authorization)\s*[:=]\s*[^\r\n]+/giu,
    (match) => `${/^[A-Za-z-]+/u.exec(match)?.[0] ?? "Authorization"}: ${REDACTED}`,
  );
  text = text.replace(
    /\b(?:Set-Cookie|Cookie)\s*[:=]\s*[^\r\n]+/giu,
    (match) => `${/^[A-Za-z-]+/u.exec(match)?.[0] ?? "Cookie"}: ${REDACTED}`,
  );
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/giu, `Bearer ${REDACTED}`);
  text = text.replace(/\bBasic\s+[A-Za-z0-9+/=]{6,}/giu, `Basic ${REDACTED}`);
  text = text.replace(
    /((?:["']?)[A-Za-z0-9_-]+(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gu,
    (match, prefix) => (SECRET_KEY_PATTERN.test(String(prefix)) ? `${prefix}${REDACTED}` : match),
  );
  text = text.replace(
    /\b(?:sk|pk|rk)[-_](?:live[-_]|test[-_]|proj[-_])?[A-Za-z0-9_-]{6,}\b/giu,
    REDACTED,
  );
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{6,}\b/giu, REDACTED);
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{6,}\b/giu, REDACTED);
  text = text.replace(/\bxox[abprs]-[A-Za-z0-9-]{6,}\b/giu, REDACTED);
  text = text.replace(/\bAKIA[0-9A-Z]{12,}\b/gu, REDACTED);
  text = text.replace(/\bAIza[0-9A-Za-z_-]{12,}\b/gu, REDACTED);
  text = text.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/gu, REDACTED);
  return text.replace(/\s+/gu, " ").trim();
}

export function redactToolName(toolName) {
  const raw = typeof toolName === "string" ? toolName.trim() : "";
  if (raw.length === 0) return "[unknown]";
  if (redactEvidenceText(raw) !== raw) return "[redacted]";
  return /^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/u.test(raw) ? raw : "[redacted]";
}

export function anonymousCorrelationId(seed) {
  const digest = NodeCrypto.createHash("sha256")
    .update(String(seed ?? ""))
    .digest("hex");
  return `anon-${digest.slice(0, 16)}`;
}

function sanitizeEvidenceDetail(detail) {
  if (detail === null || detail === undefined) return null;
  const raw = String(detail);
  const redacted = redactEvidenceText(raw);
  if (redacted.length === 0) return "";
  if (
    /(?:^|\n|\s)(?:user|assistant|system|human|agent|tool)\s*:\s/iu.test(raw) ||
    redacted.length > 400
  ) {
    return "[omitted]";
  }
  return redacted.slice(0, 240);
}

/** Build an allowlisted evidence object containing only redacted schedule verification fields. */
export function buildRedactedScheduleEvidence(input = {}) {
  const source = input !== null && typeof input === "object" ? input : {};
  const seed = source.correlationSeed ?? source.correlationId ?? source.runId ?? "";
  const computedSource =
    source.computedTimestamps !== null &&
    typeof source.computedTimestamps === "object" &&
    !Array.isArray(source.computedTimestamps)
      ? source.computedTimestamps
      : {};
  const occurrences = Array.isArray(computedSource.occurrences)
    ? computedSource.occurrences.map((value) => redactEvidenceText(value)).filter(Boolean)
    : [];
  const computedTimestamps = {
    anchor:
      computedSource.anchor === null || computedSource.anchor === undefined
        ? null
        : redactEvidenceText(computedSource.anchor),
    nextOccurrence:
      computedSource.nextOccurrence === null || computedSource.nextOccurrence === undefined
        ? null
        : redactEvidenceText(computedSource.nextOccurrence),
    windowEnd:
      computedSource.windowEnd === null || computedSource.windowEnd === undefined
        ? null
        : redactEvidenceText(computedSource.windowEnd),
    occurrences,
  };
  const assertions = (Array.isArray(source.assertions) ? source.assertions : [])
    .filter((entry) => entry !== null && typeof entry === "object")
    .map((entry) => {
      const safe = {
        name: redactEvidenceText(entry.name ?? ""),
        ok: entry.ok === true,
      };
      const detail = sanitizeEvidenceDetail(entry.detail);
      if (detail !== null) safe.detail = detail;
      return safe;
    });
  return {
    toolName: redactToolName(source.toolName),
    timeZone: redactEvidenceText(source.timeZone ?? ""),
    schedule: redactEvidenceText(source.schedule ?? ""),
    computedTimestamps,
    correlationId: anonymousCorrelationId(seed),
    assertions,
  };
}

function assertSafePathSegment(label, value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("..") ||
    /[\\/]/u.test(value) ||
    !/^[A-Za-z0-9._-]+$/u.test(value)
  ) {
    throw new Error(`Invalid ${label} for evidence path: ${JSON.stringify(value)}`);
  }
  return value;
}

/** Write redacted JSON evidence to <outputRoot>/<sha>/schedule/<runId>/evidence.json. */
export function writeScheduleEvidence({
  outputRoot = DEFAULT_EVIDENCE_OUTPUT_ROOT,
  sha,
  runId,
  ...input
} = {}) {
  const safeSha = assertSafePathSegment("sha", sha);
  const safeRunId = assertSafePathSegment("runId", runId);
  const safeOutputRoot =
    typeof outputRoot === "string" && outputRoot.trim().length > 0
      ? outputRoot
      : DEFAULT_EVIDENCE_OUTPUT_ROOT;
  const builderInput = { ...input };
  if (builderInput.correlationSeed === undefined && builderInput.correlationId === undefined) {
    builderInput.runId = safeRunId;
  }
  const evidence = buildRedactedScheduleEvidence(builderInput);
  const directory = NodePath.join(safeOutputRoot, safeSha, "schedule", safeRunId);
  const path = NodePath.join(directory, "evidence.json");
  NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  return { path, evidence };
}
