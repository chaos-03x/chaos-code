import { readCodexAuthHandoff, type CodexAuthHandoff } from "@t3tools/shared/codexAuthHandoff";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";

import * as ElectronProtocol from "../electron/ElectronProtocol.ts";

// Chaos app schemes: production `t3code`, legacy `t3code-dev` and `chaos-code`, and local dev
// `chaos-code-dev`. Normalize every inbound link to the current build's scheme.
const CHAOS_APP_SCHEME_PREFIXES = [
  "t3code:",
  "t3code-dev:",
  "chaos-code:",
  "chaos-code-dev:",
] as const;

function normalizeAppLinkScheme(value: string, isDevelopment: boolean): string {
  const target = `${ElectronProtocol.getDesktopScheme(isDevelopment)}:`;
  const lower = value.toLowerCase();
  for (const prefix of CHAOS_APP_SCHEME_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return `${target}${value.slice(prefix.length)}`;
    }
  }
  return value;
}

export function toSharedAppLink(value: string, isDevelopment: boolean): string {
  return normalizeAppLinkScheme(value, isDevelopment);
}

export function fromSharedAppLink(value: string, isDevelopment: boolean): string {
  return normalizeAppLinkScheme(value, isDevelopment);
}

export function readDesktopProviderAuthReturnUrl(
  value: string,
  isDevelopment: boolean,
): string | undefined {
  const shared = providerAuthReturnUrl(toSharedAppLink(value, isDevelopment));
  return shared === undefined ? undefined : fromSharedAppLink(shared, isDevelopment);
}

export function readDesktopCodexAuthHandoff(
  value: string,
  isDevelopment: boolean,
): CodexAuthHandoff | undefined {
  return readCodexAuthHandoff(toSharedAppLink(value, isDevelopment), isDevelopment);
}
