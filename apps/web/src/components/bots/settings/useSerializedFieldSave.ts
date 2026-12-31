import {
  createSerializedFieldSaveQueue,
  createSerializedFieldSaveStore,
  type SerializedFieldSaveQueue,
  type UseSerializedFieldSaveConfig,
} from "@t3tools/client-runtime/bots";
import { useEffect, useState, useSyncExternalStore } from "react";

export type {
  SerializedFieldSaveContext,
  SerializedFieldSaveFailure,
  SerializedFieldSaveOutcome,
  SerializedFieldSaveQueue,
  UseSerializedFieldSaveConfig,
} from "@t3tools/client-runtime/bots";

/**
 * Serializes saves for one auto-saved field. Pending intents are replayed in order, so
 * `A -> B -> A` while `B` is in flight always sends `A` after `B` settles.
 */
export function useSerializedFieldSave<T>(
  config: UseSerializedFieldSaveConfig<T>,
): SerializedFieldSaveQueue<T> {
  const [store] = useState(() => createSerializedFieldSaveStore(config));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the imperative save queue aligned with the latest callbacks, field scope, and external initial values
  useEffect(() => {
    store.updateConfig(config);
  });
  return createSerializedFieldSaveQueue(store, config, snapshot);
}
