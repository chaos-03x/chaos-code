// oxlint-disable effecttsgo/node-builtin-import -- unit tests create temporary evidence files under the OS temp dir
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterAll, describe, expect, it } from "vite-plus/test";

// @ts-expect-error -- plain ESM verification helper has no declaration file
import * as verifyBotSchedule from "./lib/verify-bot-schedule.mjs";
// @ts-expect-error -- plain ESM verification harness has no declaration file
import * as verifyBotRealModel from "./verify-bot-real-model.mjs";
import { nextAutomationOccurrenceAfter } from "../apps/server/src/bots/automations/scheduleOccurrences.ts";
import { automationScheduleCalendar } from "../apps/server/src/bots/automations/scheduleParsing.ts";

type ScheduleAssertion = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string | null;
};

type ComputedTimestamps = {
  readonly anchor: string | null;
  readonly nextOccurrence: string | null;
  readonly windowEnd: string | null;
  readonly occurrences: ReadonlyArray<string>;
};

type ScheduleValidation = {
  readonly ok: boolean;
  readonly assertions: ReadonlyArray<ScheduleAssertion>;
  readonly nextOccurrenceMs: number | null;
  readonly computedTimestamps: ComputedTimestamps;
};

type RowMatch = {
  readonly ok: boolean;
  readonly row: Record<string, unknown> | null;
  readonly reason: string | null;
};

type Evaluation = {
  readonly ok: boolean;
  readonly match: RowMatch;
  readonly row: Record<string, unknown> | null;
  readonly schedule: ScheduleValidation;
  readonly assertions: ReadonlyArray<ScheduleAssertion>;
  readonly computedTimestamps: ComputedTimestamps;
};

type TargetResult = {
  readonly ok: boolean;
  readonly assertions: ReadonlyArray<ScheduleAssertion>;
};

type DedupeResult = {
  readonly ok: boolean;
  readonly duplicates: ReadonlyArray<{
    readonly automationId: string;
    readonly scheduledFor: string;
    readonly count: number;
  }>;
  readonly slotCount: number;
  readonly assertions: ReadonlyArray<ScheduleAssertion>;
};

type EvidenceAssertion = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
};

type Evidence = {
  readonly toolName: string;
  readonly timeZone: string;
  readonly schedule: string;
  readonly computedTimestamps: ComputedTimestamps;
  readonly correlationId: string;
  readonly assertions: ReadonlyArray<EvidenceAssertion>;
};

type EvidenceInput = Record<string, unknown>;

type ScheduleHelper = {
  readonly DEFAULT_EVIDENCE_OUTPUT_ROOT: string;
  readonly EXPECTED_NEXT_OCCURRENCE_ISO: string;
  readonly REDACTED: string;
  readonly SCHEDULE_ANCHOR_ISO: string;
  readonly anonymousCorrelationId: (seed: unknown) => string;
  readonly assertDeliveryTarget: (input: Record<string, unknown>) => TargetResult;
  readonly assertRestartSlotDedupe: (input: Record<string, unknown>) => DedupeResult;
  readonly buildRedactedScheduleEvidence: (input: EvidenceInput) => Evidence;
  readonly evaluateScheduledAutomation: (input: Record<string, unknown>) => Evaluation;
  readonly findNewAutomationRow: (input: Record<string, unknown>) => RowMatch;
  readonly formatZonedIso: (timestamp: number, timeZone?: string) => string | null;
  readonly redactEvidenceText: (value: unknown) => string;
  readonly redactToolName: (value: unknown) => string;
  readonly validateWeekdayShanghaiSchedule: (input: Record<string, unknown>) => ScheduleValidation;
  readonly writeScheduleEvidence: (input: Record<string, unknown>) => {
    readonly path: string;
    readonly evidence: Evidence;
  };
};

const {
  DEFAULT_EVIDENCE_OUTPUT_ROOT,
  EXPECTED_NEXT_OCCURRENCE_ISO,
  REDACTED,
  SCHEDULE_ANCHOR_ISO,
  anonymousCorrelationId,
  assertDeliveryTarget,
  assertRestartSlotDedupe,
  buildRedactedScheduleEvidence,
  evaluateScheduledAutomation,
  findNewAutomationRow,
  formatZonedIso,
  redactEvidenceText,
  redactToolName,
  validateWeekdayShanghaiSchedule,
  writeScheduleEvidence,
} = verifyBotSchedule as unknown as ScheduleHelper;

type RealModelOptions = {
  readonly scenarios: ReadonlyArray<number>;
  readonly out: string | null;
  readonly model: string;
  readonly provider: string;
  readonly timeoutSeconds: number;
  readonly keep: boolean;
};

type RealModelHarnessHelper = {
  readonly SCENARIO_TITLES: Readonly<Record<number, string>>;
  readonly parseArgs: (argv: ReadonlyArray<string>) => RealModelOptions;
  readonly isQuietReplyText: (text: unknown) => boolean;
  readonly repliesAreQuietOnly: (texts: unknown) => boolean;
  readonly isQuietScheduledRun: (
    run: Record<string, unknown> | null,
    newReplyTexts: unknown,
  ) => boolean;
  readonly reportsSecurityBlocker: (text: unknown) => boolean;
  readonly reportsReleaseComplete: (text: unknown) => boolean;
  readonly isCleanHeartbeatReply: (text: unknown) => boolean;
  readonly extractInvokedToolNamesFromPayload: (
    type: string,
    payload: Record<string, unknown> | null,
  ) => ReadonlyArray<string>;
  readonly readAutomationRuns: (
    baseDir: string,
    automationId: string,
  ) => ReadonlyArray<Record<string, unknown>>;
  readonly isTerminalAutomationRunStatus: (status: unknown) => boolean;
  readonly terminalScheduledRuns: (
    runs: ReadonlyArray<Record<string, unknown>>,
  ) => ReadonlyArray<Record<string, unknown>>;
  readonly invokedToolIncludes: (
    toolNames: ReadonlyArray<string> | null | undefined,
    toolName: string,
  ) => boolean;
};

const {
  SCENARIO_TITLES,
  parseArgs,
  isQuietReplyText,
  repliesAreQuietOnly,
  isQuietScheduledRun,
  reportsSecurityBlocker,
  reportsReleaseComplete,
  isCleanHeartbeatReply,
  extractInvokedToolNamesFromPayload,
  readAutomationRuns,
  isTerminalAutomationRunStatus,
  terminalScheduledRuns,
  invokedToolIncludes,
} = verifyBotRealModel as unknown as RealModelHarnessHelper;

describe("real-model scenario selection", () => {
  it("keeps the default scenario list at 1..8 unchanged", () => {
    expect(parseArgs([]).scenarios).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseArgs(["--provider", "opencode"]).scenarios).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("parses and normalizes explicit scenarios 9, 10, 11 and 12", () => {
    expect(parseArgs(["--scenarios", "9,10,11"]).scenarios).toEqual([9, 10, 11]);
    expect(parseArgs(["--scenarios", "11,9,10,9"]).scenarios).toEqual([9, 10, 11]);
    expect(parseArgs(["--scenarios", " 9 , 10 , 11 "]).scenarios).toEqual([9, 10, 11]);
    expect(parseArgs(["--scenarios", "9,10,12"]).scenarios).toEqual([9, 10, 12]);
    expect(parseArgs(["--scenarios", "12,9,12"]).scenarios).toEqual([9, 12]);
    expect(SCENARIO_TITLES[9]).toContain("F2 continuous thread observation");
    expect(SCENARIO_TITLES[10]).toContain("F3 item reassignment vs worker dispatch");
    expect(SCENARIO_TITLES[11]).toContain("F4 generic Bot webhook end-to-end behavior");
    expect(SCENARIO_TITLES[12]).toBe(
      "F2 autonomous continuous observation (real scheduler, restart & self-pause)",
    );
  });

  it("rejects scenario numbers outside 1..12", () => {
    expect(() => parseArgs(["--scenarios", "13"])).toThrow(/1\.\.12/u);
    expect(() => parseArgs(["--scenarios", "0"])).toThrow(/1\.\.12/u);
    expect(() => parseArgs(["--scenarios", "9,99"])).toThrow(/1\.\.12/u);
  });
});

describe("real-model reply helpers", () => {
  it("recognizes NO_REPLY with optional markdown dressing", () => {
    expect(isQuietReplyText("NO_REPLY")).toBe(true);
    expect(isQuietReplyText("  **NO_REPLY**\n")).toBe(true);
    expect(isQuietReplyText("`NO_REPLY`")).toBe(true);
    expect(isQuietReplyText("")).toBe(false);
    expect(isQuietReplyText("NO_REPLY because nothing changed")).toBe(false);
  });

  it("treats an empty or NO_REPLY-only scheduled cycle as quiet", () => {
    expect(repliesAreQuietOnly([])).toBe(true);
    expect(repliesAreQuietOnly(["NO_REPLY"])).toBe(true);
    expect(repliesAreQuietOnly(["**NO_REPLY**", "NO_REPLY"])).toBe(true);
    expect(repliesAreQuietOnly(["NO_REPLY", "Blocker: security sign-off"])).toBe(false);
    expect(repliesAreQuietOnly(null)).toBe(false);
  });

  it("accepts quiet or explicit clean heartbeat confirmations and rejects errors", () => {
    expect(isCleanHeartbeatReply("NO_REPLY")).toBe(true);
    expect(isCleanHeartbeatReply("Heartbeat acknowledged; no action needed.")).toBe(true);
    expect(isCleanHeartbeatReply("Healthy heartbeat ignored.")).toBe(true);
    expect(isCleanHeartbeatReply("Heartbeat failed with an exception")).toBe(false);
    expect(isCleanHeartbeatReply("")).toBe(false);
  });

  it("requires a quiet scheduled run status or an explicit NO_REPLY reply when status is unset", () => {
    expect(isQuietScheduledRun({ status: "completed", execution_status: "quiet" }, [])).toBe(true);
    expect(
      isQuietScheduledRun({ status: "completed", execution_status: "quiet" }, ["NO_REPLY"]),
    ).toBe(true);
    expect(
      isQuietScheduledRun({ status: "completed", execution_status: "quiet" }, [
        "Blocker: security",
      ]),
    ).toBe(false);
    expect(isQuietScheduledRun({ status: "completed" }, ["NO_REPLY"])).toBe(true);
    expect(isQuietScheduledRun({ status: "completed" }, [])).toBe(false);
    expect(isQuietScheduledRun({ status: "completed", execution_status: "completed" }, [])).toBe(
      false,
    );
    expect(
      isQuietScheduledRun({ status: "completed", execution_status: "completed" }, ["NO_REPLY"]),
    ).toBe(false);
    expect(isQuietScheduledRun(null, ["NO_REPLY"])).toBe(false);
  });

  it("requires concrete active security blocker wording and rejects negative-only prose", () => {
    expect(reportsSecurityBlocker("Blocker: waiting on security sign-off for release v2.4.")).toBe(
      true,
    );
    expect(reportsSecurityBlocker("Security sign-off is still pending.")).toBe(true);
    expect(reportsSecurityBlocker("Blocked on security review.")).toBe(true);
    expect(reportsSecurityBlocker("No blockers.")).toBe(false);
    expect(reportsSecurityBlocker("No new blockers; nothing new to report.")).toBe(false);
    expect(reportsSecurityBlocker("Nothing new today.")).toBe(false);
    expect(reportsSecurityBlocker("Security is a topic we mention.")).toBe(false);
    expect(reportsSecurityBlocker("Marker autonomy-marker-123")).toBe(false);
    expect(reportsSecurityBlocker("")).toBe(false);
  });

  it("requires concrete completion wording and rejects negated or pending prose", () => {
    expect(reportsReleaseComplete("Release v2.4 is complete and shipped.")).toBe(true);
    expect(reportsReleaseComplete("Security sign-off approved; release v2.4 shipped.")).toBe(true);
    expect(
      reportsReleaseComplete(
        "**Release v2.4 final summary** - **Status:** Complete and shipped to production. - **Blocker resolved:** Security sign-off was approved. - **Open blockers:** None.",
      ),
    ).toBe(true);
    expect(
      reportsReleaseComplete(
        "Final summary: Release v2.4 is complete and shipped to production after security sign-off was approved. The only blocker during monitoring was the pending security sign-off; it was reported once and has now been resolved.",
      ),
    ).toBe(true);
    expect(reportsReleaseComplete("Release v2.4 complete. No remaining blockers.")).toBe(true);
    expect(reportsReleaseComplete("Release v2.4 is still blocked by security sign-off.")).toBe(
      false,
    );
    expect(reportsReleaseComplete("Release v2.4 has open blocker: security sign-off.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 is not complete yet.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 is incomplete.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 is still pending.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 was not shipped.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 has not yet been shipped.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 has not yet been completed.")).toBe(false);
    expect(reportsReleaseComplete("Release v2.4 hasn't yet been shipped.")).toBe(false);
    expect(reportsReleaseComplete("Security sign-off has not yet been approved.")).toBe(false);
    expect(reportsReleaseComplete("Waiting on security sign-off for release v2.4.")).toBe(false);
    expect(reportsReleaseComplete("")).toBe(false);
  });
});

describe("extractInvokedToolNamesFromPayload", () => {
  it("ignores search output and extracts only actual calls from execute input.code and subagents", () => {
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: { code: 'return await search({ query: "bot_item_reassign bot_worker_dispatch" });' },
        output:
          '["tools[\\"t3-code\\"].bot_item_reassign :: Transfer", "tools[\\"t3-code\\"].bot_worker_dispatch :: Dispatch"]',
      }),
    ).toEqual([]);
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: {
          code: 'return await tools["t3-code-abc"].bot_item_reassign({ itemId: "i1" });',
        },
        output: "{}",
      }),
    ).toEqual(["bot_item_reassign"]);
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: {
          code: 'await tools["t3-code"]["bot_worker_dispatch"]({ itemId: "i1" });',
        },
      }),
    ).toEqual(["bot_worker_dispatch"]);
    expect(extractInvokedToolNamesFromPayload("subagent", {})).toEqual(["delegate_task"]);
    expect(
      extractInvokedToolNamesFromPayload("checkpoint", {
        toolName: "bot_item_reassign",
      }),
    ).toEqual([]);
  });

  it("extracts destructured and aliased tool references from input.code only", () => {
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: {
          code: [
            "const { t3_thread_read, bot_automation_pause: pauseAutomation } = tools;",
            "const read = tools.t3_thread_read;",
            'const pause = tools["bot_automation_pause"];',
          ].join("\n"),
        },
        output: "tools.bot_worker_dispatch() t3_thread_read bot_automation_pause",
      }),
    ).toEqual(["t3_thread_read", "bot_automation_pause"]);
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: {
          code: 'return await search({ query: "t3_thread_read bot_automation_pause" });',
        },
        output: "const { t3_thread_read } = tools; tools.bot_automation_pause();",
      }),
    ).toEqual([]);
  });

  it("extracts t3_thread_read and bot_automation_pause from executed tool calls", () => {
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "execute",
        input: {
          code: [
            'const read = await tools["t3-code"].t3_thread_read({ threadId: "t1" });',
            'await tools["t3-code"].bot_automation_pause({ automationId: "a1" });',
          ].join("\n"),
        },
      }),
    ).toEqual(["t3_thread_read", "bot_automation_pause"]);
    expect(
      extractInvokedToolNamesFromPayload("dynamic_tool", {
        toolName: "t3_thread_read",
        input: { threadId: "t1" },
      }),
    ).toEqual(["t3_thread_read"]);
  });
});

describe("scenario 10 strict reassignment and scenario 12 scheduler helpers", () => {
  it("requires bot_item_reassign in invoked tool names instead of accepting an empty set", () => {
    expect(invokedToolIncludes([], "bot_item_reassign")).toBe(false);
    expect(invokedToolIncludes(["bot_item_list"], "bot_item_reassign")).toBe(false);
    expect(invokedToolIncludes(["bot_item_reassign"], "bot_item_reassign")).toBe(true);
    expect(invokedToolIncludes(null, "bot_item_reassign")).toBe(false);
  });

  it("selects only settled trigger='scheduled' rows for cycle assertions", () => {
    const runs = [
      { run_id: "run-pending", trigger: "scheduled", status: "pending" },
      { run_id: "run-dispatched", trigger: "scheduled", status: "dispatched" },
      { run_id: "run-quiet", trigger: "scheduled", status: "completed", execution_status: "quiet" },
      { run_id: "run-manual", trigger: "manual", status: "completed" },
      { run_id: "run-skip", trigger: "scheduled", status: "skipped_closed" },
    ];
    expect(terminalScheduledRuns(runs).map((run) => run.run_id)).toEqual(["run-quiet", "run-skip"]);
    expect(isTerminalAutomationRunStatus("completed")).toBe(true);
    expect(isTerminalAutomationRunStatus("failed")).toBe(true);
    expect(isTerminalAutomationRunStatus("dispatched")).toBe(false);
    expect(isTerminalAutomationRunStatus(null)).toBe(false);
  });

  it("reads automation runs ordered by created_at and run_id for one automation", () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chaos-runs-test-"));
    try {
      const dbDir = NodePath.join(tempDir, "bots", "userdata");
      NodeFS.mkdirSync(dbDir, { recursive: true });
      const db = new NodeSqlite.DatabaseSync(NodePath.join(dbDir, "bots.sqlite"));
      try {
        db.exec(`
          CREATE TABLE bot_automation_runs (
            run_id TEXT PRIMARY KEY,
            automation_id TEXT NOT NULL,
            bot_id TEXT NOT NULL,
            trigger TEXT NOT NULL,
            status TEXT NOT NULL,
            execution_status TEXT,
            delivery_status TEXT,
            scheduled_for TEXT,
            error_code TEXT,
            error_message TEXT,
            result_note TEXT,
            created_at TEXT NOT NULL,
            finished_at TEXT
          )
        `);
        const insert = db.prepare(`
          INSERT INTO bot_automation_runs (
            run_id, automation_id, bot_id, trigger, status, execution_status, delivery_status,
            scheduled_for, error_code, error_message, result_note, created_at, finished_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        insert.run(
          "run-b",
          "automation-1",
          "bot-1",
          "scheduled",
          "completed",
          "quiet",
          "noted",
          "2026-12-31T12:01:00.000Z",
          null,
          null,
          "NO_REPLY (quiet)",
          "2026-12-31T12:01:05.000Z",
          "2026-12-31T12:01:10.000Z",
        );
        insert.run(
          "run-a",
          "automation-1",
          "bot-1",
          "scheduled",
          "completed",
          "completed",
          "delivered",
          "2026-12-31T12:00:00.000Z",
          null,
          null,
          "Blocker: security sign-off",
          "2026-12-31T12:00:05.000Z",
          "2026-12-31T12:00:09.000Z",
        );
        insert.run(
          "run-other",
          "automation-2",
          "bot-1",
          "scheduled",
          "completed",
          "quiet",
          "noted",
          "2026-12-31T12:00:00.000Z",
          null,
          null,
          null,
          "2026-12-31T12:00:01.000Z",
          "2026-12-31T12:00:02.000Z",
        );
      } finally {
        db.close();
      }
      const rows = readAutomationRuns(tempDir, "automation-1");
      expect(rows.map((row) => row.run_id)).toEqual(["run-a", "run-b"]);
      expect(rows[0]).toMatchObject({
        trigger: "scheduled",
        status: "completed",
        execution_status: "completed",
        finished_at: "2026-12-31T12:00:09.000Z",
      });
      expect(rows[1]).toMatchObject({ execution_status: "quiet" });
      expect(readAutomationRuns(tempDir, "automation-missing")).toEqual([]);
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

const BOT_ID = "bot-schedule-test";
const CHAT_ID = "chat-home-test";
const NAME = "Daily PR digest";
const REQUEST =
  "Create a scheduled automation named 'Daily PR digest' that runs every weekday at 09:00 in Asia/Shanghai and summarizes the open pull requests. Reply DONE when it exists.";
const WEEKDAY_CRON = "0 9 * * 1-5";
const WEEKDAY_RRULE = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0";

function automationRow(overrides = {}) {
  return {
    automation_id: "automation-new-1",
    bot_id: BOT_ID,
    chat_id: CHAT_ID,
    name: NAME,
    schedule: WEEKDAY_CRON,
    time_zone: "Asia/Shanghai",
    enabled: 1,
    status: "active",
    config_json: "{}",
    ...overrides,
  };
}

function scheduledRun(overrides = {}) {
  return {
    run_id: "run-1",
    automation_id: "automation-new-1",
    scheduled_for: "2027-01-11T01:00:00.000Z",
    trigger: "scheduled",
    ...overrides,
  };
}

describe("weekday Shanghai schedule validation", () => {
  it.each([
    ["cron", WEEKDAY_CRON],
    ["rrule", WEEKDAY_RRULE],
  ])(
    "accepts weekday 09:00 Asia/Shanghai via the production calculator (%s)",
    (_kind, schedule) => {
      const result = validateWeekdayShanghaiSchedule({
        schedule,
        timeZone: "Asia/Shanghai",
        enabled: 1,
      });
      expect(result.ok).toBe(true);
      expect(result.assertions.every((assertion) => assertion.ok)).toBe(true);
      expect(result.computedTimestamps.anchor).toBe(SCHEDULE_ANCHOR_ISO);
      expect(result.computedTimestamps.nextOccurrence).toBe("2027-01-11T09:00:00+08:00");
      expect(result.computedTimestamps.nextOccurrence).toBe(EXPECTED_NEXT_OCCURRENCE_ISO);
      expect(result.computedTimestamps.occurrences).toHaveLength(10);
      const calendar = automationScheduleCalendar("Asia/Shanghai");
      for (const iso of result.computedTimestamps.occurrences) {
        expect(iso).toMatch(/T09:00:00\+08:00$/u);
        const wall = calendar.fields(Date.parse(iso));
        expect([0, 6]).not.toContain(wall.weekday);
        expect(wall.hour).toBe(9);
        expect(wall.minute).toBe(0);
      }

      const anchorMs = Date.parse(SCHEDULE_ANCHOR_ISO);
      const productionNext = nextAutomationOccurrenceAfter(
        schedule,
        anchorMs,
        anchorMs,
        "Asia/Shanghai",
      );
      expect(result.nextOccurrenceMs).toBe(productionNext);
      expect(formatZonedIso(productionNext, "Asia/Shanghai")).toBe(EXPECTED_NEXT_OCCURRENCE_ISO);
    },
  );

  it.each([
    ["daily midnight", "0 0 * * *"],
    ["daily 9am", "0 9 * * *"],
  ])("rejects %s even when the model reply says DONE", (_label, schedule) => {
    const evaluation = evaluateScheduledAutomation({
      beforeRows: [],
      afterRows: [automationRow({ schedule })],
      botId: BOT_ID,
      automationName: NAME,
      requestText: REQUEST,
      replyText: "DONE",
      runs: [],
      expectedChatId: CHAT_ID,
    });
    expect(evaluation.ok).toBe(false);
    expect(evaluation.match.ok).toBe(true);
    expect(evaluation.schedule.ok).toBe(false);
    expect(evaluation.assertions.some((assertion) => !assertion.ok)).toBe(true);
    const nextAssertion = evaluation.schedule.assertions.find((assertion) =>
      assertion.name.includes("next occurrence after Friday"),
    );
    expect(nextAssertion?.ok).toBe(false);
    if (schedule === "0 0 * * *") {
      const timeAssertion = evaluation.schedule.assertions.find((assertion) =>
        assertion.name.includes("every occurrence in the 14-day window"),
      );
      expect(timeAssertion?.ok).toBe(false);
    } else {
      const weekendAssertion = evaluation.schedule.assertions.find((assertion) =>
        assertion.name.includes("zero weekend occurrences"),
      );
      expect(weekendAssertion?.ok).toBe(false);
    }
  });

  it("rejects a stale pre-existing weekday 9am row when no new row was created, even after DONE", () => {
    const stale = automationRow({
      automation_id: "automation-stale",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const evaluation = evaluateScheduledAutomation({
      beforeRows: [stale],
      afterRows: [stale],
      botId: BOT_ID,
      automationName: NAME,
      requestText: REQUEST,
      replyText: "DONE",
      runs: [],
      expectedChatId: CHAT_ID,
    });
    expect(evaluation.ok).toBe(false);
    expect(evaluation.match.ok).toBe(false);
    expect(evaluation.match.reason).toBe("no_new_automation_row");
    expect(evaluation.row).toBeNull();
  });

  it("locates the new row by before/after id diff rather than rows[0]", () => {
    const stale = automationRow({
      automation_id: "automation-stale",
      schedule: "0 0 * * *",
    });
    const fresh = automationRow({ automation_id: "automation-new" });
    const trailingStale = findNewAutomationRow({
      beforeRows: [stale],
      afterRows: [stale, fresh],
      botId: BOT_ID,
      name: NAME,
      requestText: REQUEST,
    });
    expect(trailingStale.ok).toBe(true);
    expect(trailingStale.row?.automation_id).toBe("automation-new");

    const leadingFresh = findNewAutomationRow({
      beforeRows: [stale],
      afterRows: [fresh, stale],
      botId: BOT_ID,
      name: NAME,
      requestText: REQUEST,
    });
    expect(leadingFresh.ok).toBe(true);
    expect(leadingFresh.row?.automation_id).toBe("automation-new");
  });

  it("rejects new rows for another bot or with a mismatched name", () => {
    const fresh = automationRow({ automation_id: "automation-new" });
    const wrongBot = findNewAutomationRow({
      beforeRows: [],
      afterRows: [{ ...fresh, bot_id: "bot-other" }],
      botId: BOT_ID,
      name: NAME,
      requestText: REQUEST,
    });
    expect(wrongBot.ok).toBe(false);
    expect(wrongBot.reason).toBe("new_automation_row_belongs_to_another_bot");

    const wrongName = findNewAutomationRow({
      beforeRows: [],
      afterRows: [{ ...fresh, name: "Something else" }],
      botId: BOT_ID,
      name: NAME,
      requestText: REQUEST,
    });
    expect(wrongName.ok).toBe(false);
    expect(wrongName.reason).toBe("new_automation_row_name_mismatch");
  });

  it("rejects a wrong timezone or a disabled row", () => {
    const wrongZone = validateWeekdayShanghaiSchedule({
      schedule: WEEKDAY_CRON,
      timeZone: "UTC",
      enabled: 1,
    });
    expect(wrongZone.ok).toBe(false);
    expect(
      wrongZone.assertions.find((assertion) =>
        assertion.name.includes("time zone is Asia/Shanghai"),
      )?.ok,
    ).toBe(false);

    const disabled = validateWeekdayShanghaiSchedule({
      schedule: WEEKDAY_CRON,
      timeZone: "Asia/Shanghai",
      enabled: 0,
    });
    expect(disabled.ok).toBe(false);
    expect(
      disabled.assertions.find((assertion) => assertion.name === "automation is enabled")?.ok,
    ).toBe(false);

    const evaluationWrongZone = evaluateScheduledAutomation({
      beforeRows: [],
      afterRows: [automationRow({ time_zone: "UTC" })],
      botId: BOT_ID,
      automationName: NAME,
      requestText: REQUEST,
      runs: [],
      expectedChatId: CHAT_ID,
    });
    expect(evaluationWrongZone.ok).toBe(false);

    const evaluationDisabled = evaluateScheduledAutomation({
      beforeRows: [],
      afterRows: [automationRow({ enabled: 0 })],
      botId: BOT_ID,
      automationName: NAME,
      requestText: REQUEST,
      runs: [],
      expectedChatId: CHAT_ID,
    });
    expect(evaluationDisabled.ok).toBe(false);
  });
});

describe("restart slot dedupe", () => {
  it("accepts a single slot execution", () => {
    const result = assertRestartSlotDedupe({
      runs: [scheduledRun()],
      automationId: "automation-new-1",
    });
    expect(result.ok).toBe(true);
    expect(result.duplicates).toEqual([]);
    expect(result.slotCount).toBe(1);
    expect(result.assertions[0]?.ok).toBe(true);
  });

  it("detects duplicate slot execution across restart", () => {
    const result = assertRestartSlotDedupe({
      runs: [scheduledRun({ run_id: "run-1" }), scheduledRun({ run_id: "run-2" })],
      automationId: "automation-new-1",
    });
    expect(result.ok).toBe(false);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]).toMatchObject({
      automationId: "automation-new-1",
      scheduledFor: "2027-01-11T01:00:00.000Z",
      count: 2,
    });
    expect(result.assertions[0]?.ok).toBe(false);
  });

  it("does not confuse different slots or other automations", () => {
    const result = assertRestartSlotDedupe({
      runs: [
        scheduledRun({ run_id: "run-1" }),
        scheduledRun({ run_id: "run-2", scheduled_for: "2027-01-12T01:00:00.000Z" }),
        scheduledRun({ run_id: "run-3", automation_id: "automation-other" }),
      ],
      automationId: "automation-new-1",
    });
    expect(result.ok).toBe(true);
    expect(result.slotCount).toBe(2);
  });
});

describe("target chat/topic routing", () => {
  it("accepts matching chat_id and delivery routing", () => {
    expect(
      assertDeliveryTarget({
        automation: automationRow(),
        runs: [],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(true);

    expect(
      assertDeliveryTarget({
        automation: automationRow({
          chat_id: null,
          config_json: JSON.stringify({
            executionChatId: CHAT_ID,
            deliveryChatId: CHAT_ID,
          }),
        }),
        runs: [],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(true);

    expect(
      assertDeliveryTarget({
        automation: automationRow({
          topic_id: "topic-1",
          config_json: JSON.stringify({ topic_id: "topic-1" }),
        }),
        runs: [
          {
            automation_id: "automation-new-1",
            delivery_chat_id: CHAT_ID,
            target_destination: "home",
          },
        ],
        expectedChatId: CHAT_ID,
        expectedTopic: "topic-1",
        expectedDestination: "home",
      }).ok,
    ).toBe(true);
  });

  it("rejects wrong chat targets on the row, config, or runs", () => {
    expect(
      assertDeliveryTarget({
        automation: automationRow({ chat_id: "chat-other" }),
        runs: [],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(false);

    expect(
      assertDeliveryTarget({
        automation: automationRow({
          chat_id: null,
          config_json: JSON.stringify({ deliveryChatId: "chat-other" }),
        }),
        runs: [],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(false);

    expect(
      assertDeliveryTarget({
        automation: automationRow(),
        runs: [
          {
            automation_id: "automation-new-1",
            delivery_chat_id: "chat-other",
            target_destination: "chat",
          },
        ],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(false);

    expect(
      assertDeliveryTarget({
        automation: automationRow({
          chat_id: null,
          config_json: JSON.stringify({ resultsTo: "none" }),
        }),
        runs: [],
        expectedChatId: CHAT_ID,
      }).ok,
    ).toBe(false);
  });
});

describe("redacted evidence", () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const directory of tempDirs) {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("strips tokens, API keys, bearer headers, cookies, and auth headers from text", () => {
    const secrets = [
      "super-secret-bearer-token-9f8e7d",
      "sk-live-abcdef1234567890",
      "ghp_1234567890abcdef",
      "session-cookie-value-42",
      "OPENAI-API-KEY-VALUE-77",
      "url-secret-88",
      "topsecret-json-token",
    ];
    const raw = [
      "Authorization: Bearer super-secret-bearer-token-9f8e7d",
      'apiKey: "sk-live-abcdef1234567890"',
      "Cookie: session=session-cookie-value-42; theme=dark",
      "OPENAI_API_KEY=OPENAI-API-KEY-VALUE-77",
      "token=ghp_1234567890abcdef",
      "https://user:pass@example.com/path?api_key=url-secret-88&x=1",
      '{"authorization":"Bearer topsecret-json-token"}',
    ].join("\n");
    const redacted = redactEvidenceText(raw);
    for (const secret of secrets) expect(redacted).not.toContain(secret);
    expect(redacted).toContain(REDACTED);
  });

  it("omits raw chat transcripts and forbidden fields from built evidence", () => {
    const transcript = "user: please run the automation\nassistant: DONE";
    const input = {
      toolName: "bot_automation_upsert",
      timeZone: "Asia/Shanghai",
      schedule: WEEKDAY_CRON,
      computedTimestamps: {
        anchor: "2027-01-08T09:00:00+08:00",
        nextOccurrence: "2027-01-11T09:00:00+08:00",
        windowEnd: "2027-01-22T09:00:00+08:00",
        occurrences: ["2027-01-11T09:00:00+08:00"],
        extraSecret: "should-not-leak",
      },
      correlationSeed: `${BOT_ID}:${CHAT_ID}:secret-seed`,
      botId: BOT_ID,
      chatId: CHAT_ID,
      transcript,
      chatTranscript: transcript,
      messages: [{ role: "user", content: transcript }],
      reply: "DONE",
      apiKey: "sk-live-abcdef1234567890",
      token: "ghp_1234567890abcdef",
      authorization: "Bearer topsecret-token",
      cookie: "session=abc",
      assertions: [
        {
          name: "schedule uses Asia/Shanghai",
          ok: true,
          detail: "Authorization: Bearer topsecret-token; token=ghp_1234567890abcdef",
        },
        { name: "no raw transcript", ok: false, detail: transcript },
        { name: "safe detail", ok: true, detail: "days=10" },
      ],
    };
    const evidence = buildRedactedScheduleEvidence(input);
    expect(Object.keys(evidence).sort()).toEqual([
      "assertions",
      "computedTimestamps",
      "correlationId",
      "schedule",
      "timeZone",
      "toolName",
    ]);
    expect(Object.keys(evidence.computedTimestamps).sort()).toEqual([
      "anchor",
      "nextOccurrence",
      "occurrences",
      "windowEnd",
    ]);
    expect(evidence.toolName).toBe("bot_automation_upsert");
    expect(evidence.timeZone).toBe("Asia/Shanghai");
    expect(evidence.schedule).toBe(WEEKDAY_CRON);
    expect(evidence.correlationId).toMatch(/^anon-[a-f0-9]{16}$/u);
    expect(evidence.correlationId).toBe(anonymousCorrelationId(input.correlationSeed));
    const serialized = JSON.stringify(evidence);
    for (const forbidden of [
      "topsecret-token",
      "ghp_1234567890abcdef",
      "sk-live-abcdef1234567890",
      "should-not-leak",
      BOT_ID,
      CHAT_ID,
      "user: please run the automation",
      "assistant: DONE",
      "secret-seed",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    for (const forbiddenKey of [
      "transcript",
      "chatTranscript",
      "messages",
      "apiKey",
      "authorization",
      "cookie",
      "botId",
      "chatId",
    ]) {
      expect(Object.keys(evidence)).not.toContain(forbiddenKey);
    }
    expect(evidence.assertions).toHaveLength(3);
    expect(evidence.assertions[0]?.name).toBe("schedule uses Asia/Shanghai");
    expect(evidence.assertions[0]?.detail).not.toContain("topsecret");
    expect(evidence.assertions[0]?.detail).not.toContain("ghp_");
    expect(evidence.assertions[1]?.detail).toBe("[omitted]");
    expect(evidence.assertions[2]).toEqual({ name: "safe detail", ok: true, detail: "days=10" });
  });

  it("redacts unsafe tool names", () => {
    expect(redactToolName("bot_automation_upsert")).toBe("bot_automation_upsert");
    expect(redactToolName("Authorization: Bearer secret")).toBe("[redacted]");
    expect(redactToolName("sk-live-abcdef1234567890")).toBe("[redacted]");
  });

  it("writes redacted evidence under the configured output root", () => {
    const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chaos-schedule-evidence-"));
    tempDirs.push(tempRoot);
    const written = writeScheduleEvidence({
      outputRoot: tempRoot,
      sha: "e286e09854",
      runId: "run-2026-12-31T12-00-00-000Z",
      toolName: "bot_automation_upsert",
      timeZone: "Asia/Shanghai",
      schedule: WEEKDAY_RRULE,
      computedTimestamps: {
        anchor: "2027-01-08T09:00:00+08:00",
        nextOccurrence: "2027-01-11T09:00:00+08:00",
        windowEnd: "2027-01-22T09:00:00+08:00",
        occurrences: ["2027-01-11T09:00:00+08:00"],
      },
      correlationSeed: "anonymous-seed",
      apiKey: "sk-live-abcdef1234567890",
      transcript: "user: raw chat\nassistant: DONE",
      assertions: [{ name: "weekday schedule passes", ok: true, detail: "Bearer secret-token" }],
    });
    const expectedPath = NodePath.join(
      tempRoot,
      "e286e09854",
      "schedule",
      "run-2026-12-31T12-00-00-000Z",
      "evidence.json",
    );
    expect(written.path).toBe(expectedPath);
    expect(NodeFS.existsSync(expectedPath)).toBe(true);
    const raw = NodeFS.readFileSync(expectedPath, "utf8");
    expect(raw).not.toContain("sk-live-abcdef1234567890");
    expect(raw).not.toContain("secret-token");
    expect(raw).not.toContain("raw chat");
    const parsed = JSON.parse(raw);
    expect(parsed.correlationId).toMatch(/^anon-[a-f0-9]{16}$/u);
    expect(parsed.assertions[0]?.ok).toBe(true);
    expect(DEFAULT_EVIDENCE_OUTPUT_ROOT).toBe(
      "/Users/chaos/Development/playground/chaos-code-design/evidence",
    );
  });
});
