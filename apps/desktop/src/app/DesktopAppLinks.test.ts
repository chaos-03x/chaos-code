import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { codexAuthHandoffUrl } from "@t3tools/shared/codexAuthHandoff";
import { describe, expect, it } from "vite-plus/test";

import {
  fromSharedAppLink,
  readDesktopCodexAuthHandoff,
  readDesktopProviderAuthReturnUrl,
  toSharedAppLink,
} from "./DesktopAppLinks.ts";

const CHAOS_SCHEMES = ["t3code-dev", "chaos-code", "chaos-code-dev"] as const;

describe("DesktopAppLinks dual-track normalization", () => {
  it.each([
    { isDevelopment: false, scheme: "t3code-dev" },
    { isDevelopment: true, scheme: "chaos-code-dev" },
  ])("normalizes every Chaos inbound link to $scheme", ({ isDevelopment, scheme }) => {
    for (const inbound of CHAOS_SCHEMES) {
      expect(toSharedAppLink(`${inbound}://new?prompt=hi`, isDevelopment)).toBe(
        `${scheme}://new?prompt=hi`,
      );
      expect(
        readDesktopProviderAuthReturnUrl(
          `${inbound}://app/welcome?code=secret#agents:machine-id`,
          isDevelopment,
        ),
      ).toBe(`${scheme}://app/welcome#agents:machine-id`);
      expect(fromSharedAppLink(`${inbound}://app/settings`, isDevelopment)).toBe(
        `${scheme}://app/settings`,
      );
    }
    // Official production T3 Code owns t3code:// and must not navigate this build.
    expect(readDesktopProviderAuthReturnUrl("t3code://app/welcome", isDevelopment)).toBe(
      "t3code://app/welcome",
    );
  });

  it("parses Codex handoff links on every Chaos scheme for both builds", () => {
    const authorizationUrl = new URL("https://auth.openai.com/api/accounts/authorize");
    authorizationUrl.search = new URLSearchParams({
      client_id: "dynamic_agent_client",
      response_type: "code",
      redirect_uri: "http://127.0.0.1:54213/auth/callback",
      state: "a".repeat(43),
      code_challenge_method: "S256",
      code_challenge: "b".repeat(43),
    }).toString();
    const input = {
      authorizationUrl: authorizationUrl.toString(),
      returnUrl: "https://app.t3.codes/welcome#agents:remote-environment",
      environmentId: EnvironmentId.make("remote-environment"),
      instanceId: ProviderInstanceId.make("work-codex"),
      flowId: "flow-one",
    };
    const link = codexAuthHandoffUrl(input, false);
    for (const scheme of CHAOS_SCHEMES) {
      const variant = link.replace("t3code-dev:", `${scheme}:`);
      expect(readDesktopCodexAuthHandoff(variant, false)).toEqual(input);
      expect(readDesktopCodexAuthHandoff(variant, true)).toEqual(input);
    }
  });
});
