import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSerializedFieldSaveQueue,
  createSerializedFieldSaveStore,
  type SerializedFieldSaveConfig,
  type SerializedFieldSaveOutcome,
  type SerializedFieldSaveQueue,
} from "./serializedFieldSave.ts";

function createHarness(
  initial: string,
  save: SerializedFieldSaveConfig<string>["save"],
  callbacks: Partial<
    Pick<SerializedFieldSaveConfig<string>, "onCommitted" | "onSaved" | "onFailed">
  > = {},
) {
  let config: SerializedFieldSaveConfig<string> = {
    scopeKey: "scope",
    initial,
    same: (left, right) => left === right,
    isScopeCurrent: () => true,
    save,
    ...callbacks,
  };
  const store = createSerializedFieldSaveStore(config);
  const queue = (): SerializedFieldSaveQueue<string> =>
    createSerializedFieldSaveQueue(store, config, store.getSnapshot());
  const update = (
    nextInitial: string,
    next: Partial<SerializedFieldSaveConfig<string>> = {},
  ): void => {
    config = { ...config, initial: nextInitial, ...next };
    store.updateConfig(config);
  };
  return { store, queue, update };
}

async function drain(): Promise<void> {
  for (let hop = 0; hop < 8; hop += 1) await Promise.resolve();
}

describe("serializedFieldSave", () => {
  it("replays A -> B -> A while B is in flight", async () => {
    const saveCalls: string[] = [];
    const pending: Array<PromiseWithResolvers<SerializedFieldSaveOutcome<string>>> = [];
    const save = vi.fn((value: string) => {
      saveCalls.push(value);
      const deferred = Promise.withResolvers<SerializedFieldSaveOutcome<string>>();
      pending.push(deferred);
      return deferred.promise;
    });
    const { queue } = createHarness("A", save);

    const first = queue().request("B");
    await drain();
    const second = queue().request("A");
    await drain();
    expect(saveCalls).toEqual(["B"]);
    expect(queue().hasPending()).toBe(true);

    pending[0]!.resolve({ ok: true });
    await drain();
    expect(saveCalls).toEqual(["B", "A"]);
    expect(queue().hasPending()).toBe(true);

    pending[1]!.resolve({ ok: true });
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(queue().hasPending()).toBe(false);
    expect(queue().needsSave("A")).toBe(false);
  });

  it("marks the baseline uncertain after a failure and retries the same value", async () => {
    const saveCalls: string[] = [];
    let outcome: SerializedFieldSaveOutcome<string> = { ok: false };
    const onFailed = vi.fn();
    const save = vi.fn(async (value: string) => {
      saveCalls.push(value);
      return outcome;
    });
    const { queue } = createHarness("A", save, { onFailed });

    expect(queue().needsSave("A")).toBe(false);
    expect(await queue().request("B")).toBe(false);
    expect(saveCalls).toEqual(["B"]);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(queue().needsSave("A")).toBe(true);
    expect(queue().isUncertain()).toBe(true);

    outcome = { ok: true };
    expect(await queue().request("A")).toBe(true);
    expect(saveCalls).toEqual(["B", "A"]);
    expect(queue().isUncertain()).toBe(false);
    expect(queue().needsSave("A")).toBe(false);
  });

  it("clears uncertainty on an authoritative external initial but ignores attempted echoes", async () => {
    const save = vi.fn(async (): Promise<SerializedFieldSaveOutcome<string>> => ({ ok: false }));
    const { queue, update } = createHarness("A", save);

    await queue().request("B");
    expect(queue().isUncertain()).toBe(true);

    update("B");
    expect(queue().isUncertain()).toBe(true);
    expect(queue().needsSave("A")).toBe(true);

    update("C");
    expect(queue().isUncertain()).toBe(false);
    expect(queue().needsSave("C")).toBe(false);
  });

  it("turns synchronous throws and asynchronous rejections into failures", async () => {
    const saveCalls: string[] = [];
    const onFailed = vi.fn();
    const save = vi.fn((value: string) => {
      saveCalls.push(value);
      if (saveCalls.length === 1) throw new Error("sync save failure");
      if (saveCalls.length === 2) return Promise.reject(new Error("async save failure"));
      return Promise.resolve<SerializedFieldSaveOutcome<string>>({ ok: true });
    });
    const { queue } = createHarness("A", save, { onFailed });

    expect(await queue().request("B")).toBe(false);
    expect(await queue().request("B")).toBe(false);
    expect(onFailed).toHaveBeenCalledTimes(2);
    expect(queue().needsSave("B")).toBe(true);

    expect(await queue().request("B")).toBe(true);
    expect(saveCalls).toEqual(["B", "B", "B"]);
    expect(queue().needsSave("B")).toBe(false);
  });

  it("notifies subscribers on pending and uncertainty changes and resets on scope change", async () => {
    const pending = Promise.withResolvers<SerializedFieldSaveOutcome<string>>();
    const save = vi.fn(() => pending.promise);
    const { store, queue, update } = createHarness("A", save);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const request = queue().request("B");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toEqual({ pending: true, uncertain: false });

    pending.resolve({ ok: true });
    expect(await request).toBe(true);
    expect(store.getSnapshot()).toEqual({ pending: false, uncertain: false });

    queue().reset("A");
    expect(queue().needsSave("A")).toBe(false);

    update("E", { scopeKey: "other" });
    expect(queue().needsSave("E")).toBe(false);
    unsubscribe();
  });

  it("uses currentConfig passed to request before updateConfig flushes", async () => {
    const initialSave = vi.fn(async (): Promise<SerializedFieldSaveOutcome<string>> => ({
      ok: true,
    }));
    const initialOnSaved = vi.fn();
    const updatedSave = vi.fn(async (): Promise<SerializedFieldSaveOutcome<string>> => ({
      ok: true,
    }));
    const updatedOnSaved = vi.fn();
    const initialConfig: SerializedFieldSaveConfig<string> = {
      scopeKey: "scope",
      initial: "A",
      same: (left, right) => left === right,
      isScopeCurrent: () => true,
      save: initialSave,
      onSaved: initialOnSaved,
    };
    const updatedConfig: SerializedFieldSaveConfig<string> = {
      ...initialConfig,
      save: updatedSave,
      onSaved: updatedOnSaved,
    };
    const store = createSerializedFieldSaveStore(initialConfig);

    expect(await store.request("next", updatedConfig)).toBe(true);
    expect(initialSave).not.toHaveBeenCalled();
    expect(initialOnSaved).not.toHaveBeenCalled();
    expect(updatedSave).toHaveBeenCalledTimes(1);
    expect(updatedSave).toHaveBeenCalledWith("next", {
      scopeKey: "scope",
      requestSeq: 1,
      desiredSeq: 1,
    });
    expect(updatedOnSaved).toHaveBeenCalledTimes(1);
    expect(updatedOnSaved).toHaveBeenCalledWith("next", "next", {
      scopeKey: "scope",
      requestSeq: 1,
      desiredSeq: 1,
    });
  });
});
