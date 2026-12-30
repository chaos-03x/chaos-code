import { msg, type M, type Msg } from "gt-i18n";

/**
 * Client-owned copy for the 24 built-in Bot templates. Every user-visible field is a GT message
 * descriptor so Web and Mobile can resolve it for the viewer's locale; custom/unknown template
 * IDs return null and keep their user-authored server text.
 */
export type BotTemplateCopyText = string | Msg;

export const BOT_TEMPLATE_SKILL_COPY = {
  "pr-review-checklist": msg("PR review checklist"),
  "bug-reproduction": msg("Bug reproduction"),
  "ci-failure-triage": msg("CI failure triage"),
  "release-readiness": msg("Release readiness"),
  "release-notes-style": msg("Release notes style"),
  "dependency-upgrade": msg("Dependency upgrade"),
  "security-checklist": msg("Security checklist"),
  "issue-triage": msg("Issue triage"),
  "feedback-themes": msg("Feedback themes"),
  "status-brief": msg("Status brief"),
  "spec-format": msg("Spec format"),
  "incident-timeline": msg("Incident timeline"),
  "workspace-hygiene": msg("Workspace hygiene"),
} as const;

export type BotTemplateSkillId = keyof typeof BOT_TEMPLATE_SKILL_COPY;

export interface BotTemplateSkillCopy {
  readonly id: BotTemplateSkillId;
  readonly label: BotTemplateCopyText;
}

const skillCopy = (id: BotTemplateSkillId): BotTemplateSkillCopy => ({
  id,
  label: BOT_TEMPLATE_SKILL_COPY[id],
});

export interface BotTemplateScheduleCopy {
  readonly id: string;
  readonly when: BotTemplateCopyText;
  readonly what: BotTemplateCopyText;
}

export interface BotTemplateEventCopy {
  readonly id: string;
  readonly name: BotTemplateCopyText;
}

export interface BotTemplateCopy {
  readonly id: BotTemplateCopyId;
  readonly name: BotTemplateCopyText;
  readonly line: BotTemplateCopyText;
  readonly firstChat: BotTemplateCopyText;
  readonly needsSetup?: BotTemplateCopyText;
  readonly schedules: ReadonlyArray<BotTemplateScheduleCopy>;
  readonly events: ReadonlyArray<BotTemplateEventCopy>;
  readonly skills: ReadonlyArray<BotTemplateSkillCopy>;
}

export const BOT_TEMPLATE_COPY_IDS = [
  "pr-review",
  "bug-investigation",
  "dependency-updates",
  "unreviewed-work",
  "workspace-cleanup",
  "security-check",
  "release",
  "release-notes",
  "ci-failures",
  "deploy-watch",
  "support",
  "feedback",
  "bug-intake",
  "issue-triage",
  "briefing",
  "docs-upkeep",
  "spec-drafts",
  "backlog-cleanup",
  "incident-notes",
  "oncall-handoff",
  "followup",
  "standup",
  "email-digest",
  "meeting-prep",
] as const;

export type BotTemplateCopyId = (typeof BOT_TEMPLATE_COPY_IDS)[number];

export const BOT_TEMPLATE_COPY: Readonly<Record<BotTemplateCopyId, BotTemplateCopy>> = {
  "pr-review": {
    id: "pr-review",
    name: msg("Pull request review"),
    line: msg("Reviews pull requests you’re asked to review and lists risky changes."),
    firstChat: msg(
      "Asks which repos to cover, then reviews the open pull requests waiting on your review and posts its findings here, with file and line. It doesn’t comment on GitHub until you say it can.",
    ),
    schedules: [],
    events: [
      {
        id: "review-requested",
        name: msg("When you’re asked to review a pull request: review it and post here"),
      },
    ],
    skills: [skillCopy("pr-review-checklist")],
  },
  "bug-investigation": {
    id: "bug-investigation",
    name: msg("Bug investigation"),
    line: msg("Reproduces a reported bug and finds where it starts."),
    firstChat: msg(
      "Give it a bug report or an issue link. It starts an agent in a new workspace that writes down how to reproduce it, then reports the cause. It writes a fix only after you agree.",
    ),
    schedules: [],
    events: [
      {
        id: "linear-assigned",
        name: msg("When a Linear issue is assigned to you: investigate it"),
      },
    ],
    skills: [skillCopy("bug-reproduction")],
  },
  "dependency-updates": {
    id: "dependency-updates",
    name: msg("Dependency updates"),
    line: msg("Checks for outdated and vulnerable packages and proposes upgrades."),
    firstChat: msg(
      "Lists outdated and vulnerable packages in a repo you pick, most urgent first. After you agree, an agent opens one pull request per group.",
    ),
    schedules: [
      {
        id: "weekly-check",
        when: msg("Mondays at 9 AM"),
        what: msg("New advisories and major versions"),
      },
    ],
    events: [],
    skills: [skillCopy("dependency-upgrade")],
  },
  "unreviewed-work": {
    id: "unreviewed-work",
    name: msg("Unreviewed agent work"),
    line: msg("A daily list of finished agent work nobody has looked at yet."),
    firstChat: msg(
      "Lists workspaces whose agent finished with changes you haven’t reviewed or turned into a pull request. Chaos already tells you when an agent is waiting on you; this covers what’s done.",
    ),
    schedules: [
      {
        id: "daily-list",
        when: msg("Weekdays at 9 AM"),
        what: msg("Finished work waiting for review"),
      },
    ],
    events: [],
    skills: [],
  },
  "workspace-cleanup": {
    id: "workspace-cleanup",
    name: msg("Workspace cleanup"),
    line: msg("Finds finished or abandoned workspaces and offers to remove them."),
    firstChat: msg(
      "Lists workspaces whose pull request merged or that haven’t changed in two weeks, with any uncommitted changes. It removes only the ones you pick.",
    ),
    schedules: [
      {
        id: "weekly-list",
        when: msg("Fridays at 4 PM"),
        what: msg("Workspaces ready to remove"),
      },
    ],
    events: [],
    skills: [skillCopy("workspace-hygiene")],
  },
  "security-check": {
    id: "security-check",
    name: msg("Security check"),
    line: msg("Looks at merged changes for leaked secrets and risky code."),
    firstChat: msg(
      "Reviews last week’s merged pull requests in a repo you pick and lists anything that needs a second look, with file and line.",
    ),
    schedules: [
      {
        id: "weekly-review",
        when: msg("Mondays at 9 AM"),
        what: msg("The week’s merged changes"),
      },
    ],
    events: [
      {
        id: "pr-merged",
        name: msg("When a pull request merges: check it"),
      },
    ],
    skills: [skillCopy("security-checklist")],
  },
  release: {
    id: "release",
    name: msg("Release readiness"),
    line: msg("Tracks what’s blocking the next release."),
    firstChat: msg(
      "Keeps a short readiness list: failing checks, pull requests waiting for review, open blockers.",
    ),
    schedules: [
      {
        id: "readiness-list",
        when: msg("Weekdays at 9 AM"),
        what: msg("Readiness list"),
      },
    ],
    events: [],
    skills: [skillCopy("release-readiness")],
  },
  "release-notes": {
    id: "release-notes",
    name: msg("Release notes"),
    line: msg("Drafts the next release’s notes from merged pull requests."),
    firstChat: msg(
      "Finds the last release tag and drafts notes in three groups: new, fixed, changed. You edit them here.",
    ),
    schedules: [],
    events: [],
    skills: [skillCopy("release-notes-style")],
  },
  "ci-failures": {
    id: "ci-failures",
    name: msg("CI failures"),
    line: msg("Explains failed checks and keeps a list of flaky ones."),
    firstChat: msg(
      "Reads the last two weeks of check runs and lists the flaky ones, then explains each failing check on your open pull requests. It starts a fix only after you agree.",
    ),
    needsSetup: msg(
      "GitHub can’t filter failures by branch yet, so the bot looks at every failure in the repo and skips the ones that don’t matter. Each one costs a turn.",
    ),
    schedules: [
      {
        id: "flaky-list",
        when: msg("Mondays at 9 AM"),
        what: msg("Flaky checks"),
      },
    ],
    events: [
      {
        id: "check-failed",
        name: msg("When a check fails: say whether it’s flaky or real"),
      },
    ],
    skills: [skillCopy("ci-failure-triage")],
  },
  "deploy-watch": {
    id: "deploy-watch",
    name: msg("Deploy watch"),
    line: msg("Posts what changed in each deploy and flags failed ones."),
    firstChat: msg(
      "Gives you an automation address for your deploy tool to call, then summarizes each deploy from the pull requests it shipped.",
    ),
    needsSetup: msg(
      "No deploy-tool connector: you add the automation’s address to your deploy tool by hand.",
    ),
    schedules: [],
    events: [
      {
        id: "deploy-called",
        name: msg("When your deploy tool calls: summarize the deploy"),
      },
    ],
    skills: [],
  },
  support: {
    id: "support",
    name: msg("Support triage"),
    line: msg("Keeps a list of questions nobody has answered."),
    firstChat: msg(
      "Lists unanswered questions in the Slack channels you pick, with links, and notes which already have an issue.",
    ),
    schedules: [
      {
        id: "unanswered",
        when: msg("Weekdays, every 2 hours from 9 AM to 5 PM"),
        what: msg("Unanswered questions"),
      },
    ],
    events: [],
    skills: [skillCopy("issue-triage")],
  },
  feedback: {
    id: "feedback",
    name: msg("Feedback digest"),
    line: msg("Turns feedback into a weekly list of themes."),
    firstChat: msg(
      "Groups the last month of feedback in the channels you pick into themes, with counts and quotes.",
    ),
    schedules: [
      {
        id: "weekly-themes",
        when: msg("Mondays at 9 AM"),
        what: msg("Themes of the week"),
      },
    ],
    events: [],
    skills: [skillCopy("feedback-themes")],
  },
  "bug-intake": {
    id: "bug-intake",
    name: msg("Bug report intake"),
    line: msg("Turns bug reports in Slack into tracked issues with repro steps."),
    firstChat: msg(
      "Reads the channel you pick and drafts an issue for each new bug report. It files them only after you approve.",
    ),
    schedules: [],
    events: [
      {
        id: "bug-posted",
        name: msg("When someone posts in your bugs channel: draft an issue"),
      },
    ],
    skills: [skillCopy("issue-triage")],
  },
  "issue-triage": {
    id: "issue-triage",
    name: msg("GitHub issue triage"),
    line: msg("Labels new issues, finds duplicates and asks for missing details."),
    firstChat: msg(
      "Goes through the last week of new issues in a repo you pick and proposes labels and duplicates here.",
    ),
    schedules: [],
    events: [
      {
        id: "issue-opened",
        name: msg("When an issue is opened: propose labels and duplicates"),
      },
    ],
    skills: [skillCopy("issue-triage")],
  },
  briefing: {
    id: "briefing",
    name: msg("Project briefing"),
    line: msg("A weekly brief on the projects you pick."),
    firstChat: msg(
      "Writes what changed, what’s blocked and what needs a decision for the projects you pick.",
    ),
    schedules: [
      {
        id: "weekly-brief",
        when: msg("Fridays at 3 PM"),
        what: msg("The brief"),
      },
    ],
    events: [],
    skills: [skillCopy("status-brief")],
  },
  "docs-upkeep": {
    id: "docs-upkeep",
    name: msg("Docs upkeep"),
    line: msg("Flags docs that no longer match merged code."),
    firstChat: msg(
      "Reads last week’s merged pull requests and lists docs pages that now say something wrong.",
    ),
    schedules: [
      {
        id: "weekly-docs",
        when: msg("Wednesdays at 10 AM"),
        what: msg("Docs to update"),
      },
    ],
    events: [],
    skills: [],
  },
  "spec-drafts": {
    id: "spec-drafts",
    name: msg("Spec drafting"),
    line: msg("Turns a discussion into a short spec you can share."),
    firstChat: msg(
      "Give it a Slack thread or a doc. It drafts a one-page spec and asks about anything left open.",
    ),
    schedules: [],
    events: [],
    skills: [skillCopy("spec-format")],
  },
  "backlog-cleanup": {
    id: "backlog-cleanup",
    name: msg("Backlog cleanup"),
    line: msg("Finds stale, duplicate and unowned issues."),
    firstChat: msg(
      "Lists issues untouched for 60 days, likely duplicates and issues with no owner, for a team you pick.",
    ),
    schedules: [
      {
        id: "monthly-list",
        when: msg("1st of each month at 9 AM"),
        what: msg("Cleanup list"),
      },
    ],
    events: [],
    skills: [skillCopy("issue-triage")],
  },
  "incident-notes": {
    id: "incident-notes",
    name: msg("Incident notes"),
    line: msg("Keeps a timeline in an incident channel and drafts the write-up."),
    firstChat: msg(
      "Follows the incident channel you pick and its threads, keeps a timestamped timeline, and drafts a blameless write-up when it’s over.",
    ),
    schedules: [],
    events: [
      {
        id: "incident-posted",
        name: msg("When someone posts in an incident channel: add it to the timeline"),
      },
    ],
    skills: [skillCopy("incident-timeline")],
  },
  "oncall-handoff": {
    id: "oncall-handoff",
    name: msg("On-call handoff"),
    line: msg("A weekly summary of alerts, incidents and open follow-ups."),
    firstChat: msg(
      "Reads your alert channel and incident issues from the past week and writes the handoff.",
    ),
    needsSetup: msg(
      "No paging-tool connector: it reads alerts only where they’re posted in Slack.",
    ),
    schedules: [
      {
        id: "weekly-handoff",
        when: msg("Fridays at 4 PM"),
        what: msg("Handoff"),
      },
    ],
    events: [],
    skills: [skillCopy("incident-timeline")],
  },
  followup: {
    id: "followup",
    name: msg("Replies you owe"),
    line: msg("Reminds you of replies you still owe."),
    firstChat: msg(
      "Finds questions to you with no reply, and things you said you’d do, in Slack threads and issue comments.",
    ),
    schedules: [
      {
        id: "daily-owed",
        when: msg("Daily at 4 PM"),
        what: msg("What you still owe"),
      },
    ],
    events: [],
    skills: [],
  },
  standup: {
    id: "standup",
    name: msg("Daily standup notes"),
    line: msg("What you and your agents did yesterday, and what’s next."),
    firstChat: msg(
      "Writes yesterday’s notes from your workspaces, merged pull requests and moved issues. You copy them where your team reads them.",
    ),
    schedules: [
      {
        id: "daily-notes",
        when: msg("Weekdays at 9 AM"),
        what: msg("Standup notes"),
      },
    ],
    events: [],
    skills: [skillCopy("status-brief")],
  },
  "email-digest": {
    id: "email-digest",
    name: msg("Email digest"),
    line: msg("Twice a day, the emails that need a reply from you."),
    firstChat: msg(
      "Reads today’s inbox and lists emails that need your reply, newest first. It never sends email.",
    ),
    schedules: [
      {
        id: "morning",
        when: msg("Weekdays at 9 AM"),
        what: msg("Emails that need you"),
      },
      {
        id: "afternoon",
        when: msg("Weekdays at 2 PM"),
        what: msg("Emails that need you"),
      },
    ],
    events: [],
    skills: [],
  },
  "meeting-prep": {
    id: "meeting-prep",
    name: msg("Meeting prep"),
    line: msg("Before each meeting, the issues, pull requests and docs it’s about."),
    firstChat: msg("Looks at today’s calendar and writes a short prep note for each meeting."),
    schedules: [],
    events: [
      {
        id: "meeting-soon",
        name: msg("15 minutes before a meeting: prep note"),
      },
    ],
    skills: [],
  },
};

const BOT_TEMPLATE_COPY_BY_ID: ReadonlyMap<string, BotTemplateCopy> = new Map(
  BOT_TEMPLATE_COPY_IDS.map((id) => [id, BOT_TEMPLATE_COPY[id]] as const),
);

export function getBotTemplateCopy(templateId: string | null | undefined): BotTemplateCopy | null {
  if (templateId === null || templateId === undefined) return null;
  return BOT_TEMPLATE_COPY_BY_ID.get(templateId) ?? null;
}

export interface ResolvedBotTemplateSchedule {
  readonly id: string;
  readonly when: string;
  readonly what: string;
}

export interface ResolvedBotTemplateEvent {
  readonly id: string;
  readonly name: string;
}

export interface ResolvedBotTemplateSkill {
  readonly id: BotTemplateSkillId;
  readonly label: string;
}

export interface ResolvedBotTemplateCopy {
  readonly id: BotTemplateCopyId;
  readonly name: string;
  readonly line: string;
  readonly firstChat: string;
  readonly needsSetup: string | null;
  readonly schedules: ReadonlyArray<ResolvedBotTemplateSchedule>;
  readonly events: ReadonlyArray<ResolvedBotTemplateEvent>;
  readonly skills: ReadonlyArray<ResolvedBotTemplateSkill>;
}

/** Resolve one built-in template's copy through GT. Unknown/custom IDs return null. */
export function resolveBotTemplateCopy(
  templateId: string | null | undefined,
  resolve: M,
): ResolvedBotTemplateCopy | null {
  const copy = getBotTemplateCopy(templateId);
  if (copy === null) return null;
  return {
    id: copy.id,
    name: resolve(copy.name),
    line: resolve(copy.line),
    firstChat: resolve(copy.firstChat),
    needsSetup: copy.needsSetup === undefined ? null : resolve(copy.needsSetup),
    schedules: copy.schedules.map((schedule) => ({
      id: schedule.id,
      when: resolve(schedule.when),
      what: resolve(schedule.what),
    })),
    events: copy.events.map((event) => ({
      id: event.id,
      name: resolve(event.name),
    })),
    skills: copy.skills.map((skill) => ({
      id: skill.id,
      label: resolve(skill.label),
    })),
  };
}

export interface BotTemplatePreviewFallback {
  readonly name: string;
  readonly line: string;
  readonly firstChat?: string | null | undefined;
  readonly needsSetup?: string | null | undefined;
  readonly skills: ReadonlyArray<string>;
  readonly schedules?: ReadonlyArray<{ readonly when: string; readonly what: string }> | undefined;
}

export interface BotTemplatePreviewSkill {
  readonly id: string;
  readonly label: string;
}

export interface BotTemplatePreviewSchedule {
  readonly id: string | null;
  readonly when: string;
  readonly what: string;
}

export interface ResolvedBotTemplatePreview {
  readonly source: "builtin" | "fallback";
  readonly name: string;
  readonly line: string;
  readonly firstChat: string | null;
  readonly needsSetup: string | null;
  readonly skills: ReadonlyArray<BotTemplatePreviewSkill>;
  readonly schedules: ReadonlyArray<BotTemplatePreviewSchedule>;
}

const nonEmptyText = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value.trim().length === 0 ? null : value;

/**
 * Localize a template preview/label view model. Built-in IDs use client-owned GT copy; custom
 * templates keep their authored fields and raw skill identifiers unchanged.
 */
export function resolveBotTemplatePreview(
  templateId: string | null | undefined,
  fallback: BotTemplatePreviewFallback,
  resolve: M,
): ResolvedBotTemplatePreview {
  const copy = resolveBotTemplateCopy(templateId, resolve);
  if (copy !== null) {
    return {
      source: "builtin",
      name: copy.name,
      line: copy.line,
      firstChat: copy.firstChat,
      needsSetup: copy.needsSetup,
      skills: copy.skills,
      schedules: copy.schedules,
    };
  }
  return {
    source: "fallback",
    name: fallback.name,
    line: fallback.line,
    firstChat: nonEmptyText(fallback.firstChat),
    needsSetup: nonEmptyText(fallback.needsSetup),
    skills: fallback.skills.map((id) => ({ id, label: id })),
    schedules: (fallback.schedules ?? []).map((schedule) => ({
      id: null,
      when: schedule.when,
      what: schedule.what,
    })),
  };
}
