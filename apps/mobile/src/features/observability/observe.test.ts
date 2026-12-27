/* oxlint-disable t3code/no-mock-soup-in-tests -- expo-constants and expo-observe pull React Native Flow sources, which Node unit tests cannot parse; mock the native boundary to test crash reporting availability */
import { describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ ??= false;
});

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        appVariant: "chaos",
        relay: { url: "https://relay.t3.codes" },
      },
    },
  },
}));

vi.mock("expo-observe", () => ({
  Observe: {
    configure: vi.fn(),
    dispatchEvents: vi.fn(async () => {}),
    reportError: vi.fn(),
  },
}));

import { crashReportingAvailable, isCrashReportingAvailable } from "./observe";

describe("isCrashReportingAvailable", () => {
  it("stays disabled for Chaos even when the relay URL is configured", () => {
    expect(crashReportingAvailable).toBe(false);
    expect(
      isCrashReportingAvailable({
        extra: { appVariant: "chaos", relay: { url: "https://relay.t3.codes" } },
      }),
    ).toBe(false);
  });

  it("is enabled for production when the relay URL is configured", () => {
    expect(
      isCrashReportingAvailable({
        extra: { appVariant: "production", relay: { url: "https://relay.t3.codes" } },
      }),
    ).toBe(true);
  });

  it("is disabled when the relay URL is missing or whitespace", () => {
    expect(isCrashReportingAvailable({ extra: { appVariant: "production" } })).toBe(false);
    expect(
      isCrashReportingAvailable({
        extra: { appVariant: "production", relay: { url: "   " } },
      }),
    ).toBe(false);
  });
});
