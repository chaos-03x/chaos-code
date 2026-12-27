/**
 * The Chaos product identity.
 *
 * Installed builds keep their permissions, keychain items and data only while these values stay
 * stable. Places that name the product, app, URL scheme, CLI or repository read them from here.
 */

/** User-visible product name. */
export const CHAOS_PRODUCT_NAME = "Chaos";

/** macOS bundle id, Windows AppUserModelID and electron-builder `appId`. */
export const CHAOS_APP_ID = "com.chaoscode.desktop";
export const CHAOS_DEV_APP_ID = "com.chaoscode.desktop.dev";

/**
 * Desktop URL schemes registered for app links. Packaged Chaos uses official production
 * `t3code://app` so live Clerk OAuth/Connect allowlists Google/GitHub sign-in; legacy
 * `t3code-dev`, `chaos-code` and local dev `chaos-code-dev` stay for compatibility.
 */
export const CHAOS_PROTOCOL_SCHEME = "t3code";
export const CHAOS_DEV_PROTOCOL_SCHEME = "chaos-code-dev";

/** Base data directory under the user's home; worktrees use the same name locally. */
export const CHAOS_HOME_DIRECTORY_NAME = ".chaos-code";

/** The command a user types and the executable / archive name it ships under. */
export const CHAOS_CLI_NAME = "chaos";
export const CHAOS_EXECUTABLE_NAME = "chaos-code";

/** GitHub repository whose releases carry the desktop update feed and CLI archives. */
export const CHAOS_UPDATE_REPOSITORY = "chaos-03x/chaos-code";
export const CHAOS_REPOSITORY_URL = `https://github.com/${CHAOS_UPDATE_REPOSITORY}`;

/** Prefix of temporary worktree branches this app creates. */
export const CHAOS_WORKTREE_BRANCH_PREFIX = "chaos";
