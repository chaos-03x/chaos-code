import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as Coordinator from "./BotCoordinatorSwitch.ts";
import * as Home from "./BotHomeSnapshot.ts";

interface SwitchEnv {
  readonly root: string;
  readonly dbPath: string;
  readonly blobDir: string;
}

const appLayer = (env: SwitchEnv, options?: Coordinator.BotCoordinatorSwitchOptions) =>
  Layer.mergeAll(Home.layer(env.blobDir), Coordinator.layerWithOptions(options)).pipe(
    Layer.provide(NodeSqliteClient.layer({ filename: env.dbPath })),
    Layer.provide(NodeServices.layer),
  );

const withSwitch = <A, E>(
  use: (
    env: SwitchEnv,
  ) => Effect.Effect<
    A,
    E,
    Home.BotHomeSnapshot | Coordinator.BotCoordinatorSwitch | FileSystem.FileSystem | Path.Path
  >,
  options?: Coordinator.BotCoordinatorSwitchOptions,
): Effect.Effect<A, E | PlatformError.PlatformError | SqlError.SqlError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-coordinator-" });
    const env: SwitchEnv = {
      root,
      dbPath: path.join(root, "bots.sqlite"),
      blobDir: path.join(root, "home-blobs"),
    };
    return yield* use(env).pipe(
      Effect.provide(appLayer(env, options)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const runSql = <A, E>(
  filename: string,
  use: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.Effect<A, E | SqlError.SqlError> =>
  use.pipe(Effect.provide(Layer.fresh(NodeSqliteClient.layer({ filename }))));

const probeChecks = (
  overrides: Partial<Coordinator.PreflightChecks> = {},
): Coordinator.PreflightChecks => ({
  connected: true,
  modelAvailable: true,
  repoMapped: true,
  requiredTools: [],
  availableTools: [],
  authValid: true,
  unresolvedHomeConflicts: [],
  ...overrides,
});

const makeTransport = (
  env: SwitchEnv,
  transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput>,
  overrides?: {
    readonly probeTarget?: Coordinator.BotSwitchPeerTransport["probeTarget"];
    readonly supportsMachine?: Coordinator.BotSwitchPeerTransport["supportsMachine"];
    readonly demoteSourceSchedules?: Coordinator.BotSwitchPeerTransport["demoteSourceSchedules"];
  },
): Coordinator.BotSwitchPeerTransport => ({
  probeTarget:
    overrides?.probeTarget ??
    ((input) =>
      input.targetMachineId === "machine-A"
        ? Effect.fail(
            new Coordinator.BotSwitchPeerError({
              machineId: "machine-A",
              operation: "probeTarget",
              reason: "Request failed: connect ECONNREFUSED 127.0.0.1:43123",
            }),
          )
        : Effect.succeed(
            probeChecks({
              requiredTools: [...(input.requiredTools ?? [])],
              availableTools: [...(input.requiredTools ?? [])],
            }),
          )),
  ...(overrides?.supportsMachine === undefined
    ? {}
    : { supportsMachine: overrides.supportsMachine }),
  transferSnapshotAndMaterialize: (input) =>
    Effect.sync(() => {
      transfers.push(input);
      return {
        snapshotDigest: input.manifest.manifestDigest,
        materializedDir: `${env.root}/materialized`,
        verifiedFiles: input.manifest.files.length,
      };
    }),
  commitSnapshotActivation: (input) =>
    Effect.succeed({
      activated: true as const,
      snapshotDigest: input.snapshotDigest,
      materializedDir: `${env.root}/materialized`,
      verifiedFiles: 3,
      leaseExpiresAt: 4_102_444_800_000,
      ready: true,
      activeSessionBindings: 1,
    }),
  abortSnapshotActivation: () =>
    Effect.succeed({ aborted: true as const, clearedCoordinator: false }),
  demoteSourceSchedules:
    overrides?.demoteSourceSchedules ?? (() => Effect.succeed({ demoted: false })),
  restoreSourceSchedules: () => Effect.void,
});

it.effect("moveBot transfers persisted model preferences and omits absent legacy values", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const home = yield* Home.BotHomeSnapshot;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      const now = "2026-01-01T00:00:00.000Z";
      yield* coordinator.registerCoordinator("bot-prefs", "machine-A");
      yield* coordinator.registerCoordinator("bot-legacy", "machine-A");
      yield* home.syncFile("bot-prefs", "SOUL.md", "# Soul\n");
      yield* home.syncFile("bot-legacy", "SOUL.md", "# Legacy\n");
      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE IF NOT EXISTS bots (
              bot_id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              active_epoch INTEGER NOT NULL DEFAULT 1,
              template_id TEXT,
              mascot TEXT,
              project_bindings_json TEXT NOT NULL DEFAULT '[]',
              model_preferences_json TEXT,
              status TEXT NOT NULL DEFAULT 'active'
            )
          `;
          yield* sql`
            CREATE TABLE IF NOT EXISTS chats (
              chat_id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL,
              kind TEXT NOT NULL,
              title TEXT,
              status TEXT NOT NULL DEFAULT 'open',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
          `;
          yield* sql`
            CREATE TABLE IF NOT EXISTS waits (
              wait_id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL,
              chat_id TEXT,
              item_id TEXT,
              kind TEXT NOT NULL DEFAULT 'event',
              reason TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'active',
              due_at TEXT,
              metadata_json TEXT NOT NULL DEFAULT '{}',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
          `;
          const modelPreferences = {
            botDefaultModelSelection: null,
            workerDefaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5-codex",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          };
          yield* sql`
            INSERT INTO bots (
              bot_id, name, created_at, updated_at, project_bindings_json,
              model_preferences_json, status
            ) VALUES (
              'bot-prefs', 'Prefs Bot', ${now}, ${now}, '[]', ${JSON.stringify(modelPreferences)},
              'active'
            )
          `;
          yield* sql`
            INSERT INTO bots (
              bot_id, name, created_at, updated_at, project_bindings_json,
              model_preferences_json, status
            ) VALUES (
              'bot-legacy', 'Legacy Bot', ${now}, ${now}, '[]', NULL, 'active'
            )
          `;
        }),
      );

      const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
      const transport = makeTransport(env, transfers);
      yield* coordinator.moveBot({
        botId: "bot-prefs",
        targetMachineId: "machine-B",
        switchId: "switch-prefs-move",
        expectedEpoch: 1,
        peerTransport: transport,
        homeSnapshot: home,
      });
      assert.lengthOf(transfers, 1);
      assert.deepStrictEqual(transfers[0]?.botProfile?.modelPreferences, {
        botDefaultModelSelection: null,
        workerDefaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      });

      yield* coordinator.moveBot({
        botId: "bot-legacy",
        targetMachineId: "machine-B",
        switchId: "switch-legacy-move",
        expectedEpoch: 1,
        peerTransport: transport,
        homeSnapshot: home,
      });
      assert.lengthOf(transfers, 2);
      assert.isFalse(Object.hasOwn(transfers[1]?.botProfile ?? {}, "modelPreferences"));
    }),
  ),
);

const passingProbe = (overrides: Partial<Coordinator.PreflightProbe> = {}) => ({
  connected: true,
  modelAvailable: true,
  repoMapped: true,
  requiredTools: [],
  availableTools: [],
  authValid: true,
  ...overrides,
});

it.effect(
  "preflight reports source reachability, Home reachability, last confirmation and source facts",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-facts", "machine-A", { initialEpoch: 1 });
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              CREATE TABLE bot_workers (
                worker_id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                worker_environment_id TEXT NOT NULL,
                worker_thread_id TEXT NOT NULL,
                target_environment_id TEXT NOT NULL DEFAULT '',
                item_id TEXT,
                dispatch_status TEXT NOT NULL DEFAULT 'launched',
                updated_at TEXT NOT NULL
              )
            `;
            yield* sql`
              CREATE TABLE bot_outbox_actions (
                action_id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                target_environment_id TEXT NOT NULL,
                command_type TEXT NOT NULL,
                command_id TEXT,
                bot_epoch INTEGER NOT NULL,
                status TEXT NOT NULL,
                updated_at TEXT NOT NULL
              )
            `;
            yield* sql`
              UPDATE bot_coordinator_state
              SET updated_at = '2026-01-02T03:04:05.000Z'
              WHERE bot_id = 'bot-facts'
            `;
            yield* sql`
              INSERT INTO bot_workers (
                worker_id, bot_id, worker_environment_id, worker_thread_id,
                target_environment_id, item_id, dispatch_status, updated_at
              ) VALUES (
                'worker-a', 'bot-facts', 'machine-A', 'thread-a', 'machine-A',
                'item-1', 'launched', '2026-01-02T00:00:00.000Z'
              )
            `;
            yield* sql`
              INSERT INTO bot_workers (
                worker_id, bot_id, worker_environment_id, worker_thread_id,
                target_environment_id, item_id, dispatch_status, updated_at
              ) VALUES (
                'worker-other', 'bot-facts', 'machine-C', 'thread-c', 'machine-C',
                'item-2', 'launched', '2026-01-02T00:00:00.000Z'
              )
            `;
            yield* sql`
              INSERT INTO bot_outbox_actions (
                action_id, bot_id, target_environment_id, command_type, command_id,
                bot_epoch, status, updated_at
              ) VALUES (
                'outbox-unknown', 'bot-facts', 'machine-A', 'thread.send', 'command-original',
                1, 'frozen_unknown', '2026-01-02T00:00:00.000Z'
              )
            `;
          }),
        );
        yield* coordinator.recordInflightAction(
          "bot-facts",
          "inflight-1",
          "machine-A",
          1,
          "send chat reply",
        );
        const report = yield* coordinator.preflight(
          "bot-facts",
          "machine-B",
          passingProbe({
            sourceReachability: "unreachable",
            homeReachable: true,
          }),
        );
        assert.equal(report.sourceReachability, "unreachable");
        assert.equal(report.homeReachable, true);
        assert.equal(report.lastConfirmedAt, "2026-01-02T03:04:05.000Z");
        assert.deepStrictEqual(
          report.unresolvedActions.map((action) => [action.actionId, action.source, action.status]),
          [
            ["inflight-1", "inflight", "unknown"],
            ["outbox-unknown", "outbox", "frozen_unknown"],
          ],
        );
        assert.equal(report.unresolvedActions[1]?.commandId, "command-original");
        assert.deepStrictEqual(
          report.sourceBoundWorkers.map((worker) => worker.workerId),
          ["worker-a"],
        );

        const homeOffline = yield* coordinator
          .preflight(
            "bot-facts",
            "machine-B",
            passingProbe({ homeReachable: false, sourceReachability: "unknown" }),
          )
          .pipe(Effect.flip);
        assert.equal(homeOffline._tag, "BotPreflightFailedError");
        if (homeOffline._tag === "BotPreflightFailedError") {
          assert.include(homeOffline.failures, "home_unreachable");
        }
      }),
    ),
);

it.effect(
  "sourceOffline moveBot reuses a stable switchId, replays ready results and reconciles committed switches",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* home.syncFile("bot-stable", "SOUL.md", "# Soul\n");
        yield* coordinator.registerCoordinator("bot-stable", "machine-A", { initialEpoch: 1 });
        const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
        const transport = makeTransport(env, transfers);
        const input = {
          botId: "bot-stable",
          targetMachineId: "machine-B",
          switchId: "switch-stable-offline",
          expectedEpoch: 1,
          sourceOffline: true,
          clientRequestId: "move-stable-offline",
          peerTransport: transport,
          homeSnapshot: home,
        } as const;
        const first = yield* coordinator.moveBot(input);
        assert.isFalse(first.replayed);
        assert.equal(first.state.activeMachineId, "machine-B");
        assert.equal(first.state.activeEpoch, 2);
        assert.lengthOf(transfers, 1);

        const replay = yield* coordinator.moveBot(input);
        assert.isTrue(replay.replayed);
        assert.equal(replay.switchId, "switch-stable-offline");
        assert.equal(replay.state.activeEpoch, 2);
        assert.lengthOf(transfers, 1, "a same-switch replay never transfers again");

        // A crash after commit leaves the switch committed and the coordinator recovering.
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_switch_log
              SET status = 'committed', snapshot_digest = NULL, result_json = NULL
              WHERE switch_id = 'switch-stable-offline'
            `;
            yield* sql`
              UPDATE bot_coordinator_state
              SET status = 'recovering',
                active_machine_id = 'machine-B',
                active_epoch = 2,
                pending_switch_id = 'switch-stable-offline'
              WHERE bot_id = 'bot-stable'
            `;
          }),
        );
        const reconciled = yield* coordinator.moveBot(input);
        assert.isTrue(reconciled.replayed);
        assert.equal(reconciled.newEpoch, 2);
        assert.equal(reconciled.state.status, "active");
        assert.equal(reconciled.state.activeMachineId, "machine-B");

        // A terminal failed switch with the same stable id opens a fresh attempt instead of sticking.
        yield* coordinator.registerCoordinator("bot-retry", "machine-A", { initialEpoch: 1 });
        yield* home.syncFile("bot-retry", "SOUL.md", "# Retry\n");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              INSERT INTO bot_switch_log (
                switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
                source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
                created_at, updated_at
              ) VALUES (
                'switch-retry-terminal', 'bot-retry', 'machine-A', 'machine-B', 1, NULL,
                1, 'failed', '[]', NULL, NULL, '2026-01-01T00:00:00.000Z',
                '2026-01-01T00:00:00.000Z'
              )
            `;
          }),
        );
        const retried = yield* coordinator.moveBot({
          botId: "bot-retry",
          targetMachineId: "machine-B",
          switchId: "switch-retry-terminal",
          expectedEpoch: 1,
          sourceOffline: true,
          peerTransport: transport,
          homeSnapshot: home,
        });
        assert.isFalse(retried.replayed);
        assert.equal(retried.switchId, "switch-retry-terminal");
        assert.equal(retried.state.activeMachineId, "machine-B");
      }),
    ),
);

it.effect("non-Home moveBot succeeds only when Home reachability is explicitly confirmed", () =>
  withSwitch(
    (env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* home.syncFile("bot-relayed", "SOUL.md", "# Relayed\n");
        yield* coordinator.registerCoordinator("bot-relayed", "machine-B");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
                UPDATE bot_coordinator_state
                SET home_machine_id = 'machine-H'
                WHERE bot_id = 'bot-relayed'
              `;
          }),
        );
        const transport = makeTransport(env, []);

        const omitted = yield* coordinator
          .moveBot({
            botId: "bot-relayed",
            targetMachineId: "machine-C",
            switchId: "switch-relayed-omitted",
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(omitted._tag, "BotPreflightFailedError");
        if (omitted._tag === "BotPreflightFailedError") {
          assert.include(omitted.failures, "home_unreachable");
        }

        const unreachable = yield* coordinator
          .moveBot({
            botId: "bot-relayed",
            targetMachineId: "machine-C",
            switchId: "switch-relayed-false",
            homeReachable: false,
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(unreachable._tag, "BotPreflightFailedError");
        if (unreachable._tag === "BotPreflightFailedError") {
          assert.include(unreachable.failures, "home_unreachable");
        }

        const moved = yield* coordinator.moveBot({
          botId: "bot-relayed",
          targetMachineId: "machine-C",
          switchId: "switch-relayed-reachable",
          homeReachable: true,
          peerTransport: transport,
          homeSnapshot: home,
        });
        assert.equal(moved.state.activeMachineId, "machine-C");
        assert.equal(moved.preflight.homeReachable, true);
      }),
    { localMachineId: "machine-B" },
  ),
);

it.effect(
  "sourceOffline moveBot refuses when the source recovers, then switches online cleanly",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* home.syncFile("bot-recover", "SOUL.md", "# Recover\n");
        yield* coordinator.registerCoordinator("bot-recover", "machine-A", { initialEpoch: 1 });
        yield* coordinator.preflight(
          "bot-recover",
          "machine-B",
          passingProbe({ sourceReachability: "unreachable", homeReachable: true }),
        );
        const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
        const demoted: Array<string> = [];
        const transport = makeTransport(env, transfers, {
          probeTarget: (input) =>
            Effect.succeed(
              probeChecks({
                requiredTools: [...(input.requiredTools ?? [])],
                availableTools: [...(input.requiredTools ?? [])],
              }),
            ),
          demoteSourceSchedules: (input) =>
            Effect.sync(() => {
              demoted.push(input.machineId);
              return { demoted: true };
            }),
        });

        const refused = yield* coordinator
          .moveBot({
            botId: "bot-recover",
            targetMachineId: "machine-B",
            switchId: "switch-recover-offline",
            expectedEpoch: 1,
            sourceOffline: true,
            clientRequestId: "move-recover",
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "BotSwitchConflictError");
        if (refused._tag === "BotSwitchConflictError") {
          assert.include(refused.reason, "source_reachable");
        }
        const afterRefusal = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-recover"),
        );
        assert.equal(afterRefusal.activeMachineId, "machine-A");
        assert.equal(afterRefusal.activeEpoch, 1);
        assert.equal(afterRefusal.status, "active");
        assert.isNull(afterRefusal.pendingSwitchId);
        assert.lengthOf(transfers, 0);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-recover-offline")));

        const moved = yield* coordinator.moveBot({
          botId: "bot-recover",
          targetMachineId: "machine-B",
          switchId: "switch-recover-offline",
          expectedEpoch: 1,
          sourceOffline: false,
          clientRequestId: "move-recover",
          peerTransport: transport,
          homeSnapshot: home,
        });
        assert.isFalse(moved.replayed);
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.equal(moved.state.activeEpoch, 2);
        assert.deepStrictEqual(demoted, ["machine-A"]);
        assert.lengthOf(transfers, 1);
      }),
    ),
);

it.effect(
  "sourceOffline moveBot refuses when the caller or a live probe still reaches the source",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* home.syncFile("bot-client-only", "SOUL.md", "# Client only\n");
        yield* coordinator.registerCoordinator("bot-client-only", "machine-A", {
          initialEpoch: 1,
        });
        const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
        const transport = makeTransport(env, transfers, {
          probeTarget: (input) =>
            Effect.succeed(
              probeChecks({
                requiredTools: [...(input.requiredTools ?? [])],
                availableTools: [...(input.requiredTools ?? [])],
              }),
            ),
        });

        const fromCaller = yield* coordinator
          .moveBot({
            botId: "bot-client-only",
            targetMachineId: "machine-B",
            switchId: "switch-client-only-caller",
            expectedEpoch: 1,
            sourceOffline: true,
            sourceReachability: "reachable",
            clientRequestId: "move-client-only-caller",
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(fromCaller._tag, "BotSwitchConflictError");
        if (fromCaller._tag === "BotSwitchConflictError") {
          assert.include(fromCaller.reason, "source_reachable");
        }

        const fromProbe = yield* coordinator
          .moveBot({
            botId: "bot-client-only",
            targetMachineId: "machine-B",
            switchId: "switch-client-only-probe",
            expectedEpoch: 1,
            sourceOffline: true,
            clientRequestId: "move-client-only-probe",
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(fromProbe._tag, "BotSwitchConflictError");
        if (fromProbe._tag === "BotSwitchConflictError") {
          assert.include(fromProbe.reason, "source_reachable");
        }

        const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-client-only"));
        assert.equal(state.activeMachineId, "machine-A");
        assert.equal(state.activeEpoch, 1);
        assert.equal(state.status, "active");
        assert.isNull(state.pendingSwitchId);
        assert.lengthOf(transfers, 0);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-client-only-caller")));
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-client-only-probe")));
      }),
    ),
);

it.effect(
  "sourceOffline moveBot rejects auth failures and unknown reachability instead of treating them as offline",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const setupBot = (botId: string) =>
          Effect.gen(function* () {
            yield* home.syncFile(botId, "SOUL.md", `# ${botId}\n`);
            yield* coordinator.registerCoordinator(botId, "machine-A", { initialEpoch: 1 });
          });

        yield* setupBot("bot-auth-401");
        const unauthorizedTransport = makeTransport(env, [], {
          probeTarget: (input) =>
            input.targetMachineId === "machine-A"
              ? Effect.fail(
                  new Coordinator.BotSwitchPeerError({
                    machineId: "machine-A",
                    operation: "probeTarget",
                    reason: 'Target answered HTTP 401: {"error":"unauthorized"}',
                    code: "unauthorized",
                  }),
                )
              : Effect.succeed(probeChecks()),
        });
        const unauthorized = yield* coordinator
          .moveBot({
            botId: "bot-auth-401",
            targetMachineId: "machine-B",
            switchId: "switch-auth-401",
            expectedEpoch: 1,
            sourceOffline: true,
            clientRequestId: "move-auth-401",
            peerTransport: unauthorizedTransport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(unauthorized._tag, "BotSwitchConflictError");
        if (unauthorized._tag === "BotSwitchConflictError") {
          assert.include(unauthorized.reason, "source_reachability_uncertain");
        }

        yield* setupBot("bot-invalid-auth");
        const invalidAuthTransport = makeTransport(env, [], {
          probeTarget: (input) =>
            Effect.succeed(
              probeChecks(input.targetMachineId === "machine-A" ? { authValid: false } : {}),
            ),
        });
        const invalidAuth = yield* coordinator
          .moveBot({
            botId: "bot-invalid-auth",
            targetMachineId: "machine-B",
            switchId: "switch-invalid-auth",
            expectedEpoch: 1,
            sourceOffline: true,
            clientRequestId: "move-invalid-auth",
            peerTransport: invalidAuthTransport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(invalidAuth._tag, "BotSwitchConflictError");
        if (invalidAuth._tag === "BotSwitchConflictError") {
          assert.include(invalidAuth.reason, "source_auth_failed");
        }

        yield* setupBot("bot-unknown-link");
        const missingLinkTransport = makeTransport(env, [], {
          probeTarget: (input) =>
            input.targetMachineId === "machine-A"
              ? Effect.fail(
                  new Coordinator.BotSwitchPeerError({
                    machineId: "machine-A",
                    operation: "probeTarget",
                    reason: "No usable peer link: peer link not found",
                  }),
                )
              : Effect.succeed(probeChecks()),
        });
        const unknownLink = yield* coordinator
          .moveBot({
            botId: "bot-unknown-link",
            targetMachineId: "machine-B",
            switchId: "switch-unknown-link",
            expectedEpoch: 1,
            sourceOffline: true,
            sourceReachability: "unknown",
            clientRequestId: "move-unknown-link",
            peerTransport: missingLinkTransport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(unknownLink._tag, "BotSwitchConflictError");
        if (unknownLink._tag === "BotSwitchConflictError") {
          assert.include(unknownLink.reason, "source_reachability_uncertain");
        }

        yield* setupBot("bot-unknown-no-probe");
        const noProbeTransport = makeTransport(env, [], {
          supportsMachine: (machineId) => machineId !== "machine-A",
          probeTarget: () => Effect.succeed(probeChecks()),
        });
        const unknownNoProbe = yield* coordinator
          .moveBot({
            botId: "bot-unknown-no-probe",
            targetMachineId: "machine-B",
            switchId: "switch-unknown-no-probe",
            expectedEpoch: 1,
            sourceOffline: true,
            sourceReachability: "unknown",
            clientRequestId: "move-unknown-no-probe",
            peerTransport: noProbeTransport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(unknownNoProbe._tag, "BotSwitchConflictError");
        if (unknownNoProbe._tag === "BotSwitchConflictError") {
          assert.include(unknownNoProbe.reason, "source_reachability_uncertain");
        }

        for (const [botId, switchId] of [
          ["bot-auth-401", "switch-auth-401"],
          ["bot-invalid-auth", "switch-invalid-auth"],
          ["bot-unknown-link", "switch-unknown-link"],
          ["bot-unknown-no-probe", "switch-unknown-no-probe"],
        ] as const) {
          const state = Option.getOrThrow(yield* coordinator.getCoordinatorState(botId));
          assert.equal(state.activeMachineId, "machine-A");
          assert.equal(state.activeEpoch, 1);
          assert.equal(state.status, "active");
          assert.isNull(state.pendingSwitchId);
          assert.isTrue(Option.isNone(yield* coordinator.getSwitch(switchId)));
        }
      }),
    ),
);

it.effect(
  "sourceOffline moveBot classifies connectivity before auth and fails closed on transient or unknown probes",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const setupBot = (botId: string) =>
          Effect.gen(function* () {
            yield* home.syncFile(botId, "SOUL.md", `# ${botId}\n`);
            yield* coordinator.registerCoordinator(botId, "machine-A", { initialEpoch: 1 });
          });
        const failingSourceProbe =
          (reason: string, code?: string): Coordinator.BotSwitchPeerTransport["probeTarget"] =>
          (input) =>
            input.targetMachineId === "machine-A"
              ? Effect.fail(
                  new Coordinator.BotSwitchPeerError({
                    machineId: "machine-A",
                    operation: "probeTarget",
                    reason,
                    ...(code === undefined ? {} : { code }),
                  }),
                )
              : Effect.succeed(probeChecks());

        // A refused port whose digits contain 401 (127.0.0.1:40123) is connectivity, never auth.
        yield* setupBot("bot-econnrefused-401");
        const movedWith401Port = yield* coordinator.moveBot({
          botId: "bot-econnrefused-401",
          targetMachineId: "machine-B",
          switchId: "switch-econnrefused-401",
          expectedEpoch: 1,
          sourceOffline: true,
          sourceReachability: "unknown",
          clientRequestId: "move-econnrefused-401",
          peerTransport: makeTransport(env, [], {
            probeTarget: failingSourceProbe("Request failed: connect ECONNREFUSED 127.0.0.1:40123"),
          }),
          homeSnapshot: home,
        });
        assert.isFalse(movedWith401Port.replayed);
        assert.equal(movedWith401Port.state.activeMachineId, "machine-B");
        assert.equal(movedWith401Port.state.activeEpoch, 2);

        yield* setupBot("bot-authority-econnrefused");
        const movedWithAuthorityText = yield* coordinator.moveBot({
          botId: "bot-authority-econnrefused",
          targetMachineId: "machine-B",
          switchId: "switch-authority-econnrefused",
          expectedEpoch: 1,
          sourceOffline: true,
          clientRequestId: "move-authority-econnrefused",
          peerTransport: makeTransport(env, [], {
            probeTarget: failingSourceProbe(
              "Request failed: authority gateway connect ECONNREFUSED 127.0.0.1:43123",
            ),
          }),
          homeSnapshot: home,
        });
        assert.isFalse(movedWithAuthorityText.replayed);
        assert.equal(movedWithAuthorityText.state.activeMachineId, "machine-B");
        assert.equal(movedWithAuthorityText.state.activeEpoch, 2);

        yield* setupBot("bot-unknown-transient");
        for (const [label, reason] of [
          ["timeout", "Request failed: The operation was aborted due to timeout"],
          ["http-503", 'Target answered HTTP 503: {"error":"bots_disabled"}'],
        ] as const) {
          const switchId = `switch-unknown-${label}`;
          const refused = yield* coordinator
            .moveBot({
              botId: "bot-unknown-transient",
              targetMachineId: "machine-B",
              switchId,
              expectedEpoch: 1,
              sourceOffline: true,
              sourceReachability: "unknown",
              clientRequestId: `move-unknown-${label}`,
              peerTransport: makeTransport(env, [], {
                probeTarget: failingSourceProbe(reason),
              }),
              homeSnapshot: home,
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "BotSwitchConflictError", label);
          if (refused._tag === "BotSwitchConflictError") {
            assert.include(refused.reason, "source_reachability_uncertain", label);
          }
          const state = Option.getOrThrow(
            yield* coordinator.getCoordinatorState("bot-unknown-transient"),
          );
          assert.equal(state.activeMachineId, "machine-A", label);
          assert.equal(state.activeEpoch, 1, label);
          assert.equal(state.status, "active", label);
          assert.isNull(state.pendingSwitchId, label);
          assert.isTrue(Option.isNone(yield* coordinator.getSwitch(switchId)), label);
        }

        yield* setupBot("bot-undefined-no-probe");
        const noProbeTransport = makeTransport(env, [], {
          supportsMachine: () => false,
          probeTarget: () => Effect.succeed(probeChecks()),
        });
        const undefinedNoProbe = yield* coordinator
          .moveBot({
            botId: "bot-undefined-no-probe",
            targetMachineId: "machine-B",
            switchId: "switch-undefined-no-probe",
            expectedEpoch: 1,
            sourceOffline: true,
            clientRequestId: "move-undefined-no-probe",
            peerTransport: noProbeTransport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(undefinedNoProbe._tag, "BotSwitchConflictError");
        if (undefinedNoProbe._tag === "BotSwitchConflictError") {
          assert.include(undefinedNoProbe.reason, "source_reachability_uncertain");
        }
        const stateAfterNoProbe = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-undefined-no-probe"),
        );
        assert.equal(stateAfterNoProbe.activeMachineId, "machine-A");
        assert.equal(stateAfterNoProbe.activeEpoch, 1);
        assert.equal(stateAfterNoProbe.status, "active");
        assert.isNull(stateAfterNoProbe.pendingSwitchId);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-undefined-no-probe")));
      }),
    ),
);

it.effect(
  "sourceOffline duplicate confirm with the same switchId and clientRequestId replays after the source recovers",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* home.syncFile("bot-replay", "SOUL.md", "# Replay\n");
        yield* coordinator.registerCoordinator("bot-replay", "machine-A", { initialEpoch: 1 });
        const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
        const offlineTransport = makeTransport(env, transfers);
        const input = {
          botId: "bot-replay",
          targetMachineId: "machine-B",
          switchId: "switch-replay-offline",
          expectedEpoch: 1,
          sourceOffline: true,
          clientRequestId: "move-replay-offline",
          homeSnapshot: home,
        } as const;
        const first = yield* coordinator.moveBot({ ...input, peerTransport: offlineTransport });
        assert.isFalse(first.replayed);
        assert.equal(first.newEpoch, 2);
        assert.equal(first.state.activeMachineId, "machine-B");
        assert.lengthOf(transfers, 1);

        let recoveredProbes = 0;
        const recoveredTransport = makeTransport(env, transfers, {
          probeTarget: () =>
            Effect.sync(() => {
              recoveredProbes += 1;
              return probeChecks();
            }),
        });
        const replay = yield* coordinator.moveBot({
          ...input,
          sourceReachability: "reachable",
          peerTransport: recoveredTransport,
        });
        assert.isTrue(replay.replayed);
        assert.equal(replay.switchId, "switch-replay-offline");
        assert.equal(replay.newEpoch, 2);
        assert.equal(replay.state.activeMachineId, "machine-B");
        assert.equal(recoveredProbes, 0);
        assert.lengthOf(transfers, 1);
      }),
    ),
);
