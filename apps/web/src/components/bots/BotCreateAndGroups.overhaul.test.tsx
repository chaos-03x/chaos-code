// oxlint-disable t3code/no-dom-test-environment -- the allowlisted overhaul suite exercises interactive dialogs and group pages in jsdom
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom roots are explicitly disposed after each test
// oxlint-disable effecttsgo/node-builtin-import -- scans the touched Bot component sources for forbidden classes and raw controls
// @vitest-environment jsdom
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { BotId } from "@t3tools/contracts/botMcp";
import type { BotSummary, BotTemplateSummary } from "@t3tools/contracts/bots";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { BotCreateDialog } from "./BotCreateDialog";
import { BotSegmentedChoice, type BotSegmentedChoiceOption } from "./botPanelPrimitives";
import { HandToBotDialog } from "./HandToBotDialog";
import { BotGroupsDirectoryPage } from "./groups/BotGroupsDirectoryPage";
import {
  makeDefaultBotRpcInvoker,
  resetBotsStoreForTest,
  setBotRpcInvokerFactoryForTest,
  useBotsStore,
  type BotRpcInvoker,
} from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:overhaul");
const BOT_ID = BotId.make("bot-1");
const THREAD_ID = ThreadId.make("thread-1");
const T0 = "2026-12-30T00:00:00.000Z";

const roots: Root[] = [];
const containers: HTMLElement[] = [];

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 30; hop += 1) await Promise.resolve();
};

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  await act(async () => {
    root.render(element);
    await drain();
  });
  return container;
}

async function unmountAll(): Promise<void> {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
}

async function click(selector: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(selector);
  if (target === null) throw new Error(`Missing element: ${selector}`);
  await act(async () => {
    target.click();
    await drain();
  });
}

async function pressKey(target: HTMLElement, key: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await drain();
  });
}

type RadioChoice = "one" | "two" | "three" | "four";

const RADIO_OPTIONS: ReadonlyArray<BotSegmentedChoiceOption<RadioChoice>> = [
  { value: "one", label: "One", dataTestId: "radio-one" },
  { value: "two", label: "Two", dataTestId: "radio-two" },
  { value: "three", label: "Three", dataTestId: "radio-three", disabled: true },
  { value: "four", label: "Four", dataTestId: "radio-four" },
];

function RadioGroupHarness() {
  const [value, setValue] = useState<RadioChoice>("one");
  return (
    <BotSegmentedChoice
      ariaLabel="Choice"
      role="radiogroup"
      value={value}
      options={RADIO_OPTIONS}
      onValueChange={(next) => setValue(next)}
    />
  );
}

function templateFixture(overrides: Partial<BotTemplateSummary> = {}): BotTemplateSummary {
  return {
    id: "pr-review",
    category: "coding",
    name: "Server-authored PR name",
    line: "Server-authored PR line",
    mascot: "ceramic:cube:ivory",
    skills: ["pr-review-checklist"],
    connectors: ["github"],
    scheduleCount: 0,
    ...overrides,
  };
}

function botSummary(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id: BOT_ID,
    name: "Alpha",
    status: "active",
    needsYou: 0,
    working: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function botRecord() {
  return {
    botId: BOT_ID,
    name: "Alpha",
    status: "active" as const,
    templateId: null,
    pausedAt: null,
    activeEpoch: 1,
    defaultMachine: null,
    projectBindings: [],
    mascot: null,
    createdAt: T0,
    updatedAt: T0,
  };
}

function mockInvoker(overrides: Partial<BotRpcInvoker>): BotRpcInvoker {
  const base = { ...makeDefaultBotRpcInvoker(ENVIRONMENT_ID) };
  delete base.summariesList;
  delete base.botThreadResolve;
  return { ...base, ...overrides };
}

function primaryButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('button[data-slot="button"]')].filter(
    (button) => button.classList.contains("bg-primary"),
  );
}

const assertSvgInsideInputGroup = (input: HTMLInputElement): void => {
  const group = input.closest<HTMLElement>('[data-slot="input-group"]');
  expect(group).not.toBeNull();
  if (group === null) return;
  expect(group.querySelector('[data-slot="input-group-addon"] svg')).not.toBeNull();
  const siblings = [...(group.parentElement?.children ?? [])];
  expect(siblings.some((child) => child !== group && child.tagName.toLowerCase() === "svg")).toBe(
    false,
  );
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  resetBotsStoreForTest();
  setBotRpcInvokerFactoryForTest(null);
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
});

afterEach(async () => {
  await unmountAll();
  setBotRpcInvokerFactoryForTest(null);
  resetBotsStoreForTest();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("Bot create and group UI overhaul", () => {
  it("keeps the create and handoff search icons inside InputGroupAddon", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [templateFixture()],
          machines: [],
          onOpenChange: () => {},
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );
    await click('[data-testid="bot-create-mode-templates"]');
    const templateSearch = document.querySelector<HTMLInputElement>(
      '[data-testid="bot-create-template-search"]',
    );
    expect(templateSearch?.closest('[data-slot="input-group"]')).not.toBeNull();
    if (templateSearch !== null) assertSvgInsideInputGroup(templateSearch);
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(HandToBotDialog, {
          open: true,
          bots: Array.from({ length: 5 }, (_, index) =>
            botSummary({
              id: BotId.make(`bot-${index + 1}`),
              name: `Bot ${index + 1}`,
            }),
          ),
          machines: [
            {
              environmentId: ENVIRONMENT_ID,
              label: "Studio Mac",
              connected: true,
              machine: "server",
            },
          ],
          environmentId: ENVIRONMENT_ID,
          sourceThread: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
          sourceThreadTitle: "Current work",
          onOpenChange: () => {},
          onSelectEnvironment: () => {},
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );
    const handoffSearch = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter bots"]',
    );
    expect(handoffSearch?.closest('[data-slot="input-group"]')).not.toBeNull();
    if (handoffSearch !== null) assertSvgInsideInputGroup(handoffSearch);
  });

  it("renders mascot picker as flat segmented choices and swatches with single pressed states", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [],
          machines: [],
          onOpenChange: () => {},
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );
    await click('[data-testid="bot-create-mascot-toggle"]');
    const star = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-mascot-preset-star-c"]',
    );
    const ceramic = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-material-ceramic"]',
    );
    const plush = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-material-plush"]',
    );
    const shape = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-shape-bear"]',
    );
    const glaze = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mascot-glaze-obsidian"]',
    );
    const materialChoices = () => [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid^="bot-create-mascot-material-"], [data-testid="bot-mascot-preset-star-c"]',
      ),
    ];
    expect(star?.getAttribute("aria-pressed")).toBe("false");
    expect(ceramic?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-slot="toggle-group"]')).toBeNull();
    expect(document.querySelectorAll('[data-slot="toggle"]').length).toBe(0);
    expect(
      materialChoices()
        .filter((chip) => chip.getAttribute("aria-pressed") === "true")
        .map((chip) => chip.dataset.testid),
    ).toEqual(["bot-create-mascot-material-ceramic"]);
    for (const chip of [star, ceramic]) {
      expect(chip?.classList.contains("h-7")).toBe(true);
      expect(chip?.classList.contains("rounded-md")).toBe(true);
      expect(chip?.classList.contains("border")).toBe(false);
      expect(chip?.classList.contains("border-2")).toBe(false);
    }
    expect(shape?.classList.contains("size-8")).toBe(true);
    expect(shape?.classList.contains("rounded-lg")).toBe(true);
    expect(shape?.classList.contains("border-2")).toBe(false);
    expect(glaze?.classList.contains("size-7")).toBe(true);
    expect(glaze?.classList.contains("rounded-full")).toBe(true);
    expect(glaze?.classList.contains("border-2")).toBe(false);

    await click('[data-testid="bot-create-mascot-material-plush"]');
    expect(plush?.getAttribute("aria-pressed")).toBe("true");
    expect(ceramic?.getAttribute("aria-pressed")).toBe("false");
    expect(
      materialChoices()
        .filter((chip) => chip.getAttribute("aria-pressed") === "true")
        .map((chip) => chip.dataset.testid),
    ).toEqual(["bot-create-mascot-material-plush"]);
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]'),
    ).not.toBeNull();

    await click('[data-testid="bot-mascot-preset-star-c"]');
    expect(star?.getAttribute("aria-pressed")).toBe("true");
    expect(plush?.getAttribute("aria-pressed")).toBe("false");
    expect(
      materialChoices()
        .filter((chip) => chip.getAttribute("aria-pressed") === "true")
        .map((chip) => chip.dataset.testid),
    ).toEqual(["bot-mascot-preset-star-c"]);
    expect(document.querySelector('[data-testid="bot-create-mascot-shape-bear"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-mascot-glaze-obsidian"]')).toBeNull();
    expect(document.querySelector('[role="group"][aria-label="Mascot shape"]')).toBeNull();
    expect(document.querySelector('[role="group"][aria-label="Mascot glaze"]')).toBeNull();
  });

  it("supports roving tabIndex and Arrow/Home/End navigation with associated tabpanels", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [templateFixture()],
          machines: [],
          onOpenChange: () => {},
          onSubmit: async () => ({ ok: true }),
        }),
      ),
    );

    const blankTab = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mode-blank"]',
    );
    const templatesTab = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-mode-templates"]',
    );
    expect(blankTab).not.toBeNull();
    expect(templatesTab).not.toBeNull();
    if (blankTab === null || templatesTab === null) return;

    const panelId = blankTab.getAttribute("aria-controls");
    expect(panelId).not.toBeNull();
    expect(templatesTab.getAttribute("aria-controls")).toBe(panelId);
    const panel = panelId === null ? null : document.getElementById(panelId);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(blankTab.id);
    expect(blankTab.id.length).toBeGreaterThan(0);
    expect(templatesTab.id.length).toBeGreaterThan(0);
    expect(blankTab.tabIndex).toBe(0);
    expect(templatesTab.tabIndex).toBe(-1);

    blankTab.focus();
    await pressKey(blankTab, "ArrowRight");
    expect(templatesTab.getAttribute("aria-selected")).toBe("true");
    expect(templatesTab.tabIndex).toBe(0);
    expect(blankTab.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(templatesTab);
    expect(panel?.getAttribute("aria-labelledby")).toBe(templatesTab.id);

    await pressKey(templatesTab, "ArrowRight");
    expect(blankTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(blankTab);

    await pressKey(blankTab, "End");
    expect(templatesTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(templatesTab);

    await pressKey(templatesTab, "Home");
    expect(blankTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(blankTab);

    await pressKey(blankTab, "ArrowLeft");
    expect(templatesTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(templatesTab);
  });

  it("supports radio-group roving tabIndex and wrapping Arrow/Home/End navigation", async () => {
    await mount(
      createElement(OwnerWindowContext, { value: window }, createElement(RadioGroupHarness)),
    );
    const radio = (name: RadioChoice) =>
      document.querySelector<HTMLButtonElement>(`[data-testid="radio-${name}"]`);
    const expectSelected = (name: RadioChoice) => {
      for (const candidate of ["one", "two", "three", "four"] as const) {
        expect(radio(candidate)?.getAttribute("aria-checked")).toBe(
          candidate === name ? "true" : "false",
        );
        expect(radio(candidate)?.tabIndex).toBe(candidate === name ? 0 : -1);
      }
      expect(document.activeElement).toBe(radio(name));
    };

    const group = document.querySelector('[role="radiogroup"][aria-label="Choice"]');
    expect(group).not.toBeNull();
    expect(group?.querySelectorAll('[role="radio"]')).toHaveLength(4);
    radio("one")?.focus();
    expectSelected("one");

    await pressKey(radio("one")!, "ArrowRight");
    expectSelected("two");
    await pressKey(radio("two")!, "ArrowRight");
    expectSelected("four");
    await pressKey(radio("four")!, "ArrowRight");
    expectSelected("one");
    await pressKey(radio("one")!, "ArrowLeft");
    expectSelected("four");
    await pressKey(radio("four")!, "ArrowUp");
    expectSelected("two");
    await pressKey(radio("two")!, "ArrowDown");
    expectSelected("four");
    await pressKey(radio("four")!, "Home");
    expectSelected("one");
    await pressKey(radio("one")!, "End");
    expectSelected("four");
  });

  it("moves Use template into DialogFooter and keeps one active template row across preview and Back", async () => {
    let submitCount = 0;
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotCreateDialog, {
          open: true,
          templates: [
            templateFixture(),
            templateFixture({
              id: "release-notes",
              category: "releases",
              name: "Server-authored notes name",
              line: "Server-authored notes line",
              skills: ["release-notes-style"],
            }),
          ],
          machines: [],
          onOpenChange: () => {},
          onSubmit: async () => {
            submitCount += 1;
            return { ok: true };
          },
        }),
      ),
    );
    const modeTabs = document.querySelector('[role="tablist"][aria-label="Create mode"]');
    expect(modeTabs).not.toBeNull();
    const modeButtons = [...(modeTabs?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    expect(modeButtons.map((button) => button.dataset.testid)).toEqual([
      "bot-create-mode-blank",
      "bot-create-mode-templates",
    ]);
    expect(modeButtons.map((button) => button.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    await click('[data-testid="bot-create-mode-templates"]');
    expect(modeButtons.map((button) => button.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
    ]);
    const categoryGroup = document.querySelector(
      '[role="group"][aria-label="Template categories"]',
    );
    expect(categoryGroup).not.toBeNull();
    expect(categoryGroup?.querySelectorAll("button[aria-pressed]").length).toBeGreaterThan(0);
    expect(document.querySelector('[data-slot="toggle-group"]')).toBeNull();
    await click('[data-testid="bot-create-template-pr-review"]');

    const preview = document.querySelector('[data-testid="bot-template-preview"]');
    expect(preview?.textContent).toContain("Pull request review");
    expect(preview?.textContent).toContain(
      "Reviews pull requests you’re asked to review and lists risky changes.",
    );
    expect(preview?.textContent).toContain("PR review checklist");
    const integrations = preview?.querySelector('[data-testid="bot-template-integrations"]');
    expect(integrations?.textContent).toContain("GitHub");
    expect(integrations?.textContent ?? "").not.toContain("github");
    expect(preview?.querySelector('[data-testid="bot-create-use-template"]')).toBeNull();
    expect(
      document.querySelector('[data-slot="dialog-footer"] [data-testid="bot-create-use-template"]'),
    ).not.toBeNull();
    expect(primaryButtons()).toHaveLength(1);

    const prRow = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-template-pr-review"]',
    );
    const notesRow = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-template-release-notes"]',
    );
    expect(prRow?.getAttribute("aria-pressed")).toBe("true");
    expect(notesRow?.getAttribute("aria-pressed")).toBe("false");

    await click('[data-testid="bot-create-template-release-notes"]');
    expect(prRow?.getAttribute("aria-pressed")).toBe("false");
    expect(notesRow?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-testid="bot-template-preview"]')?.textContent).toContain(
      "Release notes",
    );
    expect(primaryButtons()).toHaveLength(1);

    const useTemplateButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-use-template"]',
    );
    expect(useTemplateButton).not.toBeNull();
    await click('[data-testid="bot-create-use-template"]');
    const createSubmitButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-create-submit"]',
    );
    expect(createSubmitButton).not.toBeNull();
    expect(createSubmitButton).not.toBe(useTemplateButton);
    expect(submitCount).toBe(0);
    expect(
      document.querySelector('[data-testid="bot-create-selected-template"]')?.textContent,
    ).toContain("Release notes");
    expect(document.querySelector('[data-testid="bot-template-preview"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-create-use-template"]')).toBeNull();
    expect(primaryButtons()).toHaveLength(1);

    await click('[data-testid="bot-create-back-templates"]');
    const activeRows = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="bot-create-template-pr-review"], [data-testid="bot-create-template-release-notes"]',
      ),
    ].filter((row) => row.getAttribute("aria-pressed") === "true");
    expect(activeRows.map((row) => row.dataset.testid)).toEqual([
      "bot-create-template-release-notes",
    ]);
    expect(document.querySelector('[data-testid="bot-template-preview"]')?.textContent).toContain(
      "Release notes",
    );
    expect(
      document.querySelector('[data-slot="dialog-footer"] [data-testid="bot-create-use-template"]'),
    ).not.toBeNull();
    expect(primaryButtons()).toHaveLength(1);
  });

  it("hides the header CTA and empty placeholder while the new-group form is open", async () => {
    setBotRpcInvokerFactoryForTest(() =>
      mockInvoker({
        summariesList: async () => ({
          ok: true,
          value: {
            summaries: [
              {
                bot: botRecord(),
                now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
              },
            ],
          },
        }),
        groupsList: async () => ({ ok: true, value: { groups: [] } }),
      }),
    );
    useBotsStore.setState({
      botCapableEnvironmentIds: [ENVIRONMENT_ID],
      environmentId: ENVIRONMENT_ID,
      machines: [
        {
          environmentId: ENVIRONMENT_ID,
          label: "Studio Mac",
          connected: true,
          machine: "server",
        },
      ],
      aggregatedBots: [],
    });

    await mount(
      createElement(BotGroupsDirectoryPage, {
        onOpenRoom: () => {},
      }),
    );
    await act(async () => {
      await drain();
    });

    const newButton = document.querySelector<HTMLButtonElement>('[data-testid="bot-groups-new"]');
    const emptyState = document.querySelector('[data-testid="bot-groups-empty"]');
    expect(newButton).not.toBeNull();
    expect(emptyState).not.toBeNull();
    expect(emptyState?.getAttribute("data-slot")).toBe("empty");
    expect(newButton?.classList.contains("bg-primary")).toBe(true);
    expect(document.body.innerHTML).not.toContain("border-dashed");

    await click('[data-testid="bot-groups-new"]');
    expect(document.querySelector('[data-testid="bot-group-new-room-form"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bot-groups-new"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-groups-empty"]')).toBeNull();
    expect(primaryButtons()).toHaveLength(1);

    const hostBadge = [...document.querySelectorAll<HTMLElement>('[data-slot="badge"]')].find(
      (badge) => badge.textContent?.startsWith("Host:"),
    );
    expect(hostBadge).not.toBeUndefined();
    expect(hostBadge?.classList.contains("self-start")).toBe(true);
    expect(hostBadge?.classList.contains("w-fit")).toBe(true);

    const advancedRef = document.querySelector<HTMLElement>(
      '[data-testid="bot-group-advanced-ref"]',
    );
    expect(advancedRef).not.toBeNull();
    expect(advancedRef?.classList.contains("border")).toBe(false);
    expect(advancedRef?.className).not.toContain("border-border");
    expect(document.body.innerHTML).not.toContain("border-dashed");
  });

  it("has zero border-dashed classes and zero raw inputs across the touched Bot components", () => {
    const sourceDirectory = import.meta.dirname;
    const touchedFiles = [
      "BotCreateDialog.tsx",
      "HandToBotDialog.tsx",
      "BotOfferCard.tsx",
      "groups/BotGroupsDirectoryPage.tsx",
      "groups/BotGroupMemberPicker.tsx",
      "groups/BotGroupManageSheet.tsx",
      "groups/BotGroupRoomPage.tsx",
    ];
    for (const file of touchedFiles) {
      const source = NodeFS.readFileSync(NodePath.join(sourceDirectory, file), "utf8");
      expect(source, file).not.toContain("border-dashed");
      expect(source, file).not.toMatch(/<input\b/);
      expect(source, file).not.toMatch(/<textarea\b/);
      expect(source, file).not.toMatch(/<Badge[^>]*variant=["']outline["']/);
    }
    for (const dialogFile of ["BotCreateDialog.tsx", "HandToBotDialog.tsx"]) {
      const source = NodeFS.readFileSync(NodePath.join(sourceDirectory, dialogFile), "utf8");
      expect(source, dialogFile).not.toContain("<ToggleGroup");
      expect(source, dialogFile).not.toContain('data-slot="toggle-group"');
    }
  });
});
