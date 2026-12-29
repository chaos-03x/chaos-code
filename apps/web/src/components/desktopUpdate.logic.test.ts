import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import {
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateActionError,
  getDesktopUpdateManualOfferUrl,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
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

describe("desktop update links", () => {
  it("points release links at the Chaos repository", () => {
    expect(getDesktopUpdateReleaseHistoryUrl(undefined)).toBe(
      "https://github.com/chaos-03x/chaos-code/releases",
    );
    expect(getDesktopUpdateReleaseUrl("1.2.0", undefined)).toBe(
      "https://github.com/chaos-03x/chaos-code/releases/tag/v1.2.0",
    );
  });

  it("only gives a manual offer a download URL for a newer confirmed version", () => {
    expect(
      getDesktopUpdateManualOfferUrl({
        ...baseState,
        currentVersion: "0.2.0-rc.7",
        status: "manual",
        availableVersion: "0.2.0-rc.8",
      }),
    ).toBe("https://github.com/chaos-03x/chaos-code/releases/tag/v0.2.0-rc.8");
    expect(
      getDesktopUpdateManualOfferUrl({
        ...baseState,
        currentVersion: "0.2.0-rc.8",
        status: "manual",
        availableVersion: "0.2.0-rc.8",
      }),
    ).toBeNull();
    expect(
      getDesktopUpdateManualOfferUrl({
        ...baseState,
        currentVersion: "0.2.0-rc.8",
        status: "manual",
        availableVersion: "0.2.0-rc.7",
      }),
    ).toBeNull();
    expect(
      getDesktopUpdateManualOfferUrl({
        ...baseState,
        currentVersion: "0.2.0-rc.8",
        status: "up-to-date",
        availableVersion: null,
      }),
    ).toBeNull();
    expect(
      getDesktopUpdateManualOfferUrl({
        ...baseState,
        currentVersion: "0.2.0-rc.8",
        status: "error",
        availableVersion: "0.2.0-rc.9",
      }),
    ).toBeNull();
  });
});

describe("desktop update button state", () => {
  it("explains a restart refused because the downloaded version changed", () => {
    const result = {
      accepted: false,
      completed: false,
      state: { ...baseState, status: "downloaded" as const, downloadedVersion: "1.2.0" },
    };
    expect(getDesktopUpdateActionError(result, "1.1.0")).toContain("1.2.0");
    expect(getDesktopUpdateActionError(result, "1.2.0")).toBeNull();
    expect(getDesktopUpdateActionError(result)).toBeNull();
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });
});
