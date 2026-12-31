// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Ported catalog invariants for Chaos Code Bot templates, skills and preamble rules.

// oxlint-disable effecttsgo/node-builtin-import -- scans the ported prompt sources for leftover upstream CLI hints.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  BOT_APPEND_FIRST_RUN_RULES,
  BOT_FIRST_RUN_RULES,
  BOT_MEMORY_INDEX_LINE_CAP,
  botRulesBlock,
  buildBotPreamble,
  capBotMemoryIndex,
  quotedBotMemory,
} from "./botPreamble.ts";
import { BOT_TEMPLATE_SKILL_TEXT } from "./botTemplateSkills.ts";
import {
  BOT_CONNECTOR_NAMES,
  BOT_CREATED_KICKOFF,
  BOT_MASCOT_IDS,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATE_SKILLS,
  BOT_TEMPLATE_SETUP_FILE,
  BOT_TEMPLATES,
  botTemplate,
  botTemplateKickoff,
} from "./botTemplates.ts";

const EXPECTED_IDS = [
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
];

const EXPECTED_NAMES = [
  "Pull request review",
  "Bug investigation",
  "Dependency updates",
  "Unreviewed agent work",
  "Workspace cleanup",
  "Security check",
  "Release readiness",
  "Release notes",
  "CI failures",
  "Deploy watch",
  "Support triage",
  "Feedback digest",
  "Bug report intake",
  "GitHub issue triage",
  "Project briefing",
  "Docs upkeep",
  "Spec drafting",
  "Backlog cleanup",
  "Incident notes",
  "On-call handoff",
  "Replies you owe",
  "Daily standup notes",
  "Email digest",
  "Meeting prep",
];

const EXPECTED_CATEGORY_COUNTS = {
  coding: 6,
  releases: 4,
  support: 4,
  planning: 4,
  ops: 2,
  personal: 4,
};

const EXPECTED_CONNECTORS: Record<string, readonly string[]> = {
  "pr-review": ["github"],
  "bug-investigation": ["github", "linear"],
  "dependency-updates": ["github"],
  "unreviewed-work": [],
  "workspace-cleanup": ["github"],
  "security-check": ["github"],
  release: ["github"],
  "release-notes": ["github"],
  "ci-failures": ["github"],
  "deploy-watch": ["github"],
  support: ["slack", "linear"],
  feedback: ["slack", "linear"],
  "bug-intake": ["slack", "linear"],
  "issue-triage": ["github"],
  briefing: ["github", "linear"],
  "docs-upkeep": ["github"],
  "spec-drafts": ["slack", "google"],
  "backlog-cleanup": ["linear"],
  "incident-notes": ["slack"],
  "oncall-handoff": ["slack", "linear"],
  followup: ["slack", "linear"],
  standup: ["github", "linear"],
  "email-digest": ["google"],
  "meeting-prep": ["google", "github", "linear"],
};

const EXPECTED_EVENTS = [
  "pr-review:review-requested:github:review_requested",
  "bug-investigation:linear-assigned:linear:assigned",
  "security-check:pr-merged:github:pr_merged",
  "ci-failures:check-failed:github:ci_failed",
  "deploy-watch:deploy-called:webhook:call",
  "bug-intake:bug-posted:slack:message",
  "issue-triage:issue-opened:github:issue_opened",
  "incident-notes:incident-posted:slack:message",
  "meeting-prep:meeting-soon:calendar:starting_soon",
];

const EXPECTED_RRULE_ORDER = [
  "0 9 * * 1",
  "0 9 * * 1-5",
  "0 16 * * 5",
  "0 9 * * 1",
  "0 9 * * 1-5",
  "0 9 * * 1",
  "0 9-17/2 * * 1-5",
  "0 9 * * 1",
  "0 15 * * 5",
  "0 10 * * 3",
  "0 9 1 * *",
  "0 16 * * 5",
  "0 16 * * *",
  "0 9 * * 1-5",
  "0 9 * * 1-5",
  "0 14 * * 1-5",
];

describe("Bot catalog templates", () => {
  it("ships exactly 24 unique built-in templates across the six categories", () => {
    expect(BOT_TEMPLATES.map((template) => template.id)).toEqual(EXPECTED_IDS);
    expect(new Set(BOT_TEMPLATES.map((template) => template.id)).size).toBe(24);
    expect(BOT_TEMPLATES.map((template) => template.name)).toEqual(EXPECTED_NAMES);
    expect(BOT_TEMPLATE_CATEGORIES).toEqual([
      "coding",
      "releases",
      "support",
      "planning",
      "ops",
      "personal",
    ]);

    const categoryCounts: Record<string, number> = {};
    for (const template of BOT_TEMPLATES) {
      categoryCounts[template.category] = (categoryCounts[template.category] ?? 0) + 1;
      expect(BOT_MASCOT_IDS).toContain(template.mascot);
      expect(template.example).toHaveLength(2);
      expect(template.connectors.length).toBeGreaterThanOrEqual(0);
      for (const connector of template.connectors) {
        expect(Object.hasOwn(BOT_CONNECTOR_NAMES, connector)).toBe(true);
      }
    }
    expect(categoryCounts).toEqual(EXPECTED_CATEGORY_COUNTS);
    expect(
      Object.fromEntries(BOT_TEMPLATES.map((template) => [template.id, [...template.connectors]])),
    ).toEqual(EXPECTED_CONNECTORS);
    expect(
      BOT_TEMPLATES.flatMap((template) =>
        template.events.map((event) => `${template.id}:${event.id}:${event.source}:${event.event}`),
      ),
    ).toEqual(EXPECTED_EVENTS);
  });

  it("looks up templates and builds the template kickoff", () => {
    expect(botTemplate("pr-review")).toBe(BOT_TEMPLATES[0]);
    expect(botTemplate("missing")).toBeNull();
    expect(botTemplate(undefined)).toBeNull();

    const kickoff = botTemplateKickoff(BOT_TEMPLATES[0]!);
    expect(kickoff).toContain(BOT_CREATED_KICKOFF);
    expect(kickoff).toContain("Pull request review template");
    expect(kickoff).toContain(BOT_TEMPLATE_SETUP_FILE);
    expect(kickoff).not.toMatch(/orca/i);
  });

  it("ships exactly 13 unique skills and every referenced skill exists with frontmatter", () => {
    expect(BOT_TEMPLATE_SKILLS).toHaveLength(13);
    expect(new Set(BOT_TEMPLATE_SKILLS).size).toBe(13);
    expect(Object.keys(BOT_TEMPLATE_SKILL_TEXT).toSorted()).toEqual(
      [...BOT_TEMPLATE_SKILLS].toSorted(),
    );

    const referenced = new Set<string>();
    for (const template of BOT_TEMPLATES) {
      for (const skill of template.skills) {
        referenced.add(skill);
        expect(BOT_TEMPLATE_SKILL_TEXT[skill]).toBeDefined();
      }
    }
    expect([...referenced].toSorted()).toEqual([...BOT_TEMPLATE_SKILLS].toSorted());

    for (const skill of BOT_TEMPLATE_SKILLS) {
      const text = BOT_TEMPLATE_SKILL_TEXT[skill];
      expect(text.startsWith(`---\nname: ${skill}\ndescription: `)).toBe(true);
      const frontmatterEnd = text.indexOf("\n---\n", 4);
      expect(frontmatterEnd).toBeGreaterThan(0);
      expect(text.slice(frontmatterEnd)).toContain("# ");
    }
  });

  it("preserves exactly 16 built-in schedule rrules with every schedule paused by default", () => {
    const schedules = BOT_TEMPLATES.flatMap((template) => template.schedules);
    expect(schedules).toHaveLength(16);
    expect(schedules.map((schedule) => schedule.rrule)).toEqual(EXPECTED_RRULE_ORDER);
    expect(schedules.map((schedule) => schedule.rrule)).toContain("0 9 1 * *");
    expect(schedules.map((schedule) => schedule.rrule)).toContain("0 9-17/2 * * 1-5");
    for (const schedule of schedules) {
      expect(schedule.enabledByDefault).toBe(false);
      expect(schedule.id.length).toBeGreaterThan(0);
      expect(schedule.when.length).toBeGreaterThan(0);
      expect(schedule.what.length).toBeGreaterThan(0);
      expect(schedule.prompt.length).toBeGreaterThan(0);
    }
  });
});

describe("Bot catalog prompt provenance", () => {
  it("keeps MIT provenance and leaves no upstream CLI commands in T3 prompt text", () => {
    const sources = ["botTemplates.ts", "botTemplateSkills.ts", "botPreamble.ts"].map((file) => ({
      file,
      text: NodeFS.readFileSync(NodePath.join(import.meta.dirname, file), "utf8"),
    }));
    for (const { file, text } of sources) {
      expect(text, file).toContain("Source: stablyai/orca @ fd496e64a (MIT)");
    }

    const promptSources = sources.filter(
      ({ file }) => file === "botTemplateSkills.ts" || file === "botPreamble.ts",
    );
    for (const { text } of promptSources) {
      expect(text).not.toMatch(/\borca-cli\b/i);
      expect(text).not.toMatch(
        /\borca\s+(bot|orchestration|worktree|skills|automations|artifacts|slack|linear)\b/i,
      );
    }

    const prompts = [
      botRulesBlock(),
      botRulesBlock("claude"),
      BOT_FIRST_RUN_RULES,
      BOT_APPEND_FIRST_RUN_RULES,
      ...Object.values(BOT_TEMPLATE_SKILL_TEXT),
    ];
    for (const prompt of prompts) {
      expect(prompt).not.toMatch(/\borca-cli\b/i);
      expect(prompt).not.toMatch(/\borca\b/i);
    }
    expect(JSON.stringify(BOT_TEMPLATES)).not.toMatch(/\borca\b/i);
  });
});

describe("Bot preamble builder", () => {
  it("is deterministic with bot identity, memory cap behavior and active first-run rules", () => {
    const memory = Array.from(
      { length: BOT_MEMORY_INDEX_LINE_CAP + 5 },
      (_, index) => `- fact ${index + 1}`,
    ).join("\n");
    const input = {
      name: "Catalog Bot",
      agent: "claude",
      soul: "# Bot soul\n",
      memory,
    };

    const first = buildBotPreamble(input);
    expect(buildBotPreamble(input)).toBe(first);
    expect(first).toContain("You are Catalog Bot, a bot that runs in Chaos Code (T3 Code).");
    expect(first).toContain("Bot Home files");
    expect(first).toContain("separate from the project working directory");
    expect(first).toContain("Your name is Catalog Bot.");
    expect(first).toContain("## SOUL.md\n\n# Bot soul");
    expect(first).toContain("## MEMORY.md");
    expect(first).toContain("(5 more lines in MEMORY.md not loaded)");
    expect(first).toContain("delegate_task");
    expect(first).toContain("bot_memory_read");
    expect(first).toContain("bot_memory_write");
    expect(first).toContain("bot_item_*");
    expect(first).toContain("bot_wait_*");
    expect(first).toContain("bot_automation_*");
    expect(first).toContain("bot_chat_*");
    expect(first).toContain("NO_REPLY");
    expect(first).toContain("Continuous observation");
    expect(first).toContain("t3_thread_list");
    expect(first).toContain("t3_thread_read");
    expect(first).toContain("afterPosition");
    expect(first).toContain("nextPosition");
    expect(first).toContain("linked work item");
    expect(first).not.toContain("## First run");
    expect(first).not.toContain(BOT_FIRST_RUN_RULES);

    const located = buildBotPreamble({ ...input, homeDirPath: "/tmp/bot-home" });
    expect(located).toContain("A read-only copy of Bot Home is at /tmp/bot-home.");

    const active = buildBotPreamble({ ...input, firstRun: true });
    expect(active).toBe(buildBotPreamble({ ...input, firstRun: true }));
    expect(active).toContain(BOT_FIRST_RUN_RULES);
    expect(active).toContain("## First run");
    expect(active).toContain("bot_memory_read");
    expect(active).toContain("bot_automation_*");

    expect(capBotMemoryIndex("- a\n- b\n- c", 2)).toBe(
      "- a\n- b\n(1 more line in MEMORY.md not loaded)",
    );
    expect(capBotMemoryIndex("- a\n- b\n- c", 3)).toBe("- a\n- b\n- c");
    expect(capBotMemoryIndex("", 2)).toBe("");
    expect(quotedBotMemory(null)).toContain("(empty)");
    expect(quotedBotMemory("> fact")).toContain("<<<\n> fact\n>>>");
  });

  it("documents continuous thread observation and self-pausing in the follow-up skill", () => {
    const rules = botRulesBlock();
    expect(rules).toContain("scheduled `bot_automation_upsert` rule");
    expect(rules).toContain("excluding self-echo notifications");
    expect(rules).toContain("when nothing changed, return only `NO_REPLY`");
    expect(rules).toContain("pause this automation with its own `automationId`");
    expect(rules).toContain('eventSource: "webhook"');
    expect(rules).toContain("`bot_webhook_manage` action `create`");
    expect(rules).toContain("`get` reads it");
    expect(rules).toContain("`rotate` replaces the token");
    expect(rules).toContain("`set_hmac`/`disable_hmac`");
    expect(rules).toContain("`delete` removes it");
    expect(rules).not.toContain("create, copy, rotate");
    const skill = BOT_TEMPLATE_SKILL_TEXT["status-brief"];
    expect(skill).toContain("Continuous observation");
    expect(skill).toContain("bot_automation_pause");
    expect(skill).toContain("automationId");
    expect(skill).toContain("NO_REPLY");
    expect(skill).toContain("linked work item");
    expect(skill).not.toContain("t3_thread_read");
    expect(skill).not.toContain("afterPosition");
  });
});
