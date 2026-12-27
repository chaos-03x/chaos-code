import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as TriageService from "./TriageService.ts";
import { pickSourceRef } from "./TriageService.ts";

const MAIN = "a1dc856ee61278d0199c36d4bcdef5fdea4d21fe\trefs/heads/main";

it("clones the server's release tag, peeling annotated tags to their commit", () => {
  assert.deepEqual(pickSourceRef(`${MAIN}\n7027b1f\trefs/tags/v0.1.1\n`, "0.1.1"), {
    ref: "v0.1.1",
    commit: "7027b1f",
  });
  assert.deepEqual(
    pickSourceRef(`${MAIN}\n1111111\trefs/tags/v0.1.1\n2222222\trefs/tags/v0.1.1^{}\n`, "0.1.1"),
    { ref: "v0.1.1", commit: "2222222" },
  );
});

it.effect(
  "refuses to prepare upstream triage sessions and explains Chaos is an unofficial fork",
  () =>
    Effect.gen(function* () {
      const triage = yield* TriageService.TriageService;
      const { prompt } = yield* triage.prepare({ client: {} });
      assert.equal(prompt, TriageService.CHAOS_TRIAGE_REFUSAL_MESSAGE);
      assert.include(prompt, "unofficial fork");
      assert.include(prompt, "pingdotgg/t3code");
      yield* triage.drain;
    }).pipe(Effect.provide(TriageService.layer)),
);
