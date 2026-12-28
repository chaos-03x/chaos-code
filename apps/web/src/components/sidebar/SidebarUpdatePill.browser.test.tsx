import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install", () => {
  it("downloads an offered RC update through the one-click update action", async () => {
    const update: DesktopUpdateState = {
      ...nightlyUpdate([]),
      channel: "latest",
      currentVersion: "0.2.0-rc.7",
      availableVersion: "0.2.0-rc.8",
      status: "available",
    };
    const downloadUpdate = vi.fn(async () => ({ accepted: true, completed: false, state: update }));
    using _bridge = stubGlobal("desktopBridge", { downloadUpdate });
    setup(update);
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update 0.2.0-rc.8 ready to download" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);
    await vi.waitFor(() => expect(downloadUpdate).toHaveBeenCalledOnce());
  });

  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarUpdatePill manual fallback", () => {
  const manualReason =
    "Automatic installation isn't available for this build. Download Chaos 0.2.0-rc.8 from GitHub Releases.";

  it("offers an honest Download entry to the exact release instead of one-click install", async () => {
    const openExternal = vi.fn(async () => true);
    using _bridge = stubGlobal("desktopBridge", { openExternal });
    setup({
      ...nightlyUpdate([]),
      channel: "latest",
      currentVersion: "0.2.0-rc.7",
      status: "manual",
      enabled: false,
      availableVersion: "0.2.0-rc.8",
      message: manualReason,
    });
    await using screen = await render(<SidebarUpdatePill />);

    await expect
      .element(page.getByRole("button", { name: /ready to download|restart and install/ }))
      .not.toBeInTheDocument();
    const notice = screen.getByRole("button", { name: "Download", exact: true });
    await expect.element(notice).toBeVisible();
    await userEvent.click(notice);
    await expect.element(page.getByText("Update 0.2.0-rc.8 available")).toBeVisible();
    await expect.element(page.getByText(manualReason)).toBeVisible();
    await expect.element(page.getByText(/Run the AppImage/)).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Download", exact: true }).last());
    expect(openExternal).toHaveBeenCalledWith(
      "https://github.com/chaos-03x/chaos-code/releases/tag/v0.2.0-rc.8",
    );
  });

  it("keeps the official releases Download entry available before a version is offered", async () => {
    const openExternal = vi.fn(async () => true);
    using _bridge = stubGlobal("desktopBridge", { openExternal });
    setup({
      ...nightlyUpdate([]),
      channel: "latest",
      currentVersion: "0.2.0-rc.7",
      status: "idle",
      enabled: false,
      availableVersion: null,
      message: "This build installs updates manually. Download the latest release from GitHub.",
    });
    await using screen = await render(<SidebarUpdatePill />);

    const notice = screen.getByRole("button", { name: "Download", exact: true });
    await expect.element(notice).toBeVisible();
    await userEvent.click(notice);
    await expect
      .element(
        page.getByText(
          "This build installs updates manually. Download the latest release from GitHub.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Download", exact: true }).last());
    expect(openExternal).toHaveBeenCalledWith("https://github.com/chaos-03x/chaos-code/releases");
  });

  it("keeps the Download entry available when the RC check fails", async () => {
    const openExternal = vi.fn(async () => true);
    using _bridge = stubGlobal("desktopBridge", { openExternal });
    setup({
      ...nightlyUpdate([]),
      channel: "latest",
      currentVersion: "0.2.0-rc.7",
      status: "error",
      enabled: false,
      availableVersion: null,
      errorContext: "check",
      canRetry: true,
      message: "Electron updater failed to check for updates on channel rc.",
    });
    await using screen = await render(<SidebarUpdatePill />);

    const notice = screen.getByRole("button", { name: "Download", exact: true });
    await expect.element(notice).toBeVisible();
    await userEvent.click(notice);
    await expect
      .element(page.getByText("Electron updater failed to check for updates on channel rc."))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Download", exact: true }).last());
    expect(openExternal).toHaveBeenCalledWith("https://github.com/chaos-03x/chaos-code/releases");
  });

  it("leaves a disabled unconfigured update feed hidden", async () => {
    setup({
      ...nightlyUpdate([]),
      status: "disabled",
      enabled: false,
      availableVersion: null,
      message: "Automatic updates are not available because no update feed is configured.",
    });
    await using _screen = await render(<SidebarUpdatePill />);
    await expect
      .element(page.getByRole("button", { name: "Download", exact: true }))
      .not.toBeInTheDocument();
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 6],
    ["the manual update notice and Update everything", "manual", 7],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
