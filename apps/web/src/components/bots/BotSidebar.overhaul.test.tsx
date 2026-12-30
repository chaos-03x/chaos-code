// oxlint-disable t3code/no-dom-test-environment -- the allowlisted overhaul suite exercises interactive sidebar components in jsdom
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom roots are explicitly disposed after each test
// oxlint-disable effecttsgo/node-builtin-import -- scans the touched Bot component sources for forbidden classes and raw controls
// @vitest-environment jsdom
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { BotId } from "@t3tools/contracts/botMcp";
import type { BotFolderView, BotSummary, BotWorkerSummary } from "@t3tools/contracts/bots";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { SidebarProvider } from "../ui/sidebar";
import { BotSidebarNav, filterSidebarProjects, selectBotCreateProjects } from "./BotSidebarSection";
import { BotTopBar } from "./BotTopBar";
import { BotWorkerList } from "./BotWorkerList";
import { resetBotsStoreForTest, setBotRpcInvokerFactoryForTest } from "./useBotsController";

const ENVIRONMENT_ID = EnvironmentId.make("environment:overhaul");
const BOT_ID = BotId.make("bot-1");
const OTHER_BOT_ID = BotId.make("bot-2");
const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const SCRATCH_PROJECT_ID = ProjectId.make("project-scratch");
const T0 = "2026-12-30T00:00:00.000Z";
const NOOP = () => {};

const roots: Root[] = [];
const containers: HTMLElement[] = [];

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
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

function folderFixture(overrides: Partial<BotFolderView> = {}): BotFolderView {
  return {
    folderId: "folder-1",
    name: "Work",
    position: 0,
    collapsed: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function workerFixture(overrides: Partial<BotWorkerSummary> = {}): BotWorkerSummary {
  return {
    botId: BOT_ID,
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    controlState: "bot_managed",
    controlVersion: 1,
    status: "running",
    ...overrides,
  };
}

function machineFixture(connected = true) {
  return {
    environmentId: ENVIRONMENT_ID,
    label: "Studio Mac",
    connected,
    machine: "server" as const,
  };
}

function assertSvgInsideInputGroup(input: HTMLInputElement): void {
  const group = input.closest<HTMLElement>('[data-slot="input-group"]');
  expect(group).not.toBeNull();
  if (group === null) return;
  expect(group.querySelector('[data-slot="input-group-addon"] svg')).not.toBeNull();
  const siblings = [...(group.parentElement?.children ?? [])];
  expect(siblings.some((child) => child !== group && child.tagName.toLowerCase() === "svg")).toBe(
    false,
  );
}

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

describe("Bot sidebar 1A overhaul", () => {
  it("renders quiet borderless Workers and Group chats nav rows with an active worker count", async () => {
    const calls: string[] = [];
    const dismissed = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          SidebarProvider,
          null,
          createElement(BotSidebarNav, {
            view: "projects",
            activeWorkerCount: 2,
            onDismissThreadSearch: dismissed,
            onOpenWorkers: () => calls.push("workers"),
            onOpenGroups: () => calls.push("groups"),
          }),
        ),
      ),
    );

    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('[role="tab"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-sidebar-nav-search"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-sidebar-projects"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-sidebar-nav"]')?.textContent).not.toContain(
      "Search",
    );
    expect(
      document.querySelector('[data-testid="bot-sidebar-nav-workers"]')?.textContent,
    ).toContain("Workers");
    expect(document.querySelector('[data-testid="bot-sidebar-nav-groups"]')?.textContent).toContain(
      "Group chats",
    );
    expect(document.querySelector('[data-testid="bot-sidebar-workers-count"]')?.textContent).toBe(
      "2",
    );
    for (const row of document.querySelectorAll('[data-testid^="bot-sidebar-nav-"] button')) {
      const classes = row.className.split(/\s+/);
      expect(classes).not.toContain("border");
      expect(classes).not.toContain("border-sidebar-border");
      expect(classes).not.toContain("border-dashed");
    }
    expect(document.body.innerHTML).not.toContain("border-dashed");

    await click('[data-testid="bot-sidebar-nav-workers"]');
    await click('[data-testid="bot-sidebar-nav-groups"]');
    expect(calls).toEqual(["workers", "groups"]);
    expect(dismissed).toHaveBeenCalledTimes(2);

    await unmountAll();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(
          SidebarProvider,
          null,
          createElement(BotSidebarNav, {
            view: "workers",
            activeWorkerCount: 0,
            onDismissThreadSearch: NOOP,
            onOpenWorkers: NOOP,
            onOpenGroups: NOOP,
          }),
        ),
      ),
    );
    expect(
      document
        .querySelector('[data-testid="bot-sidebar-nav-workers"]')
        ?.getAttribute("data-active"),
    ).toBe("true");
    expect(document.querySelector('[data-testid="bot-sidebar-workers-count"]')).toBeNull();
  });

  it("excludes the No project scratch shell when configs are not ready or isScratch is true", () => {
    const projects = [
      { id: PROJECT_ID, environmentId: ENVIRONMENT_ID, title: "Alpha" },
      { id: SCRATCH_PROJECT_ID, environmentId: ENVIRONMENT_ID, title: "No project" },
      {
        id: ProjectId.make("project-scratch-flagged"),
        environmentId: ENVIRONMENT_ID,
        title: "Scratch",
        isScratch: true as const,
      },
    ];
    const capable = new Set([String(ENVIRONMENT_ID)]);

    expect(filterSidebarProjects(projects, false).map((project) => project.title)).toEqual([
      "Alpha",
    ]);
    expect(filterSidebarProjects(projects, true).map((project) => project.title)).toEqual([
      "Alpha",
      "No project",
    ]);
    expect(selectBotCreateProjects(projects, capable, false)).toEqual([]);
    expect(selectBotCreateProjects(projects, capable, true).map((project) => project.name)).toEqual(
      ["Alpha", "No project"],
    );
    expect(
      selectBotCreateProjects(
        projects.map((project) =>
          project.title === "No project" ? { ...project, isScratch: true as const } : project,
        ),
        capable,
        true,
      ).map((project) => project.name),
    ).toEqual(["Alpha"]);
  });

  it("renders the borderless Bots header and calm one-line Bot rows", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          bots: [
            botSummary({ id: OTHER_BOT_ID, name: "Beta", needsYou: 1 }),
            botSummary({ id: BOT_ID, name: "Alpha" }),
          ],
          activeBotId: BOT_ID,
          globalNeedsYou: 2,
          machines: [machineFixture()],
          environmentId: ENVIRONMENT_ID,
          status: "ready",
          disabled: false,
          error: null,
          busy: false,
          folders: [folderFixture()],
          onSelectBot: NOOP,
          onCreateBot: NOOP,
          onRetry: NOOP,
        }),
      ),
    );

    const section = document.querySelector<HTMLElement>('[data-testid="bot-top-bar"]');
    expect(section).not.toBeNull();
    expect(section?.classList.contains("border")).toBe(false);
    expect(section?.classList.contains("border-sidebar-border")).toBe(false);
    const toggle = document.querySelector<HTMLButtonElement>(
      '[data-testid="bots-collapse-toggle"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(toggle?.textContent).toContain("Bots");
    expect(document.querySelector('[data-testid="bots-create-button"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="bots-global-needs-you"]')?.textContent).toBe("2");

    const row = document.querySelector<HTMLElement>('[data-testid="bot-chip-bot-1"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Alpha");
    expect(row?.textContent).not.toContain("Home chat");
    expect(row?.textContent).not.toContain("主会话");
    expect(document.querySelector('[data-testid^="bot-chat-label-"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-group-pinned"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-folder-group-folder-1"]')).toBeNull();
    expect(document.querySelector('[data-testid="bot-list-search"]')).toBeNull();
    expect(document.querySelector('[data-testid="bots-dock-create"]')).toBeNull();
    expect(document.body.innerHTML).not.toContain("border-dashed");
  });

  it("shows the search toggle with six bots or a folder and places search inside InputGroupAddon", async () => {
    const baseProps = {
      activeBotId: null,
      globalNeedsYou: 0,
      machines: [machineFixture()],
      environmentId: ENVIRONMENT_ID,
      status: "ready" as const,
      disabled: false,
      error: null,
      busy: false,
      onSelectBot: NOOP,
      onCreateBot: NOOP,
      onRetry: NOOP,
    };
    const botCount = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        botSummary({
          id: BotId.make(`bot-${index + 1}`),
          name: `Bot ${index + 1}`,
        }),
      );

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, { ...baseProps, bots: botCount(5) }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-list-search-toggle"]')).toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          ...baseProps,
          bots: [botSummary()],
          folders: [folderFixture()],
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-list-search-toggle"]')).not.toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, { ...baseProps, bots: botCount(6) }),
      ),
    );
    const toggle = document.querySelector<HTMLButtonElement>(
      '[data-testid="bot-list-search-toggle"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    await click('[data-testid="bot-list-search-toggle"]');
    expect(
      document
        .querySelector('[data-testid="bot-list-search-toggle"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    const input = document.querySelector<HTMLInputElement>('[data-testid="bot-list-search"]');
    expect(input).not.toBeNull();
    if (input !== null) assertSvgInsideInputGroup(input);
    expect(document.querySelectorAll('[data-testid="bot-top-bar"] input')).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain("border-dashed");

    await click('[data-testid="bot-list-search-toggle"]');
    expect(document.querySelector('[data-testid="bot-list-search"]')).toBeNull();
  });

  it("shows genuine offline errors with Retry even when cached bots exist, and hides transient noise while reconnecting", async () => {
    const baseProps = {
      activeBotId: null,
      globalNeedsYou: 0,
      environmentId: ENVIRONMENT_ID,
      status: "error" as const,
      disabled: false,
      error: "The selected environment is not connected.",
      busy: false,
      onSelectBot: NOOP,
      onCreateBot: NOOP,
      onRetry: NOOP,
    };
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          ...baseProps,
          machines: [machineFixture(false)],
          bots: [botSummary()],
        }),
      ),
    );
    const offlineBanner = document.querySelector('[data-testid="bots-unavailable-banner"]');
    expect(offlineBanner).not.toBeNull();
    expect(offlineBanner?.textContent).toContain("Retry");
    await unmountAll();

    const onRetry = vi.fn();
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          ...baseProps,
          onRetry,
          machines: [{ ...machineFixture(false), connecting: true }],
          bots: [botSummary()],
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bots-unavailable-banner"]')).toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          ...baseProps,
          error: "Permission denied",
          machines: [machineFixture(false)],
          bots: [botSummary()],
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bots-unavailable-banner"]')).not.toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotWorkerList, {
          workers: [workerFixture()],
          controls: [],
          bots: [botSummary()],
          query: "",
          status: "error",
          disabled: false,
          error: "The selected environment is not connected.",
          scanning: false,
          workerError: null,
          busy: false,
          environmentConnecting: false,
          onQueryChange: NOOP,
          onRetry,
          onScan: NOOP,
          onTakeOver: NOOP,
          onHandBack: NOOP,
        }),
      ),
    );
    const workerBanner = document.querySelector('[data-testid="bot-worker-unavailable"]');
    expect(workerBanner).not.toBeNull();
    expect(workerBanner?.textContent).toContain("Retry");
    expect(document.querySelector('[data-testid="worker-row-thread-1"]')).not.toBeNull();
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotWorkerList, {
          workers: [workerFixture()],
          controls: [],
          bots: [botSummary()],
          query: "",
          status: "error",
          disabled: false,
          error: "The selected environment is not connected.",
          scanning: false,
          workerError: null,
          busy: false,
          environmentConnecting: true,
          onQueryChange: NOOP,
          onRetry,
          onScan: NOOP,
          onTakeOver: NOOP,
          onHandBack: NOOP,
        }),
      ),
    );
    expect(document.querySelector('[data-testid="bot-worker-unavailable"]')).toBeNull();
  });

  it("replaces the BotWorkerList raw input with InputGroup and shows concise Empty copy", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotWorkerList, {
          workers: [workerFixture()],
          controls: [],
          bots: [botSummary()],
          query: "no-such-worker",
          status: "ready",
          disabled: false,
          error: null,
          scanning: false,
          workerError: null,
          busy: false,
          onQueryChange: NOOP,
          onRetry: NOOP,
          onScan: NOOP,
          onTakeOver: NOOP,
          onHandBack: NOOP,
        }),
      ),
    );
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="bot-worker-list"] input[type="search"]',
    );
    expect(input).not.toBeNull();
    if (input !== null) assertSvgInsideInputGroup(input);
    const inputsOutsideGroups = [
      ...document.querySelectorAll<HTMLInputElement>('[data-testid="bot-worker-list"] input'),
    ].filter((element) => element.closest('[data-slot="input-group"]') === null);
    expect(inputsOutsideGroups).toHaveLength(0);
    expect(
      document.querySelector('[data-testid="bot-worker-list"] [data-slot="empty"]')?.textContent,
    ).toBe("No matching workers");
    expect(document.body.innerHTML).not.toContain("border-dashed");
    await unmountAll();

    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotWorkerList, {
          workers: [],
          controls: [],
          bots: [],
          query: "",
          status: "ready",
          disabled: false,
          error: null,
          scanning: false,
          workerError: null,
          busy: false,
          onQueryChange: NOOP,
          onRetry: NOOP,
          onScan: NOOP,
          onTakeOver: NOOP,
          onHandBack: NOOP,
        }),
      ),
    );
    expect(
      document.querySelector('[data-testid="bot-worker-list"] [data-slot="empty"]')?.textContent,
    ).toBe("No workers");
  });

  it("shows concise Empty copy for bots", async () => {
    await mount(
      createElement(
        OwnerWindowContext,
        { value: window },
        createElement(BotTopBar, {
          bots: [],
          activeBotId: null,
          globalNeedsYou: 0,
          machines: [],
          environmentId: ENVIRONMENT_ID,
          status: "ready",
          disabled: false,
          error: null,
          busy: false,
          onSelectBot: NOOP,
          onCreateBot: NOOP,
          onRetry: NOOP,
        }),
      ),
    );
    const empty = document.querySelector('[data-testid="bot-top-bar"] [data-slot="empty"]');
    expect(empty?.textContent).toBe("No bots");
    expect(document.body.innerHTML).not.toContain("border-dashed");
  });

  it("wires BotSidebarSection to unified SidebarThreadHeader slot, 1A navigation and project readiness gating", () => {
    const sourceDirectory = import.meta.dirname;
    const source = NodeFS.readFileSync(
      NodePath.join(sourceDirectory, "BotSidebarSection.tsx"),
      "utf8",
    );
    expect(source).toContain("useProjectConfigsReady()");
    expect(source).toContain("selectBotCreateProjects(");
    expect(source).toContain("projects={botCreateProjects}");
    expect(source).toContain("projectsHeader");
    expect(source).toContain("BotSidebarNav");
    expect(source).toContain("BotTopBar");
    expect(source.indexOf("{projectsHeader}")).toBeLessThan(source.indexOf("<BotSidebarNav"));
    expect(source).toContain("onOpenWorkers");
    expect(source).toContain("onOpenGroups");
    expect(source).not.toContain("onOpenSearch");
    expect(source).not.toContain("searchShortcutLabel");
    expect(source).not.toContain("CollapsibleSectionHeader");
    expect(source).not.toContain("bot-sidebar-nav-search");
    expect(source).not.toContain("bot-sidebar-projects");
    expect(source).toContain("No group chats yet");
    expect(source).not.toContain("bot-sidebar-tab-groups");
    expect(source).not.toMatch(/role=["']tablist["']/);
    expect(source).not.toMatch(/role=["']tab["']/);
  });

  it("dismisses active thread search from Sidebar when Bot navigation or selection takes over", () => {
    const sourceDirectory = import.meta.dirname;
    const sidebarSource = NodeFS.readFileSync(
      NodePath.join(sourceDirectory, "..", "Sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSource).toContain("const dismissThreadSearch = () => {");
    expect(sidebarSource).toContain("setSearchFocused(false);");
    expect(sidebarSource).toContain("clearSearchHighlight();");
    expect(sidebarSource).toContain("if (isSearchingThreads) clearThreadSearch();");
    expect(sidebarSource).toContain("onDismissThreadSearch={dismissThreadSearch}");

    const sectionSource = NodeFS.readFileSync(
      NodePath.join(sourceDirectory, "BotSidebarSection.tsx"),
      "utf8",
    );
    expect(sectionSource).toContain("onDismissThreadSearch();");
    expect(sectionSource).toContain("onDismissThreadSearch={onDismissThreadSearch}");
  });

  it("has zero border-dashed classes and zero raw text inputs across the touched Bot sidebar components", () => {
    const sourceDirectory = import.meta.dirname;
    const touchedFiles = ["BotSidebarSection.tsx", "BotTopBar.tsx", "BotWorkerList.tsx"];
    for (const file of touchedFiles) {
      const source = NodeFS.readFileSync(NodePath.join(sourceDirectory, file), "utf8");
      expect(source, file).not.toContain("border-dashed");
      expect(source, file).not.toMatch(/<input\b/);
      expect(source, file).not.toMatch(/<textarea\b/);
      expect(source, file).not.toContain("CollapsibleSectionHeader");
      expect(source, file).not.toContain("bot-sidebar-nav-search");
      expect(source, file).not.toContain("bot-sidebar-projects");
    }
  });
});
