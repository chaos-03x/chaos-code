import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import type * as BotRunOutcomeService from "./BotRunOutcomeService.ts";
import * as BotTurnRunner from "./BotTurnRunner.ts";

type ThreadManagement = ThreadManagementService.ThreadManagementService["Service"];

class UnreadableThread extends Schema.TaggedError<UnreadableThread>()("UnreadableThread", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/**
 * The runner only needs these three methods: it never resolves a chat or a thread itself.
 */
const threadManagement = (input: {
  readonly wait: () => Effect.Effect<{ readonly timedOut: boolean }, UnreadableThread>;
  readonly projection: () => Effect.Effect<BotRunOutcomeService.BotNativeThreadProjection>;
  readonly interrupts: Array<string>;
  readonly commandIds: Array<string>;
}) => {
  const service = {
    waitForThread: () => input.wait(),
    getThreadProjection: () => input.projection(),
    interruptThread: (request: { readonly commandId: string; readonly runId: string }) =>
      Effect.sync(() => {
        input.commandIds.push(String(request.commandId));
        input.interrupts.push(String(request.runId));
      }),
  };
  return service as unknown as ThreadManagement;
};

const completedRun = (runId: string, text: string) => ({
  runs: [{ id: runId, status: "completed" }],
  messages: [{ id: `message-${runId}`, role: "assistant", runId, text, streaming: false }],
});

const stillRunning = (runId: string) => ({
  runs: [{ id: runId, status: "running" }],
  messages: [],
});

const run = (input: {
  readonly threadManagement: ThreadManagement;
  readonly timeoutMs?: number;
  readonly replyWindowMs?: number;
  readonly settleWindowMs?: number;
  readonly pollInterval?: number;
}) =>
  BotTurnRunner.runBotTurn({
    threadManagement: input.threadManagement,
    projectId: "project-1",
    threadId: "thread-1",
    commandId: "cmd-1",
    timeoutMs: input.timeoutMs ?? 1_000,
    replyWindowMs: input.replyWindowMs ?? 1_000,
    settleWindowMs: input.settleWindowMs ?? 1_000,
    pollInterval: input.pollInterval ?? 1,
    send: () => Effect.succeed({ runId: "run-1" }),
  });

it.effect("interrupts its own timed-out run before settling instead of reporting success", () =>
  Effect.gen(function* () {
    const interrupts: Array<string> = [];
    const commandIds: Array<string> = [];
    let waits = 0;
    const result = yield* run({
      threadManagement: threadManagement({
        wait: () =>
          Effect.sync(() => {
            waits += 1;
            return { timedOut: true };
          }),
        // After the interrupt the run reports interrupted, which is its real end state.
        projection: () =>
          Effect.succeed({
            runs: [{ id: "run-1", status: "interrupted" }],
            messages: [],
          }),
        interrupts,
        commandIds,
      }),
    });
    assert.equal(waits, 1);
    assert.equal(result.status, "sent");
    if (result.status !== "sent") return;
    // #10: the timeout is not a failure verdict, and the run is actually stopped.
    assert.equal(result.timedOut, true);
    assert.deepEqual(interrupts, ["run-1"]);
    assert.deepEqual(commandIds, ["bot-interrupt:cmd-1"]);
    assert.equal(result.settlement.kind, "interrupted");
    assert.equal(result.settlement.timedOut, true);
  }),
);

it.effect("a timed-out run that never confirms its end settles as interrupted, not failed", () =>
  Effect.gen(function* () {
    const interrupts: Array<string> = [];
    const result = yield* run({
      // A zero settle window ends the wait at once: the run is still active, so the runner
      // cannot claim it finished.
      settleWindowMs: 0,
      threadManagement: threadManagement({
        wait: () => Effect.succeed({ timedOut: true }),
        projection: () => Effect.succeed(stillRunning("run-1")),
        interrupts,
        commandIds: [],
      }),
    });
    assert.equal(result.status, "sent");
    if (result.status !== "sent") return;
    assert.deepEqual(interrupts, ["run-1"]);
    assert.equal(result.settlement.kind, "interrupted");
    assert.equal(result.settlement.errorCode, "turn_interrupted");
  }),
);

it.effect("a wait that breaks is not proof about the run, so it settles from the projection", () =>
  Effect.gen(function* () {
    const interrupts: Array<string> = [];
    const result = yield* run({
      threadManagement: threadManagement({
        wait: () => Effect.fail(new UnreadableThread({ detail: "thread is unreadable" })),
        projection: () => Effect.succeed(completedRun("run-1", "Answer")),
        interrupts,
        commandIds: [],
      }),
    });
    assert.equal(result.status, "sent");
    if (result.status !== "sent") return;
    // A read failure is never a failure verdict, and this run really did finish.
    assert.equal(result.settlement.kind, "success");
    assert.equal(result.settlement.finalText, "Answer");
    assert.lengthOf(interrupts, 0);
  }),
);

it.effect("keeps watching for a flushed reply inside the reply window", () =>
  Effect.gen(function* () {
    const projections = [
      {
        runs: [{ id: "run-1", status: "completed" }],
        messages: [],
      },
      completedRun("run-1", "Late final reply"),
    ];
    const result = yield* run({
      threadManagement: threadManagement({
        wait: () => Effect.succeed({ timedOut: false }),
        projection: () => Effect.succeed(projections.shift() ?? completedRun("run-1", "Late")),
        interrupts: [],
        commandIds: [],
      }),
    });
    assert.equal(result.status, "sent");
    if (result.status !== "sent") return;
    // The run ended before its reply flushed: that is pending, then success once it lands.
    assert.equal(result.settlement.kind, "success");
    assert.equal(result.settlement.finalText, "Late final reply");
  }),
);

it.effect("reports a send failure as rejected with the reason instead of a fabricated result", () =>
  Effect.gen(function* () {
    const result = yield* BotTurnRunner.runBotTurn({
      threadManagement: threadManagement({
        wait: () => Effect.die("a rejected send must never wait"),
        projection: () => Effect.die("a rejected send must never read"),
        interrupts: [],
        commandIds: [],
      }),
      projectId: "project-1",
      threadId: "thread-1",
      commandId: "cmd-rejected",
      timeoutMs: 1_000,
      send: () =>
        Effect.fail(
          new BotTurnRunner.BotTurnSendFailure({
            reason: "Thread thread-1 is taken over; the bot may not write here.",
          }),
        ),
    });
    assert.equal(result.status, "rejected");
    if (result.status !== "rejected") return;
    assert.equal(result.code, "target_rejected");
    assert.include(result.reason, "taken over");
  }),
);

it("keeps a ten-minute tidy-up limit intact instead of the old one-minute clamp", () => {
  // The tidy-up forwards its own Orca-aligned limit; a transport clamp below it used to interrupt
  // the run while Home still waited (spec §18.8).
  assert.equal(BotTurnRunner.clampBotTurnTimeoutMs(10 * 60_000), 10 * 60_000);
  assert.equal(
    BotTurnRunner.clampBotTurnTimeoutMs(undefined),
    BotTurnRunner.BOT_TURN_DEFAULT_TIMEOUT_MS,
  );
  assert.equal(
    BotTurnRunner.clampBotTurnTimeoutMs(60 * 60_000),
    BotTurnRunner.BOT_TURN_MAX_TIMEOUT_MS,
  );
  // Home's request lifetime covers the run limit plus the executor's own interrupt settlement.
  assert.isAtLeast(
    BotTurnRunner.botTurnTransportTimeoutMs(10 * 60_000),
    10 * 60_000 + BotTurnRunner.BOT_TURN_SETTLE_WINDOW_MS,
  );
});
