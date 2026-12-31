// oxlint-disable t3code/no-dom-test-environment -- focused hook regression test renders in jsdom without the browser test stack
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom root is disposed in afterEach
// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useSaveFeedback, type SaveResult, type SaveStatus } from "./SaveFeedback";

interface Feedback {
  readonly status: SaveStatus;
  readonly track: (result: SaveResult) => void;
}

let latestFeedback: Feedback | null = null;

function Harness() {
  const feedback = useSaveFeedback();
  useEffect(() => {
    latestFeedback = feedback;
  }, [feedback]);
  return null;
}

const roots: Root[] = [];
const containers: HTMLElement[] = [];

async function drain(): Promise<void> {
  for (let hop = 0; hop < 8; hop += 1) await Promise.resolve();
}

function feedback(): Feedback {
  if (latestFeedback === null) throw new Error("Feedback not mounted");
  return latestFeedback;
}

async function mount(): Promise<{ readonly unmount: () => Promise<void> }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  latestFeedback = null;
  await act(async () => {
    root.render(createElement(Harness));
    await drain();
  });
  return {
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      const rootIndex = roots.indexOf(root);
      if (rootIndex >= 0) roots.splice(rootIndex, 1);
      const containerIndex = containers.indexOf(container);
      if (containerIndex >= 0) containers.splice(containerIndex, 1);
      container.remove();
    },
  };
}

async function trackAndDrain(result: SaveResult): Promise<void> {
  await act(async () => {
    feedback().track(result);
    await drain();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await drain();
  });
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
  latestFeedback = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("useSaveFeedback", () => {
  it("transitions idle -> saving -> saved -> idle after 2000ms while mounted", async () => {
    await mount();
    expect(feedback().status).toBe("idle");

    const pending = Promise.withResolvers<boolean>();
    await act(async () => {
      feedback().track(pending.promise);
    });
    expect(feedback().status).toBe("saving");

    await act(async () => {
      pending.resolve(true);
      await drain();
    });
    expect(feedback().status).toBe("saved");
    expect(vi.getTimerCount()).toBe(1);

    await advance(1_999);
    expect(feedback().status).toBe("saved");

    await advance(1);
    expect(feedback().status).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the saved-mark timer on unmount so advancing timers throws no error", async () => {
    const { unmount } = await mount();
    await trackAndDrain(Promise.resolve(true));
    expect(feedback().status).toBe("saved");
    expect(vi.getTimerCount()).toBe(1);

    await unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an earlier pending saved-reset timer when a subsequent track starts", async () => {
    await mount();
    await trackAndDrain(Promise.resolve(true));
    expect(feedback().status).toBe("saved");
    expect(vi.getTimerCount()).toBe(1);

    const pending = Promise.withResolvers<boolean>();
    await act(async () => {
      feedback().track(pending.promise);
      await drain();
    });
    expect(feedback().status).toBe("saving");
    expect(vi.getTimerCount()).toBe(0);

    await advance(2_000);
    expect(feedback().status).toBe("saving");

    await act(async () => {
      pending.resolve(false);
      await drain();
    });
    expect(feedback().status).toBe("failed");
  });
});
