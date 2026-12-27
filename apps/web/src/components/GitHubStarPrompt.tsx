import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Chaos never prompts users to star the upstream T3 Code repository. */
export function startGitHubStarPromptSync(): () => void {
  return () => {};
}

/** Chaos never prompts users to star the upstream T3 Code repository. */
export async function recordPromptSent(_environmentId: EnvironmentId): Promise<void> {
  // Upstream star prompts are intentionally disabled for Chaos.
}
