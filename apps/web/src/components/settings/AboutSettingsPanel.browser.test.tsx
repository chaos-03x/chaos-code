import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { CHAOS_VERSION, formatChaosUpstreamLabel } from "@t3tools/shared/chaosRelease";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";

const upToDateNightly: DesktopUpdateState = {
  enabled: true,
  status: "up-to-date",
  channel: "nightly",
  currentVersion: "0.1.18-nightly.20261226.6805",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

// This build carries the Stable package version, as a custom frontend does.
it("shows the Chaos version and upstream base with the running update track", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getAppBranding: () => null,
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    getRelayTelemetryEnabled: () => false,
    getUpdateState: async () => upToDateNightly,
    onUpdateState: () => () => {},
  } satisfies Partial<DesktopBridge>);
  // The app decides whether it runs on desktop when its modules load.
  const { AboutSettingsPanel } = await import("./SettingsPanels");
  await using screen = await render(<AboutSettingsPanel />);

  await expect
    .element(screen.getByRole("combobox", { name: "Update track" }))
    .toHaveTextContent("Nightly");
  expect.soft(screen.container.textContent).toContain(`Chaos ${CHAOS_VERSION}`);
  expect.soft(screen.container.textContent).toContain(`Based on ${formatChaosUpstreamLabel()}`);
  expect.soft(screen.container.textContent).not.toContain(upToDateNightly.currentVersion);
  expect.soft(screen.container.textContent).not.toContain("still runs Stable");
});
