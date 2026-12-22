import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { commitBackgroundCompactionApply } from "./ProviderTurnStartService.ts";

it.effect("notifies after a committed compaction switch and never fails that commit", () =>
  Effect.gen(function* () {
    const order: Array<string> = [];
    let committed = false;
    const outcome = yield* commitBackgroundCompactionApply({
      write: Effect.sync(() => {
        order.push("commit");
        return "switched" as const;
      }),
      isCommitted: (value) => value === "switched",
      onCommitState: (value) => {
        committed = value;
      },
      onCommitted: Effect.sync(() => {
        order.push("notify");
      }).pipe(Effect.andThen(Effect.die(new Error("hook failed")))),
    });
    assert.equal(outcome, "switched");
    assert.isTrue(committed);
    assert.deepEqual(order, ["commit", "notify"]);
  }),
);

it.effect("runs the completion notification inside the uninterruptible commit boundary", () =>
  Effect.gen(function* () {
    const notifyStarted = yield* Deferred.make<void>();
    const releaseNotify = yield* Deferred.make<void>();
    let notified = false;
    let committed = false;
    const fiber = yield* commitBackgroundCompactionApply({
      write: Effect.succeed("settled" as const),
      isCommitted: (value) => value === "settled",
      onCommitState: (value) => {
        committed = value;
      },
      onCommitted: Deferred.succeed(notifyStarted, undefined).pipe(
        Effect.andThen(Deferred.await(releaseNotify)),
        Effect.andThen(
          Effect.sync(() => {
            notified = true;
          }),
        ),
      ),
    }).pipe(Effect.forkChild());
    yield* Deferred.await(notifyStarted);
    const cancelling = yield* Fiber.interrupt(fiber).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    assert.isTrue(committed);
    assert.isFalse(notified);
    yield* Deferred.succeed(releaseNotify, undefined);
    yield* Fiber.join(cancelling);
    const exit = yield* Fiber.await(fiber);
    assert.isTrue(exit._tag === "Failure" && Cause.hasInterrupts(exit.cause));
    assert.isTrue(notified);
  }),
);
