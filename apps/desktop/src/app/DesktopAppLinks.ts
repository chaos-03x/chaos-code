import { readCodexAuthHandoff, type CodexAuthHandoff } from "@t3tools/shared/codexAuthHandoff";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";

import * as ElectronProtocol from "../electron/ElectronProtocol.ts";

const sharedScheme = (isDevelopment: boolean): string => (isDevelopment ? "t3code-dev" : "t3code");

/**
 * Shared link parsers currently recognize `t3code://`/`t3code-dev://`. Chaos Code registers its
 * own scheme so official T3 Code remains the handler for `t3code://`; translate at that boundary.
 */
export function toSharedAppLink(value: string, isDevelopment: boolean): string {
  const scheme = ElectronProtocol.getDesktopScheme(isDevelopment);
  const prefix = `${scheme}:`;
  if (!value.toLowerCase().startsWith(prefix)) return value;
  return `${sharedScheme(isDevelopment)}:${value.slice(prefix.length)}`;
}

export function fromSharedAppLink(value: string, isDevelopment: boolean): string {
  const prefix = `${sharedScheme(isDevelopment)}:`;
  if (!value.toLowerCase().startsWith(prefix)) return value;
  return `${ElectronProtocol.getDesktopScheme(isDevelopment)}:${value.slice(prefix.length)}`;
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
