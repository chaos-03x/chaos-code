// oxlint-disable effecttsgo/global-date -- Fixed instants keep DST and rollover assertions deterministic.
/**
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Coverage for the ported schedule parsing/occurrence logic and homepage card rules.
 */

import { describe, expect, it } from "@effect/vitest";

import {
  AUTOMATION_CARD_CAP,
  botAutomationCardRows,
  botAutomationCardView,
  botNextRun,
  botRunningRow,
  botUpcomingRows,
  lookAroundSupported,
  rankAutomationCardRows,
  tidyUpSupported,
  type AutomationCardActivity,
  type AutomationCardBot,
  type AutomationCardRunStatus,
  type BotAutomationRow,
} from "./automationCard.ts";
import {
  buildAutomationCronSchedule,
  buildAutomationRrule,
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter,
} from "./scheduleOccurrences.ts";
import {
  getAutomationScheduleInputError,
  isValidAutomationCronSchedule,
  isValidAutomationSchedule,
  isRunnableAutomationCronSchedule,
  isRunnableAutomationSchedule,
  parseCronExpression,
  parseSchedule,
  withoutIgnoredRruleParts,
} from "./scheduleParsing.ts";

const DTSTART = Date.parse("2027-01-01T00:00:00Z");
const SHANGHAI = "Asia/Shanghai";
const LOS_ANGELES = "America/Los_Angeles";
const UTC = "UTC";

const iso = (timestamp: number): string => new Date(timestamp).toISOString();
const at = (value: string): number => Date.parse(value);
const next = (schedule: string, after: string | number, timeZone: string): number =>
  nextAutomationOccurrenceAfter(
    schedule,
    DTSTART,
    typeof after === "number" ? after : at(after),
    timeZone,
  );

function collectRuns(schedule: string, from: string, to: string, timeZone: string): string[] {
  const runs: string[] = [];
  let after = at(from);
  for (;;) {
    after = nextAutomationOccurrenceAfter(schedule, DTSTART, after, timeZone);
    if (after > at(to)) {
      return runs;
    }
    runs.push(iso(after));
  }
}

describe("schedule parsing", () => {
  it("parses cron fields, nested steps and weekday restrictions", () => {
    const officeHours = parseCronExpression("0 9-17/2 * * 1-5", { strictInput: true });
    expect([...officeHours.hours].sort((left, right) => left - right)).toEqual([9, 11, 13, 15, 17]);
    expect([...officeHours.daysOfWeek].sort((left, right) => left - right)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(officeHours.fixedTime).toBe(true);
    expect([...parseCronExpression("0 9 1 * *", { strictInput: true }).daysOfMonth]).toEqual([1]);
    expect(parseSchedule("0 9 1 * *").kind).toBe("cron");
  });

  it("canonicalizes mixed-case RRULE keywords and keeps cron text untouched", () => {
    const schedule = "freq=WeEkLy;byday=mo,Fr;BYHOUR=9;BYMINUTE=15;wkst=su";
    expect(getAutomationScheduleInputError(schedule)).toBeNull();
    const start = at("2026-12-02T00:00:00Z");
    expect(nextAutomationOccurrenceAfter(schedule, start, start, UTC)).toBe(
      at("2026-12-04T09:15:00Z"),
    );
    expect(getAutomationScheduleInputError("0 9 * * mon")).toBeNull();
  });

  it("rebuilds stored RRULEs with dropped parts into runnable input", () => {
    const stored = "FREQ=DAILY;BYHOUR=0x10;BYMINUTE=1e1";
    expect(withoutIgnoredRruleParts(stored)).toBe("FREQ=DAILY;BYHOUR=16;BYMINUTE=10");
    expect(getAutomationScheduleInputError(withoutIgnoredRruleParts(stored))).toBeNull();
    expect(withoutIgnoredRruleParts("0 9 * * 1-5")).toBe("0 9 * * 1-5");
  });

  it("builds standard cron and RRULE presets", () => {
    expect(buildAutomationCronSchedule({ preset: "weekdays", hour: 9, minute: 5 })).toBe(
      "5 9 * * 1-5",
    );
    expect(
      buildAutomationCronSchedule({ preset: "weekly", hour: 9, minute: 0, dayOfWeek: 3 }),
    ).toBe("0 9 * * 3");
    expect(buildAutomationCronSchedule({ preset: "daily", hour: 9, minute: 0 })).toBe("0 9 * * *");
    expect(buildAutomationCronSchedule({ preset: "hourly", hour: 0, minute: 15 })).toBe(
      "15 * * * *",
    );
    expect(buildAutomationRrule({ preset: "weekdays", hour: 9, minute: 0 })).toBe(
      "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0",
    );
    expect(buildAutomationRrule({ preset: "weekly", hour: 9, minute: 0, dayOfWeek: 1 })).toBe(
      "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0",
    );
    expect(buildAutomationRrule({ preset: "daily", hour: 9, minute: 0 })).toBe(
      "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
    );
    expect(buildAutomationRrule({ preset: "hourly", hour: 0, minute: 30 })).toBe(
      "FREQ=HOURLY;BYMINUTE=30",
    );
  });
});

describe("schedule input rejection", () => {
  it.each([
    "0 9 * *",
    "0 9 * * * *",
    "60 9 * * *",
    "0 24 * * *",
    "0 0 0 * *",
    "0 9 * * 8",
    "0 9 * * 6-0",
    "0x10 * * * *",
    "1e1 * * * *",
    "+5 * * * *",
    "5.0 * * * *",
    "*/0b10 * * * *",
    "*/90 * * * *",
    "0 0 31 2 *",
  ])("rejects invalid cron %j", (schedule) => {
    expect(isValidAutomationSchedule(schedule)).toBe(false);
    expect(isValidAutomationCronSchedule(schedule)).toBe(false);
    expect(getAutomationScheduleInputError(schedule)).toContain("Invalid automation trigger.");
  });

  it.each([
    ["FREQ=SECONDLY;BYMINUTE=0", "Invalid automation trigger."],
    ["FREQ=DAILY;BYHOUR=24;BYMINUTE=0", "Invalid automation trigger."],
    ["FREQ=DAILY;BYMINUTE=60", "Invalid automation trigger."],
    ["FREQ=WEEKLY;BYHOUR=9;BYMINUTE=0", "Invalid automation trigger."],
    ["FREQ=WEEKLY;BYDAY=MO,BOGUS;BYHOUR=9;BYMINUTE=0", "Invalid automation trigger."],
    ["FREQ=DAILY;BYDAY=MO;BYHOUR=9;BYMINUTE=0", '"BYDAY=MO"'],
    ["FREQ=HOURLY;BYHOUR=9;BYMINUTE=0", '"BYHOUR=9"'],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;BYHOUR=11;BYMINUTE=0", '"INTERVAL=2"'],
    ["FREQ=DAILY;COUNT=1", '"COUNT=1"'],
    ["FREQ=DAILY;BYMINUTE=", '"BYMINUTE="'],
    ["FREQ=DAILY;BYHOUR=0x10;BYMINUTE=0", '"BYHOUR=0X10"'],
    ["FREQ=DAILY;BYHOUR=9;BYMINUTE=5.0", '"BYMINUTE=5.0"'],
    ["FREQ=WEEKLY;BYDAY=MO,,FR;BYHOUR=9", '"BYDAY=MO,,FR"'],
  ])("rejects invalid RRULE %j", (schedule, reason) => {
    expect(getAutomationScheduleInputError(schedule)).toContain(reason);
    expect(isValidAutomationSchedule(schedule)).toBe(false);
  });

  it("describes unsupported RRULE wrappers while still pointing at accepted forms", () => {
    const wrapped = getAutomationScheduleInputError("RRULE:FREQ=DAILY;COUNT=1", "Bad.", {
      extraForms: "hourly",
      oneTimeRun: "For a single run, use --once.",
    });
    expect(wrapped).toContain('Drop the "RRULE:" prefix.');
    expect(wrapped).toContain("DTSTART, UNTIL and COUNT are not supported.");
    expect(wrapped).toContain("For a single run, use --once.");
    expect(wrapped).toContain("hourly");
  });

  it("accepts valid cron and RRULE input, including no-op stored parts", () => {
    for (const schedule of [
      "*/10 * * * *",
      "0 9 1 * *",
      "0 9-17/2 * * 1-5",
      "05 9 1-15/2 JAN-mar MON-fri",
      "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0;",
      "FREQ=WEEKLY;INTERVAL=1;WKST=MO;BYDAY=MO;BYHOUR=9;BYMINUTE=0;BYSECOND=0",
      "FREQ=DAILY;BYHOUR=09;BYMINUTE=05",
      "0 9 * * 0-7",
      "0 9 * * 1-7",
    ]) {
      expect(getAutomationScheduleInputError(schedule)).toBeNull();
      expect(isValidAutomationSchedule(schedule)).toBe(true);
    }
  });

  it("keeps legacy stored schedules runnable when strict new input refuses them", () => {
    expect(isRunnableAutomationCronSchedule("*/90 * * * *")).toBe(true);
    expect(isRunnableAutomationSchedule("0x10 * * * *")).toBe(true);
    expect(isValidAutomationCronSchedule("0x10 * * * *")).toBe(false);
    expect([...parseCronExpression("0x10 * * * *").minutes]).toEqual([16]);
    expect(isRunnableAutomationCronSchedule("0x10 * * * *")).toBe(true);
    expect(isRunnableAutomationSchedule("FREQ=DAILY;BYHOUR=1e1;BYMINUTE=0")).toBe(true);
    expect(isValidAutomationSchedule("FREQ=DAILY;BYHOUR=1e1;BYMINUTE=0")).toBe(false);
  });
});

describe("schedule occurrences across time zones", () => {
  it.each([
    [SHANGHAI, "2027-12-01T01:00:00.000Z", "2028-01-01T01:00:00.000Z"],
    [LOS_ANGELES, "2027-12-01T17:00:00.000Z", "2028-01-01T17:00:00.000Z"],
    [UTC, "2027-12-01T09:00:00.000Z", "2028-01-01T09:00:00.000Z"],
  ])("runs first-of-month 09:00 on its own wall clock in %s", (timeZone, december, january) => {
    const first = next("0 9 1 * *", "2027-11-30T23:30:00Z", timeZone);
    expect(iso(first)).toBe(december);
    expect(iso(next("0 9 1 * *", first, timeZone))).toBe(january);
    expect(
      iso(latestAutomationOccurrenceAtOrBefore("0 9 1 * *", DTSTART, at(january), timeZone) ?? 0),
    ).toBe(january);
  });

  it("keeps first-of-month 09:00 stable across Los Angeles DST changes", () => {
    const expected = [
      "2027-01-01T17:00:00.000Z",
      "2027-02-01T17:00:00.000Z",
      "2027-03-01T17:00:00.000Z",
      "2027-04-01T16:00:00.000Z",
      "2027-05-01T16:00:00.000Z",
      "2027-11-01T16:00:00.000Z",
      "2027-12-01T17:00:00.000Z",
      "2028-01-01T17:00:00.000Z",
    ];
    let after = DTSTART;
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-01-01T17:00:00.000Z");
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-02-01T17:00:00.000Z");
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-03-01T17:00:00.000Z");
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-04-01T16:00:00.000Z");
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-05-01T16:00:00.000Z");
    for (const month of [6, 7, 8, 9, 10]) {
      after = next("0 9 1 * *", after, LOS_ANGELES);
      expect(iso(after)).toBe(`2027-${String(month).padStart(2, "0")}-01T16:00:00.000Z`);
    }
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe("2027-11-01T16:00:00.000Z");
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe(expected[6]);
    after = next("0 9 1 * *", after, LOS_ANGELES);
    expect(iso(after)).toBe(expected[7]);
  });

  it.each([
    [SHANGHAI, "2027-03-12T09:00:00.000Z", "2027-03-12T07:00:00.000Z", "2027-03-15T01:00:00.000Z"],
    [
      LOS_ANGELES,
      "2027-03-13T01:00:00.000Z",
      "2027-03-12T23:00:00.000Z",
      "2027-03-15T16:00:00.000Z",
    ],
    [UTC, "2027-03-12T17:00:00.000Z", "2027-03-12T15:00:00.000Z", "2027-03-15T09:00:00.000Z"],
  ])(
    "runs office-hours 09-17/2 weekdays in %s and jumps Friday 17:00 to Monday 09:00",
    (timeZone, friday17, friday15, monday09) => {
      const schedule = "0 9-17/2 * * 1-5";
      expect(iso(next(schedule, friday15, timeZone))).toBe(friday17);
      expect(iso(next(schedule, friday17, timeZone))).toBe(monday09);
    },
  );

  it.each([
    [SHANGHAI, "2027-12-31T09:00:00.000Z", "2028-01-03T01:00:00.000Z"],
    [LOS_ANGELES, "2028-01-01T01:00:00.000Z", "2028-01-03T17:00:00.000Z"],
    [UTC, "2027-12-31T17:00:00.000Z", "2028-01-03T09:00:00.000Z"],
  ])("carries office hours across year rollover in %s", (timeZone, friday17, monday09) => {
    const schedule = "0 9-17/2 * * 1-5";
    expect(iso(next(schedule, friday17, timeZone))).toBe(monday09);
  });

  it("jumps Friday 17:00 to Monday 09:00 across the Los Angeles fall-back DST change", () => {
    const schedule = "0 9-17/2 * * 1-5";
    const friday15 = at("2027-11-05T22:00:00.000Z");
    const friday17 = at("2027-11-06T00:00:00.000Z");
    const monday09 = at("2027-11-08T17:00:00.000Z");
    expect(iso(next(schedule, friday15, LOS_ANGELES))).toBe(iso(friday17));
    expect(iso(next(schedule, friday17, LOS_ANGELES))).toBe(iso(monday09));
  });

  it("persists the rule time zone: Shanghai 09:00 differs from UTC 09:00 by eight hours", () => {
    const shanghai = nextAutomationOccurrenceAfter("0 9 * * *", DTSTART, DTSTART, SHANGHAI);
    const utc = nextAutomationOccurrenceAfter("0 9 * * *", DTSTART, DTSTART, UTC);
    expect(iso(shanghai)).toBe("2027-01-01T01:00:00.000Z");
    expect(iso(utc)).toBe("2027-01-01T09:00:00.000Z");
    expect(utc - shanghai).toBe(8 * 60 * 60 * 1000);
  });

  it("fires fixed times through both DST transitions as the matching RRULE does", () => {
    const springSchedule = "30 2 * * *";
    const springRrule = "FREQ=DAILY;BYHOUR=2;BYMINUTE=30";
    const springRuns = collectRuns(
      springSchedule,
      "2027-03-13T12:00:00-08:00",
      "2027-03-15T12:00:00-07:00",
      LOS_ANGELES,
    );
    expect(springRuns).toEqual(["2027-03-14T10:30:00.000Z", "2027-03-15T09:30:00.000Z"]);
    expect(
      collectRuns(
        springRrule,
        "2027-03-13T12:00:00-08:00",
        "2027-03-15T12:00:00-07:00",
        LOS_ANGELES,
      ),
    ).toEqual(springRuns);

    const fallSchedule = "30 1 * * *";
    const fallRrule = "FREQ=DAILY;BYHOUR=1;BYMINUTE=30";
    const fallRuns = collectRuns(
      fallSchedule,
      "2027-11-06T12:00:00-07:00",
      "2027-11-08T12:00:00-08:00",
      LOS_ANGELES,
    );
    expect(fallRuns).toEqual(["2027-11-07T08:30:00.000Z", "2027-11-08T09:30:00.000Z"]);
    expect(
      collectRuns(fallRrule, "2027-11-06T12:00:00-07:00", "2027-11-08T12:00:00-08:00", LOS_ANGELES),
    ).toEqual(fallRuns);
    const secondPass = at("2027-11-07T01:45:00-08:00");
    expect(
      latestAutomationOccurrenceAtOrBefore(fallSchedule, DTSTART, secondPass, LOS_ANGELES),
    ).toBe(at("2027-11-07T01:30:00-07:00"));
  });

  it("advances hourly schedules through both passes of the fall-back hour", () => {
    const hourly = "FREQ=HOURLY;BYMINUTE=30";
    const dtstart = at("2026-01-01T00:00:00Z");
    const firstPass = at("2026-11-01T01:30:00-07:00");
    const secondPass = at("2026-11-01T01:30:00-08:00");
    expect(nextAutomationOccurrenceAfter(hourly, dtstart, firstPass, LOS_ANGELES)).toBe(secondPass);
    expect(nextAutomationOccurrenceAfter(hourly, dtstart, secondPass, LOS_ANGELES)).toBe(
      secondPass + 60 * 60 * 1000,
    );
    expect(
      latestAutomationOccurrenceAtOrBefore(hourly, dtstart, secondPass + 5_000, LOS_ANGELES),
    ).toBe(secondPass);
    expect(nextAutomationOccurrenceAfter("30 * * * *", dtstart, firstPass, LOS_ANGELES)).toBe(
      secondPass,
    );
  });

  it("refuses missing or unknown time zones instead of using the host clock", () => {
    expect(() => nextAutomationOccurrenceAfter("0 9 * * *", DTSTART, DTSTART, "Not/AZone")).toThrow(
      /Unknown time zone/,
    );
    expect(() =>
      latestAutomationOccurrenceAtOrBefore(
        "0 9 * * *",
        DTSTART,
        DTSTART,
        undefined as unknown as string,
      ),
    ).toThrow(/Unknown time zone/);
    expect(() => getAutomationScheduleInputError("0 9 * * *", "Bad.", {}, "Not/AZone")).toThrow(
      /Unknown time zone/,
    );
  });
});

const NOW = at("2027-01-01T12:00:00Z");

type RowOptions = {
  key?: string;
  enabled?: boolean;
  nextRunAt?: number;
  dtstart?: number;
  failing?: boolean;
  createdAt?: number;
  lastRun?: { status: AutomationCardRunStatus; at: number };
  once?: { by: number };
};

function makeRow(id: string, options: RowOptions = {}): BotAutomationRow {
  const {
    key = `row-${id}`,
    enabled = true,
    nextRunAt = NOW + 60 * 60 * 1000,
    dtstart = 1,
    failing = false,
    createdAt = 1,
    lastRun,
    once,
  } = options;
  return {
    key,
    automation: {
      id,
      name: id,
      enabled,
      nextRunAt,
      dtstart,
      ...(once !== undefined ? { once } : {}),
    },
    failing,
    createdAt,
    ...(lastRun !== undefined ? { lastRun } : {}),
  };
}

function makeBot(agent: string): AutomationCardBot {
  return { agent };
}

function makeActivity(args: {
  automations?: BotAutomationRow[];
  waits?: BotAutomationRow[];
  inProgress?: { kind: string; automationId?: string }[];
  upNext?: {
    state: {
      running: boolean;
      nextAt?: number;
      dueNow?: true;
      error?: string;
      lastLookedAt?: number;
    };
  };
}): AutomationCardActivity {
  return {
    automations: args.automations ?? [],
    waits: args.waits ?? [],
    inProgress: args.inProgress ?? [],
    ...(args.upNext !== undefined ? { upNext: args.upNext } : {}),
  };
}

const automationIds = (rows: readonly { kind: string; row?: { automation: { id: string } } }[]) =>
  rows.flatMap((entry) =>
    entry.kind === "automation" && entry.row !== undefined ? [entry.row.automation.id] : [],
  );

describe("automation homepage card", () => {
  it("caps regular automations at five without counting built-ins or waits", () => {
    expect(AUTOMATION_CARD_CAP).toBe(5);
    const automations = [
      ...Array.from({ length: 6 }, (_, index) =>
        makeRow(`auto-${index}`, {
          nextRunAt: NOW + (index + 1) * 60 * 60 * 1000,
          createdAt: index,
        }),
      ),
      makeRow("auto-paused", {
        key: "row-auto-paused",
        enabled: false,
        nextRunAt: NOW + 1,
        createdAt: 99,
      }),
    ];
    const waits = [
      makeRow("wait-1", { key: "wait-key-1", once: { by: NOW + 1_000 } }),
      makeRow("wait-2", { key: "wait-key-2", once: { by: NOW + 2_000 } }),
    ];
    const rows = botAutomationCardRows(
      makeBot("claude"),
      makeActivity({ automations, waits }),
      NOW,
    );
    const ordered = rankAutomationCardRows(rows);
    const view = botAutomationCardView(ordered);

    expect(view.listed).toBe(7);
    expect(view.listedPaused).toBe(1);
    expect(view.shown).toHaveLength(9);
    expect(automationIds(view.shown)).toHaveLength(5);
    expect(automationIds(view.shown)).toEqual(["auto-0", "auto-1", "auto-2", "auto-3", "auto-4"]);
    expect(view.shown.filter((row) => row.kind === "tidy-up")).toHaveLength(1);
    expect(view.shown.filter((row) => row.kind === "look-around")).toHaveLength(1);
    expect(view.shown.filter((row) => row.kind === "wait")).toHaveLength(2);
    expect(view.shown.some((row) => !row.on)).toBe(false);
  });

  it("floats failures and running items first and sinks paused rows last", () => {
    const automations = [
      makeRow("late", { nextRunAt: NOW + 2 * 60 * 60 * 1000, createdAt: 1 }),
      makeRow("paused", { enabled: false, nextRunAt: NOW + 1, createdAt: 2 }),
      makeRow("failed", { failing: true, nextRunAt: NOW + 9 * 60 * 60 * 1000, createdAt: 3 }),
      makeRow("soon", { nextRunAt: NOW + 10 * 60 * 1000, createdAt: 4 }),
      makeRow("running-last-run", {
        lastRun: { status: "pending", at: NOW - 500 },
        nextRunAt: NOW + 90 * 60 * 1000,
        createdAt: 5,
      }),
      makeRow("running-in-progress", {
        nextRunAt: NOW + 7 * 60 * 60 * 1000,
        createdAt: 6,
      }),
      makeRow("no-next", { nextRunAt: NOW - 10 * 60 * 1000, createdAt: 7 }),
      makeRow("ran", {
        lastRun: { status: "completed", at: NOW - 1_000 },
        nextRunAt: NOW + 3 * 60 * 60 * 1000,
        createdAt: 8,
      }),
    ];
    const activity = makeActivity({
      automations,
      inProgress: [{ kind: "run", automationId: "running-in-progress" }],
    });
    const rows = botAutomationCardRows(makeBot("opencode"), activity, NOW);
    const ordered = rankAutomationCardRows(rows);
    expect(automationIds(ordered)).toEqual([
      "failed",
      "running-last-run",
      "running-in-progress",
      "soon",
      "late",
      "ran",
      "no-next",
      "paused",
    ]);
    expect(ordered[0]?.mark).toEqual({ kind: "failed" });
    expect(ordered[1]?.mark).toEqual({ kind: "running" });
    expect(ordered.at(-1)?.key).toBe("automation:row-paused");
    const ran = ordered.find((row) => row.kind === "automation" && row.row.automation.id === "ran");
    expect(ran?.mark).toEqual({ kind: "ran", at: NOW - 1_000 });
    expect(botRunningRow(rows)?.key).toBe("automation:row-running-last-run");
    expect(botNextRun(rows)?.key).toBe("automation:row-soon");
  });

  it("gates tidy-up and look-around rows by supported agent", () => {
    const activity = makeActivity({});
    expect(tidyUpSupported("claude")).toBe(true);
    expect(tidyUpSupported("codex")).toBe(true);
    expect(tidyUpSupported("opencode")).toBe(true);
    expect(tidyUpSupported("unknown-agent")).toBe(false);
    expect(lookAroundSupported("claude")).toBe(true);
    expect(lookAroundSupported("codex")).toBe(true);
    expect(lookAroundSupported("opencode")).toBe(false);
    expect(lookAroundSupported("unknown-agent")).toBe(false);

    expect(botUpcomingRows(makeBot("claude"), activity).map((row) => row.kind)).toEqual([
      "tidy-up",
      "look-around",
    ]);
    expect(botUpcomingRows(makeBot("codex"), activity).map((row) => row.kind)).toEqual([
      "tidy-up",
      "look-around",
    ]);
    expect(botUpcomingRows(makeBot("opencode"), activity).map((row) => row.kind)).toEqual([
      "tidy-up",
    ]);
    expect(botUpcomingRows(makeBot("unknown-agent"), activity)).toEqual([]);
  });

  it("ranks look-around running and failed states with the other rows", () => {
    const runningRows = botAutomationCardRows(
      makeBot("claude"),
      makeActivity({
        automations: [makeRow("later", { nextRunAt: NOW + 60 * 60 * 1000 })],
        upNext: {
          state: { running: true, nextAt: NOW + 10 * 60 * 1000, lastLookedAt: NOW - 1_000 },
        },
      }),
      NOW,
    );
    const runningLook = runningRows.find((row) => row.kind === "look-around");
    expect(runningLook?.running).toBe(true);
    expect(runningLook?.nextAt).toBeNull();
    expect(runningLook?.mark).toEqual({ kind: "running" });
    expect(botRunningRow(runningRows)?.kind).toBe("look-around");

    const failedRows = botAutomationCardRows(
      makeBot("claude"),
      makeActivity({
        automations: [makeRow("later", { nextRunAt: NOW + 60 * 60 * 1000 })],
        upNext: { state: { running: false, error: "look failed", lastLookedAt: NOW - 2_000 } },
      }),
      NOW,
    );
    const failedLook = failedRows.find((row) => row.kind === "look-around");
    expect(failedLook?.failed).toBe(true);
    expect(failedLook?.mark).toEqual({ kind: "failed" });
    expect(rankAutomationCardRows(failedRows)[0]?.kind).toBe("look-around");

    const dueRows = botAutomationCardRows(
      makeBot("claude"),
      makeActivity({ upNext: { state: { running: false, dueNow: true } } }),
      NOW,
    );
    expect(dueRows.find((row) => row.kind === "look-around")?.nextAt).toBe(NOW);
  });

  it("orders waits in host order and automations oldest first by creation then key", () => {
    const rows = botUpcomingRows(
      makeBot("claude"),
      makeActivity({
        automations: [
          makeRow("newer", { key: "a-newer", createdAt: 2 }),
          makeRow("older", { key: "z-older", createdAt: 1 }),
        ],
        waits: [
          makeRow("wait-b", { key: "wait-b", createdAt: 1 }),
          makeRow("wait-a", { key: "wait-a", createdAt: 2 }),
        ],
      }),
    );
    expect(rows.map((row) => row.key)).toEqual([
      "tidy-up",
      "look-around",
      "automation:z-older",
      "automation:a-newer",
      "wait:wait-b",
      "wait:wait-a",
    ]);
  });
});
