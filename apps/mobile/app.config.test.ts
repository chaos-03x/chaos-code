import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    ...(process.env.CHAOS_CODE_APPLE_TEAM_ID === undefined
      ? {}
      : { CHAOS_CODE_APPLE_TEAM_ID: process.env.CHAOS_CODE_APPLE_TEAM_ID }),
    ...(process.env.T3CODE_MOBILE_VERSION === undefined
      ? {}
      : { T3CODE_MOBILE_VERSION: process.env.T3CODE_MOBILE_VERSION }),
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, production, or chaos.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it.each([
  ["development", "T3 Code Dev", "t3code-dev", "com.t3tools.t3code.dev"],
  ["preview", "T3 Code Preview", "t3code-preview", "com.t3tools.t3code.preview"],
  ["production", "T3 Code", "t3code", "com.t3tools.t3code"],
  ["chaos", "Chaos", "chaos-code", "com.chaoscode.mobile"],
])(
  "keeps the %s identity independent of every other variant",
  async (variant, name, scheme, identifier) => {
    const config = await loadConfig(variant);
    expect(config.name).toBe(name);
    expect(config.scheme).toBe(scheme);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
  },
);

it("builds Chaos as a production-mode standalone app without upstream updates", async () => {
  const config = await loadConfig("chaos");
  expect(config.extra?.appVariant).toBe("chaos");
  expect(config.version).toBe("0.2.0-rc.4");
  expect(config.ios?.buildNumber).toBe("3");
  expect(config.android?.versionCode).toBe(3);
  expect(config.ios?.associatedDomains).not.toContain("applinks:app.t3.codes");
  expect(config.ios?.associatedDomains).toEqual([]);
  expect(config.ios?.appleTeamId).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
  expect(config.updates).toEqual({ enabled: false });
  expect(config.updates?.url).toBeUndefined();
  expect(config.extra?.eas?.projectId).toBeUndefined();
  expect(config.owner).toBeUndefined();
  expect(config.extra?.eas?.observe).toEqual({ endpointUrl: "https://observe.invalid" });
  expect(
    config.plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-notifications"),
  ).toEqual(["expo-notifications", expect.objectContaining({ mode: "production" })]);
  const serialized = JSON.stringify(config);
  expect(serialized).not.toContain("T3 Code");
  expect(serialized).not.toContain("app.t3.codes");
  expect(serialized).not.toContain("clerk.t3.codes");
  expect(serialized).not.toContain("t3tools");
  expect(serialized).not.toContain("pingdotgg");
});

it("uses CHAOS_CODE_APPLE_TEAM_ID for Chaos when set", async () => {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", "chaos");
  vi.stubEnv("CHAOS_CODE_APPLE_TEAM_ID", "ABCDE12345");
  const config = (await import("./app.config.ts")).default;
  expect(config.ios?.appleTeamId).toBe("ABCDE12345");
  expect(config.ios?.associatedDomains).toEqual([]);
});

it("allows overriding the Chaos version for local builds", async () => {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", "chaos");
  vi.stubEnv("T3CODE_MOBILE_VERSION", "0.2.0-rc.5");
  const config = (await import("./app.config.ts")).default;
  expect(config.version).toBe("0.2.0-rc.5");
});

it("keeps Chaos identifiers distinct from the official apps", async () => {
  const config = await loadConfig("chaos");
  const officialIdentifiers = [
    "com.t3tools.t3code",
    "com.t3tools.t3code.dev",
    "com.t3tools.t3code.preview",
  ];
  expect(officialIdentifiers).not.toContain(config.android?.package);
  expect(officialIdentifiers).not.toContain(config.ios?.bundleIdentifier);
});

it("wires Chaos to its own Star-C Android icon assets", async () => {
  const config = await loadConfig("chaos");
  expect(config.icon).toBe("../../assets/prod/black-ios-1024.png");
  expect(config.ios?.icon).toBe("../../assets/prod/app-icon.icon");
  expect(config.android?.adaptiveIcon).toEqual({
    backgroundColor: "#132f34",
    foregroundImage: "./assets/chaos-android-foreground.png",
    monochromeImage: "./assets/chaos-android-monochrome.png",
  });
  expect(
    config.plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-notifications"),
  ).toEqual([
    "expo-notifications",
    expect.objectContaining({
      icon: "./assets/chaos-android-notification.png",
      color: "#44b7ad",
      mode: "production",
    }),
  ]);
});

it("keeps the official variants on the upstream release Android assets", async () => {
  const config = await loadConfig("production");
  expect(config.android?.adaptiveIcon).toEqual({
    backgroundColor: "#000000",
    foregroundImage: "./assets/android-icon-foreground.png",
    monochromeImage: "./assets/android-icon-mark.png",
  });
  expect(
    config.plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-notifications"),
  ).toEqual([
    "expo-notifications",
    expect.objectContaining({
      icon: "./assets/android-notification-icon.png",
      color: "#FFFFFF",
      mode: "production",
    }),
  ]);
});
