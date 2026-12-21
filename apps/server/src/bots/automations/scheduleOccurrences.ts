// oxlint-disable effecttsgo/global-date -- Pure timestamp scans use JS Date/Intl outside an Effect runtime.
/**
 * Pure automation schedule occurrence scans in an explicit IANA time zone.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/shared/automations/scheduling/automation-schedule-occurrences.ts.
 */

import {
  automationScheduleCalendar,
  cronDateMatches,
  cronMatches,
  cronWallDateMatches,
  floorToMinute,
  parseSchedule,
  type AutomationSchedulePreset,
  type ParsedCron,
  type ParsedRrule,
  type ParsedSchedule,
  type ScheduleCalendar,
} from "./scheduleParsing.ts";

const MINUTE_MS = 60 * 1000;
const MINUTES_PER_DAY = 24 * 60;
const DAY_MS = MINUTES_PER_DAY * MINUTE_MS;
// Valid cron expressions like Feb 29 can have an 8-year gap across non-leap centuries.
const CRON_SCAN_DAYS = 9 * 366;
const CRON_SCAN_MINUTES = CRON_SCAN_DAYS * MINUTES_PER_DAY;
const DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

function dayMatches(rule: ParsedRrule, calendar: ScheduleCalendar, timestamp: number): boolean {
  if (rule.freq === "DAILY") {
    return true;
  }
  const weekday = calendar.fields(timestamp).weekday;
  const code = weekday === undefined ? undefined : DAY_CODES[weekday];
  return code !== undefined && rule.byDay.includes(code);
}

/** The nearest time after `anchor` (direction 1) or at or before it (-1) that `timesOn` names. */
function scanDayCandidates(
  calendar: ScheduleCalendar,
  anchor: number,
  direction: 1 | -1,
  days: number,
  timesOn: (day: number) => number[],
): number | null {
  let day = calendar.startOfDay(anchor);
  for (let index = 0; index < days; index += 1) {
    let nearest: number | null = null;
    for (const candidate of timesOn(day)) {
      const inRange = direction === 1 ? candidate > anchor : candidate <= anchor;
      if (inRange && (nearest === null || (candidate - nearest) * direction < 0)) {
        nearest = candidate;
      }
    }
    if (nearest !== null) {
      return nearest;
    }
    day = calendar.addDays(day, direction);
  }
  return null;
}

function rruleTimesOn(rule: ParsedRrule, calendar: ScheduleCalendar, day: number): number[] {
  const candidate = calendar.atTime(day, rule.byHour, rule.byMinute);
  return dayMatches(rule, calendar, candidate) ? [candidate] : [];
}

// Fixed times resolve as RRULE times do (RFC 5545): a fall-back repeat fires once on its first
// pass, and a time spring-forward skips fires the gap's length later.
function fixedCronTimesOn(rule: ParsedCron, calendar: ScheduleCalendar, day: number): number[] {
  if (!cronDateMatches(rule, day, calendar)) {
    return [];
  }
  const times: number[] = [];
  for (const hour of rule.hours) {
    for (const minute of rule.minutes) {
      times.push(calendar.atTime(day, hour, minute));
    }
  }
  return times;
}

function timesOnDay(rule: ParsedSchedule, calendar: ScheduleCalendar): (day: number) => number[] {
  return rule.kind === "cron"
    ? (day) => fixedCronTimesOn(rule, calendar, day)
    : (day) => rruleTimesOn(rule, calendar, day);
}

function scansMinutes(rule: ParsedSchedule): boolean {
  return rule.kind === "cron" ? !rule.fixedTime : rule.freq === "HOURLY";
}

// Every wall date within a UTC day is that date or a neighbor, even across a midnight rollback.
function cronCouldMatchUtcDay(rule: ParsedCron, timestamp: number): boolean {
  const date = new Date(timestamp);
  // Date.UTC in the zoned calendar remaps years 0-99, including dates bordering year 100.
  if (date.getUTCFullYear() <= 100) {
    return true;
  }
  for (let delta = -1; delta <= 1; delta += 1) {
    date.setTime(timestamp + delta * DAY_MS);
    if (
      cronWallDateMatches(rule, {
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        weekday: date.getUTCDay(),
      })
    ) {
      return true;
    }
  }
  return false;
}

// Walk absolute minutes near possible dates so both passes of a repeated hour stay reachable.
function scanMinutes(
  rule: ParsedSchedule,
  calendar: ScheduleCalendar,
  dtstart: number,
  candidate: number,
  direction: 1 | -1,
): number | null {
  const boundary = direction === 1 ? 0 : MINUTE_MS;
  let remaining = CRON_SCAN_MINUTES;
  while (remaining > 0 && candidate >= dtstart) {
    if (
      rule.kind === "cron" &&
      (candidate + boundary) % DAY_MS === 0 &&
      !cronCouldMatchUtcDay(rule, candidate)
    ) {
      candidate += direction * DAY_MS;
      remaining -= MINUTES_PER_DAY;
      continue;
    }
    const matches =
      rule.kind === "cron"
        ? cronMatches(rule, candidate, calendar)
        : calendar.fields(candidate).minute === rule.byMinute;
    if (matches) {
      return candidate;
    }
    candidate += direction * MINUTE_MS;
    remaining -= 1;
  }
  return null;
}

export function buildAutomationRrule(args: {
  preset: Exclude<AutomationSchedulePreset, "custom">;
  hour: number;
  minute: number;
  dayOfWeek?: number;
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)));
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)));
  if (args.preset === "hourly") {
    return `FREQ=HOURLY;BYMINUTE=${minute}`;
  }
  if (args.preset === "weekdays") {
    return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=${hour};BYMINUTE=${minute}`;
  }
  if (args.preset === "weekly") {
    const day = DAY_CODES[Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)))];
    return `FREQ=WEEKLY;BYDAY=${day};BYHOUR=${hour};BYMINUTE=${minute}`;
  }
  return `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`;
}

export function buildAutomationCronSchedule(args: {
  preset: Exclude<AutomationSchedulePreset, "custom">;
  hour: number;
  minute: number;
  dayOfWeek?: number;
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)));
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)));
  if (args.preset === "hourly") {
    return `${minute} * * * *`;
  }
  if (args.preset === "weekdays") {
    return `${minute} ${hour} * * 1-5`;
  }
  if (args.preset === "weekly") {
    const day = Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)));
    return `${minute} ${hour} * * ${day}`;
  }
  return `${minute} ${hour} * * *`;
}

/** `timeZone` is the automation's IANA zone; its hours and days are read on that wall clock. */
export function nextAutomationOccurrenceAfter(
  rrule: string,
  dtstart: number,
  after: number,
  timeZone: string,
): number {
  const rule = parseSchedule(rrule);
  const calendar = automationScheduleCalendar(timeZone);
  if (scansMinutes(rule)) {
    let first = floorToMinute(Math.max(dtstart, after));
    if (first <= after || first < dtstart) {
      first += MINUTE_MS;
    }
    const candidate = scanMinutes(rule, calendar, dtstart, first, 1);
    if (candidate === null) {
      throw new Error("Unable to compute next automation run.");
    }
    return candidate;
  }
  const candidate = scanDayCandidates(
    calendar,
    Math.max(dtstart - 1, after),
    1,
    CRON_SCAN_DAYS,
    timesOnDay(rule, calendar),
  );
  if (candidate === null) {
    throw new Error("Unable to compute next automation run.");
  }
  return candidate;
}

export function latestAutomationOccurrenceAtOrBefore(
  rrule: string,
  dtstart: number,
  now: number,
  timeZone: string,
): number | null {
  if (now < dtstart) {
    return null;
  }
  const rule = parseSchedule(rrule);
  const calendar = automationScheduleCalendar(timeZone);
  if (scansMinutes(rule)) {
    return scanMinutes(rule, calendar, dtstart, floorToMinute(now), -1);
  }
  // Back to dtstart and no further; two spare days cover partial ends and short DST days.
  const days = Math.min(CRON_SCAN_DAYS, Math.ceil((now - dtstart) / DAY_MS) + 2);
  const candidate = scanDayCandidates(calendar, now, -1, days, timesOnDay(rule, calendar));
  return candidate !== null && candidate >= dtstart ? candidate : null;
}
