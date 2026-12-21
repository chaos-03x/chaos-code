// oxlint-disable effecttsgo/global-date -- Pure card rules read wall-clock instants outside an Effect runtime.
/**
 * Pure automation homepage card and upcoming-row rules.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/renderer/src/components/bots/bot-automation-card.ts (non-React parts) and
 * src/renderer/src/components/bots/bot-upcoming-rows.ts, with the pure helpers they read.
 */

export const AUTOMATION_CARD_CAP = 5;

export const LOOK_AROUND_AGENTS = ["claude", "codex"] as const;

const BOT_AGENTS = [
  "claude",
  "codex",
  "antigravity",
  "grok",
  "opencode",
  "omp",
  "pi",
  "cursor",
  "hermes",
  "copilot",
  "opencode2",
  "kimi",
  "kiro",
  "aug",
  "goose",
  "kilo",
  "mimo-code",
  "gemini",
  "droid",
  "qwen-code",
  "cline",
  "devin",
  "codebuddy",
  "dsh",
  "qoder-cn",
] as const;

export type LookAroundEvery = "every-4h" | "every-2h" | "twice-daily" | "mornings";
export type TidyUpEvery = "night" | "week";

export type AutomationCardBotTidyUp = {
  on: boolean;
  every?: TidyUpEvery | undefined;
  at?: string | undefined;
  since?: number | undefined;
  atSince?: number | undefined;
};

export type AutomationCardBotLookAround = {
  on: boolean;
  every: LookAroundEvery;
  weekdaysOnly: boolean;
  focus: string;
  since?: number | undefined;
};

export type AutomationCardBot = {
  agent: string;
  tidyUp?: AutomationCardBotTidyUp | undefined;
  lookAround?: AutomationCardBotLookAround | undefined;
};

export type AutomationCardAutomation = {
  id: string;
  name: string;
  enabled: boolean;
  nextRunAt: number;
  dtstart: number;
  once?: { by?: number | undefined } | undefined;
};

export type AutomationCardRunStatus =
  | "pending"
  | "dispatching"
  | "dispatched"
  | "completed"
  | "skipped_precheck"
  | "skipped_missed"
  | "skipped_unavailable"
  | "skipped_needs_interactive_auth"
  | "dispatch_failed";

export type BotAutomationRow = {
  key: string;
  automation: AutomationCardAutomation;
  failing: boolean;
  createdAt?: number | undefined;
  lastRun?: { status: AutomationCardRunStatus; at: number } | undefined;
};

export type BotUpcomingRow = { key: string; on: boolean } & (
  | { kind: "look-around" }
  | { kind: "tidy-up" }
  | { kind: "automation"; row: BotAutomationRow }
  | { kind: "wait"; row: BotAutomationRow }
);

export type AutomationCardUpNextState = {
  lastLookedAt?: number | undefined;
  nextAt?: number | undefined;
  dueNow?: true | undefined;
  running: boolean;
  error?: string | undefined;
};

export type AutomationCardActivity = {
  automations: readonly BotAutomationRow[];
  waits: readonly BotAutomationRow[];
  inProgress: readonly { kind: string; automationId?: string | undefined }[];
  upNext?: { state: AutomationCardUpNextState } | undefined;
};

export type BotRunMark = { kind: "running" } | { kind: "failed" } | { kind: "ran"; at: number };

export type BotAutomationCardRow = BotUpcomingRow & {
  failed: boolean;
  running: boolean;
  nextAt: number | null;
  exactNext: boolean;
  mark: BotRunMark | null;
  runFacts: string;
};

const DEFAULT_TIDY_UP_TIME = "03:00";
const TIDY_UP_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOOK_AROUND_DEFAULTS: AutomationCardBotLookAround = {
  on: true,
  every: "every-4h",
  weekdaysOnly: true,
  focus: "",
};
const MAX_SCHEDULE_SPREAD_MS = 3 * 60 * 1000;
// Its spread plus one 60 s tick: a scheduled run inside this window shows as now.
const SCHEDULED_START_WINDOW_MS = MAX_SCHEDULE_SPREAD_MS + 60_000;
const EVENT_ONLY_DTSTART = Date.UTC(9999, 0, 1);

export function lookAroundSupported(agent: string): boolean {
  return LOOK_AROUND_AGENTS.some((entry) => entry === agent);
}

export function tidyUpSupported(agent: string): boolean {
  return BOT_AGENTS.some((entry) => entry === agent);
}

function parseTidyUpTime(at: string | undefined): { hour: number; minute: number } {
  if (!at || !TIDY_UP_TIME_PATTERN.test(at)) {
    return { hour: 3, minute: 0 };
  }
  return { hour: Number(at.slice(0, 2)), minute: Number(at.slice(3, 5)) };
}

function botTidyUp(bot: Pick<AutomationCardBot, "tidyUp">): {
  on: boolean;
  every: TidyUpEvery;
  at: string;
} {
  const at = bot.tidyUp?.at;
  return {
    on: bot.tidyUp?.on ?? true,
    every: bot.tidyUp?.every ?? "night",
    at: at && TIDY_UP_TIME_PATTERN.test(at) ? at : DEFAULT_TIDY_UP_TIME,
  };
}

function botLookAround(bot: Pick<AutomationCardBot, "lookAround">): AutomationCardBotLookAround {
  return bot.lookAround ?? LOOK_AROUND_DEFAULTS;
}

function getToneForAutomationRunStatus(
  status: AutomationCardRunStatus,
): "failed" | "succeeded" | "running" | "skipped" | "unknown" {
  if (status === "dispatch_failed") {
    return "failed";
  }
  if (status === "completed") {
    return "succeeded";
  }
  if (status === "pending" || status === "dispatching" || status === "dispatched") {
    return "running";
  }
  return status.startsWith("skipped") ? "skipped" : "unknown";
}

function hasAutomationSchedule(automation: Pick<AutomationCardAutomation, "dtstart">): boolean {
  return automation.dtstart < EVENT_ONLY_DTSTART;
}

function shownNextRunAt(nextRunAt: number, now: number): number {
  return nextRunAt <= now && now - nextRunAt <= SCHEDULED_START_WINDOW_MS ? now : nextRunAt;
}

const ahead = (at: number | undefined, now: number): number | null =>
  at !== undefined && at > now ? at : null;

// A scheduled run still in its start window shows as now, like a look-around that is due.
function startingOrAhead(nextRunAt: number, now: number): number | null {
  const shown = shownNextRunAt(nextRunAt, now);
  return shown === now ? now : ahead(shown, now);
}

function nextTidyAt(now: number, startAt: string): number {
  const { hour, minute } = parseTidyUpTime(startAt);
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now) {
    at.setDate(at.getDate() + 1);
    at.setHours(hour, minute, 0, 0);
  }
  return at.getTime();
}

function byCreation(a: BotAutomationRow, b: BotAutomationRow): number {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function botUpcomingRows(
  bot: AutomationCardBot,
  activity: Pick<AutomationCardActivity, "automations" | "waits">,
): BotUpcomingRow[] {
  const rows: BotUpcomingRow[] = [];
  if (tidyUpSupported(bot.agent)) {
    rows.push({ kind: "tidy-up", key: "tidy-up", on: botTidyUp(bot).on });
  }
  if (lookAroundSupported(bot.agent)) {
    rows.push({ kind: "look-around", key: "look-around", on: botLookAround(bot).on });
  }
  for (const row of [...activity.automations].sort(byCreation)) {
    rows.push({
      kind: "automation",
      key: `automation:${row.key}`,
      row,
      on: row.automation.enabled,
    });
  }
  for (const row of activity.waits) {
    rows.push({ kind: "wait", key: `wait:${row.key}`, row, on: true });
  }
  return rows;
}

function automationFacts(
  row: BotAutomationRow,
  running: boolean,
  now: number,
): Pick<BotAutomationCardRow, "failed" | "running" | "nextAt" | "exactNext" | "mark" | "runFacts"> {
  const { automation } = row;
  const failed = row.failing;
  const tone = row.lastRun ? getToneForAutomationRunStatus(row.lastRun.status) : null;
  const isRunning = !failed && (running || tone === "running");
  const mark: BotRunMark | null = failed
    ? { kind: "failed" }
    : isRunning
      ? { kind: "running" }
      : automation.enabled && row.lastRun && tone === "succeeded"
        ? { kind: "ran", at: row.lastRun.at }
        : null;
  return {
    failed,
    running: isRunning,
    nextAt: hasAutomationSchedule(automation) ? startingOrAhead(automation.nextRunAt, now) : null,
    exactNext: true,
    mark,
    runFacts: row.lastRun ? `${row.lastRun.status}@${row.lastRun.at}` : "",
  };
}

/** The card's rows in the fixed order `botUpcomingRows` gives, with what the card sorts and says by. */
export function botAutomationCardRows(
  bot: AutomationCardBot,
  activity: AutomationCardActivity,
  now: number,
): BotAutomationCardRow[] {
  const runningIds = new Set(
    activity.inProgress.flatMap((row) =>
      row.kind === "run" && row.automationId !== undefined ? [row.automationId] : [],
    ),
  );
  return botUpcomingRows(bot, activity).map((row): BotAutomationCardRow => {
    switch (row.kind) {
      case "tidy-up": {
        const setting = botTidyUp(bot);
        return {
          ...row,
          failed: false,
          running: false,
          nextAt: setting.every === "night" ? nextTidyAt(now, setting.at) : null,
          exactNext: false,
          mark: null,
          runFacts: "",
        };
      }
      case "look-around": {
        const state = activity.upNext?.state;
        const running = state?.running === true;
        const failed = row.on && !running && Boolean(state?.error);
        return {
          ...row,
          failed,
          running,
          nextAt: running ? null : state?.dueNow ? now : ahead(state?.nextAt, now),
          exactNext: true,
          mark: running
            ? { kind: "running" }
            : failed
              ? { kind: "failed" }
              : row.on && state?.lastLookedAt
                ? { kind: "ran", at: state.lastLookedAt }
                : null,
          runFacts: `${Boolean(state?.error)}@${state?.lastLookedAt ?? ""}`,
        };
      }
      case "automation":
        return {
          ...row,
          ...automationFacts(row.row, runningIds.has(row.row.automation.id), now),
        };
      case "wait":
        return {
          ...row,
          failed: false,
          running: false,
          nextAt: ahead(row.row.automation.once?.by, now),
          exactNext: true,
          mark: null,
          runFacts: "",
        };
    }
  });
}

function rank(row: BotAutomationCardRow): number {
  if (row.failed) {
    return 0;
  }
  if (row.running) {
    return 1;
  }
  if (!row.on) {
    return 4;
  }
  return row.nextAt === null ? 3 : 2;
}

/** Failed, running, then soonest next; rows with no next keep their fixed order, paused ones last. */
export function rankAutomationCardRows(
  rows: readonly BotAutomationCardRow[],
): BotAutomationCardRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        rank(a.row) - rank(b.row) ||
        (a.row.nextAt ?? Infinity) - (b.row.nextAt ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ row }) => row);
}

/** Five automations show; built-ins and waits always do and never consume a cap slot. */
export function botAutomationCardView(ordered: readonly BotAutomationCardRow[]): {
  shown: BotAutomationCardRow[];
  listed: number;
  listedPaused: number;
} {
  const listed = ordered.filter((row) => row.kind === "automation");
  const kept = new Set(listed.slice(0, AUTOMATION_CARD_CAP).map((row) => row.key));
  return {
    shown: ordered.filter((row) => row.kind !== "automation" || kept.has(row.key)),
    listed: listed.length,
    listedPaused: listed.filter((row) => !row.on).length,
  };
}

/** The soonest exact next run among on, not failing, not running rows for the header's Idle line. */
export function botNextRun(rows: readonly BotAutomationCardRow[]): BotAutomationCardRow | null {
  return (
    rankAutomationCardRows(rows).find(
      (row) => row.on && !row.failed && !row.running && row.exactNext && row.nextAt !== null,
    ) ?? null
  );
}

export function botRunningRow(rows: readonly BotAutomationCardRow[]): BotAutomationCardRow | null {
  return rankAutomationCardRows(rows).find((row) => row.running) ?? null;
}
