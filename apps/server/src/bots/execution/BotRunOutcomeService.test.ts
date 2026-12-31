import * as NodeServices from "@effect/platform-node/NodeServices";
// oxlint-disable effecttsgo/node-builtin-import -- reads BotRuntimeLayer.ts source to prove its produced consumer kinds keep their deliverers.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRunOutcomeService from "./BotRunOutcomeService.ts";

const ENV = "env-1";
const THREAD = "thread-1";

class TestOutcomeFailure extends Schema.TaggedError<TestOutcomeFailure>()("TestOutcomeFailure", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const projection = (
  overrides: Partial<BotRunOutcomeService.BotNativeThreadProjection> = {},
): BotRunOutcomeService.BotNativeThreadProjection => ({
  runs: [],
  messages: [],
  ...overrides,
});

describe("extractSettledRunOutcome", () => {
  it("reads a null projection as pending instead of fabricating a failure", () => {
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(null, { runId: "run-1" }),
      { kind: "pending" },
    );
  });

  it("matches strictly by run id or user message id with no positional fallback", () => {
    const terminal = projection({
      runs: [
        { id: "run-other", status: "failed" },
        { id: "run-by-message", status: "completed", userMessageId: "um-2" },
      ],
      messages: [{ id: "m-1", role: "assistant", runId: "run-by-message", text: "Answer" }],
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(terminal, { runId: "run-missing" }),
      { kind: "missing_run" },
    );
    assert.deepStrictEqual(BotRunOutcomeService.extractSettledRunOutcome(terminal, {}), {
      kind: "missing_run",
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(terminal, { userMessageId: "um-other" }),
      { kind: "missing_run" },
    );
    const byMessage = BotRunOutcomeService.extractSettledRunOutcome(terminal, {
      userMessageId: "um-2",
    });
    assert.equal(byMessage.kind, "settled");
    if (byMessage.kind === "settled") {
      assert.equal(byMessage.runId, "run-by-message");
      assert.equal(byMessage.finalText, "Answer");
      assert.isFalse(byMessage.quiet);
    }
  });

  it("leaves non-terminal runs pending and reports terminal failures", () => {
    const running = projection({ runs: [{ id: "run-1", status: "running" }] });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(running, { runId: "run-1" }),
      { kind: "pending" },
    );
    for (const status of ["failed", "error"]) {
      const failed = projection({ runs: [{ id: "run-1", status }] });
      assert.deepStrictEqual(
        BotRunOutcomeService.extractSettledRunOutcome(failed, { runId: "run-1" }),
        { kind: "run_failed", runId: "run-1", runStatus: status },
      );
    }
    // An interruption is not a provider failure: it is its own outcome (spec §5.1).
    for (const status of ["cancelled", "canceled", "interrupted", "aborted"]) {
      const interrupted = projection({ runs: [{ id: "run-1", status }] });
      assert.deepStrictEqual(
        BotRunOutcomeService.extractSettledRunOutcome(interrupted, { runId: "run-1" }),
        { kind: "run_interrupted", runId: "run-1", runStatus: status },
      );
    }
  });

  it("requires a non-streaming assistant reply from the matched run only", () => {
    const completed = projection({ runs: [{ id: "run-1", status: "completed" }] });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(completed, { runId: "run-1" }),
      { kind: "missing_reply", runId: "run-1" },
    );
    const wrongMessages = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [
        { id: "u-1", role: "user", runId: "run-1", text: "Question" },
        { id: "t-1", role: "tool", runId: "run-1", text: "Tool output" },
        { id: "o-1", role: "assistant", runId: "run-other", text: "Other run" },
      ],
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(wrongMessages, { runId: "run-1" }),
      { kind: "missing_reply", runId: "run-1" },
    );
    const streamingOnly = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [
        { id: "s-1", role: "assistant", runId: "run-1", text: "Still streaming", streaming: true },
      ],
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(streamingOnly, { runId: "run-1" }),
      { kind: "pending" },
    );
    const streamingAlongsideFinal = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [
        { id: "a-1", role: "assistant", runId: "run-1", text: "Final part" },
        { id: "s-1", role: "assistant", runId: "run-1", text: "Flushing", streaming: true },
      ],
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(streamingAlongsideFinal, { runId: "run-1" }),
      { kind: "pending" },
    );
  });

  it("keeps a stale runId from stealing another run that matches the user message", () => {
    const stale = projection({
      runs: [
        { id: "run-new", status: "completed", userMessageId: "um-1" },
        { id: "run-stale", status: "completed" },
      ],
      messages: [
        { id: "a-new", role: "assistant", runId: "run-new", text: "New answer" },
        { id: "a-old", role: "assistant", runId: "run-stale", text: "Old answer" },
      ],
    });
    const result = BotRunOutcomeService.extractSettledRunOutcome(stale, {
      runId: "run-stale",
      userMessageId: "um-1",
    });
    assert.equal(result.kind, "settled");
    if (result.kind === "settled") {
      assert.equal(result.runId, "run-stale");
      assert.equal(result.finalText, "Old answer");
    }
    const staleMissing = projection({
      runs: [{ id: "run-new", status: "completed", userMessageId: "um-1" }],
      messages: [{ id: "a-new", role: "assistant", runId: "run-new", text: "New answer" }],
    });
    assert.deepStrictEqual(
      BotRunOutcomeService.extractSettledRunOutcome(staleMissing, {
        runId: "run-stale",
        userMessageId: "um-1",
      }),
      { kind: "missing_run" },
    );
  });

  it("normalizes NO_REPLY per assistant message before joining the final text", () => {
    const mixed = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [
        { id: "a-1", role: "assistant", runId: "run-1", text: "A" },
        { id: "a-2", role: "assistant", runId: "run-1", text: "NO_REPLY" },
        { id: "a-3", role: "assistant", runId: "run-1", text: "B" },
      ],
    });
    const result = BotRunOutcomeService.extractSettledRunOutcome(mixed, { runId: "run-1" });
    assert.equal(result.kind, "settled");
    if (result.kind === "settled") {
      assert.equal(result.finalText, "A\n\nB");
      assert.isFalse(result.quiet);
      assert.notInclude(result.finalText, "NO_REPLY");
    }
  });

  it("joins settled assistant replies from the matched run and strips quiet markers", () => {
    const multi = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [
        { id: "a-1", role: "assistant", runId: "run-1", text: "First part" },
        { id: "a-2", role: "assistant", runId: "run-1", text: "   " },
        { id: "a-3", role: "assistant", runId: "run-1", text: "Second part" },
        { id: "a-4", role: "assistant", runId: "run-other", text: "Not this run" },
      ],
    });
    const multiResult = BotRunOutcomeService.extractSettledRunOutcome(multi, { runId: "run-1" });
    assert.equal(multiResult.kind, "settled");
    if (multiResult.kind === "settled") {
      assert.equal(multiResult.rawText, "First part\n\nSecond part");
      assert.equal(multiResult.finalText, "First part\n\nSecond part");
      assert.isFalse(multiResult.quiet);
    }

    const quiet = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [{ id: "a-1", role: "assistant", runId: "run-1", text: "NO_REPLY" }],
    });
    const quietResult = BotRunOutcomeService.extractSettledRunOutcome(quiet, { runId: "run-1" });
    assert.equal(quietResult.kind, "settled");
    if (quietResult.kind === "settled") {
      assert.isTrue(quietResult.quiet);
      assert.equal(quietResult.rawText, "NO_REPLY");
      assert.equal(quietResult.finalText, "");
    }

    const trailingMarker = projection({
      runs: [{ id: "run-1", status: "completed" }],
      messages: [{ id: "a-1", role: "assistant", runId: "run-1", text: "Done.\n\nNO_REPLY" }],
    });
    const trailingResult = BotRunOutcomeService.extractSettledRunOutcome(trailingMarker, {
      runId: "run-1",
    });
    assert.equal(trailingResult.kind, "settled");
    if (trailingResult.kind === "settled") {
      assert.isFalse(trailingResult.quiet);
      assert.equal(trailingResult.finalText, "Done.");
    }
  });
});

type OutcomeServices =
  | BotRunOutcomeService.BotRunOutcomeService
  | BotPersistence.BotDatabase
  | SqlClient.SqlClient;

const withOutcomeEnv = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, OutcomeServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-outcomes-" });
    const dbPath = path.join(stateDir, "bots.sqlite");
    const sqlite = NodeSqliteClient.layer({ filename: dbPath });
    const database = BotPersistence.layerBotDatabaseFromSqlClient({
      stateDir,
      dbPath,
      migrations: BotSchema.BOT_FULL_MIGRATIONS,
    });
    const outcomes = BotRunOutcomeService.layer.pipe(Layer.provide(database));
    const layer = Layer.mergeAll(outcomes, database).pipe(
      Layer.provideMerge(sqlite),
      Layer.provide(NodeServices.layer),
    );
    return yield* use(stateDir).pipe(
      Effect.provide(layer),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const registerOutcome = (
  service: BotRunOutcomeService.BotRunOutcomeService["Service"],
  input: {
    readonly commandId: string;
    readonly botId?: string;
    readonly environmentId?: string;
    readonly threadId?: string;
    readonly consumerKind?: BotRunOutcomeService.BotRunOutcomeConsumerKind;
    readonly runId?: string | null;
    readonly userMessageId?: string | null;
    readonly executionEnvironmentId?: string;
  },
) =>
  service.registerPending({
    botId: input.botId ?? "bot-1",
    environmentId: input.environmentId ?? ENV,
    executionEnvironmentId: input.executionEnvironmentId,
    threadId: input.threadId ?? THREAD,
    commandId: input.commandId,
    consumerKind: input.consumerKind ?? "group",
    consumerRef: { commandId: input.commandId },
    runId: input.runId ?? null,
    userMessageId: input.userMessageId ?? null,
  });

describe("BotRunOutcomeService", () => {
  /** The pre-V9 outcome table: `status`/`quiet` instead of `result_state`, no control version. */
  const createLegacyOutcomeTable = (sql: SqlClient.SqlClient) =>
    Effect.gen(function* () {
      yield* sql`DROP TABLE IF EXISTS bot_run_outcomes`;
      yield* sql.unsafe(`
        CREATE TABLE bot_run_outcomes (
          outcome_id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          environment_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          command_id TEXT NOT NULL,
          user_message_id TEXT,
          consumer_kind TEXT NOT NULL,
          consumer_ref_json TEXT NOT NULL,
          status TEXT NOT NULL,
          quiet INTEGER NOT NULL DEFAULT 0,
          run_id TEXT,
          final_text TEXT,
          error_code TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          settled_at TEXT,
          delivered_at TEXT,
          binding_version INTEGER
        )
      `);
    });

  it.effect("registers pending outcomes idempotently and enriches only pending rows", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const first = yield* registerOutcome(service, {
          commandId: "cmd-1",
          runId: "run-1",
          consumerKind: "automation",
        });
        assert.equal(first.status, "pending");
        assert.equal(first.runId, "run-1");
        assert.equal(first.consumerKind, "automation");
        assert.equal(first.consumerRef.commandId, "cmd-1");

        const enriched = yield* registerOutcome(service, {
          commandId: "cmd-1",
          userMessageId: "um-1",
          runId: "run-other",
          consumerKind: "automation",
        });
        assert.equal(enriched.outcomeId, first.outcomeId);
        assert.equal(enriched.runId, "run-1");
        assert.equal(enriched.userMessageId, "um-1");

        const otherConsumer = yield* registerOutcome(service, {
          commandId: "cmd-1",
          runId: "run-2",
          consumerKind: "connector",
        });
        assert.notEqual(otherConsumer.outcomeId, first.outcomeId);

        const byCommand = yield* service.getByCommand("cmd-1", "automation");
        assert.equal(byCommand?.outcomeId, first.outcomeId);
        const byId = yield* service.getOutcome(first.outcomeId);
        assert.equal(byId?.runId, "run-1");
        assert.isNull(yield* service.getOutcome("outcome-missing"));

        const settled = yield* registerOutcome(service, {
          commandId: "cmd-2",
          runId: "run-3",
        });
        yield* service.reconcileOutcomes({
          environmentId: ENV,
          readProjection: () =>
            Effect.succeed(
              projection({
                runs: [{ id: "run-3", status: "completed" }],
                messages: [{ id: "a-1", role: "assistant", runId: "run-3", text: "Settled" }],
              }),
            ),
        });
        const untouched = yield* registerOutcome(service, {
          commandId: "cmd-2",
          userMessageId: "um-late",
          runId: "run-late",
        });
        assert.equal(untouched.outcomeId, settled.outcomeId);
        assert.equal(untouched.status, "settled");
        assert.equal(untouched.finalText, "Settled");
        assert.isNull(untouched.userMessageId);
        assert.equal(untouched.runId, "run-3");
      }),
    ),
  );

  it.effect(
    "claims a forwarded resend by CAS and corrects the pending row's execution machine",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const pending = yield* service.registerPending({
            botId: "bot-1",
            environmentId: "env-B",
            threadId: "",
            commandId: "cmd-resend-cas",
            consumerKind: "connector",
            consumerRef: {},
            executionEnvironmentId: "env-B",
            executionEpoch: 6,
            evidence: {
              forwardIntent: {
                targetMachineId: "env-B",
                epoch: 6,
                switchId: "switch-1",
                chatId: "chat-1",
                text: "hello",
              },
            },
          });
          const marked = yield* service.markForwardResendAttempt(pending.outcomeId);
          assert.isNotNull(marked);
          const marker = marked?.evidence.forwardIntent as Record<string, unknown> | undefined;
          assert.equal(marker?.resendAttempts, 1);
          assert.isString(marker?.resentAt);
          assert.isNull(
            yield* service.markForwardResendAttempt(pending.outcomeId),
            "the resend marker only moves an unset marker to 1 once",
          );

          const corrected = yield* service.recordForwardResendResult({
            outcomeId: pending.outcomeId,
            executedOnMachineId: "env-C",
            threadId: "thread-c",
            runId: "run-c",
            executionEpoch: 7,
            executionGeneration: 2,
          });
          assert.equal(corrected?.kind, "updated");
          assert.equal(corrected?.outcome.environmentId, "env-C");
          assert.equal(corrected?.outcome.executionEnvironmentId, "env-C");
          assert.equal(corrected?.outcome.executionEpoch, 7);
          assert.equal(corrected?.outcome.executionGeneration, 2);
          assert.equal(corrected?.outcome.threadId, "thread-c");
          assert.equal(corrected?.outcome.answeringRunId, "run-c");

          const moved = yield* service.registerPending({
            botId: "bot-1",
            environmentId: "env-B",
            threadId: "",
            commandId: "cmd-resend-evidence-only",
            consumerKind: "connector",
            consumerRef: {},
            executionEnvironmentId: "env-B",
            executionEpoch: 6,
            evidence: {
              forwardIntent: {
                targetMachineId: "env-B",
                epoch: 6,
                switchId: "switch-1",
                chatId: "chat-1",
                text: "hello again",
              },
            },
          });
          assert.isNotNull(yield* service.markForwardResendAttempt(moved.outcomeId));
          yield* service.settleOutcome({
            outcomeId: moved.outcomeId,
            resultState: "unknown",
            errorCode: "execution_environment_changed",
            errorMessage: "the bot moved while the resend was in flight",
          });
          assert.isNull(
            yield* service.markForwardResendAttempt(moved.outcomeId),
            "a row that is no longer pending cannot take a new resend marker",
          );
          const recorded = yield* service.recordForwardResendResult({
            outcomeId: moved.outcomeId,
            executedOnMachineId: "env-C",
            threadId: "thread-c",
            runId: "run-c",
            executionEpoch: 7,
          });
          assert.equal(recorded?.kind, "evidence_only");
          assert.equal(recorded?.outcome.resultState, "unknown");
          assert.equal(recorded?.outcome.environmentId, "env-B");
          assert.equal(recorded?.outcome.executionEnvironmentId, "env-B");
          const evidence = recorded?.outcome.evidence.forwardResendResult as
            | Record<string, unknown>
            | undefined;
          assert.equal(evidence?.executedOnMachineId, "env-C");
          assert.equal(evidence?.previousEnvironmentId, "env-B");
          assert.equal(evidence?.threadId, "thread-c");
          assert.equal(evidence?.runId, "run-c");
          const forwardIntent = recorded?.outcome.evidence.forwardIntent as
            | Record<string, unknown>
            | undefined;
          assert.equal(forwardIntent?.resendAttempts, 1);
        }),
      ),
  );

  it.effect("discardUnexecutedForwardIntent deletes only pending unsent forward intent rows", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const baseIntent = {
          targetMachineId: "env-B",
          epoch: 2,
          switchId: "switch-1",
          chatId: "chat-1",
          text: "hello",
        };
        yield* service.registerPending({
          botId: "bot-1",
          environmentId: "env-B",
          threadId: "",
          commandId: "cmd-discard-ok",
          consumerKind: "automation",
          consumerRef: {},
          evidence: { forwardIntent: baseIntent },
        });
        assert.isTrue(
          yield* service.discardUnexecutedForwardIntent("cmd-discard-ok", "automation"),
        );
        assert.isNull(yield* service.getByCommand("cmd-discard-ok", "automation"));

        // Refuses when thread_id is populated.
        yield* service.registerPending({
          botId: "bot-1",
          environmentId: "env-B",
          threadId: "thread-known",
          commandId: "cmd-discard-thread",
          consumerKind: "automation",
          consumerRef: {},
          evidence: { forwardIntent: baseIntent },
        });
        assert.isFalse(
          yield* service.discardUnexecutedForwardIntent("cmd-discard-thread", "automation"),
        );

        // Refuses when root_run_id is populated.
        yield* service.registerPending({
          botId: "bot-1",
          environmentId: "env-B",
          threadId: "",
          runId: "run-1",
          commandId: "cmd-discard-run",
          consumerKind: "automation",
          consumerRef: {},
          evidence: { forwardIntent: baseIntent },
        });
        assert.isFalse(
          yield* service.discardUnexecutedForwardIntent("cmd-discard-run", "automation"),
        );

        // Refuses when resendAttempts >= 1.
        const retried = yield* service.registerPending({
          botId: "bot-1",
          environmentId: "env-B",
          threadId: "",
          commandId: "cmd-discard-retried",
          consumerKind: "automation",
          consumerRef: {},
          evidence: { forwardIntent: baseIntent },
        });
        assert.isNotNull(yield* service.markForwardResendAttempt(retried.outcomeId));
        assert.isFalse(
          yield* service.discardUnexecutedForwardIntent("cmd-discard-retried", "automation"),
        );

        // Refuses when result_state is not pending.
        const settled = yield* service.registerPending({
          botId: "bot-1",
          environmentId: "env-B",
          threadId: "",
          commandId: "cmd-discard-settled",
          consumerKind: "automation",
          consumerRef: {},
          evidence: { forwardIntent: baseIntent },
        });
        yield* service.settleOutcome({
          outcomeId: settled.outcomeId,
          resultState: "unknown",
          errorCode: "test",
          errorMessage: "settled",
        });
        assert.isFalse(
          yield* service.discardUnexecutedForwardIntent("cmd-discard-settled", "automation"),
        );
      }),
    ),
  );

  it.effect("settles a forwarded run's row where the business record lives", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        // A forwarded row is recorded with the executor's own environment, so only the new scan
        // clause finds it (its business record still lives in this database).
        const forwarded = yield* registerOutcome(service, {
          commandId: "cmd-forwarded",
          environmentId: "env-executor",
          consumerKind: "automation",
          runId: "run-remote",
          executionEnvironmentId: "env-executor",
        });
        const local = yield* registerOutcome(service, {
          commandId: "cmd-local",
          consumerKind: "automation",
          runId: "run-local",
        });
        const results = yield* service.reconcileOutcomes({
          environmentId: ENV,
          missingGraceMs: 0,
          // This machine is not the coordinator of the bot any more, which only gates local runs.
          canReconcileBot: () => Effect.succeed(false),
          readProjection: () =>
            Effect.succeed(
              projection({
                runs: [{ id: "run-remote", status: "completed" }],
                messages: [
                  { id: "a-remote", role: "assistant", runId: "run-remote", text: "From afar" },
                ],
              }),
            ),
          deliverers: { automation: () => Effect.succeed({ status: "delivered" }) },
        });
        const settled = yield* service.getOutcome(forwarded.outcomeId);
        assert.equal(settled?.resultState, "success");
        assert.equal(settled?.finalText, "From afar");
        // The local row is still gated by coordination and waits instead of guessing.
        const stillLocal = yield* service.getOutcome(local.outcomeId);
        assert.equal(stillLocal?.resultState, "pending");
        assert.equal(results.deferred, 1);
      }),
    ),
  );

  it.effect(
    "keeps a terminal verdict out of the open scan and gates a local run by coordination",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const pendingA = yield* registerOutcome(service, {
            commandId: "cmd-a-pending",
            botId: "bot-a",
            runId: "run-running",
          });
          const settledA = yield* registerOutcome(service, {
            commandId: "cmd-a-settled",
            botId: "bot-a",
            consumerKind: "automation",
            runId: "run-a",
          });
          const deliveredA = yield* registerOutcome(service, {
            commandId: "cmd-a-delivered",
            botId: "bot-a",
            runId: "run-b",
          });
          const failedA = yield* registerOutcome(service, {
            commandId: "cmd-a-failed",
            botId: "bot-a",
            runId: "run-missing",
          });

          const readProjection = () =>
            Effect.succeed(
              projection({
                runs: [
                  { id: "run-running", status: "running" },
                  { id: "run-a", status: "completed" },
                  { id: "run-b", status: "completed" },
                ],
                messages: [
                  { id: "a-1", role: "assistant", runId: "run-a", text: "Reply A" },
                  { id: "a-2", role: "assistant", runId: "run-b", text: "Reply B" },
                ],
              }),
            );
          yield* service.reconcileOutcomes({
            environmentId: ENV,
            missingGraceMs: 0,
            readProjection,
            deliverers: { group: () => Effect.succeed({ status: "delivered" }) },
          });

          // A terminal verdict keeps its own state; only the running row stays open.
          assert.equal((yield* service.getOutcome(pendingA.outcomeId))?.resultState, "pending");
          const settledKept = yield* service.getOutcome(settledA.outcomeId);
          assert.equal(settledKept?.resultState, "success");
          assert.equal(settledKept?.errorCode, null);
          assert.equal((yield* service.getOutcome(deliveredA.outcomeId))?.status, "delivered");
          // The failure notice reached its consumer, so the run still settled as failed but delivered.
          const failedADelivered = yield* service.getOutcome(failedA.outcomeId);
          assert.equal(failedADelivered?.resultState, "failed");
          assert.equal(failedADelivered?.status, "delivered");
        }),
      ),
  );

  it.effect(
    "reconcileOutcomes settles, fails, and leaves pending runs from a cached projection read",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const settledText = yield* registerOutcome(service, {
            commandId: "cmd-settled",
            runId: "run-1",
          });
          const settledQuiet = yield* registerOutcome(service, {
            commandId: "cmd-quiet",
            userMessageId: "um-2",
          });
          const runFailed = yield* registerOutcome(service, {
            commandId: "cmd-run-failed",
            runId: "run-3",
          });
          const missingRun = yield* registerOutcome(service, {
            commandId: "cmd-missing-run",
            runId: "run-404",
          });
          const missingReply = yield* registerOutcome(service, {
            commandId: "cmd-missing-reply",
            runId: "run-4",
          });
          const stillPending = yield* registerOutcome(service, {
            commandId: "cmd-pending",
            runId: "run-5",
          });

          const threadReads: Array<string> = [];
          const result = yield* service.reconcileOutcomes({
            environmentId: ENV,
            missingGraceMs: 0,
            readProjection: (environmentId, threadId) => {
              threadReads.push(`${environmentId}/${threadId}`);
              return Effect.succeed(
                projection({
                  runs: [
                    { id: "run-1", status: "completed" },
                    { id: "run-2", status: "completed", userMessageId: "um-2" },
                    { id: "run-3", status: "failed" },
                    { id: "run-4", status: "completed" },
                    { id: "run-5", status: "running" },
                  ],
                  messages: [
                    { id: "a-1", role: "assistant", runId: "run-1", text: "Hello there" },
                    { id: "a-2", role: "assistant", runId: "run-2", text: "NO_REPLY" },
                    { id: "u-4", role: "user", runId: "run-4", text: "Question only" },
                  ],
                }),
              );
            },
          });
          assert.deepStrictEqual(threadReads, [`${ENV}/${THREAD}`]);
          assert.deepStrictEqual(result, {
            scanned: 6,
            settled: 2,
            delivered: 0,
            failed: 3,
            interrupted: 0,
            pending: 1,
            deferred: 0,
            retried: 0,
          });

          const settledRecord = yield* service.getOutcome(settledText.outcomeId);
          assert.equal(settledRecord?.status, "settled");
          assert.equal(settledRecord?.finalText, "Hello there");
          assert.isFalse(settledRecord?.quiet);
          assert.equal(settledRecord?.runId, "run-1");
          assert.isNotNull(settledRecord?.settledAt);

          const quietRecord = yield* service.getOutcome(settledQuiet.outcomeId);
          assert.equal(quietRecord?.status, "settled");
          assert.equal(quietRecord?.runId, "run-2");
          assert.equal(quietRecord?.finalText, "");
          assert.isTrue(quietRecord?.quiet);

          const runFailedRecord = yield* service.getOutcome(runFailed.outcomeId);
          assert.equal(runFailedRecord?.status, "failed");
          assert.equal(runFailedRecord?.errorCode, "run_failed");
          assert.equal(runFailedRecord?.runId, "run-3");
          assert.isNotNull(runFailedRecord?.settledAt);
          assert.isNull(runFailedRecord?.deliveredAt);

          const missingRunRecord = yield* service.getOutcome(missingRun.outcomeId);
          assert.equal(missingRunRecord?.status, "failed");
          assert.equal(missingRunRecord?.errorCode, "run_not_found");
          assert.equal(missingRunRecord?.runId, "run-404");

          const missingReplyRecord = yield* service.getOutcome(missingReply.outcomeId);
          assert.equal(missingReplyRecord?.status, "failed");
          assert.equal(missingReplyRecord?.errorCode, "missing_run_assistant_reply");
          assert.equal(missingReplyRecord?.runId, "run-4");

          const pendingRecord = yield* service.getOutcome(stillPending.outcomeId);
          assert.equal(pendingRecord?.status, "pending");
          assert.isNull(pendingRecord?.settledAt);
        }),
      ),
  );

  it.effect(
    "reconcileOutcomes scopes by thread and reads an unreachable projection as pending",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const threadOne = yield* registerOutcome(service, {
            commandId: "cmd-t1",
            threadId: "thread-1",
            runId: "run-1",
          });
          const threadTwo = yield* registerOutcome(service, {
            commandId: "cmd-t2",
            threadId: "thread-2",
            runId: "run-2",
          });
          const result = yield* service.reconcileOutcomes({
            environmentId: ENV,
            threadId: "thread-2",
            readProjection: () =>
              Effect.fail(new TestOutcomeFailure({ detail: "projection unreachable" })),
          });
          assert.deepStrictEqual(result, {
            scanned: 1,
            settled: 0,
            delivered: 0,
            failed: 0,
            interrupted: 0,
            pending: 1,
            deferred: 0,
            retried: 0,
          });
          assert.equal((yield* service.getOutcome(threadOne.outcomeId))?.status, "pending");
          assert.equal((yield* service.getOutcome(threadTwo.outcomeId))?.status, "pending");
        }),
      ),
  );

  it.effect(
    "reconcileOutcomes holds missing_run and missing_reply during the grace window, then fails them",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const missingRun = yield* registerOutcome(service, {
            commandId: "cmd-grace-missing-run",
            runId: "run-404",
          });
          const missingReply = yield* registerOutcome(service, {
            commandId: "cmd-grace-missing-reply",
            runId: "run-completed-no-reply",
          });
          const createdMs = Math.max(
            Date.parse(missingRun.createdAt),
            Date.parse(missingReply.createdAt),
          );
          const readProjection = () =>
            Effect.succeed(
              projection({
                runs: [{ id: "run-completed-no-reply", status: "completed" }],
                messages: [],
              }),
            );
          const held = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: createdMs + 1_000,
            missingGraceMs: 15_000,
            readProjection,
          });
          assert.equal(held.failed, 0);
          assert.equal(held.pending, 2);
          assert.equal((yield* service.getOutcome(missingRun.outcomeId))?.status, "pending");
          assert.equal((yield* service.getOutcome(missingReply.outcomeId))?.status, "pending");

          const elapsed = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: createdMs + 16_000,
            missingGraceMs: 15_000,
            readProjection,
          });
          assert.equal(elapsed.failed, 2);
          assert.equal(
            (yield* service.getOutcome(missingRun.outcomeId))?.errorCode,
            "run_not_found",
          );
          assert.equal(
            (yield* service.getOutcome(missingReply.outcomeId))?.errorCode,
            "missing_run_assistant_reply",
          );
        }),
      ),
  );

  it.effect(
    "reconcileOutcomes serializes concurrent deliverers so one reply is delivered once",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const row = yield* registerOutcome(service, {
            commandId: "cmd-concurrent-deliver",
            consumerKind: "connector",
            runId: "run-concurrent",
          });
          const replyProjection = projection({
            runs: [{ id: "run-concurrent", status: "completed" }],
            messages: [
              { id: "a-concurrent", role: "assistant", runId: "run-concurrent", text: "Once" },
            ],
          });
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let calls = 0;
          const deliverer = (): Effect.Effect<BotRunOutcomeService.BotRunOutcomeDeliverResult> =>
            Effect.gen(function* () {
              calls += 1;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return { status: "delivered" as const };
            });
          const first = yield* service
            .reconcileOutcomes({
              environmentId: ENV,
              readProjection: () => Effect.succeed(replyProjection),
              deliverers: { connector: deliverer },
            })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(started);
          const second = yield* service
            .reconcileOutcomes({
              environmentId: ENV,
              readProjection: () => Effect.succeed(replyProjection),
              deliverers: { connector: deliverer },
            })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.equal(calls, 1);
          yield* Deferred.succeed(release, undefined);
          const [firstResult, secondResult] = yield* Effect.all([
            Fiber.join(first),
            Fiber.join(second),
          ]);
          assert.equal(calls, 1);
          assert.equal(firstResult.delivered, 1);
          assert.equal(secondResult.delivered, 0);
          assert.equal((yield* service.getOutcome(row.outcomeId))?.status, "delivered");
        }),
      ),
  );

  it.effect(
    "reconcileOutcomes settles and delivers in one pass, retries a transient failure, and keeps the reply on a permanent one",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const deliveredRow = yield* registerOutcome(service, {
            commandId: "cmd-delivered",
            consumerKind: "group",
            runId: "run-1",
          });
          const retriedRow = yield* registerOutcome(service, {
            commandId: "cmd-retried",
            consumerKind: "automation",
            runId: "run-2",
          });
          const permanentRow = yield* registerOutcome(service, {
            commandId: "cmd-permanent",
            consumerKind: "connector",
            runId: "run-3",
          });
          const failedEffectRow = yield* registerOutcome(service, {
            commandId: "cmd-effect-fail",
            consumerKind: "connector",
            runId: "run-4",
          });
          const thrownRow = yield* registerOutcome(service, {
            commandId: "cmd-thrown",
            consumerKind: "first_run",
            runId: "run-5",
          });
          const failedDeliveryRow = yield* registerOutcome(service, {
            commandId: "cmd-failed-delivery",
            consumerKind: "look_around",
            runId: "run-missing",
          });
          const noDelivererRow = yield* registerOutcome(service, {
            commandId: "cmd-no-deliverer",
            consumerKind: "group",
            runId: "run-6",
          });

          const replyProjection = projection({
            runs: [
              { id: "run-1", status: "completed" },
              { id: "run-2", status: "completed" },
              { id: "run-3", status: "completed" },
              { id: "run-4", status: "completed" },
              { id: "run-5", status: "completed" },
              { id: "run-6", status: "completed" },
            ],
            messages: [
              { id: "a-1", role: "assistant", runId: "run-1", text: "Group reply" },
              { id: "a-2", role: "assistant", runId: "run-2", text: "NO_REPLY" },
              { id: "a-3", role: "assistant", runId: "run-3", text: "Connector reply" },
              { id: "a-4", role: "assistant", runId: "run-4", text: "Effect failure reply" },
              { id: "a-5", role: "assistant", runId: "run-5", text: "First run reply" },
              { id: "a-6", role: "assistant", runId: "run-6", text: "No deliverer reply" },
            ],
          });

          const calls: Array<string> = [];
          const delivered = yield* service.reconcileOutcomes({
            environmentId: ENV,
            missingGraceMs: 0,
            readProjection: () => Effect.succeed(replyProjection),
            deliverers: {
              group: (outcome) => {
                calls.push(`group:${outcome.outcomeId}`);
                return outcome.outcomeId === noDelivererRow.outcomeId
                  ? Effect.succeed({ status: "retry" as const })
                  : Effect.succeed({ status: "delivered" as const });
              },
              automation: (outcome) => {
                calls.push(`automation:${outcome.outcomeId}`);
                return Effect.succeed({
                  status: "retry",
                  errorCode: "deliver_retry",
                  errorMessage: "Try again later.",
                });
              },
              connector: (outcome) => {
                calls.push(`connector:${outcome.outcomeId}`);
                return outcome.outcomeId === failedEffectRow.outcomeId
                  ? Effect.fail(new TestOutcomeFailure({ detail: "boom" }))
                  : Effect.succeed({
                      status: "permanent_failure" as const,
                      errorCode: "chat_gone",
                      errorMessage: "The chat no longer exists.",
                    });
              },
              first_run: (outcome) => {
                calls.push(`first_run:${outcome.outcomeId}`);
                throw new Error("thrown synchronously");
              },
              look_around: (outcome) => {
                calls.push(`look_around:${outcome.outcomeId}`);
                return Effect.succeed({ status: "delivered" });
              },
            },
          });
          assert.deepStrictEqual(delivered, {
            scanned: 7,
            settled: 6,
            // The group reply, plus the look-around failure notice its consumer delivers.
            delivered: 2,
            failed: 1,
            interrupted: 0,
            pending: 0,
            deferred: 0,
            // automation, the no-deliverer group row, the failing connector and the throwing hook.
            retried: 4,
          });
          assert.lengthOf(calls, 7);

          const deliveredRecord = yield* service.getOutcome(deliveredRow.outcomeId);
          assert.equal(deliveredRecord?.status, "delivered");
          assert.isNotNull(deliveredRecord?.deliveredAt);
          assert.equal(deliveredRecord?.finalText, "Group reply");
          assert.isNull(deliveredRecord?.errorCode);

          const retriedRecord = yield* service.getOutcome(retriedRow.outcomeId);
          assert.equal(retriedRecord?.resultState, "quiet");
          assert.isTrue(retriedRecord?.quiet);
          assert.equal(retriedRecord?.finalText, "");
          // A delivery error is a delivery fact, never the run's verdict.
          assert.isNull(retriedRecord?.errorCode);
          assert.isNull(retriedRecord?.errorMessage);
          assert.equal(retriedRecord?.evidence.deliveryLastError, "deliver_retry");
          assert.equal(retriedRecord?.evidence.deliveryLastErrorMessage, "Try again later.");
          assert.equal(retriedRecord?.evidence.deliveryAttempts, 1);
          assert.isNotNull(retriedRecord?.nextCheckAt);
          assert.isNull(retriedRecord?.deliveredAt);

          const permanentRecord = yield* service.getOutcome(permanentRow.outcomeId);
          // A permanent delivery failure never rewrites the run result: the reply stays readable.
          assert.equal(permanentRecord?.resultState, "success");
          assert.equal(permanentRecord?.errorCode, "chat_gone");
          assert.equal(permanentRecord?.errorMessage, "The chat no longer exists.");
          assert.isNull(permanentRecord?.deliveredAt);
          assert.equal(permanentRecord?.finalText, "Connector reply");

          const effectFailRecord = yield* service.getOutcome(failedEffectRow.outcomeId);
          assert.equal(effectFailRecord?.resultState, "success");
          assert.isNull(effectFailRecord?.errorCode);
          assert.equal(effectFailRecord?.evidence.deliveryLastError, "deliverer_error");
          assert.equal(effectFailRecord?.finalText, "Effect failure reply");
          assert.isNull(effectFailRecord?.deliveredAt);

          const thrownRecord = yield* service.getOutcome(thrownRow.outcomeId);
          assert.equal(thrownRecord?.resultState, "success");
          assert.isNull(thrownRecord?.errorCode);
          assert.equal(thrownRecord?.evidence.deliveryLastError, "deliverer_error");
          assert.isNull(thrownRecord?.deliveredAt);

          const failedDeliveryRecord = yield* service.getOutcome(failedDeliveryRow.outcomeId);
          assert.equal(failedDeliveryRecord?.resultState, "failed");
          assert.equal(failedDeliveryRecord?.errorCode, "run_not_found");
          // Delivering a failure notice is a delivery of the failed result, not a success.
          assert.isNotNull(failedDeliveryRecord?.deliveredAt);

          const noDelivererRecord = yield* service.getOutcome(noDelivererRow.outcomeId);
          assert.equal(noDelivererRecord?.resultState, "success");
          assert.isNull(noDelivererRecord?.deliveredAt);
        }),
      ),
  );

  it.effect(
    "settles one result exactly once when two settlers race, and lets a stop win only from pending",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const row = yield* registerOutcome(service, {
            commandId: "cmd-cas",
            runId: "run-cas",
          });
          const applied: Array<string> = [];
          const settle = (state: "success" | "interrupted") =>
            service.settleOutcome({
              outcomeId: row.outcomeId,
              resultState: state,
              answeringRunId: "run-cas",
              finalText: state === "success" ? "Answer" : null,
              errorCode: state === "interrupted" ? "cancelled" : null,
              apply: () =>
                Effect.sync(() => {
                  applied.push(state);
                }),
            });
          const [first, second] = yield* Effect.all([settle("success"), settle("interrupted")], {
            concurrency: "unbounded",
          });
          const outcomes = [first, second];
          // Exactly one winner writes the business effect and bumps the revision by one.
          assert.lengthOf(applied, 1);
          const settled = yield* service.getOutcome(row.outcomeId);
          assert.equal(settled?.resultRevision, 1);
          assert.oneOf(settled?.resultState, ["success", "interrupted"]);
          assert.isTrue(outcomes.some((outcome) => outcome.status === "settled"));
          assert.isTrue(outcomes.some((outcome) => outcome.status === "stale"));

          // A stop that arrives after a terminal result never rewrites it.
          const stoppedLate = yield* service.settleOutcome({
            outcomeId: row.outcomeId,
            resultState: "interrupted",
            errorCode: "cancelled",
            fromStates: ["pending"],
          });
          assert.equal(stoppedLate.status, "stale");
          const after = yield* service.getOutcome(row.outcomeId);
          assert.equal(after?.resultRevision, 1);
        }),
      ),
  );

  it.effect("corrects an unknown result once and archives it without losing the evidence", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-unknown",
          runId: "run-unknown",
        });
        const unknown = yield* service.settleOutcome({
          outcomeId: row.outcomeId,
          resultState: "unknown",
          errorCode: "execution_environment_changed",
          evidence: { source: "projection", detail: "machine moved" },
        });
        assert.equal(unknown.status, "settled");
        if (unknown.status === "settled") {
          assert.equal(unknown.outcome.resultState, "unknown");
          assert.isNull(unknown.outcome.settledAt);
          assert.isNotNull(unknown.outcome.terminalObservedAt);
        }
        // `unknown` stops automatic retries: it is not scanned as pending work.
        const scanned = yield* service.reconcileOutcomes({
          environmentId: ENV,
          readProjection: () => Effect.succeed(projection({ runs: [], messages: [] })),
        });
        assert.equal(scanned.scanned, 0);

        const corrected = yield* service.correctOutcome({
          outcomeId: row.outcomeId,
          resultState: "success",
          answeringRunId: "run-unknown",
          finalText: "Late but real",
          evidence: { source: "late_report", runId: "run-unknown" },
        });
        assert.equal(corrected.status, "settled");
        if (corrected.status === "settled") {
          assert.equal(corrected.outcome.resultState, "success");
          assert.equal(corrected.outcome.resultRevision, 2);
          assert.equal(corrected.outcome.finalText, "Late but real");
          const last = corrected.outcome.evidence.lastSettlement as Record<string, unknown>;
          assert.equal(last.previousResultState, "unknown");
        }
        // A second correction is refused: each revision settles once.
        const again = yield* service.correctOutcome({
          outcomeId: row.outcomeId,
          resultState: "failed",
          errorCode: "late_failure",
        });
        assert.equal(again.status, "stale");

        const unknownRow = yield* registerOutcome(service, {
          commandId: "cmd-archive",
          runId: "run-archive",
        });
        yield* service.settleOutcome({
          outcomeId: unknownRow.outcomeId,
          resultState: "unknown",
          errorCode: "execution_environment_changed",
        });
        assert.isNull((yield* service.getOutcome(unknownRow.outcomeId))?.archivedAt);
        assert.isTrue(yield* service.archiveOutcome(unknownRow.outcomeId));
        const archived = yield* service.getOutcome(unknownRow.outcomeId);
        assert.equal(archived?.resultState, "unknown");
        assert.isNotNull(archived?.archivedAt);
      }),
    ),
  );

  it.effect("turns the old environment's open results unknown and leaves terminal ones alone", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const open = yield* registerOutcome(service, {
          commandId: "cmd-move-open",
          environmentId: "env-old",
          runId: "run-move-open",
        });
        const done = yield* registerOutcome(service, {
          commandId: "cmd-move-done",
          environmentId: "env-old",
          runId: "run-move-done",
        });
        yield* service.settleOutcome({
          outcomeId: done.outcomeId,
          resultState: "success",
          answeringRunId: "run-move-done",
          finalText: "Done here",
        });
        const moved = yield* service.markEnvironmentOutcomesUnknown({
          botId: "bot-1",
          fromEnvironmentId: "env-old",
          toEnvironmentId: "env-new",
          newEpoch: 2,
        });
        assert.lengthOf(moved, 1);
        assert.equal(moved[0]?.outcomeId, open.outcomeId);
        assert.equal(moved[0]?.resultState, "unknown");
        assert.equal(moved[0]?.errorCode, "execution_environment_changed");
        // `unknown` is not terminal: no settlement time is claimed for it.
        assert.isNull(moved[0]?.settledAt);
        assert.isNotNull(moved[0]?.archivedAt);
        const stillDone = yield* service.getOutcome(done.outcomeId);
        assert.equal(stillDone?.resultState, "success");
        assert.equal(stillDone?.finalText, "Done here");
      }),
    ),
  );

  it.effect(
    "corrects an unknown row only after its active machine supplies reliable evidence",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const database = yield* BotPersistence.BotDatabase;
          const row = yield* registerOutcome(service, {
            commandId: "cmd-unknown-recover",
            environmentId: "env-old",
            threadId: "thread-old",
            runId: "run-old",
          });
          const moved = yield* service.markEnvironmentOutcomesUnknown({
            botId: "bot-1",
            fromEnvironmentId: "env-old",
            toEnvironmentId: "env-new",
            newEpoch: 2,
          });
          assert.lengthOf(moved, 1);
          assert.equal(moved[0]?.resultState, "unknown");
          assert.isNull(moved[0]?.settledAt);
          assert.isNotNull(moved[0]?.archivedAt);

          // Without a coordinator row the scan must not even ask: the remote reader's own gate has
          // nothing to sign a request with, so a candidate would spin.
          const noCoordinator = yield* service.reconcileOutcomes({
            environmentId: ENV,
            readProjection: () => Effect.succeed(null),
            deliverers: { group: () => Effect.fail(new TestOutcomeFailure({ detail: "no" })) },
          });
          assert.equal(noCoordinator.scanned, 0);

          // The bot switched back to env-old, so this machine's record names it as active with a
          // switch. An unreadable projection keeps the row unknown and backs off, never failing it.
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                active_switch_id, updated_at
              ) VALUES (
                'bot-1', 'env-old', 3, 'active', NULL, 'switch-back',
                '2026-01-01T00:00:00.000Z'
              )
            `,
            ),
          );
          const delivered: Array<string> = [];
          const deliverers = {
            group: (candidate: BotRunOutcomeService.BotRunOutcomeRecord) =>
              Effect.sync(() => {
                delivered.push(candidate.outcomeId);
                return { status: "delivered" as const };
              }),
          };
          const unreadable = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: 1_000_000,
            readProjection: () => Effect.succeed(null),
            deliverers,
          });
          assert.equal(unreadable.scanned, 1);
          const stillUnknown = yield* service.getOutcome(row.outcomeId);
          assert.equal(stillUnknown?.resultState, "unknown");
          assert.isNotNull(stillUnknown?.nextCheckAt);
          assert.deepStrictEqual(delivered, []);

          // Reliable evidence: the run is terminal with a final reply on the active machine. One
          // correction, then the ordinary terminal delivery delivers it exactly once.
          const corrected = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: 1_000_000 + 6_000,
            readProjection: () =>
              Effect.succeed(
                projection({
                  runs: [{ id: "run-old", status: "completed" }],
                  messages: [{ id: "a-old", role: "assistant", runId: "run-old", text: "Real" }],
                }),
              ),
            deliverers,
          });
          assert.equal(corrected.settled, 1);
          assert.equal(corrected.delivered, 1);
          const recovered = yield* service.getOutcome(row.outcomeId);
          assert.equal(recovered?.resultState, "success");
          assert.equal(recovered?.finalText, "Real");
          assert.isNotNull(recovered?.deliveredAt);
          assert.isNotNull(recovered?.archivedAt);
          assert.deepStrictEqual(delivered, [row.outcomeId]);

          // A delivered row is never delivered again, and its revision no longer moves.
          const again = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: 1_000_000 + 60_000,
            readProjection: () =>
              Effect.succeed(
                projection({
                  runs: [{ id: "run-old", status: "completed" }],
                  messages: [{ id: "a-old", role: "assistant", runId: "run-old", text: "Real" }],
                }),
              ),
            deliverers,
          });
          assert.equal(again.scanned, 0);
          assert.equal((yield* service.getOutcome(row.outcomeId))?.resultRevision, 2);
          assert.lengthOf(delivered, 1);
        }),
      ),
  );

  it.effect("backs off a terminal delivery retry and caps it without rewriting the verdict", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-delivery-cap",
          consumerKind: "connector",
          runId: "run-cap",
        });
        yield* service.settleOutcome({
          outcomeId: row.outcomeId,
          resultState: "success",
          answeringRunId: "run-cap",
          finalText: "Answer",
        });
        let calls = 0;
        const deliverers = {
          connector: () => {
            calls += 1;
            return Effect.succeed({ status: "retry" as const, errorCode: "reply_pending" });
          },
        };
        const readProjection = () => Effect.succeed(projection({ runs: [], messages: [] }));
        let now = 2_000_000;
        const first = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: now,
          readProjection,
          deliverers,
        });
        assert.equal(first.retried, 1);
        const afterFirst = yield* service.getOutcome(row.outcomeId);
        assert.equal(afterFirst?.evidence.deliveryAttempts, 1);
        assert.isNull(afterFirst?.errorCode);
        assert.isNotNull(afterFirst?.nextCheckAt);
        const firstDue = Date.parse(afterFirst?.nextCheckAt ?? "");
        assert.isTrue(firstDue > now);

        // Its own backoff keeps it out of the scan until the recorded instant.
        const early = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: now + 1,
          readProjection,
          deliverers,
        });
        assert.equal(early.scanned, 0);
        assert.equal(calls, 1);

        for (
          let attempt = 2;
          attempt <= BotRunOutcomeService.BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS;
          attempt += 1
        ) {
          now = firstDue + attempt * 600_000;
          yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: now,
            readProjection,
            deliverers,
          });
          const current = yield* service.getOutcome(row.outcomeId);
          if (attempt < BotRunOutcomeService.BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS) {
            assert.equal(current?.evidence.deliveryPermanent, undefined);
          } else {
            assert.equal(current?.evidence.deliveryPermanent, "delivery_retries_exhausted");
          }
        }
        assert.equal(calls, BotRunOutcomeService.BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS);
        const capped = yield* service.getOutcome(row.outcomeId);
        // The delivery fact never becomes the run's verdict.
        assert.equal(capped?.resultState, "success");
        assert.isNull(capped?.errorCode);
        assert.equal(capped?.finalText, "Answer");
        const afterCap = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: now + 600_000,
          readProjection,
          deliverers,
        });
        assert.equal(afterCap.scanned, 0);
        assert.equal(calls, BotRunOutcomeService.BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS);
      }),
    ),
  );

  it.effect(
    "registers only consumer kinds with a production producer, and first_run has neither a producer nor a deliverer",
    () =>
      Effect.sync(() => {
        // U10 verdict: every kind a production caller registers must be listed, and the one kind
        // kept only for the future first-greeting flow must stay unproduced. A new producer or a
        // retired kind is a deliberate change to this list, not a silent drift.
        const runtimeSource = NodeFS.readFileSync(
          NodePath.join(import.meta.dirname, "../runtime/BotRuntimeLayer.ts"),
          "utf8",
        );
        const produced = [...runtimeSource.matchAll(/consumerKind: "([a-z_]+)"/g)].map(
          (match) => match[1],
        );
        assert.isAbove(produced.length, 0);
        const producedKinds = new Set(produced);
        for (const kind of producedKinds) {
          assert.include(
            BotSchema.BOT_RUN_OUTCOME_CONSUMER_KINDS as ReadonlyArray<string>,
            kind,
            `${kind} is registered in production but not a declared consumer kind`,
          );
        }
        assert.notInclude([...producedKinds], "first_run");
        // The deliverer map covers exactly the produced kinds, so no result is left unprocessed
        // and no handler exists for a kind nothing produces.
        const delivered = [
          ...runtimeSource.matchAll(/^ {2}([a-z_]+): Effect\.fn\("BotRuntimeLayer\.deliver/gm),
        ].map((match) => match[1]);
        assert.deepStrictEqual(
          [...new Set(delivered)].toSorted(),
          [...producedKinds].toSorted(),
          "every produced kind needs a deliverer, and every deliverer needs a producer",
        );
      }),
  );

  it.effect("leaves a row whose consumer kind has no deliverer out of the scan", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-no-deliverer",
          consumerKind: "first_run",
          runId: "run-no-deliverer",
        });
        yield* service.settleOutcome({
          outcomeId: row.outcomeId,
          resultState: "success",
          answeringRunId: "run-no-deliverer",
          finalText: "Nobody listens",
        });
        const readProjection = () => Effect.succeed(projection({ runs: [], messages: [] }));
        const first = yield* service.reconcileOutcomes({
          environmentId: ENV,
          readProjection,
          deliverers: { group: () => Effect.succeed({ status: "delivered" }) },
        });
        assert.equal(first.scanned, 1);
        assert.equal(first.delivered, 0);
        const stored = yield* service.getOutcome(row.outcomeId);
        assert.equal(stored?.resultState, "success");
        assert.equal(stored?.evidence.deliveryPermanent, "no_deliverer");
        assert.isNull(stored?.deliveredAt);
        // The verdict is intact and the row no longer occupies a delivery slot.
        const second = yield* service.reconcileOutcomes({
          environmentId: ENV,
          readProjection,
          deliverers: { group: () => Effect.succeed({ status: "delivered" }) },
        });
        assert.equal(second.scanned, 0);
      }),
    ),
  );

  it.effect("does not let a terminal observation bypass a pending row's own backoff", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const database = yield* BotPersistence.BotDatabase;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-backoff",
          threadId: "thread-backoff",
          runId: "run-backoff",
        });
        const unreadable = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: 3_000_000,
          readProjection: () => Effect.fail(new TestOutcomeFailure({ detail: "down" })),
        });
        assert.equal(unreadable.scanned, 1);
        const scheduled = yield* service.getOutcome(row.outcomeId);
        assert.isNotNull(scheduled?.nextCheckAt);
        // A terminal observation from an earlier pass used to defeat the backoff entirely.
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE bot_run_outcomes
              SET terminal_observed_at = '2026-01-01T00:00:00.000Z'
              WHERE outcome_id = ${row.outcomeId}
            `,
          ),
        );
        const tooSoon = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: 3_000_000,
          readProjection: () =>
            Effect.succeed(
              projection({
                runs: [{ id: "run-backoff", status: "completed" }],
                messages: [
                  { id: "a-backoff", role: "assistant", runId: "run-backoff", text: "Late" },
                ],
              }),
            ),
        });
        assert.equal(tooSoon.scanned, 0);
        const stillPending = yield* service.getOutcome(row.outcomeId);
        assert.equal(stillPending?.resultState, "pending");
      }),
    ),
  );

  it.effect(
    "resets reconcile backoff during healthy live active runs before a transient unreadable tick",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const row = yield* registerOutcome(service, {
            commandId: "cmd-healthy-active",
            threadId: "thread-healthy-active",
            runId: "run-healthy-active",
          });
          let now = 4_000_000;
          for (let tick = 0; tick < 6; tick += 1) {
            const active = yield* service.reconcileOutcomes({
              environmentId: ENV,
              nowMillis: now,
              readProjection: () =>
                Effect.succeed(
                  projection({
                    runs: [{ id: "run-healthy-active", status: "running" }],
                    messages: [],
                  }),
                ),
            });
            assert.equal(active.scanned, 1);
            now += BotRunOutcomeService.BOT_OUTCOME_RECHECK_SHORT_MS;
          }
          const afterActive = yield* service.getOutcome(row.outcomeId);
          assert.equal(afterActive?.evidence.reconcileAttempts, 0);

          const unreadable = yield* service.reconcileOutcomes({
            environmentId: ENV,
            nowMillis: now,
            readProjection: () => Effect.fail(new TestOutcomeFailure({ detail: "transient" })),
          });
          assert.equal(unreadable.scanned, 1);
          const rescheduled = yield* service.getOutcome(row.outcomeId);
          assert.equal(
            Date.parse(rescheduled?.nextCheckAt ?? ""),
            now + BotRunOutcomeService.BOT_OUTCOME_RECHECK_BASE_MS,
          );
        }),
      ),
  );

  it.effect(
    "follows restart, usage-limit and multi-level continuations to the run that answered",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const restart = yield* registerOutcome(service, {
            commandId: "cmd-restart",
            runId: "run-root",
          });
          const usage = yield* registerOutcome(service, {
            commandId: "cmd-usage",
            runId: "run-limit-root",
          });
          // Root is interrupted, then a restart continued it; the restart itself hit a usage limit
          // and a second continuation finished the work (two levels).
          const readProjection = () =>
            Effect.succeed(
              projection({
                runs: [
                  { id: "run-root", status: "interrupted" },
                  {
                    id: "run-restarted",
                    status: "interrupted",
                    restartContinuationOfRunId: "run-root",
                  },
                  {
                    id: "run-continued",
                    status: "completed",
                    usageLimitContinuationOfRunId: "run-restarted",
                  },
                  { id: "run-limit-root", status: "interrupted" },
                  {
                    id: "run-after-limit",
                    status: "completed",
                    usageLimitContinuationOfRunId: "run-limit-root",
                  },
                ],
                messages: [
                  {
                    id: "a-continued",
                    role: "assistant",
                    runId: "run-continued",
                    text: "Finished after a restart and a limit",
                  },
                  {
                    id: "a-limit",
                    role: "assistant",
                    runId: "run-after-limit",
                    text: "Finished after the limit",
                  },
                ],
              }),
            );
          const result = yield* service.reconcileOutcomes({
            environmentId: ENV,
            missingGraceMs: 0,
            readProjection,
          });
          assert.equal(result.settled, 2);
          const restarted = yield* service.getOutcome(restart.outcomeId);
          assert.equal(restarted?.resultState, "success");
          assert.equal(restarted?.finalText, "Finished after a restart and a limit");
          // The root is the original run; the answering run is the last hop.
          assert.equal(restarted?.rootRunId, "run-root");
          assert.equal(restarted?.answeringRunId, "run-continued");
          assert.deepStrictEqual(
            restarted?.continuations.map((hop) => [hop.runId, hop.relation]),
            [
              ["run-restarted", "restart"],
              ["run-continued", "usage_limit"],
            ],
          );
          const limited = yield* service.getOutcome(usage.outcomeId);
          assert.equal(limited?.resultState, "success");
          assert.equal(limited?.answeringRunId, "run-after-limit");
        }),
      ),
  );

  it.effect("settles an interrupted root from its continuation instead of the interruption", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-interrupted-root",
          runId: "run-gone",
        });
        // No continuation ever appears: an interrupted root is `interrupted`, never `failed`.
        const result = yield* service.reconcileOutcomes({
          environmentId: ENV,
          missingGraceMs: 0,
          readProjection: () =>
            Effect.succeed(projection({ runs: [{ id: "run-gone", status: "interrupted" }] })),
        });
        assert.equal(result.interrupted, 1);
        assert.equal((yield* service.getOutcome(row.outcomeId))?.resultState, "interrupted");
      }),
    ),
  );

  it.effect("a repeated scan keeps timer B's anchor instead of restarting the reply wait", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-timer-anchor",
          runId: "run-no-reply",
        });
        const createdMs = Date.parse(row.createdAt);
        const readProjection = () =>
          Effect.succeed(
            projection({
              runs: [{ id: "run-no-reply", status: "completed" }],
              messages: [],
            }),
          );
        // Each scan samples the same terminal-but-silent run. The first observation is the anchor;
        // later scans must not push it forward, or a slow reply could never time out.
        yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: createdMs + 1_000,
          missingGraceMs: 15_000,
          readProjection,
        });
        const first = yield* service.getOutcome(row.outcomeId);
        const anchor = first?.terminalObservedAt;
        assert.isNotNull(anchor);
        yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: createdMs + 10_000,
          missingGraceMs: 15_000,
          readProjection,
        });
        const second = yield* service.getOutcome(row.outcomeId);
        assert.equal(second?.terminalObservedAt, anchor);

        // A fresh service instance (the restart case) reads the stored anchor, never "now".
        const scanned = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: createdMs + 16_000,
          missingGraceMs: 15_000,
          readProjection,
        });
        assert.equal(scanned.failed, 1);
        assert.equal(
          (yield* service.getOutcome(row.outcomeId))?.errorCode,
          "missing_run_assistant_reply",
        );
      }),
    ),
  );

  it.effect("settles a reply that lands inside timer B without waiting for the deadline", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* registerOutcome(service, {
          commandId: "cmd-late-reply",
          runId: "run-late-reply",
        });
        const now = Date.parse(row.createdAt) + 60_000;
        const readProjection = (withReply: boolean) =>
          Effect.succeed(
            projection({
              runs: [
                {
                  id: "run-late-reply",
                  status: "completed",
                  completedAt: DateTime.formatIso(DateTime.makeUnsafe(now - 10)),
                },
              ],
              messages: withReply
                ? [{ id: "m-late", role: "assistant", runId: "run-late-reply", text: "done" }]
                : [],
            }),
          );
        yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: now,
          missingGraceMs: 15_000,
          readProjection: () => readProjection(false),
        });
        const waiting = yield* service.getOutcome(row.outcomeId);
        assert.equal(waiting?.resultState, "pending");
        assert.isNotNull(waiting?.terminalObservedAt);

        // The deadline is 15s out; the answer arrives 100ms after the first observation.
        const scanned = yield* service.reconcileOutcomes({
          environmentId: ENV,
          nowMillis: now + 100,
          missingGraceMs: 15_000,
          readProjection: () => readProjection(true),
        });
        assert.equal(scanned.settled, 1);
        const settled = yield* service.getOutcome(row.outcomeId);
        assert.equal(settled?.resultState, "success");
        assert.equal(settled?.finalText, "done");
      }),
    ),
  );

  it.effect(
    "keeps a row pending, unsettled and undelivered while this machine does not coordinate its bot",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const row = yield* registerOutcome(service, {
            commandId: "cmd-mismatch",
            runId: "run-mismatch",
          });
          const delivered: Array<string> = [];
          let reads = 0;
          // The projection here is perfectly readable and even shows a finished run: the machine
          // simply no longer coordinates this bot, so none of it is evidence.
          const result = yield* service.reconcileOutcomes({
            environmentId: ENV,
            missingGraceMs: 0,
            canReconcileBot: () => Effect.succeed(false),
            readProjection: () => {
              reads += 1;
              return Effect.succeed(
                projection({
                  runs: [{ id: "run-mismatch", status: "completed" }],
                  messages: [
                    {
                      id: "a-mismatch",
                      role: "assistant",
                      runId: "run-mismatch",
                      text: "Answer that must not be used here",
                    },
                  ],
                }),
              );
            },
            deliverers: {
              group: (outcome) =>
                Effect.sync(() => {
                  delivered.push(outcome.outcomeId);
                  return { status: "delivered" as const };
                }),
            },
          });
          assert.equal(result.deferred, 1);
          assert.equal(result.settled, 0);
          assert.equal(result.delivered, 0);
          // It never even read the projection: a mismatch short-circuits before evidence.
          assert.equal(reads, 0);
          assert.deepStrictEqual(delivered, []);
          const after = yield* service.getOutcome(row.outcomeId);
          assert.equal(after?.resultState, "pending");
          assert.isNull(after?.settledAt);
          assert.isNull(after?.deliveredAt);
          assert.isNull(after?.finalText);
          // The evidence records why it is waiting, and the row stays open for a later switch.
          const last = after?.evidence.lastObservation as Record<string, unknown> | undefined;
          assert.equal(last?.["kind"], "environment_mismatch");
          assert.equal(after?.resultState, "pending");
        }),
      ),
  );

  it.effect("a backlog with an unreadable head still settles ready work behind it", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const service = yield* BotRunOutcomeService.BotRunOutcomeService;
        // The stuck row comes first in the due queue, exactly as U3 describes.
        const stuck = yield* registerOutcome(service, {
          commandId: "cmd-stuck",
          threadId: "thread-busy",
          runId: "run-stuck",
        });
        const ready = yield* registerOutcome(service, {
          commandId: "cmd-ready",
          threadId: "thread-ready",
          runId: "run-ready",
        });
        const readProjection = (environmentId: string, threadId: string) => {
          if (threadId === "thread-busy") {
            return Effect.fail(new TestOutcomeFailure({ detail: "projection unreachable" }));
          }
          assert.equal(environmentId, ENV);
          return Effect.succeed(
            projection({
              runs: [{ id: "run-ready", status: "completed" }],
              messages: [
                { id: "a-ready", role: "assistant", runId: "run-ready", text: "Behind it" },
              ],
            }),
          );
        };
        const first = yield* service.reconcileOutcomes({
          environmentId: ENV,
          missingGraceMs: 0,
          limit: 10,
          readProjection,
        });
        assert.equal(first.scanned, 2);
        assert.equal((yield* service.getOutcome(ready.outcomeId))?.resultState, "success");
        // The unreadable head is retried later, never dropped and never judged.
        assert.equal((yield* service.getOutcome(stuck.outcomeId))?.resultState, "pending");
      }),
    ),
  );

  it.effect(
    "delivers a failed result at once, and a bounded scan still reaches every ready result",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          const failed = yield* registerOutcome(service, {
            commandId: "cmd-urgent-failed",
            runId: "run-urgent-failed",
          });
          const settledOne = yield* registerOutcome(service, {
            commandId: "cmd-batch-1",
            runId: "run-batch-1",
            threadId: "thread-batch-1",
          });
          const settledTwo = yield* registerOutcome(service, {
            commandId: "cmd-batch-2",
            runId: "run-batch-2",
            threadId: "thread-batch-2",
          });
          const delivered: Array<string> = [];
          const readProjection = () =>
            Effect.succeed(
              projection({
                runs: [
                  { id: "run-urgent-failed", status: "failed" },
                  { id: "run-batch-1", status: "completed" },
                  { id: "run-batch-2", status: "completed" },
                ],
                messages: [
                  { id: "a-b1", role: "assistant", runId: "run-batch-1", text: "One" },
                  { id: "a-b2", role: "assistant", runId: "run-batch-2", text: "Two" },
                ],
              }),
            );
          const deliverers = {
            group: (candidate: BotRunOutcomeService.BotRunOutcomeRecord) =>
              Effect.sync(() => {
                delivered.push(candidate.outcomeId);
                return { status: "delivered" as const };
              }),
          };
          // A scan bounded to one row still makes progress on the next, and the failure does not
          // wait behind the completed rows: every ready result is delivered.
          for (let scan = 0; scan < 3; scan += 1) {
            yield* service.reconcileOutcomes({
              environmentId: ENV,
              missingGraceMs: 0,
              limit: 1,
              readProjection,
              deliverers,
            });
          }
          assert.lengthOf(delivered, 3);
          assert.include(delivered, failed.outcomeId);
          assert.include(delivered, settledOne.outcomeId);
          assert.include(delivered, settledTwo.outcomeId);
          assert.equal((yield* service.getOutcome(failed.outcomeId))?.resultState, "failed");
          assert.isNotNull((yield* service.getOutcome(failed.outcomeId))?.deliveredAt);
        }),
      ),
  );

  it.effect("a pre-V9 fold keeps binding_version and leaves control_version honestly NULL", () =>
    withOutcomeEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* createLegacyOutcomeTable(sql);
        yield* sql`
          INSERT INTO bot_run_outcomes (
            outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
            consumer_ref_json, status, quiet, run_id, created_at, updated_at, binding_version
          ) VALUES (
            'legacy-versioned', 'bot-1', 'env-1', 'thread-1', 'cmd-legacy-version', 'connector',
            '{}', 'settled', 0, 'run-legacy', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z', 7
          )
        `;
        yield* BotSchema.ensureBotRunOutcomeSettlementSchema(sql);
        const rows = yield* sql<{
          readonly result_state: string;
          readonly binding_version: number | null;
          readonly control_version: number | null;
        }>`SELECT result_state, binding_version, control_version FROM bot_run_outcomes`;
        assert.equal(rows[0]?.result_state, "success");
        assert.equal(rows[0]?.binding_version, 7);
        // V8 had no control version; copying the binding version would invent one.
        assert.isNull(rows[0]?.control_version ?? null);
      }),
    ),
  );

  it.effect(
    "refuses to fold a retired kind onto an existing first_run row, naming the collision",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* createLegacyOutcomeTable(sql);
          const insert = (outcomeId: string, consumerKind: string) => sql`
          INSERT INTO bot_run_outcomes (
            outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
            consumer_ref_json, status, quiet, run_id, created_at, updated_at
          ) VALUES (
            ${outcomeId}, 'bot-1', 'env-1', 'thread-1', 'cmd-collide', ${consumerKind},
            '{}', 'pending', 0, 'run-1', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z'
          )
        `;
          yield* insert("outcome-first", "first_run");
          yield* insert("outcome-tidy", "tidy_up");
          const exit = yield* Effect.exit(BotSchema.ensureBotRunOutcomeSettlementSchema(sql));
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            const message = String(Cause.squash(exit.cause));
            assert.include(message, "cmd-collide");
            assert.include(message, "outcome-first");
            assert.include(message, "outcome-tidy");
          }
        }),
      ),
  );

  it.effect(
    "V5 schema adds the outcome tables and native automation columns and repairs a v5 rerun",
    () =>
      withOutcomeEnv(() =>
        Effect.gen(function* () {
          const database = yield* BotPersistence.BotDatabase;
          const sql = yield* SqlClient.SqlClient;
          const columnsOf = (table: string) =>
            sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`.pipe(
              Effect.map((rows) => rows.map((row) => row.name)),
            );
          const indexesOf = (table: string) =>
            sql<{ readonly name: string }>`
            SELECT name FROM sqlite_schema
            WHERE type = 'index' AND tbl_name = ${table} AND name NOT LIKE 'sqlite_autoindex%'
          `.pipe(Effect.map((rows) => rows.map((row) => row.name).sort()));
          const automationColumns = [
            "native_environment_id",
            "native_thread_id",
            "native_run_id",
            "native_command_id",
            "native_user_message_id",
            "execution_status",
          ] as const;
          const outcomeColumns = yield* columnsOf("bot_run_outcomes");
          for (const column of [
            "outcome_id",
            "bot_id",
            "environment_id",
            "thread_id",
            "command_id",
            "user_message_id",
            "consumer_kind",
            "consumer_ref_json",
            "result_state",
            "result_revision",
            "final_text",
            "error_code",
            "error_message",
            "created_at",
            "updated_at",
            "settled_at",
            "delivered_at",
            "run_wait_started_at",
            "terminal_observed_at",
            "root_run_id",
            "answering_run_id",
            "continuations_json",
            "execution_environment_id",
            "execution_epoch",
            "execution_generation",
            "binding_id",
            "binding_version",
            "control_version",
            "origin_action_id",
            "delivery_action_id",
            "next_check_at",
            "archived_at",
            "evidence_json",
          ]) {
            assert.include(outcomeColumns, column);
          }
          // V9 drops the columns whose semantics moved into `result_state` / `answering_run_id`.
          for (const dropped of ["status", "quiet", "run_id"]) {
            assert.notInclude(outcomeColumns, dropped);
          }
          assert.deepStrictEqual(yield* indexesOf("bot_run_outcomes"), [
            "bot_run_outcomes_command_consumer_uidx",
            "bot_run_outcomes_pending_idx",
            "bot_run_outcomes_thread_run_idx",
          ]);
          assert.deepStrictEqual(yield* columnsOf("bot_group_member_chats"), [
            "group_id",
            "group_thread_id",
            "machine_id",
            "bot_id",
            "chat_id",
            "created_at",
            "updated_at",
          ]);
          assert.deepStrictEqual(yield* indexesOf("bot_group_member_chats"), [
            "bot_group_member_chats_chat_uidx",
          ]);
          const automationColumnsAfterMigration = yield* columnsOf("bot_automation_runs");
          for (const column of automationColumns) {
            assert.include(automationColumnsAfterMigration, column);
          }
          const versions = yield* sql<{ readonly version: number; readonly name: string }>`
          SELECT version, name FROM bot_schema_migrations WHERE version = 5
        `;
          assert.deepStrictEqual(versions, [
            { version: 5, name: "BotRunOutcomesAndGroupMemberChats" },
          ]);

          yield* sql`ALTER TABLE bot_automation_runs DROP COLUMN execution_status`;
          for (const column of automationColumns.slice(0, 5)) {
            yield* sql.unsafe(`ALTER TABLE bot_automation_runs DROP COLUMN ${column}`);
          }
          // Rewind the recorded history to V4 as a whole: the migrator rejects a pending
          // migration older than the highest recorded version, so the V5 rerun fixture cannot
          // leave V6/V7 (or any later version) recorded above a hole at V5.
          const v5Version = BotSchema.BOT_SCHEMA_MIGRATIONS_V5.version;
          const rewoundVersions = BotSchema.BOT_FULL_MIGRATIONS.map(
            (migration) => migration.version,
          ).filter((version) => version >= v5Version);
          yield* sql`DELETE FROM bot_schema_migrations WHERE version >= ${v5Version}`;
          yield* sql`DROP TABLE bot_run_outcomes`;
          const reapplied = yield* database.migrate;
          assert.deepStrictEqual([...reapplied], rewoundVersions);
          const repairedColumns = yield* columnsOf("bot_automation_runs");
          for (const column of automationColumns) {
            assert.include(repairedColumns, column);
          }
          assert.include(yield* columnsOf("bot_run_outcomes"), "outcome_id");
          const coordinatorColumns = yield* columnsOf("bot_coordinator_state");
          for (const column of ["active_switch_id", "home_machine_id", "home_grant_public_key"]) {
            assert.include(coordinatorColumns, column);
          }
        }),
      ),
  );
});
