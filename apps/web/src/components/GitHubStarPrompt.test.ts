import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));

vi.mock("./ui/toast", () => ({ toastManager: { add: toastAdd } }));

const environmentId = EnvironmentId.make("environment-1");

describe("Chaos GitHub star prompt", () => {
  it("never prompts to star the upstream T3 Code repository", async () => {
    vi.useFakeTimers();
    const { recordPromptSent, startGitHubStarPromptSync } = await import("./GitHubStarPrompt");
    const stop = startGitHubStarPromptSync();
    for (let sent = 0; sent < 10; sent++) {
      await recordPromptSent(environmentId);
    }
    await vi.advanceTimersByTimeAsync(30_000);
    stop();
    expect(toastAdd).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
