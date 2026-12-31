import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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

const makeTransport = (
  env: SwitchEnv,
  transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput>,
): Coordinator.BotSwitchPeerTransport => ({
  probeTarget: () =>
    Effect.succeed({
      connected: true,
      modelAvailable: true,
      repoMapped: true,
      requiredTools: [],
      availableTools: [],
      authValid: true,
      unresolvedHomeConflicts: [],
    } satisfies Coordinator.PreflightChecks),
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
  demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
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
