// oxlint-disable t3code/no-dom-test-environment -- this focused hook regression test renders in jsdom without the browser test stack
// oxlint-disable t3code/require-disposable-render -- the mounted jsdom root is disposed in afterEach
// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  useSerializedFieldSave,
  type SerializedFieldSaveOutcome,
  type SerializedFieldSaveQueue,
  type UseSerializedFieldSaveConfig,
} from "./useSerializedFieldSave";

let latestQueue: SerializedFieldSaveQueue<string> | null = null;

function Harness({ config }: { readonly config: UseSerializedFieldSaveConfig<string> }) {
  const queue = useSerializedFieldSave(config);
  useEffect(() => {
    latestQueue = queue;
  }, [queue]);
  return null;
}

const roots: Root[] = [];
const containers: HTMLElement[] = [];

async function drain(): Promise<void> {
  for (let hop = 0; hop < 8; hop += 1) await Promise.resolve();
}

async function mount(
  initial: string,
  save: UseSerializedFieldSaveConfig<string>["save"],
  callbacks: Partial<
    Pick<UseSerializedFieldSaveConfig<string>, "onCommitted" | "onSaved" | "onFailed">
  > = {},
): Promise<HTMLDivElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  latestQueue = null;
  await act(async () => {
    root.render(
      createElement(Harness, {
        config: {
          scopeKey: "scope",
          initial,
          same: (left, right) => left === right,
          isScopeCurrent: () => true,
          save,
          ...callbacks,
        },
      }),
    );
    await drain();
  });
  return container;
}

async function rerender(
  container: HTMLDivElement,
  initial: string,
  save: UseSerializedFieldSaveConfig<string>["save"],
  callbacks: Partial<
    Pick<UseSerializedFieldSaveConfig<string>, "onCommitted" | "onSaved" | "onFailed">
  > = {},
): Promise<void> {
  const root = roots[roots.length - 1];
  if (root === undefined) throw new Error("Missing root");
  await act(async () => {
    root.render(
      createElement(Harness, {
        config: {
          scopeKey: "scope",
          initial,
          same: (left, right) => left === right,
          isScopeCurrent: () => true,
          save,
          ...callbacks,
        },
      }),
    );
    await drain();
  });
}

function queue(): SerializedFieldSaveQueue<string> {
  if (latestQueue === null) throw new Error("Queue not mounted");
  return latestQueue;
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  for (const container of containers.splice(0)) container.remove();
  latestQueue = null;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

describe("useSerializedFieldSave", () => {
  it("dispatches A after a failed B proves the server baseline is uncertain, and retries a failed A", async () => {
    const saveCalls: string[] = [];
    let outcome: SerializedFieldSaveOutcome<string> = { ok: false };
    const onFailed = vi.fn();
    const save = vi.fn(async (value: string) => {
      saveCalls.push(value);
      return outcome;
    });
    await mount("A", save, { onFailed });

    expect(queue().needsSave("A")).toBe(false);
    await act(async () => {
      const result = await queue().request("B");
      expect(result).toBe(false);
    });
    expect(saveCalls).toEqual(["B"]);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(queue().needsSave("A")).toBe(true);

    await act(async () => {
      const result = await queue().request("A");
      expect(result).toBe(false);
    });
    expect(saveCalls).toEqual(["B", "A"]);
    expect(queue().needsSave("A")).toBe(true);

    outcome = { ok: true };
    await act(async () => {
      const result = await queue().request("A");
      expect(result).toBe(true);
    });
    expect(saveCalls).toEqual(["B", "A", "A"]);
    expect(queue().needsSave("A")).toBe(false);
  });

  it("clears baseline uncertainty when an authoritative external prop replaces the baseline while idle", async () => {
    let outcome: SerializedFieldSaveOutcome<string> = { ok: false };
    const save = vi.fn(async () => outcome);
    const container = await mount("A", save);

    await act(async () => {
      await queue().request("B");
    });
    expect(queue().needsSave("A")).toBe(true);

    await rerender(container, "C", save);
    expect(queue().needsSave("C")).toBe(false);
  });

  it("exposes reactive uncertainty and ignores stale intermediate props until an authoritative value arrives", async () => {
    const outcome: SerializedFieldSaveOutcome<string> = { ok: false };
    const save = vi.fn(async () => outcome);
    const container = await mount("A", save);

    expect(queue().uncertain).toBe(false);
    expect(queue().baselineUncertain).toBe(false);
    await act(async () => {
      await queue().request("B");
    });
    expect(queue().uncertain).toBe(true);
    expect(queue().baselineUncertain).toBe(true);
    expect(queue().isUncertain()).toBe(true);
    expect(queue().hasUnsavedChanges("A")).toBe(true);

    await rerender(container, "B", save);
    expect(queue().uncertain).toBe(true);
    expect(queue().needsSave("A")).toBe(true);

    await rerender(container, "C", save);
    expect(queue().uncertain).toBe(false);
    expect(queue().needsSave("C")).toBe(false);
  });

  it("does not let an intermediate prop arriving during a drain clear uncertainty", async () => {
    const pending = Promise.withResolvers<SerializedFieldSaveOutcome<string>>();
    const save = vi.fn(() => pending.promise);
    const container = await mount("A", save);

    let pendingRequest: Promise<boolean> | null = null;
    await act(async () => {
      pendingRequest = queue().request("B");
      await drain();
    });
    await rerender(container, "B", save);

    await act(async () => {
      pending.resolve({ ok: false });
      await drain();
    });
    expect(await pendingRequest).toBe(false);
    expect(queue().uncertain).toBe(true);
    expect(queue().needsSave("A")).toBe(true);

    await rerender(container, "C", save);
    expect(queue().uncertain).toBe(false);
    expect(queue().needsSave("C")).toBe(false);
  });

  it("turns a synchronous save throw into a failure without breaking the queue", async () => {
    const saveCalls: string[] = [];
    const onFailed = vi.fn();
    const save = vi.fn((value: string) => {
      saveCalls.push(value);
      if (saveCalls.length === 1) throw new Error("sync save failure");
      return Promise.resolve<SerializedFieldSaveOutcome<string>>({ ok: true });
    });
    await mount("A", save, { onFailed });

    await act(async () => {
      const result = await queue().request("B");
      expect(result).toBe(false);
    });
    expect(saveCalls).toEqual(["B"]);
    expect(onFailed).toHaveBeenCalledTimes(1);

    await act(async () => {
      const result = await queue().request("B");
      expect(result).toBe(true);
    });
    expect(saveCalls).toEqual(["B", "B"]);
  });

  it("turns an asynchronous save rejection into a failure and retries the same value", async () => {
    const saveCalls: string[] = [];
    const onFailed = vi.fn();
    const save = vi.fn((value: string) => {
      saveCalls.push(value);
      if (saveCalls.length === 1) return Promise.reject(new Error("async save failure"));
      return Promise.resolve<SerializedFieldSaveOutcome<string>>({ ok: true });
    });
    await mount("A", save, { onFailed });

    await act(async () => {
      const result = await queue().request("B");
      expect(result).toBe(false);
    });
    expect(saveCalls).toEqual(["B"]);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(queue().needsSave("B")).toBe(true);

    await act(async () => {
      const result = await queue().request("B");
      expect(result).toBe(true);
    });
    expect(saveCalls).toEqual(["B", "B"]);
  });

  it("drains a request queued as the previous save resolves instead of returning a stale true", async () => {
    const saveCalls: string[] = [];
    const pending: Array<PromiseWithResolvers<SerializedFieldSaveOutcome<string>>> = [];
    const committed: string[] = [];
    const save = vi.fn((value: string) => {
      saveCalls.push(value);
      const deferred = Promise.withResolvers<SerializedFieldSaveOutcome<string>>();
      pending.push(deferred);
      return deferred.promise;
    });
    await mount("A", save, {
      onCommitted: (value) => {
        committed.push(value);
      },
    });

    let first: Promise<boolean> | null = null;
    await act(async () => {
      first = queue().request("B");
      await drain();
    });
    expect(saveCalls).toEqual(["B"]);

    let second: Promise<boolean> | null = null;
    pending[0]!.promise.then(() => {
      second = queue().request("C");
    });

    await act(async () => {
      pending[0]!.resolve({ ok: true });
      await drain();
      await drain();
    });

    expect(saveCalls).toEqual(["B", "C"]);
    expect(pending).toHaveLength(2);
    expect(await first).toBe(true);
    expect(second).not.toBeNull();

    await act(async () => {
      pending[1]!.resolve({ ok: true });
      await drain();
    });
    expect(await second).toBe(true);
    expect(committed).toEqual(["B", "C"]);
  });
});
