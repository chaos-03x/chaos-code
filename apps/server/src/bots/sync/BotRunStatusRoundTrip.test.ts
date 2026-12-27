import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";
import * as BotSwitchRequest from "./BotSwitchRequest.ts";

/**
 * The round trip H → B over the real client functions and the real peer routes.
 *
 * Both halves run in one process but keep distinct environment ids, which is the entire point: the
 * defect this covers was the client sending its own id where the executor's belongs, and only a
 * test that connects client to route can see that.
 */

const HOME = "machine-H";
const EXECUTOR = "machine-B";
const BOT = "bot-roundtrip";
const THREAD = "thread-roundtrip";
const COMMAND = "bot-automation:run-roundtrip";
const SWITCH = "switch-roundtrip";
/** Well past any real clock: the route compares expiry against wall time, not the test clock. */
const FAR_FUTURE = 4_102_444_800_000;
const EPOCH = 3;

interface TestEnv {
  readonly root: string;
  readonly stateDir: string;
}

const withEnv = <A, E>(
  use: (env: TestEnv) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
): Effect.Effect<A, E | PlatformError.PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-peer-roundtrip-" });
    return yield* use({ root, stateDir: path.join(root, "state") }).pipe(
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

/** The instant the second run finished, as the executor's projection really holds it. */
const COMPLETED_AT_MILLIS = Date.UTC(2026, 0, 2, 3, 4, 5, 678);

/** The executor's own view of one thread: the named turn, its continuation, and one other turn. */
const projection = {
  runs: [
    // Still running, so an interrupt has something to stop.
    { id: "run-roundtrip", status: "running", userMessageId: "u-roundtrip" },
    {
      id: "run-roundtrip-2",
      status: "completed",
      usageLimitContinuationOfRunId: "run-roundtrip",
      completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS),
      requestedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS - 2_000),
      startedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS - 1_000),
    },
    { id: "run-unrelated", status: "completed" },
  ],
  messages: [
    { id: "u-roundtrip", role: "user", runId: "run-roundtrip", text: "the question" },
    { id: "a-roundtrip", role: "assistant", runId: "run-roundtrip", text: "first answer" },
    { id: "a-roundtrip-2", role: "assistant", runId: "run-roundtrip-2", text: "continued" },
    { id: "a-unrelated", role: "assistant", runId: "run-unrelated", text: "someone else" },
  ],
};

const interrupts: Array<{ readonly runId: string; readonly commandId: string }> = [];

const threadManagement = {
  getThreadShell: () => Effect.succeed({ projectId: "project-roundtrip" }),
  getThreadProjection: () => Effect.succeed(projection as never),
  interruptThread: (input: { readonly runId: string; readonly commandId: string }) =>
    Effect.sync(() => {
      interrupts.push({ runId: String(input.runId), commandId: String(input.commandId) });
    }),
} as unknown as ThreadManagementService.ThreadManagementService["Service"];

/**
 * Every request is admitted as the peer link it claims. The bearer picks the session, which is how
 * the route's verification learns `penv` and compares it to the envelope's issuer.
 */
const authFor = (peerEnvironmentId: string): EnvironmentAuth.EnvironmentAuth["Service"] =>
  ({
    authenticateMcpClient: () =>
      Effect.succeed({
        sessionId: `session-${peerEnvironmentId}`,
        label: peerEnvironmentId,
        access: "operate" as const,
        peerLink: true,
        peerEnvironmentId: EnvironmentId.make(peerEnvironmentId),
      }),
  }) as unknown as EnvironmentAuth.EnvironmentAuth["Service"];

/**
 * The executor's real routes: the same `route()` policy, the same verification, the same handlers.
 * Only environment identity, auth, the thread service and the database are supplied by the test.
 */
/**
 * The executor's real routes: the same `route()` policy, the same verification, the same handlers.
 * Only environment identity, auth, the thread service and the database are supplied by the test.
 * The database service is created once and handed to the routes by value, so the ownership row the
 * test seeds is the row the route reads.
 */
const executorHandler = (env: TestEnv, options: { readonly withBotDatabase: boolean }) =>
  Effect.gen(function* () {
    const identity = Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make(EXECUTOR)),
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make(EXECUTOR),
          label: "B",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "test",
          capabilities: {},
        } as never),
      }),
    );

    yield* (yield* FileSystem.FileSystem).makeDirectory(env.stateDir, { recursive: true });
    // Built and kept open for the whole test: the routes and the seed must share one connection,
    // and a layer scope that ended would close it (spec's server keeps it for the process).
    const databaseBuilt = yield* Layer.build(
      BotPersistence.layerBotDatabaseFromSqlClient({
        stateDir: env.stateDir,
        dbPath: `${env.stateDir}/route-bots.sqlite`,
        migrations: BotSchema.BOT_FULL_MIGRATIONS,
      }).pipe(
        Layer.provide(NodeSqliteClient.layer({ filename: `${env.stateDir}/route-bots.sqlite` })),
        Layer.provide(NodeServices.layer),
      ),
    ).pipe(Effect.orDie);
    const databaseService = options.withBotDatabase
      ? yield* Effect.gen(function* () {
          const svc = yield* BotPersistence.BotDatabase;
          yield* svc.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  INSERT INTO bot_thread_control (
                    environment_id, thread_id, state, bot_id, binding_id, control_version,
                    updated_at
                  ) VALUES (
                    ${EXECUTOR}, ${THREAD}, 'bot_managed', ${BOT}, 'binding-roundtrip', 1,
                    '2026-01-01T00:00:00.000Z'
                  )
                `,
            ),
          );
          return svc;
        }).pipe(Effect.provide(databaseBuilt), Effect.orDie)
      : undefined;

    const receipts = {
      insertIfAbsent: () => Effect.succeed(false),
      upsert: () => Effect.void,
      getByCommandId: (commandId: CommandId) =>
        Effect.succeed(
          String(commandId) === COMMAND
            ? Option.some({
                commandId: CommandId.make(COMMAND),
                threadId: ThreadId.make(THREAD),
                commandType: "message.dispatch",
                acceptedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS),
                resultSequence: 0,
                status: "accepted" as const,
                error: null,
              })
            : Option.none(),
        ),
      getProjectByCommandId: () => Effect.succeedNone,
    } as unknown as CommandReceiptStore.CommandReceiptStoreV2Shape;
    const base = Layer.mergeAll(
      Layer.succeed(CommandReceiptStore.CommandReceiptStoreV2, receipts),
      Layer.succeed(EnvironmentAuth.EnvironmentAuth, authFor(HOME)),
      Layer.succeed(ThreadManagementService.ThreadManagementService, threadManagement),
      identity,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-roundtrip-" }),
      ServerSettings.layerTest(),
      ProviderInstanceRegistry.layerEmpty,
      ...(databaseService === undefined
        ? []
        : [Layer.succeed(BotPersistence.BotDatabase, databaseService)]),
    ).pipe(Layer.provideMerge(NodeServices.layer));

    const layer = BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(base));
    const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });
    return { handler, dispose };
  });

/** `toWebHandler` answers with a promise here; the type it advertises also covers an Effect. */
type WebHandler = (request: Request) => unknown;

const fetcher =
  (handler: WebHandler) =>
  (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, {
      method: init?.method ?? "POST",
      headers: {
        ...(init?.headers as Record<string, string> | undefined),
        // The executor admits this bearer as H's peer link.
        authorization: `Bearer ${HOME}`,
      },
      body: init?.body ?? null,
    });
    return handler(request) as Promise<Response>;
  };

const envelope = (input: { readonly purpose: "run-status" | "interrupt-run" }) =>
  BotSwitchRequest.makeBotSwitchRequest({
    purpose: input.purpose,
    issuer: HOME,
    targetMachineId: EXECUTOR,
    botId: BOT,
    epoch: EPOCH,
    switchId: SWITCH,
    expiresAt: FAR_FUTURE,
    commandId: COMMAND,
    threadId: THREAD,
    runId: "run-roundtrip",
  });

it.effect("H pulls one execution from B, and the two machines have different ids", () =>
  withEnv((env) =>
    Effect.gen(function* () {
      const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: true });
      const status = yield* BotCoordinatorSwitch.readRemoteRunStatus(
        {
          url: "http://executor.test",
          request: envelope({ purpose: "run-status" }),
          fetchImpl: fetcher((request) => handler(request)),
        },
        {
          botId: BOT,
          commandId: COMMAND,
          threadId: THREAD,
          runId: "run-roundtrip",
          userMessageId: "u-roundtrip",
          issuer: HOME,
          expectedEpoch: EPOCH,
        },
      );
      yield* Effect.promise(() => dispose());

      // H ≠ B: H's own id must never stand in for the target's.
      assert.notEqual(HOME, EXECUTOR);
      assert.equal(status.state, "readable");
      if (status.state !== "readable") return;
      // Only the named execution's chain, never the unrelated turn in the same thread.
      assert.deepStrictEqual(status.runs.map((run) => run.id).sort(), [
        "run-roundtrip",
        "run-roundtrip-2",
      ]);
      assert.deepStrictEqual(
        status.messages.map((message) => message.id),
        ["u-roundtrip", "a-roundtrip", "a-roundtrip-2"],
      );
      // A native instant travels as ISO, never as `DateTime.Utc(...)`; the caller parses it back.
      const completed = status.runs.find((run) => run.id === "run-roundtrip-2");
      assert.equal(Date.parse(completed?.completedAt ?? ""), COMPLETED_AT_MILLIS);
      assert.equal(Date.parse(completed?.startedAt ?? ""), COMPLETED_AT_MILLIS - 1_000);
      assert.equal(Date.parse(completed?.requestedAt ?? ""), COMPLETED_AT_MILLIS - 2_000);
    }),
  ),
);

it.effect("a caller that never recorded the run id still reads only its own execution", () =>
  withEnv((env) =>
    Effect.gen(function* () {
      const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: true });
      const status = yield* BotCoordinatorSwitch.readRemoteRunStatus(
        {
          url: "http://executor.test",
          request: BotSwitchRequest.makeBotSwitchRequest({
            purpose: "run-status",
            issuer: HOME,
            targetMachineId: EXECUTOR,
            botId: BOT,
            epoch: EPOCH,
            switchId: SWITCH,
            expiresAt: FAR_FUTURE,
            commandId: COMMAND,
            threadId: THREAD,
          }),
          fetchImpl: fetcher((request) => handler(request)),
        },
        {
          botId: BOT,
          commandId: COMMAND,
          threadId: THREAD,
          userMessageId: "u-roundtrip",
          issuer: HOME,
          expectedEpoch: EPOCH,
        },
      );
      yield* Effect.promise(() => dispose());
      assert.equal(status.state, "readable");
      if (status.state !== "readable") return;
      // Anchored on the execution's user message: the unrelated turn is never included.
      assert.deepStrictEqual(status.runs.map((run) => run.id).sort(), [
        "run-roundtrip",
        "run-roundtrip-2",
      ]);
      assert.deepStrictEqual(
        status.messages.map((message) => message.id),
        ["u-roundtrip", "a-roundtrip", "a-roundtrip-2"],
      );
    }),
  ),
);

it.effect("the same round trip refuses a body that disagrees with the envelope it carries", () =>
  withEnv((env) =>
    Effect.gen(function* () {
      const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: true });
      const fetchImpl = fetcher((request) => handler(request));
      const request = envelope({ purpose: "run-status" });
      const agreeing = yield* BotCoordinatorSwitch.readRemoteRunStatus(
        { url: "http://executor.test", request, fetchImpl },
        { botId: BOT, commandId: COMMAND, threadId: THREAD, runId: "run-roundtrip", issuer: HOME },
      );
      assert.equal(agreeing.state, "readable");

      // The client derives the body's target fields from the envelope, so a call naming another
      // thread is refused by the receiver rather than answered with that thread.
      const tampered = yield* Effect.flip(
        BotCoordinatorSwitch.readRemoteRunStatus(
          { url: "http://executor.test", request, fetchImpl },
          {
            botId: BOT,
            commandId: COMMAND,
            threadId: "thread-other",
            runId: "run-roundtrip",
            issuer: HOME,
          },
        ),
      );
      yield* Effect.promise(() => dispose());
      assert.equal(tampered._tag, "BotSwitchPeerError");
      if (tampered._tag !== "BotSwitchPeerError") return;
      assert.equal(tampered.code, "request_scope_mismatch");
    }),
  ),
);

it.effect("an interrupt round trip stops the named run, once per run id", () =>
  withEnv((env) =>
    Effect.gen(function* () {
      interrupts.length = 0;
      const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: true });
      const result = yield* BotCoordinatorSwitch.interruptRemoteRun(
        {
          url: "http://executor.test",
          request: envelope({ purpose: "interrupt-run" }),
          fetchImpl: fetcher((request) => handler(request)),
        },
        {
          botId: BOT,
          commandId: COMMAND,
          threadId: THREAD,
          runId: "run-roundtrip",
          reason: "H stopped waiting",
          issuer: HOME,
        },
      );
      yield* Effect.promise(() => dispose());
      assert.equal(result.state, "interrupted");
      // The command id comes from the run, so a repeat cannot interrupt twice.
      assert.deepStrictEqual(interrupts, [
        { runId: "run-roundtrip", commandId: "bot-interrupt:run-roundtrip" },
      ]);
    }),
  ),
);

it.effect("a run-scoped route fails closed when it cannot prove which bot owns a thread", () =>
  withEnv((env) =>
    Effect.gen(function* () {
      // No bot database on this machine: the ownership check cannot run, so the route must refuse
      // rather than fall open to a caller-supplied thread id.
      interrupts.length = 0;
      const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: false });
      const refused = yield* Effect.flip(
        BotCoordinatorSwitch.readRemoteRunStatus(
          {
            url: "http://executor.test",
            request: envelope({ purpose: "run-status" }),
            fetchImpl: fetcher((request) => handler(request)),
          },
          {
            botId: BOT,
            commandId: COMMAND,
            threadId: THREAD,
            runId: "run-roundtrip",
            issuer: HOME,
          },
        ),
      );
      const refusedInterrupt = yield* Effect.flip(
        BotCoordinatorSwitch.interruptRemoteRun(
          {
            url: "http://executor.test",
            request: envelope({ purpose: "interrupt-run" }),
            fetchImpl: fetcher((request) => handler(request)),
          },
          {
            botId: BOT,
            commandId: COMMAND,
            threadId: THREAD,
            runId: "run-roundtrip",
            reason: "H stopped waiting",
            issuer: HOME,
          },
        ),
      );
      yield* Effect.promise(() => dispose());
      for (const outcome of [refused, refusedInterrupt]) {
        assert.equal(outcome._tag, "BotSwitchPeerError");
        if (outcome._tag !== "BotSwitchPeerError") continue;
        assert.equal(outcome.code, "ownership_unavailable");
      }
      assert.deepStrictEqual(interrupts, []);
    }),
  ),
);

it.effect(
  "a command id alone resolves the accepted thread, and an absent receipt says not executed",
  () =>
    withEnv((env) =>
      Effect.gen(function* () {
        const { handler, dispose } = yield* executorHandler(env, { withBotDatabase: true });
        const fetchImpl = fetcher((request) => handler(request));
        const requestFor = (commandId: string) =>
          BotSwitchRequest.makeBotSwitchRequest({
            purpose: "run-status",
            issuer: HOME,
            targetMachineId: EXECUTOR,
            botId: BOT,
            epoch: EPOCH,
            switchId: SWITCH,
            expiresAt: FAR_FUTURE,
            commandId,
          });
        const readable = yield* BotCoordinatorSwitch.readRemoteRunStatus(
          {
            url: "http://executor.test",
            request: requestFor(COMMAND),
            fetchImpl,
          },
          {
            botId: BOT,
            commandId: COMMAND,
            userMessageId: "u-roundtrip",
            issuer: HOME,
            expectedEpoch: EPOCH,
          },
        );
        assert.equal(readable.state, "readable");
        if (readable.state !== "readable") return;
        assert.equal(readable.threadId, THREAD);
        assert.deepStrictEqual(readable.runs.map((run) => run.id).sort(), [
          "run-roundtrip",
          "run-roundtrip-2",
        ]);

        const missing = yield* BotCoordinatorSwitch.readRemoteRunStatus(
          {
            url: "http://executor.test",
            request: requestFor("bot-look-around:never-accepted"),
            fetchImpl,
          },
          {
            botId: BOT,
            commandId: "bot-look-around:never-accepted",
            issuer: HOME,
            expectedEpoch: EPOCH,
          },
        );
        yield* Effect.promise(() => dispose());
        assert.equal(missing.state, "not_executed");
      }),
    ),
);

// Keeps the context import meaningful if the harness is extended to capture services.
void Context;
