import { describe, expect, it } from "vite-plus/test";

import { applyChaosEnvAliases } from "./chaosEnv.ts";

describe("applyChaosEnvAliases", () => {
  it("maps each CHAOS_CODE_ variable to its T3CODE_ name", () => {
    const env: Record<string, string | undefined> = {
      CHAOS_CODE_HOME: "/Users/alice/.chaos-code",
      CHAOS_CODE_TELEMETRY_ENABLED: "false",
      PATH: "/usr/bin",
    };

    applyChaosEnvAliases(env);

    expect(env).toEqual({
      CHAOS_CODE_HOME: "/Users/alice/.chaos-code",
      CHAOS_CODE_TELEMETRY_ENABLED: "false",
      T3CODE_HOME: "/Users/alice/.chaos-code",
      T3CODE_TELEMETRY_ENABLED: "false",
      PATH: "/usr/bin",
    });
  });

  it("lets the CHAOS_CODE_ value win when both are set", () => {
    const env = applyChaosEnvAliases({
      T3CODE_PORT: "3773",
      CHAOS_CODE_PORT: "4848",
    });

    expect(env.T3CODE_PORT).toBe("4848");
  });

  it("keeps T3CODE_ variables that have no CHAOS_CODE_ alias", () => {
    const env = applyChaosEnvAliases({ T3CODE_PORT: "3773", CHAOS_CODE_HOME: undefined });

    expect(env).toEqual({ T3CODE_PORT: "3773", CHAOS_CODE_HOME: undefined });
  });
});
