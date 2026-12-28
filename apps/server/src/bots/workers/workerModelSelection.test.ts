import { expect, it } from "@effect/vitest";

import {
  BOT_WORKER_DISPATCH_METADATA_KEY,
  decodeWorkerDispatchPayload,
  encodeWorkerDispatchPayload,
} from "./workerModelSelection.ts";

it("preserves user payload fields that match dispatch metadata keys", () => {
  const metadata = { version: 1, requestedModelSelection: null, modelSelection: null } as const;
  const payloads = [
    { prompt: "Review the change", __botWorkerDispatchPayload: "user data" },
    { prompt: "Review the change", [BOT_WORKER_DISPATCH_METADATA_KEY]: "user data" },
  ];

  for (const payload of payloads) {
    expect(decodeWorkerDispatchPayload(encodeWorkerDispatchPayload(payload, metadata))).toEqual({
      payload,
      metadata,
    });
  }
});
