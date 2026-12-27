import type { DesktopT3ImportPhase } from "@t3tools/contracts/ipc";

import { stageT3UserDataFullSnapshotInProcess } from "../../../server/src/persistence/ImportFromT3.ts";
import { stageT3UserDataIncrementalInProcess } from "../../../server/src/persistence/ImportFromT3Incremental.ts";

const pending: Array<Promise<void>> = [];
const send = (message: unknown) => {
  const sent = new Promise<void>((resolve) => {
    if (process.send === undefined) resolve();
    else process.send(message, () => resolve());
  });
  pending.push(sent);
  return sent;
};

const rawArgs = process.argv.slice(2);
const requestedMode = rawArgs[0];
const hasMode = requestedMode === "full_snapshot" || requestedMode === "incremental";
const mode = hasMode ? requestedMode : "full_snapshot";
const [sourceDir, targetDir] = hasMode ? rawArgs.slice(1) : rawArgs;

async function run() {
  if (sourceDir === undefined || targetDir === undefined) {
    await send({ type: "error", error: "Missing T3 Code import source or target directory." });
    return;
  }
  try {
    const onProgress = (phase: DesktopT3ImportPhase) => void send({ type: "progress", phase });
    const result =
      mode === "incremental"
        ? await stageT3UserDataIncrementalInProcess({ sourceDir, targetDir, onProgress })
        : await stageT3UserDataFullSnapshotInProcess({ sourceDir, targetDir, onProgress });
    await send({ type: "result", result });
  } catch (error) {
    await send({ type: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

void run()
  .then(() => Promise.all(pending))
  .finally(() => process.disconnect?.());
