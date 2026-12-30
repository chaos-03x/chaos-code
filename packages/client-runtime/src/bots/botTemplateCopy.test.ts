import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_TEMPLATES,
  BOT_TEMPLATE_SKILLS,
} from "../../../../apps/server/src/bots/catalog/botTemplates.ts";
import {
  BOT_TEMPLATE_COPY,
  BOT_TEMPLATE_COPY_IDS,
  BOT_TEMPLATE_SKILL_COPY,
  getBotTemplateCopy,
  resolveBotTemplateCopy,
  resolveBotTemplatePreview,
} from "./botTemplateCopy.ts";

describe("built-in Bot template copy", () => {
  it("covers every server catalog template id exactly, in order, with no extras or duplicates", () => {
    const serverIds = BOT_TEMPLATES.map((template) => template.id);
    expect(serverIds).toHaveLength(24);
    expect(BOT_TEMPLATE_COPY_IDS).toEqual(serverIds);
    expect(new Set(BOT_TEMPLATE_COPY_IDS).size).toBe(BOT_TEMPLATE_COPY_IDS.length);
    expect(Object.keys(BOT_TEMPLATE_COPY)).toEqual(serverIds);
    for (const id of serverIds) {
      expect(getBotTemplateCopy(id)?.id).toBe(id);
    }
  });

  it("covers every skill id and keeps every copy field equal to its server source", () => {
    expect(Object.keys(BOT_TEMPLATE_SKILL_COPY).sort()).toEqual([...BOT_TEMPLATE_SKILLS].sort());
    for (const template of BOT_TEMPLATES) {
      const copy = getBotTemplateCopy(template.id);
      expect(copy).not.toBeNull();
      if (copy === null) continue;
      expect(mSource(copy.name)).toBe(template.name);
      expect(mSource(copy.line)).toBe(template.line);
      expect(mSource(copy.firstChat)).toBe(template.firstChat);
      if (template.needsSetup === undefined) {
        expect(copy.needsSetup).toBeUndefined();
      } else {
        expect(copy.needsSetup).toBeDefined();
        if (copy.needsSetup !== undefined) {
          expect(mSource(copy.needsSetup)).toBe(template.needsSetup);
        }
      }
      expect(copy.schedules.map(({ id }) => id)).toEqual(template.schedules.map(({ id }) => id));
      expect(
        copy.schedules.map(({ when, what }) => ({
          when: mSource(when),
          what: mSource(what),
        })),
      ).toEqual(template.schedules.map(({ when, what }) => ({ when, what })));
      expect(copy.events.map(({ id }) => id)).toEqual(template.events.map(({ id }) => id));
      expect(copy.events.map(({ name }) => mSource(name))).toEqual(
        template.events.map(({ name }) => name),
      );
      expect(copy.skills.map(({ id }) => id)).toEqual(template.skills);
      for (const skill of copy.skills) {
        expect(mSource(skill.label).trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("resolves every built-in template through GT and returns null for unknown templates", () => {
    for (const template of BOT_TEMPLATES) {
      const resolved = resolveBotTemplateCopy(template.id, mSource);
      expect(resolved).not.toBeNull();
      if (resolved === null) continue;
      expect(resolved.name).toBe(template.name);
      expect(resolved.line).toBe(template.line);
      expect(resolved.firstChat).toBe(template.firstChat);
      expect(resolved.needsSetup).toBe(template.needsSetup ?? null);
      expect(resolved.schedules.map(({ when, what }) => ({ when, what }))).toEqual(
        template.schedules.map(({ when, what }) => ({ when, what })),
      );
      expect(resolved.events.map(({ name }) => name)).toEqual(
        template.events.map(({ name }) => name),
      );
      expect(resolved.skills.map(({ id }) => id)).toEqual(template.skills);
      expect(resolved.skills.every(({ label }) => label.trim().length > 0)).toBe(true);
    }
    expect(getBotTemplateCopy("custom-template")).toBeNull();
    expect(getBotTemplateCopy("")).toBeNull();
    expect(getBotTemplateCopy(null)).toBeNull();
    expect(getBotTemplateCopy(undefined)).toBeNull();
    expect(resolveBotTemplateCopy("custom-template", mSource)).toBeNull();
  });

  it("uses client-owned copy for built-in ids and preserves user-authored text for custom templates", () => {
    const builtin = resolveBotTemplatePreview(
      "pr-review",
      {
        name: "Server PR name",
        line: "Server PR line",
        firstChat: "Server first chat",
        needsSetup: "Server setup",
        skills: ["server-skill"],
        schedules: [{ when: "Server when", what: "Server what" }],
      },
      mSource,
    );
    expect(builtin.source).toBe("builtin");
    expect(builtin.name).toBe("Pull request review");
    expect(builtin.line).toBe(
      "Reviews pull requests you’re asked to review and lists risky changes.",
    );
    expect(builtin.skills).toEqual([{ id: "pr-review-checklist", label: "PR review checklist" }]);

    const custom = resolveBotTemplatePreview(
      "custom-template",
      {
        name: "My Bot template",
        line: "User-authored description",
        firstChat: "User first chat",
        needsSetup: " ",
        skills: ["issue-triage", "custom-skill"],
        schedules: [{ when: "Fridays", what: "Weekly wrap-up" }],
      },
      mSource,
    );
    expect(custom).toEqual({
      source: "fallback",
      name: "My Bot template",
      line: "User-authored description",
      firstChat: "User first chat",
      needsSetup: null,
      skills: [
        { id: "issue-triage", label: "issue-triage" },
        { id: "custom-skill", label: "custom-skill" },
      ],
      schedules: [{ id: null, when: "Fridays", what: "Weekly wrap-up" }],
    });
  });
});
