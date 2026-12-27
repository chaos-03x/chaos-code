// oxlint-disable t3code/no-dom-test-environment -- the card's interactive states need a DOM in this unit test file
// oxlint-disable t3code/require-disposable-render -- the jsdom root is disposed in afterEach
// @vitest-environment jsdom
import type {
  DesktopBridge,
  DesktopT3ImportMode,
  DesktopT3ImportProgress,
  DesktopT3ImportStatus,
} from "@t3tools/contracts/ipc";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ChaosDataImportCard } from "./ChaosDataImportCard";

const IDLE_PROGRESS: DesktopT3ImportProgress = {
  phase: "idle",
  mode: null,
  sourceDir: null,
  targetDir: null,
  error: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function makeStatus(overrides: Partial<DesktopT3ImportStatus> = {}): DesktopT3ImportStatus {
  return {
    sourceDir: "/Users/test/.t3/userdata",
    targetDir: "/Users/test/.chaos-code/userdata",
    sourceExists: true,
    databaseBytes: 2048,
    databaseModifiedAt: 1_700_000_000_000,
    attachmentBytes: 4096,
    hasSettings: true,
    hasKeybindings: true,
    hasThemes: true,
    targetDatabaseExists: true,
    targetDatabaseBytes: 2048,
    skippedFiles: ["auth_*", "peer_environment_links", "environment-id", "secrets"],
    pendingImportReady: false,
    progress: IDLE_PROGRESS,
    ...overrides,
  };
}

function progressFor(mode: DesktopT3ImportMode): DesktopT3ImportProgress {
  return {
    phase: mode === "config_only" ? "completed" : "ready_to_relaunch",
    mode,
    sourceDir: "/Users/test/.t3/userdata",
    targetDir: "/Users/test/.chaos-code/userdata",
    error: null,
    ...(mode === "incremental"
      ? {
          incrementalSummary: {
            threadsImported: 2,
            threadsSkipped: 1,
            projectsImported: 1,
            projectsReused: 1,
            eventsImported: 3,
            attachmentsCopied: 2,
          },
        }
      : {}),
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeBridge(initialOverrides: Partial<DesktopT3ImportStatus> = {}) {
  let latestProgress: DesktopT3ImportProgress = IDLE_PROGRESS;
  const bridge = {
    getT3ImportStatus: vi.fn(async (_sourceDir?: string) => makeStatus(initialOverrides)),
    startT3Import: vi.fn(async (input: { mode: DesktopT3ImportMode; sourceDir?: string }) => {
      latestProgress = progressFor(input.mode);
      return makeStatus({
        ...initialOverrides,
        sourceDir: input.sourceDir ?? "/Users/test/.t3/userdata",
        pendingImportReady: input.mode === "full_snapshot",
        progress: latestProgress,
      });
    }),
    getT3ImportProgress: vi.fn(async () => latestProgress),
    openChaosDataFolder: vi.fn(async () => undefined),
    relaunchForT3Import: vi.fn(async () => undefined),
    pickFolder: vi.fn(async () => "/Users/test/other-t3"),
  };
  return bridge;
}

describe("ChaosDataImportCard", () => {
  const roots: Array<ReturnType<typeof createRoot>> = [];
  const elements: Array<HTMLElement> = [];

  const mount = async (mode: "welcome" | "settings") => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    elements.push(container);
    await act(async () => {
      root.render(createElement(ChaosDataImportCard, { mode }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return container;
  };

  const button = (container: HTMLElement, label: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  };

  const click = async (container: HTMLElement, label: string) => {
    const target = button(container, label);
    expect(target.disabled).toBe(false);
    await act(async () => {
      target.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const element of elements.splice(0)) element.remove();
    delete window.desktopBridge;
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("renders nothing in welcome mode when the desktop bridge has no T3 import methods", async () => {
    const container = await mount("welcome");
    expect(container.textContent).toBe("");
  });

  it("offers config_only and full_snapshot choices in welcome mode and relaunches when done", async () => {
    const bridge = makeBridge();
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const container = await mount("welcome");

    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Bring your T3 Code history and settings into Chaos.",
      );
    });
    expect(button(container, "Import settings only (instant)")).toBeTruthy();
    expect(button(container, "Import full T3 Code snapshot")).toBeTruthy();
    expect(button(container, "Import new T3 Code threads (incremental)")).toBeTruthy();
    expect(button(container, "Choose another folder")).toBeTruthy();
    expect(button(container, "Skip and start fresh")).toBeTruthy();
    expect(container.textContent).toContain("Never imported: auth_*");

    await click(container, "Import settings only (instant)");
    expect(bridge.startT3Import).toHaveBeenCalledWith({
      mode: "config_only",
      sourceDir: "/Users/test/.t3/userdata",
    });
    await vi.waitFor(() => {
      expect(button(container, "Relaunch Chaos to finish")).toBeTruthy();
    });
    await click(container, "Relaunch Chaos to finish");
    expect(bridge.relaunchForT3Import).toHaveBeenCalledOnce();
  });

  it("starts a full snapshot from settings and shows the backup notice, excluded items, folder actions, and relaunch", async () => {
    const bridge = makeBridge();
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const container = await mount("settings");

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Chaos data & T3 Code compatibility");
    });
    expect(container.textContent).toContain("/Users/test/.chaos-code/userdata");
    expect(container.textContent).toContain("Database size: 2.00 KB");
    expect(container.textContent).toContain("pre-import-*.bak");
    expect(container.textContent).toContain("replaces statev2.sqlite");
    expect(container.textContent).toContain("consistent .pre-import-* backup generation");
    expect(container.textContent).toContain("scheduled tasks are paused");
    expect(container.textContent).not.toContain("Bot native thread links may detach");
    expect(container.textContent).toContain("peer_environment_links");
    expect(container.textContent).toContain("environment-id");
    expect(container.textContent).toContain("secrets/");

    await click(container, "Open folder");
    expect(bridge.openChaosDataFolder).toHaveBeenCalledOnce();

    await click(container, "Copy path");
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("/Users/test/.chaos-code/userdata");
    });

    await click(container, "Choose folder");
    expect(bridge.pickFolder).toHaveBeenCalledWith({ initialPath: "/Users/test/.t3/userdata" });
    await vi.waitFor(() => {
      expect(bridge.getT3ImportStatus).toHaveBeenCalledWith("/Users/test/other-t3");
    });

    await click(container, "Import full snapshot");
    expect(bridge.startT3Import).toHaveBeenCalledWith({
      mode: "full_snapshot",
      sourceDir: "/Users/test/.t3/userdata",
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Snapshot ready. Relaunch Chaos to finish.");
    });
    await click(container, "Relaunch Chaos to finish");
    expect(bridge.relaunchForT3Import).toHaveBeenCalledOnce();
  });

  it("warns when the target folder already has a Bot database", async () => {
    const bridge = makeBridge({ targetHasBotsDatabase: true });
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const container = await mount("settings");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("bots.sqlite");
      expect(container.textContent).toContain("Bot native thread links may detach");
    });
  });

  it("starts an incremental import from both entry points and reports counts", async () => {
    const bridge = makeBridge();
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const welcome = await mount("welcome");
    await vi.waitFor(() => {
      expect(button(welcome, "Import new T3 Code threads (incremental)")).toBeTruthy();
    });
    expect(welcome.textContent).toContain("Import new threads is incremental");
    await click(welcome, "Import new T3 Code threads (incremental)");
    expect(bridge.startT3Import).toHaveBeenCalledWith({
      mode: "incremental",
      sourceDir: "/Users/test/.t3/userdata",
    });
    await vi.waitFor(() => {
      expect(welcome.textContent).toContain("Incremental import ready. Relaunch Chaos to finish.");
      expect(welcome.textContent).toContain("New threads: 2, skipped existing: 1");
      expect(welcome.textContent).toContain("attachment files: 2");
    });
    await click(welcome, "Relaunch Chaos to finish");
    expect(bridge.relaunchForT3Import).toHaveBeenCalledOnce();

    bridge.startT3Import.mockClear();
    const settings = await mount("settings");
    await vi.waitFor(() => {
      expect(button(settings, "Import new threads (incremental)")).toBeTruthy();
    });
    expect(settings.textContent).toContain("Import new threads is incremental");
    await click(settings, "Import new threads (incremental)");
    expect(bridge.startT3Import).toHaveBeenCalledWith({
      mode: "incremental",
      sourceDir: "/Users/test/.t3/userdata",
    });
  });

  it("disables incremental import until a Chaos database exists", async () => {
    const bridge = makeBridge({ targetDatabaseExists: false });
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const container = await mount("settings");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("No Chaos database yet.");
    });
    expect(button(container, "Import new threads (incremental)").disabled).toBe(true);
    expect(button(container, "Import full snapshot").disabled).toBe(false);
  });

  it("shows an error when the desktop host rejects an import", async () => {
    const bridge = makeBridge();
    bridge.startT3Import.mockRejectedValueOnce(new Error("T3 Code database could not be copied."));
    window.desktopBridge = bridge as unknown as DesktopBridge;
    const container = await mount("welcome");

    await vi.waitFor(() => {
      expect(button(container, "Import full T3 Code snapshot")).toBeTruthy();
    });
    await click(container, "Import full T3 Code snapshot");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("T3 Code database could not be copied.");
    });
  });

  it("renders permanent read-only compatibility info in settings without the desktop bridge", async () => {
    const container = await mount("settings");
    expect(container.textContent).toContain("Chaos data & T3 Code compatibility");
    expect(container.textContent).toContain("~/.chaos-code/userdata");
    expect(container.textContent).toContain("Database size is shown in the Chaos desktop app.");
    expect(container.textContent).toContain("peer_environment_links");
    expect(container.textContent).toContain("environment-id");
    expect(container.textContent).toContain("secrets/");
    const labels = [...container.querySelectorAll("button")].map((element) =>
      element.textContent?.trim(),
    );
    expect(labels).not.toContain("Open folder");
    expect(labels).not.toContain("Import full snapshot");
  });
});
