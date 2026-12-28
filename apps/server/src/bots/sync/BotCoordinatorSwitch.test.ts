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

const appLayer = (env: SwitchEnv) =>
  Layer.mergeAll(Home.layer(env.blobDir), Coordinator.layer).pipe(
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
      Effect.provide(appLayer(env)),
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
