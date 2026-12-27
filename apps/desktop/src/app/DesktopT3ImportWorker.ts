import { stageT3UserDataFullSnapshotInProcess } from "../../../server/src/persistence/ImportFromT3.ts";

const pending: Array<Promise<void>> = [];
const send = (message: unknown) => {
  const sent = new Promise<void>((resolve) => {
    if (process.send === undefined) resolve();
    else process.send(message, () => resolve());
  });
  pending.push(sent);
  return sent;
};

const [sourceDir, targetDir] = process.argv.slice(2);

async function run() {
  if (sourceDir === undefined || targetDir === undefined) {
    await send({ type: "error", error: "Missing T3 Code import source or target directory." });
    return;
  }
  try {
    const result = await stageT3UserDataFullSnapshotInProcess({
      sourceDir,
      targetDir,
      onProgress: (phase) => void send({ type: "progress", phase }),
    });
    await send({ type: "result", result });
  } catch (error) {
    await send({ type: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

void run()
  .then(() => Promise.all(pending))
  .finally(() => process.disconnect?.());
