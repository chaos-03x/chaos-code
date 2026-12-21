// oxlint-disable effecttsgo/global-date -- Pure calendar math uses JS Date/Intl outside an Effect runtime.
/**
 * Automation schedule parsing, validation and calendar helpers.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/shared/automations/scheduling/automation-schedule-parsing.ts and its cron-field,
 * canonical-form, refusal, calendar and cron-occurrence helpers.
 */

export type AutomationSchedulePreset = "hourly" | "daily" | "weekdays" | "weekly" | "custom";

export const AUTOMATION_CRON_EXPRESSION_MAX_BYTES = 2 * 1024;

export type ParsedRrule = {
  kind: "rrule";
  freq: "HOURLY" | "DAILY" | "WEEKLY";
  byDay: string[];
  byHour: number;
  byMinute: number;
  ignoredPart: string | null;
};

export type ParsedCron = {
  kind: "cron";
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  dayOfMonthRestricted: boolean;
  dayOfWeekRestricted: boolean;
  fixedTime: boolean;
};

export type ParsedSchedule = ParsedRrule | ParsedCron;

// Cron field steps are bounded by the count of distinct values the field holds.
export type CronParseOptions = {
  strictInput?: boolean;
};

export type ScheduleWallTime = {
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
};

export type ScheduleCalendar = {
  fields: (timestamp: number) => ScheduleWallTime;
  startOfDay: (timestamp: number) => number;
  addDays: (day: number, days: number) => number;
  atTime: (day: number, hour: number, minute: number) => number;
};

export type AutomationScheduleRefusalHints = {
  extraForms?: string;
  oneTimeRun?: string;
};

// Orca's cron dialect (vixie/POSIX): `N/step` is the open-ended `N-max/step` sequence and a
// bare `N` is only itself. A day field is restricted iff no term ranges over a star; when both
// day fields are restricted the day matches on either, otherwise on both. Field steps are bounded
// by the count of distinct values the field holds, so a step of 90 on minutes is one value (:00).
export const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

export const DAY_NAMES: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const DAY_CODES: readonly string[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR"] as const;
const RRULE_PARTS_BY_FREQ = {
  HOURLY: ["FREQ", "BYMINUTE"],
  DAILY: ["FREQ", "BYHOUR", "BYMINUTE"],
  WEEKLY: ["FREQ", "BYDAY", "BYHOUR", "BYMINUTE"],
} as const;
// Parts the scheduler already drops, so keeping them in a stored rule changes nothing.
const NO_OP_RRULE_PARTS = new Set([
  "INTERVAL=1",
  "BYSECOND=0",
  ...DAY_CODES.map((day) => `WKST=${day}`),
]);
// RRULE times are decimal digits; stored rules keep Number()'s wider reading.
const NON_DECIMAL_RRULE_TIME = /^BY(?:HOUR|MINUTE)=(?!\d+$)/;

const ACCEPTED_SCHEDULE_FORMS =
  'a 5-field cron expression such as "*/10 * * * *" (every 10 minutes), or an RRULE of FREQ=HOURLY with BYMINUTE, FREQ=DAILY with BYHOUR and BYMINUTE, or FREQ=WEEKLY with BYDAY, BYHOUR and BYMINUTE';

/** RRULE keywords are case-insensitive ASCII (RFC 5545); older parsers match only uppercase. */
export function canonicalAutomationSchedule(schedule: string): string {
  return schedule.includes("=")
    ? schedule.replace(/[a-z]+/g, (text) => text.toUpperCase())
    : schedule;
}

export function formatScheduleRefusal(
  schedule: string,
  label: string,
  ignoredPart: string | null,
  hints: AutomationScheduleRefusalHints,
): string {
  const sentences = [label];
  if (/(^|\n)\s*RRULE:/i.test(schedule)) {
    sentences.push('Drop the "RRULE:" prefix.');
  }
  if (ignoredPart !== null) {
    sentences.push(`RRULE part ${JSON.stringify(ignoredPart)} is not supported.`);
  }
  if (/\b(DTSTART|UNTIL|COUNT)\b/i.test(schedule)) {
    sentences.push(
      [
        "Schedules repeat until removed, so DTSTART, UNTIL and COUNT are not supported.",
        hints.oneTimeRun,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  const forms = hints.extraForms
    ? `${hints.extraForms}, ${ACCEPTED_SCHEDULE_FORMS}`
    : ACCEPTED_SCHEDULE_FORMS;
  sentences.push(`Use ${forms}.`);
  return sentences.join(" ");
}

function parseCronInteger(value: string, strictInput: boolean): number {
  return strictInput && !/^\d+$/.test(value) ? Number.NaN : Number(value);
}

function parseCronNumber(
  value: string,
  names: Record<string, number> | null,
  field: string,
  strictInput: boolean,
): number {
  const normalized = value.toUpperCase();
  const named = names?.[normalized];
  const parsed = named ?? parseCronInteger(normalized, strictInput);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid cron ${field}.`);
  }
  return parsed;
}

export function parseCronField(args: {
  value: string;
  min: number;
  max: number;
  field: string;
  names?: Record<string, number>;
  normalize?: (value: number) => number;
  distinctValueCount?: number;
  strictInput: boolean;
}): Set<number> {
  const { strictInput } = args;
  const result = new Set<number>();
  for (const rawPart of args.value.split(",")) {
    const part = rawPart.trim();
    if (!part) {
      throw new Error(`Invalid cron ${args.field}.`);
    }
    const stepParts = part.split("/");
    if (stepParts.length > 2) {
      throw new Error(`Invalid cron ${args.field}.`);
    }
    const [rangePart, stepPart] = stepParts;
    if (!rangePart) {
      throw new Error(`Invalid cron ${args.field}.`);
    }
    const step = stepPart === undefined ? 1 : parseCronInteger(stepPart, strictInput);
    if (!Number.isInteger(step) || step < 1) {
      throw new Error(`Invalid cron ${args.field}.`);
    }
    const domainSize = args.distinctValueCount ?? args.max - args.min + 1;
    if (strictInput && step > domainSize) {
      throw new Error(`Cron ${args.field} step must be between 1 and ${domainSize}.`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = args.min;
      end = args.max;
    } else if (rangePart.includes("-")) {
      const rangeParts = rangePart.split("-");
      if (rangeParts.length !== 2 || !rangeParts[0] || !rangeParts[1]) {
        throw new Error(`Invalid cron ${args.field}.`);
      }
      const [startPart, endPart] = rangeParts;
      start = parseCronNumber(startPart, args.names ?? null, args.field, strictInput);
      end = parseCronNumber(endPart, args.names ?? null, args.field, strictInput);
      // A named SUN end means 7 only when the range would otherwise run backwards.
      if (
        start > end &&
        end === args.normalize?.(args.max) &&
        args.names?.[endPart.toUpperCase()] === end
      ) {
        end = args.max;
      }
    } else {
      start = parseCronNumber(rangePart, args.names ?? null, args.field, strictInput);
      end = stepPart === undefined ? start : args.max;
    }

    const normalizedStart = args.normalize?.(start) ?? start;
    const normalizedEnd = args.normalize?.(end) ?? end;
    if (
      start < args.min ||
      start > args.max ||
      end < args.min ||
      end > args.max ||
      normalizedStart < args.min ||
      normalizedStart > args.max ||
      normalizedEnd < args.min ||
      normalizedEnd > args.max ||
      start > end
    ) {
      throw new Error(`Invalid cron ${args.field}.`);
    }
    for (let value = start; value <= end; value += step) {
      result.add(args.normalize?.(value) ?? value);
    }
  }
  if (result.size === 0) {
    throw new Error(`Invalid cron ${args.field}.`);
  }
  return result;
}

// Follows vixie/robfig star restriction, including star-step terms, over crontab prose.
export function isCronFieldRestricted(field: string): boolean {
  return !field.split(",").some((term) => term.split("/")[0]?.trim() === "*");
}

function parseRrule(rrule: string): ParsedRrule {
  const entries = new Map<string, string>();
  let ignoredPart: string | null = null;
  for (const part of canonicalAutomationSchedule(rrule).split(";")) {
    if (!part) {
      continue;
    }
    const [key, value, extra] = part.split("=");
    const upperKey = key?.toUpperCase();
    if (!upperKey || !value || extra !== undefined || NON_DECIMAL_RRULE_TIME.test(part)) {
      if (ignoredPart === null) {
        ignoredPart = part;
      }
    }
    if (upperKey && value) {
      const earlier = entries.get(upperKey);
      if (ignoredPart === null && earlier !== undefined) {
        ignoredPart = upperKey + "=" + earlier;
      }
      entries.set(upperKey, value);
    }
  }
  const freq = entries.get("FREQ");
  if (freq !== "HOURLY" && freq !== "DAILY" && freq !== "WEEKLY") {
    throw new Error("Unsupported automation recurrence.");
  }
  if (ignoredPart === null) {
    const supported: readonly string[] = RRULE_PARTS_BY_FREQ[freq];
    for (const [key, value] of entries) {
      if (!supported.includes(key) && !NO_OP_RRULE_PARTS.has(`${key}=${value}`)) {
        ignoredPart = `${key}=${value}`;
        break;
      }
    }
  }
  const byHour = Number(entries.get("BYHOUR") ?? "9");
  const byMinute = Number(entries.get("BYMINUTE") ?? "0");
  if (!Number.isInteger(byHour) || byHour < 0 || byHour > 23) {
    throw new Error("Invalid recurrence hour.");
  }
  if (!Number.isInteger(byMinute) || byMinute < 0 || byMinute > 59) {
    throw new Error("Invalid recurrence minute.");
  }
  const byDayEntries = entries.get("BYDAY")?.split(",") ?? [];
  const byDay = byDayEntries.filter(Boolean);
  if (byDayEntries.includes("")) {
    if (ignoredPart === null) {
      ignoredPart = `BYDAY=${byDayEntries.join(",")}`;
    }
  }
  if (freq === "WEEKLY" && (!byDay.length || byDay.some((day) => !DAY_CODES.includes(day)))) {
    throw new Error("Invalid recurrence day.");
  }
  return { kind: "rrule", freq, byDay, byHour, byMinute, ignoredPart };
}

export function parseCronExpression(
  expression: string,
  options: CronParseOptions = {},
): ParsedCron {
  const parts = getAutomationCronExpressionFields(expression, 6);
  if (parts.length !== 5) {
    throw new Error("Cron schedule must have five fields.");
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  if (
    minute === undefined ||
    hour === undefined ||
    dayOfMonth === undefined ||
    month === undefined ||
    dayOfWeek === undefined
  ) {
    throw new Error("Cron schedule must have five fields.");
  }
  const strictInput = options.strictInput ?? false;
  return {
    kind: "cron",
    minutes: parseCronField({
      value: minute,
      min: 0,
      max: 59,
      field: "minute",
      strictInput,
    }),
    hours: parseCronField({ value: hour, min: 0, max: 23, field: "hour", strictInput }),
    daysOfMonth: parseCronField({
      value: dayOfMonth,
      min: 1,
      max: 31,
      field: "day of month",
      strictInput,
    }),
    months: parseCronField({
      value: month,
      min: 1,
      max: 12,
      field: "month",
      names: MONTH_NAMES,
      strictInput,
    }),
    daysOfWeek: parseCronField({
      value: dayOfWeek,
      min: 0,
      max: 7,
      field: "day of week",
      names: DAY_NAMES,
      normalize: (value) => (value === 7 ? 0 : value),
      distinctValueCount: 7,
      strictInput,
    }),
    dayOfMonthRestricted: isCronFieldRestricted(dayOfMonth),
    dayOfWeekRestricted: isCronFieldRestricted(dayOfWeek),
    fixedTime: isCronFieldRestricted(minute) && isCronFieldRestricted(hour),
  };
}

export function getAutomationCronExpressionFields(expression: string, maxFields = 5): string[] {
  if (utf8ByteLength(expression) > AUTOMATION_CRON_EXPRESSION_MAX_BYTES) {
    return [];
  }
  const fields: string[] = [];
  let tokenStart = -1;
  for (let index = 0; index <= expression.length; index += 1) {
    const isEnd = index === expression.length;
    if (!isEnd && !isAutomationCronFieldWhitespace(expression.charCodeAt(index))) {
      if (tokenStart === -1) {
        tokenStart = index;
      }
      continue;
    }
    if (tokenStart !== -1) {
      fields.push(expression.slice(tokenStart, index));
      tokenStart = -1;
      if (fields.length >= maxFields) {
        break;
      }
    }
  }
  return fields;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function isAutomationCronFieldWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  );
}

export function parseSchedule(schedule: string, options: CronParseOptions = {}): ParsedSchedule {
  const trimmed = schedule.trim();
  if (trimmed.includes("=")) {
    return parseRrule(trimmed);
  }
  return parseCronExpression(trimmed, options);
}

/** Whether Intl knows the zone; an unknown zone is refused instead of drifting to the host clock. */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    const format = Intl.DateTimeFormat("en-US", { timeZone });
    return format.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function unknownTimeZoneMessage(timeZone: string): string {
  return `Unknown time zone ${JSON.stringify(timeZone)}; use an IANA name like America/New_York.`;
}

export function assertKnownTimeZone(timeZone: string): string {
  if (typeof timeZone !== "string" || timeZone.length === 0 || !isKnownTimeZone(timeZone)) {
    throw new Error(unknownTimeZoneMessage(timeZone));
  }
  return timeZone;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Offsets change on quarter-hour instants, so one lookup serves each quarter hour.
const OFFSET_BUCKET_MS = 15 * MINUTE_MS;
const OFFSET_CACHE_SIZE = 1024;

function zonedCalendar(timeZone: string): ScheduleCalendar {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const offsets = new Map<number, number>();
  const offsetAt = (timestamp: number): number => {
    const bucket = Math.floor(timestamp / OFFSET_BUCKET_MS);
    let offset = offsets.get(bucket);
    if (offset === undefined) {
      const parts = Object.fromEntries(
        format.formatToParts(bucket * OFFSET_BUCKET_MS).map((part) => [part.type, part.value]),
      );
      const wall = Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute),
      );
      offset = wall - bucket * OFFSET_BUCKET_MS;
      if (offsets.size >= OFFSET_CACHE_SIZE) {
        offsets.clear();
      }
      offsets.set(bucket, offset);
    }
    return offset;
  };
  const wallOf = (timestamp: number) => new Date(timestamp + offsetAt(timestamp));
  // As local Date math resolves it: a skipped time moves forward, a repeated one takes the first.
  const instantOf = (wall: number): number => {
    const before = offsetAt(wall - DAY_MS);
    const after = offsetAt(wall + DAY_MS);
    const early = wall - before;
    const late = wall - after;
    const earlyFits = offsetAt(early) === before;
    const lateFits = offsetAt(late) === after;
    if (earlyFits && lateFits) {
      return Math.min(early, late);
    }
    return lateFits && !earlyFits ? late : early;
  };
  const wallMidnight = (timestamp: number) => {
    const wall = timestamp + offsetAt(timestamp);
    return wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS);
  };
  return {
    fields: (timestamp) => {
      const wall = wallOf(timestamp);
      return {
        month: wall.getUTCMonth() + 1,
        day: wall.getUTCDate(),
        weekday: wall.getUTCDay(),
        hour: wall.getUTCHours(),
        minute: wall.getUTCMinutes(),
      };
    },
    startOfDay: (timestamp) => instantOf(wallMidnight(timestamp)),
    addDays: (day, days) => instantOf(wallMidnight(day) + days * DAY_MS),
    atTime: (day, hour, minute) =>
      instantOf(wallMidnight(day) + hour * 60 * MINUTE_MS + minute * MINUTE_MS),
  };
}

const calendarByTimeZone = new Map<string, ScheduleCalendar>();

/** The wall clock a schedule's hours and days are read in; never falls back to the host clock. */
export function automationScheduleCalendar(timeZone: string): ScheduleCalendar {
  const known = assertKnownTimeZone(timeZone);
  const cached = calendarByTimeZone.get(known);
  if (cached !== undefined) {
    return cached;
  }
  const calendar = zonedCalendar(known);
  calendarByTimeZone.set(known, calendar);
  return calendar;
}

export function floorToMinute(timestamp: number): number {
  return Math.floor(timestamp / 60_000) * 60_000;
}

export function cronWallDateMatches(
  rule: ParsedCron,
  wall: { month: number; day: number; weekday: number },
): boolean {
  if (!rule.months.has(wall.month)) {
    return false;
  }
  const dayOfMonthMatches = rule.daysOfMonth.has(wall.day);
  const dayOfWeekMatches = rule.daysOfWeek.has(wall.weekday);
  if (rule.dayOfMonthRestricted && rule.dayOfWeekRestricted) {
    return dayOfMonthMatches || dayOfWeekMatches;
  }
  return dayOfMonthMatches && dayOfWeekMatches;
}

export function cronMatches(
  rule: ParsedCron,
  timestamp: number,
  calendar: ScheduleCalendar,
): boolean {
  const wall = calendar.fields(timestamp);
  return (
    cronWallDateMatches(rule, wall) && rule.hours.has(wall.hour) && rule.minutes.has(wall.minute)
  );
}

export function cronDateMatches(
  rule: ParsedCron,
  timestamp: number,
  calendar: ScheduleCalendar,
): boolean {
  return cronWallDateMatches(rule, calendar.fields(timestamp));
}

const CRON_SCAN_DAYS = 9 * 366;

export function cronHasPossibleOccurrence(
  rule: ParsedCron,
  anchor: number,
  timeZone: string,
): boolean {
  const calendar = automationScheduleCalendar(timeZone);
  let day = calendar.startOfDay(anchor);
  for (let index = 0; index < CRON_SCAN_DAYS; index += 1) {
    if (cronDateMatches(rule, day, calendar)) {
      return true;
    }
    day = calendar.addDays(day, 1);
  }
  return false;
}

function scheduleRuns(schedule: string, options: CronParseOptions, timeZone: string): boolean {
  try {
    const parsed = parseSchedule(schedule, options);
    return parsed.kind !== "cron" || cronHasPossibleOccurrence(parsed, Date.now(), timeZone);
  } catch {
    return false;
  }
}

function cronScheduleRuns(schedule: string, options: CronParseOptions, timeZone: string): boolean {
  try {
    return cronHasPossibleOccurrence(
      parseCronExpression(schedule.trim(), options),
      Date.now(),
      timeZone,
    );
  } catch {
    return false;
  }
}

/** Why new input is refused, naming what is accepted; null when accepted. */
export function getAutomationScheduleInputError(
  schedule: string,
  label = "Invalid automation trigger.",
  hints: AutomationScheduleRefusalHints = {},
  timeZone = "UTC",
): string | null {
  assertKnownTimeZone(timeZone);
  let ignoredPart: string | null = null;
  try {
    const parsed = parseSchedule(schedule, { strictInput: true });
    if (
      parsed.kind === "cron"
        ? cronHasPossibleOccurrence(parsed, Date.now(), timeZone)
        : parsed.ignoredPart === null
    ) {
      return null;
    }
    ignoredPart = parsed.kind === "rrule" ? parsed.ignoredPart : null;
  } catch {
    // Unparseable input gets the same refusal, without a named part.
  }
  return formatScheduleRefusal(schedule, label, ignoredPart, hints);
}

export function isValidAutomationSchedule(schedule: string, timeZone = "UTC"): boolean {
  return (
    getAutomationScheduleInputError(schedule, "Invalid automation trigger.", {}, timeZone) === null
  );
}

/** Rebuilds a stored RRULE from the cadence that runs, so new-input checks accept it. */
export function withoutIgnoredRruleParts(schedule: string): string {
  try {
    const rule = parseSchedule(schedule);
    if (rule.kind === "cron" || rule.ignoredPart === null) {
      return schedule;
    }
    return [
      `FREQ=${rule.freq}`,
      ...(rule.freq === "WEEKLY" ? [`BYDAY=${rule.byDay.join(",")}`] : []),
      ...(rule.freq === "HOURLY" ? [] : [`BYHOUR=${rule.byHour}`]),
      `BYMINUTE=${rule.byMinute}`,
    ].join(";");
  } catch {
    return schedule;
  }
}

export function isValidAutomationCronSchedule(schedule: string, timeZone = "UTC"): boolean {
  return cronScheduleRuns(schedule, { strictInput: true }, timeZone);
}

export function isRunnableAutomationSchedule(schedule: string, timeZone = "UTC"): boolean {
  return scheduleRuns(schedule, {}, timeZone);
}

export function isRunnableAutomationCronSchedule(schedule: string, timeZone = "UTC"): boolean {
  return cronScheduleRuns(schedule, {}, timeZone);
}

export function parseAutomationRrule(rrule: string): {
  preset: AutomationSchedulePreset;
  hour: number;
  minute: number;
  dayOfWeek: number;
} {
  const rule = parseRrule(rrule);
  if (rule.freq === "HOURLY") {
    return { preset: "hourly", hour: rule.byHour, minute: rule.byMinute, dayOfWeek: 1 };
  }
  if (rule.freq === "DAILY") {
    return { preset: "daily", hour: rule.byHour, minute: rule.byMinute, dayOfWeek: 1 };
  }
  if (rule.byDay.join(",") === WEEKDAY_CODES.join(",")) {
    return { preset: "weekdays", hour: rule.byHour, minute: rule.byMinute, dayOfWeek: 1 };
  }
  if (rule.byDay.length !== 1) {
    throw new Error("Invalid recurrence day.");
  }
  const dayCode = rule.byDay[0];
  const dayOfWeek = dayCode === undefined ? -1 : DAY_CODES.indexOf(dayCode);
  if (dayOfWeek === -1) {
    throw new Error("Invalid recurrence day.");
  }
  return {
    preset: "weekly",
    hour: rule.byHour,
    minute: rule.byMinute,
    dayOfWeek,
  };
}

export function tryParseAutomationRrule(
  rrule: string,
): ReturnType<typeof parseAutomationRrule> | null {
  try {
    return parseAutomationRrule(rrule);
  } catch {
    return null;
  }
}
