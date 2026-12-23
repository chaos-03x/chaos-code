import { describe, expect, it } from "vite-plus/test";

import {
  BOT_MUTATING_WS_METHODS,
  BOT_WS_METHODS,
  humanizeBotSchedule,
  parseScheduleToPreset,
  schedulePresetToCron,
  type BotSchedulePreset,
} from "./index.ts";

const ONCE_ISO = "2027-01-01T09:00:00.000Z";

describe("schedulePresetToCron", () => {
  it("serializes daily, weekdays, and weekly presets as five-field cron", () => {
    expect(schedulePresetToCron({ kind: "daily", hour: 9, minute: 0 })).toBe("0 9 * * *");
    expect(schedulePresetToCron({ kind: "daily", hour: 9, minute: 30 })).toBe("30 9 * * *");
    expect(schedulePresetToCron({ kind: "weekdays", hour: 9, minute: 30 })).toBe("30 9 * * 1-5");
    expect(schedulePresetToCron({ kind: "weekly", days: [5, 1, 3, 3], hour: 18, minute: 0 })).toBe(
      "0 18 * * 1,3,5",
    );
    expect(schedulePresetToCron({ kind: "weekly", days: [0], hour: 9, minute: 15 })).toBe(
      "15 9 * * 0",
    );
  });

  it("serializes hourly presets with canonical minute zero", () => {
    expect(schedulePresetToCron({ kind: "hourly", everyHours: 1 })).toBe("0 * * * *");
    expect(schedulePresetToCron({ kind: "hourly", everyHours: 2 })).toBe("0 */2 * * *");
    expect(schedulePresetToCron({ kind: "hourly", everyHours: 23 })).toBe("0 */23 * * *");
  });

  it("serializes event, once, and custom expressions", () => {
    expect(schedulePresetToCron({ kind: "event", eventSource: "PR changes" })).toBe(
      "event:PR changes",
    );
    expect(schedulePresetToCron({ kind: "once", runAtIso: ONCE_ISO })).toBe(`once:${ONCE_ISO}`);
    expect(schedulePresetToCron({ kind: "custom", expression: " 0 9 1 * * " })).toBe("0 9 1 * *");
  });

  it("rejects invalid preset values", () => {
    expect(() => schedulePresetToCron({ kind: "daily", hour: 24, minute: 0 })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "daily", hour: 9, minute: 60 })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "weekdays", hour: 9.5, minute: 0 })).toThrow(
      RangeError,
    );
    expect(() => schedulePresetToCron({ kind: "hourly", everyHours: 0 })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "hourly", everyHours: 24 })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "hourly", everyHours: 1.5 })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "weekly", days: [], hour: 9, minute: 0 })).toThrow(
      RangeError,
    );
    expect(() => schedulePresetToCron({ kind: "weekly", days: [7], hour: 9, minute: 0 })).toThrow(
      RangeError,
    );
    expect(() => schedulePresetToCron({ kind: "event", eventSource: "   " })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "once", runAtIso: "tomorrow" })).toThrow(RangeError);
    expect(() => schedulePresetToCron({ kind: "once", runAtIso: "2027-01-01T09:00:00" })).toThrow(
      RangeError,
    );
    expect(() =>
      schedulePresetToCron({ kind: "once", runAtIso: "2027-02-30T09:00:00.000Z" }),
    ).toThrow(RangeError);
  });
});

describe("parseScheduleToPreset", () => {
  it("parses standard daily, weekday, weekly, and hourly cron strings", () => {
    expect(parseScheduleToPreset("0 9 * * *")).toEqual({ kind: "daily", hour: 9, minute: 0 });
    expect(parseScheduleToPreset("30 9 * * *")).toEqual({ kind: "daily", hour: 9, minute: 30 });
    expect(parseScheduleToPreset("30 9 * * 1-5")).toEqual({
      kind: "weekdays",
      hour: 9,
      minute: 30,
    });
    expect(parseScheduleToPreset("30 9 * * MON-FRI")).toEqual({
      kind: "weekdays",
      hour: 9,
      minute: 30,
    });
    expect(parseScheduleToPreset("0 18 * * 1,3,5")).toEqual({
      kind: "weekly",
      days: [1, 3, 5],
      hour: 18,
      minute: 0,
    });
    expect(parseScheduleToPreset("0 9 * * 2")).toEqual({
      kind: "weekly",
      days: [2],
      hour: 9,
      minute: 0,
    });
    expect(parseScheduleToPreset("0 9 * * SUN,SAT")).toEqual({
      kind: "weekly",
      days: [0, 6],
      hour: 9,
      minute: 0,
    });
    expect(parseScheduleToPreset("0 * * * *")).toEqual({ kind: "hourly", everyHours: 1 });
    expect(parseScheduleToPreset("0 */2 * * *")).toEqual({ kind: "hourly", everyHours: 2 });
    expect(parseScheduleToPreset("0 */1 * * *")).toEqual({ kind: "hourly", everyHours: 1 });
    expect(parseScheduleToPreset("  30   9 * * 1-5  ")).toEqual({
      kind: "weekdays",
      hour: 9,
      minute: 30,
    });
  });

  it("parses standard RRULE strings", () => {
    expect(parseScheduleToPreset("FREQ=DAILY;BYHOUR=9;BYMINUTE=0")).toEqual({
      kind: "daily",
      hour: 9,
      minute: 0,
    });
    expect(
      parseScheduleToPreset("freq=weekly;byday=mo,we,fr;byhour=18;byminute=0;wkst=mo"),
    ).toEqual({
      kind: "weekly",
      days: [1, 3, 5],
      hour: 18,
      minute: 0,
    });
    expect(parseScheduleToPreset("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=30")).toEqual({
      kind: "weekdays",
      hour: 9,
      minute: 30,
    });
    expect(parseScheduleToPreset("FREQ=HOURLY;BYMINUTE=0")).toEqual({
      kind: "hourly",
      everyHours: 1,
    });
    expect(parseScheduleToPreset("FREQ=HOURLY;INTERVAL=2;BYMINUTE=0")).toEqual({
      kind: "hourly",
      everyHours: 2,
    });
    expect(parseScheduleToPreset("RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=15;")).toEqual({
      kind: "daily",
      hour: 7,
      minute: 15,
    });
  });

  it("parses event, once, and raw ISO schedules", () => {
    expect(parseScheduleToPreset("event:PR changes")).toEqual({
      kind: "event",
      eventSource: "PR changes",
    });
    expect(parseScheduleToPreset(`once:${ONCE_ISO}`)).toEqual({
      kind: "once",
      runAtIso: ONCE_ISO,
    });
    expect(parseScheduleToPreset("2027-01-01T09:00:00+08:00")).toEqual({
      kind: "once",
      runAtIso: "2027-01-01T09:00:00+08:00",
    });
  });

  it("falls back to custom for exotic or invalid expressions", () => {
    for (const expression of [
      "*/10 * * * *",
      "0 9 1 * *",
      "0 9 * * 1#2",
      "0 9-17/2 * * 1-5",
      "30 */2 * * *",
      "60 9 * * *",
      "0 24 * * *",
      "FREQ=MONTHLY;BYMONTHDAY=1",
      "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0;COUNT=2",
      "FREQ=DAILY;BYHOUR=9,17;BYMINUTE=0",
      "FREQ=HOURLY;BYMINUTE=15",
      "not a schedule",
    ]) {
      expect(parseScheduleToPreset(expression)).toEqual({
        kind: "custom",
        expression,
      });
    }
    expect(parseScheduleToPreset("")).toEqual({ kind: "custom", expression: "" });
    expect(parseScheduleToPreset(null)).toEqual({ kind: "custom", expression: "" });
    expect(parseScheduleToPreset(undefined)).toEqual({ kind: "custom", expression: "" });
  });

  it("uses kind as the fallback when no schedule is stored", () => {
    expect(parseScheduleToPreset(null, "github")).toEqual({
      kind: "event",
      eventSource: "github",
    });
    expect(parseScheduleToPreset("  ", "once:2027-01-01T09:00:00Z")).toEqual({
      kind: "once",
      runAtIso: "2027-01-01T09:00:00Z",
    });
    expect(parseScheduleToPreset(undefined, "event")).toEqual({ kind: "event", eventSource: "" });
    expect(parseScheduleToPreset("", "")).toEqual({ kind: "custom", expression: "" });
  });

  it("round-trips canonical presets through cron or event/once expressions", () => {
    const presets: BotSchedulePreset[] = [
      { kind: "daily", hour: 9, minute: 0 },
      { kind: "weekdays", hour: 9, minute: 30 },
      { kind: "weekly", days: [1, 3, 5], hour: 18, minute: 0 },
      { kind: "hourly", everyHours: 1 },
      { kind: "hourly", everyHours: 2 },
      { kind: "event", eventSource: "PR changes" },
      { kind: "once", runAtIso: ONCE_ISO },
    ];
    for (const preset of presets) {
      expect(parseScheduleToPreset(schedulePresetToCron(preset))).toEqual(preset);
    }
  });
});

describe("humanizeBotSchedule", () => {
  it("writes calm English for daily, weekday, and weekly times", () => {
    expect(humanizeBotSchedule("0 9 * * *")).toBe("Every day at 9:00 AM");
    expect(humanizeBotSchedule("30 9 * * *")).toBe("Every day at 9:30 AM");
    expect(humanizeBotSchedule("0 0 * * *")).toBe("Every day at 12:00 AM");
    expect(humanizeBotSchedule("0 12 * * *")).toBe("Every day at 12:00 PM");
    expect(humanizeBotSchedule("30 9 * * 1-5")).toBe("Weekdays at 9:30 AM");
    expect(humanizeBotSchedule("0 18 * * 1,3,5")).toBe("Mon, Wed, Fri at 6:00 PM");
    expect(humanizeBotSchedule("0 9 * * 0,6")).toBe("Sun, Sat at 9:00 AM");
    expect(humanizeBotSchedule("0 9 * * 1,2,3,4,5")).toBe("Weekdays at 9:00 AM");
    expect(humanizeBotSchedule("0 9 * * 0,1,2,3,4,5,6")).toBe("Every day at 9:00 AM");
    expect(humanizeBotSchedule("0 9 * * *")).not.toContain("*");
  });

  it("humanizes hourly intervals, event triggers, and RRULE inputs", () => {
    expect(humanizeBotSchedule("0 * * * *")).toBe("Every hour");
    expect(humanizeBotSchedule("0 */2 * * *")).toBe("Every 2 hours");
    expect(humanizeBotSchedule("event:pr")).toBe("When PR changes");
    expect(humanizeBotSchedule("event:PR changes")).toBe("When PR changes");
    expect(humanizeBotSchedule("event:github")).toBe("When a GitHub event arrives");
    expect(humanizeBotSchedule("event:release published")).toBe("When release published");
    expect(humanizeBotSchedule("event:")).toBe("Custom schedule");
    expect(humanizeBotSchedule("FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=18;BYMINUTE=0")).toBe(
      "Mon, Wed, Fri at 6:00 PM",
    );
  });

  it("appends a time zone label and formats one-off runs", () => {
    expect(humanizeBotSchedule("0 9 * * *", "UTC")).toBe("Every day at 9:00 AM UTC");
    expect(humanizeBotSchedule("0 9 * * *", "Not/AZone")).toBe("Every day at 9:00 AM");
    expect(humanizeBotSchedule(`once:${ONCE_ISO}`)).toBe("Once on Jan 1, 2027 at 9:00 AM UTC");
    expect(humanizeBotSchedule(`once:${ONCE_ISO}`, "America/Los_Angeles")).toBe(
      "Once on Jan 1, 2027 at 1:00 AM PST",
    );
  });

  it("keeps custom and empty schedules readable without dumping raw cron", () => {
    expect(humanizeBotSchedule("0 9 1 * *")).toBe("Custom schedule");
    expect(humanizeBotSchedule("not a schedule")).toBe("Custom schedule");
    expect(humanizeBotSchedule("")).toBe("Not scheduled");
    expect(humanizeBotSchedule(null)).toBe("Not scheduled");
    expect(humanizeBotSchedule(undefined)).toBe("Not scheduled");
  });
});

describe("bot WS method registry", () => {
  it("registers folder, proactive, suggestion, and tidy-up methods", () => {
    expect(BOT_WS_METHODS.foldersList).toBe("bots.folders.list");
    expect(BOT_WS_METHODS.foldersUpsert).toBe("bots.folders.upsert");
    expect(BOT_WS_METHODS.foldersDelete).toBe("bots.folders.delete");
    expect(BOT_WS_METHODS.proactiveGet).toBe("bots.proactive.get");
    expect(BOT_WS_METHODS.proactiveSave).toBe("bots.proactive.save");
    expect(BOT_WS_METHODS.proactiveRunNow).toBe("bots.proactive.runNow");
    expect(BOT_WS_METHODS.suggestionsList).toBe("bots.suggestions.list");
    expect(BOT_WS_METHODS.suggestionsAccept).toBe("bots.suggestions.accept");
    expect(BOT_WS_METHODS.suggestionsDismiss).toBe("bots.suggestions.dismiss");
    expect(BOT_WS_METHODS.tidyUpUndo).toBe("bots.tidyUp.undo");
  });

  it("marks only state-changing methods as mutating", () => {
    for (const method of [
      BOT_WS_METHODS.foldersUpsert,
      BOT_WS_METHODS.foldersDelete,
      BOT_WS_METHODS.proactiveSave,
      BOT_WS_METHODS.proactiveRunNow,
      BOT_WS_METHODS.suggestionsAccept,
      BOT_WS_METHODS.suggestionsDismiss,
      BOT_WS_METHODS.tidyUpUndo,
    ]) {
      expect(BOT_MUTATING_WS_METHODS.has(method)).toBe(true);
    }
    for (const method of [
      BOT_WS_METHODS.foldersList,
      BOT_WS_METHODS.proactiveGet,
      BOT_WS_METHODS.suggestionsList,
    ]) {
      expect(BOT_MUTATING_WS_METHODS.has(method)).toBe(false);
    }
  });
});
