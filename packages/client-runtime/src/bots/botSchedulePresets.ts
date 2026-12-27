/* oxlint-disable t3code/no-untranslated-copy -- the legacy plain helper keeps its English contract; UI callers use humanizeBotScheduleLocalized. */
import { mSource, msg, part, plural, type M } from "gt-i18n";

import { scheduleTimeZoneLabel } from "../scheduledTaskTimeZone.ts";
import { weekdayShortLabel } from "../weekdayLabel.ts";

export type BotSchedulePreset =
  | { readonly kind: "daily"; readonly hour: number; readonly minute: number }
  | { readonly kind: "weekdays"; readonly hour: number; readonly minute: number }
  | {
      readonly kind: "weekly";
      readonly days: number[];
      readonly hour: number;
      readonly minute: number;
    }
  | { readonly kind: "hourly"; readonly everyHours: number }
  | { readonly kind: "event"; readonly eventSource: string }
  | { readonly kind: "once"; readonly runAtIso: string }
  | { readonly kind: "custom"; readonly expression: string };

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const DAY_TOKENS: Readonly<Record<string, number>> = {
  SU: 0,
  SUN: 0,
  SUNDAY: 0,
  MO: 1,
  MON: 1,
  MONDAY: 1,
  TU: 2,
  TUE: 2,
  TUESDAY: 2,
  WE: 3,
  WED: 3,
  WEDNESDAY: 3,
  TH: 4,
  THU: 4,
  THURSDAY: 4,
  FR: 5,
  FRI: 5,
  FRIDAY: 5,
  SA: 6,
  SAT: 6,
  SATURDAY: 6,
};

const RRULE_DAY_TOKENS: Readonly<Record<string, number>> = {
  SU: 0,
  SUN: 0,
  MO: 1,
  MON: 1,
  TU: 2,
  TUE: 2,
  WE: 3,
  WED: 3,
  TH: 4,
  THU: 4,
  FR: 5,
  FRI: 5,
  SA: 6,
  SAT: 6,
};

const EVENT_SOURCE_LABELS: Readonly<Record<string, string>> = {
  pr: "When PR changes",
  prs: "When PR changes",
  "pr.changed": "When PR changes",
  pr_changed: "When PR changes",
  pr_changes: "When PR changes",
  "pr-changes": "When PR changes",
  "pr changes": "When PR changes",
  "pull request": "When PR changes",
  "pull-request": "When PR changes",
  pull_request: "When PR changes",
  ci: "When CI changes",
  github: "When a GitHub event arrives",
  slack: "When a Slack message arrives",
  telegram: "When a Telegram message arrives",
  lark: "When a Lark message arrives",
  webhook: "When a webhook arrives",
};

const ISO_RUN_AT =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** A minute-field step (`every N minutes`) is the one sub-hourly cron shape with a plain label. */
const MINUTE_STEP_CRON = /^\*\/(\d{1,2})\s+\*\s+\*\s+\*\s+\*$/;

function isIsoRunAt(value: string): boolean {
  const match = ISO_RUN_AT.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth =
    month === 2 ? (leap ? 29 : 28) : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day <= daysInMonth;
}

function assertIntegerInRange(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function normalizeDays(days: readonly number[]): number[] {
  const result = new Set<number>();
  for (const day of days) {
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new RangeError("days must contain integers from 0 (Sunday) to 6 (Saturday).");
    }
    result.add(day);
  }
  if (result.size === 0) {
    throw new RangeError("Weekly schedules need at least one day.");
  }
  return [...result].sort((left, right) => left - right);
}

export function schedulePresetToCron(preset: BotSchedulePreset): string {
  switch (preset.kind) {
    case "daily": {
      const minute = assertIntegerInRange(preset.minute, 0, 59, "minute");
      const hour = assertIntegerInRange(preset.hour, 0, 23, "hour");
      return `${minute} ${hour} * * *`;
    }
    case "weekdays": {
      const minute = assertIntegerInRange(preset.minute, 0, 59, "minute");
      const hour = assertIntegerInRange(preset.hour, 0, 23, "hour");
      return `${minute} ${hour} * * 1-5`;
    }
    case "weekly": {
      const minute = assertIntegerInRange(preset.minute, 0, 59, "minute");
      const hour = assertIntegerInRange(preset.hour, 0, 23, "hour");
      const days = normalizeDays(preset.days);
      return `${minute} ${hour} * * ${days.join(",")}`;
    }
    case "hourly": {
      const everyHours = assertIntegerInRange(preset.everyHours, 1, 23, "everyHours");
      return everyHours === 1 ? "0 * * * *" : `0 */${everyHours} * * *`;
    }
    case "event": {
      const eventSource = preset.eventSource.trim();
      if (eventSource.length === 0) {
        throw new RangeError("eventSource must not be empty.");
      }
      return `event:${eventSource}`;
    }
    case "once": {
      const runAtIso = preset.runAtIso.trim();
      if (!isIsoRunAt(runAtIso)) {
        throw new RangeError("runAtIso must be an ISO date and time with a UTC or offset suffix.");
      }
      return `once:${runAtIso}`;
    }
    case "custom":
      return preset.expression.trim();
  }
}

function parseSingleInt(value: string, min: number, max: number): number | undefined {
  if (!/^\d{1,2}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : undefined;
}

function parseDayEndpoint(raw: string): number | undefined {
  const token = raw.trim().toUpperCase();
  if (token.length === 0) return undefined;
  const named = DAY_TOKENS[token];
  if (named !== undefined) return named;
  if (/^[0-7]$/.test(token)) return Number(token);
  return undefined;
}

function parseCronDayField(field: string): number[] | undefined {
  const upper = field.toUpperCase();
  if (upper.includes("/")) return undefined;
  const days = new Set<number>();
  for (const term of upper.split(",")) {
    if (term.length === 0) return undefined;
    const rangeParts = term.split("-");
    if (rangeParts.length === 1) {
      const value = parseDayEndpoint(term);
      if (value === undefined) return undefined;
      days.add(value === 7 ? 0 : value);
      continue;
    }
    if (rangeParts.length !== 2) return undefined;
    const start = parseDayEndpoint(rangeParts[0]!);
    const end = parseDayEndpoint(rangeParts[1]!);
    if (start === undefined || end === undefined || start > end) return undefined;
    for (let day = start; day <= end; day += 1) {
      days.add(day === 7 ? 0 : day);
    }
  }
  return days.size === 0 ? undefined : [...days].sort((left, right) => left - right);
}

function parseCronSchedule(trimmed: string): BotSchedulePreset | undefined {
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minuteField, hourField, dayOfMonthField, monthField, dayOfWeekField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (dayOfMonthField !== "*" || monthField !== "*") return undefined;

  const minuteValue = parseSingleInt(minuteField, 0, 59);
  if (minuteValue === 0) {
    if (hourField === "*") return { kind: "hourly", everyHours: 1 };
    const stepMatch = /^\*\/(\d{1,2})$/.exec(hourField);
    if (stepMatch !== null) {
      const everyHours = parseSingleInt(stepMatch[1]!, 1, 23);
      return everyHours === undefined ? undefined : { kind: "hourly", everyHours };
    }
  }
  if (minuteValue === undefined) return undefined;
  const hour = parseSingleInt(hourField, 0, 23);
  if (hour === undefined) return undefined;

  if (dayOfWeekField === "*") {
    return { kind: "daily", hour, minute: minuteValue };
  }
  const dayOfWeek = dayOfWeekField.toUpperCase();
  if (dayOfWeek === "1-5" || dayOfWeek === "MON-FRI") {
    return { kind: "weekdays", hour, minute: minuteValue };
  }
  const days = parseCronDayField(dayOfWeek);
  if (days === undefined) return undefined;
  // Mon–Fri is the Weekdays preset; a five-day Weekly pill would contradict its own label.
  if (days.length === 5 && days.every((day, index) => day === index + 1)) {
    return { kind: "weekdays", hour, minute: minuteValue };
  }
  return { kind: "weekly", days, hour, minute: minuteValue };
}

function parseRruleDayToken(raw: string): number | undefined {
  return RRULE_DAY_TOKENS[raw.trim().toUpperCase()];
}

function parseRruleSchedule(trimmed: string): BotSchedulePreset | undefined {
  const body = trimmed.replace(/^RRULE:/i, "");
  const entries = new Map<string, string>();
  for (const rawPart of body.split(";")) {
    const part = rawPart.trim();
    if (part.length === 0) continue;
    const separator = part.indexOf("=");
    if (separator <= 0 || separator !== part.lastIndexOf("=")) return undefined;
    const key = part.slice(0, separator).trim().toUpperCase();
    const value = part
      .slice(separator + 1)
      .trim()
      .toUpperCase();
    if (key.length === 0 || value.length === 0 || entries.has(key)) return undefined;
    entries.set(key, value);
  }
  const freq = entries.get("FREQ");
  if (freq !== "HOURLY" && freq !== "DAILY" && freq !== "WEEKLY") return undefined;

  const intervalField = entries.get("INTERVAL");
  const interval =
    intervalField === undefined || intervalField === "1" ? 1 : parseSingleInt(intervalField, 1, 23);
  if (interval === undefined) return undefined;
  if (interval !== 1 && freq !== "HOURLY") return undefined;

  for (const [key, value] of entries) {
    if (key === "FREQ" || key === "INTERVAL") continue;
    if (key === "BYSECOND" && value === "0") continue;
    if (key === "WKST") {
      if (parseRruleDayToken(value) === undefined) return undefined;
      continue;
    }
    if (key === "BYHOUR" || key === "BYMINUTE" || key === "BYDAY") continue;
    return undefined;
  }
  if (freq === "HOURLY" && (entries.has("BYHOUR") || entries.has("BYDAY"))) return undefined;
  if (freq === "DAILY" && entries.has("BYDAY")) return undefined;

  const byHour = entries.get("BYHOUR");
  const byMinute = entries.get("BYMINUTE");
  const hour = byHour === undefined ? 9 : parseSingleInt(byHour, 0, 23);
  const minute = byMinute === undefined ? 0 : parseSingleInt(byMinute, 0, 59);
  if (hour === undefined || minute === undefined) return undefined;

  if (freq === "HOURLY") {
    if (minute !== 0) return undefined;
    return { kind: "hourly", everyHours: interval };
  }
  if (freq === "DAILY") {
    return { kind: "daily", hour, minute };
  }

  const byDay = entries.get("BYDAY");
  if (byDay === undefined) return undefined;
  const days = new Set<number>();
  for (const token of byDay.split(",")) {
    const day = parseRruleDayToken(token);
    if (day === undefined) return undefined;
    days.add(day);
  }
  if (days.size === 0) return undefined;
  const sortedDays = [...days].sort((left, right) => left - right);
  if (sortedDays.length === 5 && sortedDays.every((day, index) => day === index + 1)) {
    return { kind: "weekdays", hour, minute };
  }
  return { kind: "weekly", days: sortedDays, hour, minute };
}

function parseScheduleExpression(trimmed: string): BotSchedulePreset | undefined {
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("event:")) {
    const eventSource = trimmed.slice("event:".length).trim();
    return eventSource.length === 0 ? undefined : { kind: "event", eventSource };
  }
  if (lower.startsWith("once:")) {
    const runAtIso = trimmed.slice("once:".length).trim();
    return isIsoRunAt(runAtIso) ? { kind: "once", runAtIso } : undefined;
  }
  if (isIsoRunAt(trimmed)) return { kind: "once", runAtIso: trimmed };
  if (lower.startsWith("rrule:") || trimmed.includes("=")) {
    return parseRruleSchedule(trimmed);
  }
  return parseCronSchedule(trimmed);
}

/**
 * Parses a stored cron or RRULE schedule into the visual preset the editor shows.
 * `kind` is an optional fallback for records with no stored schedule, such as an event source.
 * Exotic expressions fall back to `"custom"` so the raw expression is never lost.
 */
export function parseScheduleToPreset(
  schedule: string | null | undefined,
  kind?: string | null,
): BotSchedulePreset {
  const trimmed = schedule?.trim() ?? "";
  if (trimmed.length > 0) {
    return parseScheduleExpression(trimmed) ?? { kind: "custom", expression: trimmed };
  }
  const hint = kind?.trim() ?? "";
  if (hint.length === 0) return { kind: "custom", expression: "" };
  if (hint.toLowerCase() === "event") return { kind: "event", eventSource: "" };
  const parsedHint = parseScheduleExpression(hint);
  if (parsedHint !== undefined) return parsedHint;
  return { kind: "event", eventSource: hint };
}

function formatTimeOfDay(hour: number, minute: number): string {
  const period = hour < 12 ? "AM" : "PM";
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${displayHour}:${String(minute).padStart(2, "0")} ${period}`;
}

/**
 * Concise zone label for display: the short zone name when the runtime knows the zone, else the
 * IANA path itself (`America/Argentina/Buenos_Aires` -> `Buenos Aires`) instead of the raw id.
 */
export function friendlyTimeZoneLabel(timeZone: string): string {
  const trimmed = timeZone.trim();
  if (trimmed.length === 0) return "";
  const known = scheduleTimeZoneLabel(trimmed);
  if (known !== undefined) return known;
  const segment =
    trimmed
      .split("/")
      .filter((part) => part.length > 0)
      .at(-1) ?? trimmed;
  return segment.replaceAll("_", " ");
}

function timeZoneSuffix(timeZone: string | undefined, includeTimeZone: boolean): string {
  if (!includeTimeZone) return "";
  const label = timeZone === undefined ? "" : friendlyTimeZoneLabel(timeZone);
  return label.length === 0 ? "" : ` ${label}`;
}

function humanizeOnce(
  runAtIso: string,
  timeZone: string | undefined,
  includeTimeZone: boolean,
): string {
  if (!isIsoRunAt(runAtIso)) return "Once";
  const timestamp = Date.parse(runAtIso);
  if (!Number.isFinite(timestamp)) return "Once";
  const requestedZone = timeZone?.trim() ?? "";
  const zone =
    requestedZone.length > 0 && scheduleTimeZoneLabel(requestedZone) !== undefined
      ? requestedZone
      : "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(timestamp);
    const readPart = (type: "month" | "day" | "year" | "hour" | "minute" | "dayPeriod") =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    const date = `${readPart("month")} ${readPart("day")}, ${readPart("year")}`;
    const time = `${readPart("hour")}:${readPart("minute")} ${readPart("dayPeriod")}`;
    const zoneLabel = includeTimeZone
      ? (scheduleTimeZoneLabel(zone, runAtIso) ?? (zone === "UTC" ? "UTC" : undefined))
      : undefined;
    return `Once on ${date} at ${time}${zoneLabel === undefined ? "" : ` ${zoneLabel}`}`;
  } catch {
    return "Once";
  }
}

function humanizeCustomExpression(expression: string): string {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return "Not scheduled";
  const step = MINUTE_STEP_CRON.exec(trimmed);
  if (step !== null) {
    const minutes = Number(step[1]);
    if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 59) {
      return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
    }
  }
  return `Custom (${trimmed})`;
}

function humanizePreset(
  preset: BotSchedulePreset,
  timeZone: string | undefined,
  includeTimeZone: boolean,
): string {
  switch (preset.kind) {
    case "daily":
      return `Every day at ${formatTimeOfDay(preset.hour, preset.minute)}${timeZoneSuffix(timeZone, includeTimeZone)}`;
    case "weekdays":
      return `Weekdays at ${formatTimeOfDay(preset.hour, preset.minute)}${timeZoneSuffix(timeZone, includeTimeZone)}`;
    case "weekly": {
      const days = [...new Set(preset.days)]
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
        .sort((left, right) => left - right);
      const time = formatTimeOfDay(preset.hour, preset.minute);
      const suffix = timeZoneSuffix(timeZone, includeTimeZone);
      if (days.length === 7) return `Every day at ${time}${suffix}`;
      if (days.length === 5 && days.every((day, index) => day === index + 1)) {
        return `Weekdays at ${time}${suffix}`;
      }
      if (days.length === 0) return `Weekly${suffix}`;
      return `${days.map((day) => WEEKDAY_LABELS[day]).join(", ")} at ${time}${suffix}`;
    }
    case "hourly":
      return preset.everyHours <= 1 ? "Every hour" : `Every ${preset.everyHours} hours`;
    case "event": {
      const source = preset.eventSource.trim();
      if (source.length === 0) return "When an event arrives";
      const known = EVENT_SOURCE_LABELS[source.toLowerCase()];
      if (known !== undefined) return known;
      if (/^when\b/i.test(source)) return `${source[0]!.toUpperCase()}${source.slice(1)}`;
      return `When ${source}`;
    }
    case "once":
      return humanizeOnce(preset.runAtIso, timeZone, includeTimeZone);
    case "custom":
      return humanizeCustomExpression(preset.expression);
  }
}

export interface BotScheduleHumanizeOptions {
  /** Set `false` when the caller already shows the zone next to the label. Defaults to `true`. */
  readonly includeTimeZone?: boolean | undefined;
}

/**
 * Human-friendly schedule label; standard cron/RRULE never falls back to the raw expression.
 * The zone appears once, as its short name, and only when `includeTimeZone` is not `false`.
 */
export function humanizeBotSchedule(
  schedule: string | null | undefined,
  timeZone?: string,
  options?: boolean | BotScheduleHumanizeOptions | undefined,
): string {
  const includeTimeZone =
    (typeof options === "boolean" ? options : options?.includeTimeZone) ?? true;
  return humanizePreset(parseScheduleToPreset(schedule), timeZone, includeTimeZone);
}

const LOCALIZED_EVENT_SOURCE_LABELS = {
  pr: msg("When PR changes"),
  prs: msg("When PR changes"),
  "pr.changed": msg("When PR changes"),
  pr_changed: msg("When PR changes"),
  pr_changes: msg("When PR changes"),
  "pr-changes": msg("When PR changes"),
  "pr changes": msg("When PR changes"),
  "pull request": msg("When PR changes"),
  "pull-request": msg("When PR changes"),
  pull_request: msg("When PR changes"),
  ci: msg("When CI changes"),
  github: msg("When a GitHub event arrives"),
  slack: msg("When a Slack message arrives"),
  telegram: msg("When a Telegram message arrives"),
  lark: msg("When a Lark message arrives"),
  webhook: msg("When a webhook arrives"),
} as const;

const localizedTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const localizedDateFormatters = new Map<string, Intl.DateTimeFormat>();
const localizedZoneFormatters = new Map<string, Intl.DateTimeFormat>();

function localizedTimeFormatter(locale: string, timeZone: string): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}`;
  let formatter = localizedTimeFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
    localizedTimeFormatters.set(key, formatter);
  }
  return formatter;
}

function localizedDateFormatter(locale: string, timeZone: string): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}`;
  let formatter = localizedDateFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone,
    });
    localizedDateFormatters.set(key, formatter);
  }
  return formatter;
}

function localizedZoneLabel(
  timeZone: string | undefined,
  runAtIso: string | null,
  locale: string,
): string {
  const trimmed = timeZone?.trim() ?? "";
  if (trimmed.length === 0) return "";
  if (trimmed === "UTC" || trimmed === "Etc/UTC" || trimmed === "GMT") return "UTC";
  try {
    const timeZoneName = runAtIso === null ? "shortGeneric" : "short";
    const key = `${locale}|${trimmed}|${timeZoneName}`;
    let formatter = localizedZoneFormatters.get(key);
    if (formatter === undefined) {
      formatter = new Intl.DateTimeFormat(locale, { timeZone: trimmed, timeZoneName });
      localizedZoneFormatters.set(key, formatter);
    }
    const name = formatter
      .formatToParts(runAtIso === null ? undefined : Date.parse(runAtIso))
      .find((entry) => entry.type === "timeZoneName")?.value;
    if (name !== undefined && name.length > 0) return name;
  } catch {
    // Fall back to the friendly IANA segment below.
  }
  return friendlyTimeZoneLabel(trimmed);
}

/** Locale-aware display label for a schedule time zone, preserving the explicit zone. */
export function localizedBotTimeZoneLabel(
  timeZone: string | undefined,
  locale?: string | undefined,
): string {
  return localizedZoneLabel(timeZone, null, locale?.trim() || "en-US");
}

function localizedTimeZoneSuffix(
  timeZone: string | undefined,
  includeTimeZone: boolean,
  locale: string,
): string {
  if (!includeTimeZone) return "";
  const label = localizedZoneLabel(timeZone, null, locale);
  return label.length === 0 ? "" : ` ${label}`;
}

function localizedTimeOfDay(hour: number, minute: number, locale: string): string {
  return localizedTimeFormatter(locale, "UTC").format(Date.UTC(2000, 0, 1, hour, minute));
}

function localizedOnce(
  runAtIso: string,
  timeZone: string | undefined,
  includeTimeZone: boolean,
  resolve: M,
  locale: string,
): string {
  if (!isIsoRunAt(runAtIso)) return resolve(msg("Once"));
  const timestamp = Date.parse(runAtIso);
  if (!Number.isFinite(timestamp)) return resolve(msg("Once"));
  const requestedZone = timeZone?.trim() ?? "";
  const zone =
    requestedZone.length > 0 && scheduleTimeZoneLabel(requestedZone) !== undefined
      ? requestedZone
      : "UTC";
  try {
    const date = localizedDateFormatter(locale, zone).format(timestamp);
    const time = localizedTimeFormatter(locale, zone).format(timestamp);
    const zoneLabel = includeTimeZone ? localizedZoneLabel(zone, runAtIso, locale) : "";
    return zoneLabel.length === 0
      ? resolve(msg`Once on ${{ date }} at ${{ time }}`)
      : resolve(msg`Once on ${{ date }} at ${{ time }} ${{ zone: zoneLabel }}`);
  } catch {
    return resolve(msg("Once"));
  }
}

function localizedCustomExpression(expression: string, resolve: M): string {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return resolve(msg("Not scheduled"));
  const step = MINUTE_STEP_CRON.exec(trimmed);
  if (step !== null) {
    const minutes = Number(step[1]);
    if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 59) {
      if (minutes === 1) return resolve(msg("Every minute"));
      const count = minutes;
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Every ${{ count }} minute`,
            other: part`Every ${{ count }} minutes`,
          },
        )}`,
      );
    }
  }
  return resolve(msg`Custom (${{ expression: trimmed }})`);
}

function localizedPreset(
  preset: BotSchedulePreset,
  timeZone: string | undefined,
  includeTimeZone: boolean,
  resolve: M,
  locale: string,
): string {
  const timeWithZone = (hour: number, minute: number): string =>
    `${localizedTimeOfDay(hour, minute, locale)}${localizedTimeZoneSuffix(timeZone, includeTimeZone, locale)}`;
  switch (preset.kind) {
    case "daily":
      return resolve(msg`Every day at ${{ time: timeWithZone(preset.hour, preset.minute) }}`);
    case "weekdays":
      return resolve(msg`Weekdays at ${{ time: timeWithZone(preset.hour, preset.minute) }}`);
    case "weekly": {
      const days = [...new Set(preset.days)]
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
        .sort((left, right) => left - right);
      const time = timeWithZone(preset.hour, preset.minute);
      if (days.length === 7) return resolve(msg`Every day at ${{ time }}`);
      if (days.length === 5 && days.every((day, index) => day === index + 1)) {
        return resolve(msg`Weekdays at ${{ time }}`);
      }
      if (days.length === 0) {
        const zone = localizedTimeZoneSuffix(timeZone, includeTimeZone, locale);
        return zone.length === 0 ? resolve(msg("Weekly")) : resolve(msg`Weekly${{ zone }}`);
      }
      const dayLabels = days.map((day) => weekdayShortLabel(day, locale)).join(", ");
      return resolve(msg`${{ days: dayLabels }} at ${{ time }}`);
    }
    case "hourly": {
      if (preset.everyHours <= 1) return resolve(msg("Every hour"));
      const count = preset.everyHours;
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Every ${{ count }} hour`,
            other: part`Every ${{ count }} hours`,
          },
        )}`,
      );
    }
    case "event": {
      const source = preset.eventSource.trim();
      if (source.length === 0) return resolve(msg("When an event arrives"));
      const known =
        LOCALIZED_EVENT_SOURCE_LABELS[
          source.toLowerCase() as keyof typeof LOCALIZED_EVENT_SOURCE_LABELS
        ];
      if (known !== undefined) return resolve(known);
      if (/^when\b/i.test(source)) return `${source[0]!.toUpperCase()}${source.slice(1)}`;
      return resolve(msg`When ${{ source }}`);
    }
    case "once":
      return localizedOnce(preset.runAtIso, timeZone, includeTimeZone, resolve, locale);
    case "custom":
      return localizedCustomExpression(preset.expression, resolve);
  }
}

export interface BotScheduleLocalizedHumanizeOptions extends BotScheduleHumanizeOptions {
  /** Message resolver bound to the active locale; defaults to the source-language resolver. */
  readonly resolve?: M | undefined;
  /** BCP 47 locale used for weekday, time and date formatting; defaults to en-US. */
  readonly locale?: string | undefined;
}

/**
 * Locale-aware schedule label for user-facing surfaces. Keeps the stored schedule and explicit
 * time zone unchanged; only the presentation (phrases, weekdays, clock and date) follows the UI.
 */
export function humanizeBotScheduleLocalized(
  schedule: string | null | undefined,
  timeZone?: string,
  options?: boolean | BotScheduleLocalizedHumanizeOptions | undefined,
): string {
  const includeTimeZone =
    (typeof options === "boolean" ? options : options?.includeTimeZone) ?? true;
  const resolve = typeof options === "boolean" ? mSource : (options?.resolve ?? mSource);
  const locale = (typeof options === "boolean" ? undefined : options?.locale)?.trim() || "en-US";
  return localizedPreset(
    parseScheduleToPreset(schedule),
    timeZone,
    includeTimeZone,
    resolve,
    locale,
  );
}

/**
 * Only http(s) links without embedded credentials are safe to hand to a platform opener; the
 * suggestion text comes from a model, so anything else is dropped instead of rendered.
 */
export function safeSuggestionLink(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.href;
}

/** Link text for a URL that already passed `safeSuggestionLink`. */
export function suggestionLinkLabel(safeUrl: string): string {
  let host: string;
  try {
    host = new URL(safeUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "Open link";
  }
  return host.length === 0 ? "Open link" : `Open ${host}`;
}
