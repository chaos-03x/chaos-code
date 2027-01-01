// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Permanent anti-drift gate for the bot preamble against the registered BotToolkit.

// oxlint-disable effecttsgo/node-builtin-import -- reads botPreamble.ts source to catch ghost or undocumented tool identifiers.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { BotToolkit } from "../../mcp/toolkits/bots/tools.ts";
import {
  BOT_QUIET_MARKER,
  botRulesBlock,
  buildBotPreamble,
  buildWorkerPreamble,
} from "./botPreamble.ts";

const CONCRETE_TOOL_PATTERN = /\bbot_[a-z0-9]+(?:_[a-z0-9]+)*\b/g;
const WILDCARD_FAMILY_PATTERN = /\bbot_[a-z0-9]+(?:_[a-z0-9]+)*_\*/g;
const GHOST_PHRASES = [
  /bot_chat_\*`?\s*\(`list`, `read`/i,
  /\breact(?:ion|ions)?\b/i,
  /bot_chat_\*`?\s+attachments/i,
  /automation capability\/trigger list/i,
] as const;

describe("botPreamble tool anti-drift gate", () => {
  const registeredToolNames = Object.values(BotToolkit.tools).map((tool) => tool.name);
  const preambleSource = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "botPreamble.ts"),
    "utf8",
  );

  it("mentions only concrete bot tools that are registered in BotToolkit", () => {
    const input = {
      name: "Gate Bot",
      agent: "codex",
      soul: "# Soul\n",
      memory: "- fact",
    };
    const texts = [
      preambleSource,
      botRulesBlock(),
      botRulesBlock("claude"),
      buildBotPreamble(input),
      buildBotPreamble({ ...input, firstRun: true }),
      buildWorkerPreamble({
        name: "Gate Bot",
        soul: "# Soul\n",
        memory: "- fact",
        workerId: "worker-1",
        itemId: "item-1",
      }),
    ];
    for (const text of texts) {
      for (const toolName of text.match(CONCRETE_TOOL_PATTERN) ?? []) {
        expect(registeredToolNames, toolName).toContain(toolName);
      }
    }

    const families = preambleSource.match(WILDCARD_FAMILY_PATTERN) ?? [];
    expect(families.length).toBeGreaterThan(0);
    for (const family of families) {
      const prefix = family.slice(0, -1);
      expect(
        registeredToolNames.some((toolName) => toolName.startsWith(prefix)),
        family,
      ).toBe(true);
    }
  });

  it("documents every registered BotToolkit tool in botRulesBlock", () => {
    const rules = botRulesBlock();
    const documented = new Set(rules.match(CONCRETE_TOOL_PATTERN) ?? []);
    expect(registeredToolNames).toContain("bot_suggest");
    for (const toolName of registeredToolNames) {
      expect(rules, toolName).toContain(toolName);
    }
    expect([...documented].toSorted()).toEqual([...registeredToolNames].toSorted());

    for (const firstRun of [false, true]) {
      const preamble = buildBotPreamble({
        name: "Gate Bot",
        agent: "codex",
        soul: "# Soul\n",
        memory: null,
        firstRun,
      });
      expect(preamble).toContain(BOT_QUIET_MARKER);
      for (const toolName of registeredToolNames) {
        expect(preamble, toolName).toContain(toolName);
      }
    }
  });

  it("tells bots to propose a separate Bot without confusing workers or automations", () => {
    const rules = botRulesBlock();
    expect(rules).toContain("bot_offer_create");
    expect(rules).toContain("bot_offer_template_list");
    expect(rules).toMatch(/separate named Bot/i);
    expect(rules).toMatch(/Nothing is created until/i);
    expect(rules).toMatch(/workers or automations/i);
    expect(rules).toMatch(/confirm/i);
  });

  it("limits template lookup to explicit template requests or unclear exact choices", () => {
    const rules = botRulesBlock();
    expect(rules).toMatch(
      /bot_offer_template_list.*only when your owner asks for a template or the exact template choice is unclear/i,
    );
    expect(rules).toMatch(/never guess template IDs/i);
  });

  it("gives a delegated worker thread a worker preamble, never coordinator rules", () => {
    const worker = buildWorkerPreamble({
      name: "Gate Bot",
      soul: "# Soul\n",
      memory: "- fact",
      workerId: "worker-42",
      itemId: "item-42",
    });
    expect(worker).toContain("worker-42");
    expect(worker).toContain("item-42");
    expect(worker).toContain("bot_worker_report");
    expect(worker).toContain("completed");
    expect(worker).toContain("failed");
    expect(worker).toContain("needs_input");
    expect(worker).not.toContain("You are a coordinator");
    expect(worker).not.toContain("delegate_task");
  });

  it("tells delegated workers to report with workerId and no itemId field", () => {
    const worker = buildWorkerPreamble({
      name: "Gate Bot",
      soul: "# Soul\n",
      memory: null,
      workerId: "worker-42",
      itemId: "item-42",
    });
    expect(worker).toContain("bot_worker_report");
    expect(worker).toContain('workerId: "worker-42"');
    expect(worker).not.toMatch(/bot_worker_report[^\n]*itemId:/);
  });

  it("tells bots to omit modelSelection by default unless the owner or SOUL.md names one", () => {
    const rules = botRulesBlock();
    expect(rules).toContain("Omit `modelSelection` by default so the Bot's saved Worker default");
    expect(rules).toMatch(
      /pass `modelSelection` only when the owner or `SOUL\.md` explicitly names a provider or model/i,
    );
  });

  it("scopes one-line turn endings to delegation-only turns and separates tool reference from Bot Home skills", () => {
    const rules = botRulesBlock();
    expect(rules).toContain("## Tool reference & Bot Home skills");
    expect(rules).toContain(
      "Inline tool reference (already complete here; not files in Bot Home):",
    );
    expect(rules).toContain(
      "Bot Home skills (read `skills/<name>/SKILL.md` via `bot_memory_read` only when a matching skill exists in Bot Home",
    );
    expect(rules).toMatch(
      /If the turn only delegated work, reply in one line with what you started/i,
    );
    expect(rules).toMatch(/if part of the request is addressed directly to you, answer that part/i);
    expect(rules).toMatch(/skills invoked directly on you/i);
    expect(rules).not.toContain("The coordinating agent is");
  });

  it("contains no ghost chat or automation subcommand claims", () => {
    for (const phrase of GHOST_PHRASES) {
      expect(preambleSource, String(phrase)).not.toMatch(phrase);
    }
  });
});
