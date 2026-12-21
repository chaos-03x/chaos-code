// oxlint-disable-next-line effecttsgo/node-builtin-import -- the stale coordinator test spawns a real child process.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- locates the server package root for the child process.
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as Coordinator from "./BotCoordinatorSwitch.ts";
import * as Home from "./BotHomeSnapshot.ts";

class StaleChildProcessError extends Schema.TaggedError<StaleChildProcessError>()(
  "StaleChildProcessError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Stale child process failed: ${this.reason}`;
  }
}

interface SwitchEnv {
  readonly root: string;
  readonly dbPath: string;
  readonly blobDir: string;
}

interface StaleChildResults {
  readonly authorize: string;
  readonly commit: string;
  readonly dispatch: string;
  readonly inflight: string;
  readonly createApproval: string;
  readonly commitApproval: string;
}

const appLayer = (env: SwitchEnv) =>
  Layer.mergeAll(Home.layer(env.blobDir), Coordinator.layer).pipe(
    Layer.provide(NodeSqliteClient.layer({ filename: env.dbPath })),
    Layer.provide(NodeServices.layer),
  );

const freshHomeLayer = (env: SwitchEnv) =>
  Home.layer(env.blobDir).pipe(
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
): Effect.Effect<A, E | SqlError.SqlError | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-switch-" });
    const env: SwitchEnv = {
      root,
      dbPath: path.join(root, "bots.sqlite"),
      blobDir: path.join(root, "home-blobs"),
    };
    return yield* use(env).pipe(
      Effect.provide(appLayer(env)),
      Effect.ensuring(
        Home.makeSnapshotTreeWritable(root).pipe(
          Effect.andThen(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const tagged = <T extends string, E extends { readonly _tag: string }>(
  error: E,
  tag: T,
): Extract<E, { readonly _tag: T }> => {
  assert.equal(error._tag, tag);
  return error as Extract<E, { readonly _tag: T }>;
};

const withFreshHome = <A, E>(
  env: SwitchEnv,
  use: (home: Home.BotHomeSnapshotShape) => Effect.Effect<A, E>,
): Effect.Effect<A, E | SqlError.SqlError | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const home = yield* Home.BotHomeSnapshot;
    return yield* use(home);
  }).pipe(Effect.provide(freshHomeLayer(env)));

const runSql = <A, E>(
  filename: string,
  use: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.Effect<A, E | SqlError.SqlError> =>
  use.pipe(Effect.provide(Layer.fresh(NodeSqliteClient.layer({ filename }))));

const serverDir = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../../..");

const staleChildScript = String.raw`
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const syncDir = NodePath.join(process.cwd(), "src/bots/sync");
const homeModule = await import(
  NodeUrl.pathToFileURL(NodePath.join(syncDir, "BotHomeSnapshot.ts")).href
);
const switchModule = await import(
  NodeUrl.pathToFileURL(NodePath.join(syncDir, "BotCoordinatorSwitch.ts")).href
);

const layer = Layer.mergeAll(
  homeModule.layer(process.env.SWITCH_BLOB_DIR),
  switchModule.layer,
).pipe(
  Layer.provide(NodeSqliteClient.layer({ filename: process.env.SWITCH_DB_PATH })),
  Layer.provide(NodeServices.layer),
);

const tagOf = (effect) =>
  effect.pipe(
    Effect.match({
      onFailure: (error) =>
        error && typeof error === "object" && "_tag" in error ? error._tag : String(error),
      onSuccess: () => "ok",
    }),
  );

const program = Effect.gen(function* () {
  const home = yield* homeModule.BotHomeSnapshot;
  const coordinator = yield* switchModule.BotCoordinatorSwitch;
  const baseVersion = Number(process.env.SWITCH_BASE_VERSION);
  const staleAuthorize = coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 1);
  return {
    authorize: yield* tagOf(staleAuthorize),
    commit: yield* tagOf(
      home.commitFile("bot-1", "SOUL.md", "# late from A\n", {
        baseVersion,
        epoch: 1,
        activeEpochCheck: coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 1),
      }),
    ),
    dispatch: yield* tagOf(
      coordinator.dispatchAction("bot-1", "dispatch-A-late", "machine-A", 1, { kind: "late" }),
    ),
    inflight: yield* tagOf(
      coordinator.recordInflightAction("bot-1", "action-A-late", "machine-A", 1, "late"),
    ),
    createApproval: yield* tagOf(
      coordinator.createApproval("bot-1", "approval-A-late", "machine-A", 1, { kind: "late" }),
    ),
    commitApproval: yield* tagOf(
      coordinator.commitApproval("bot-1", "approval-1", "machine-A", 1, "approved"),
    ),
  };
});

const results = await Effect.runPromise(Effect.provide(program, layer));
process.stdout.write(JSON.stringify(results));
`;

const runStaleChild = (env: SwitchEnv, baseVersion: number) =>
  Effect.tryPromise({
    try: () =>
      new Promise<StaleChildResults>((resolve, reject) => {
        NodeChildProcess.execFile(
          process.execPath,
          ["--experimental-strip-types", "--input-type=module", "-e", staleChildScript],
          {
            cwd: serverDir,
            env: {
              ...process.env,
              SWITCH_DB_PATH: env.dbPath,
              SWITCH_BLOB_DIR: env.blobDir,
              SWITCH_BASE_VERSION: String(baseVersion),
            },
            timeout: 30000,
            maxBuffer: 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error !== null) {
              reject(
                new StaleChildProcessError({
                  reason: `stale child failed: ${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`,
                }),
              );
              return;
            }
            try {
              resolve(JSON.parse(stdout.trim()) as StaleChildResults);
            } catch (parseError) {
              reject(
                new StaleChildProcessError({
                  reason: `stale child returned invalid JSON: ${String(parseError)}\nstdout: ${stdout}\nstderr: ${stderr}`,
                }),
              );
            }
          },
        );
      }),
    catch: (cause) =>
      new StaleChildProcessError({
        reason: cause instanceof Error ? cause.message : String(cause),
      }),
  });

const preflightProbe = (
  overrides: Partial<Coordinator.PreflightProbe> = {},
): Coordinator.PreflightProbe => ({
  connected: true,
  modelAvailable: true,
  repoMapped: true,
  requiredTools: ["read_file", "write_file"],
  availableTools: ["read_file", "write_file", "terminal"],
  authValid: true,
  ...overrides,
});

it.effect(
  "manual switch keeps versioned Bot Home on H and rejects stale coordinator A after reconnect",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;

        const registered = yield* coordinator.registerCoordinator("bot-1", "machine-A");
        assert.equal(registered.status, "active");
        assert.equal(registered.activeMachineId, "machine-A");
        assert.equal(registered.activeEpoch, 1);

        const authorizedA1 = coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 1);
        const soul1 = yield* home.commitFile("bot-1", "SOUL.md", "# Soul v1\n", {
          baseVersion: 0,
          epoch: 1,
          activeEpochCheck: authorizedA1,
        });
        assert.equal(soul1.version, 1);
        assert.equal(soul1.revision, 1);
        assert.equal(soul1.sha256, Home.sha256Hex(new TextEncoder().encode("# Soul v1\n")));

        const memory1 = yield* home.commitFile("bot-1", "MEMORY.md", "# Memory v1\n", {
          baseVersion: 1,
          epoch: 1,
          activeEpochCheck: authorizedA1,
        });
        assert.equal(memory1.version, 2);

        const notes1 = yield* home.commitFile("bot-1", "memory/notes.md", "note one\n", {
          baseVersion: 2,
          epoch: 1,
          activeEpochCheck: authorizedA1,
        });
        assert.equal(notes1.version, 3);

        const skill1 = yield* home.commitFile(
          "bot-1",
          "skills/demo/SKILL.md",
          "---\nname: demo\n---\n",
          {
            baseVersion: 3,
            epoch: 1,
            activeEpochCheck: authorizedA1,
          },
        );
        assert.equal(skill1.version, 4);

        const invalidPathError = tagged(
          yield* home
            .commitFile("bot-1", "../escape.md", "nope", {
              baseVersion: 4,
              epoch: 1,
              activeEpochCheck: authorizedA1,
            })
            .pipe(Effect.flip),
          "BotHomeInvalidPathError",
        );
        assert.equal(invalidPathError._tag, "BotHomeInvalidPathError");

        const persisted = yield* withFreshHome(env, (fresh) =>
          Effect.gen(function* () {
            const manifest = yield* fresh.exportSnapshotManifest("bot-1");
            const soul = yield* fresh.readFile("bot-1", "SOUL.md");
            return { manifest, soul };
          }),
        );
        assert.equal(persisted.manifest.version, 4);
        assert.lengthOf(persisted.manifest.files, 4);
        assert.isTrue(Option.isSome(persisted.soul));
        assert.equal(Option.getOrThrow(persisted.soul).content, "# Soul v1\n");

        const pendingApproval = yield* coordinator.createApproval(
          "bot-1",
          "approval-1",
          "machine-A",
          1,
          { kind: "send", text: "ship it?" },
        );
        assert.equal(pendingApproval.status, "pending");

        const preflightError = tagged(
          yield* coordinator
            .preflight(
              "bot-1",
              "machine-B",
              preflightProbe({
                connected: false,
                availableTools: ["read_file"],
              }),
            )
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.equal(preflightError._tag, "BotPreflightFailedError");
        assert.deepStrictEqual(preflightError.failures, ["connectivity", "tool:write_file"]);

        const stateAfterFailedPreflight = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-1"),
        );
        assert.equal(stateAfterFailedPreflight.activeMachineId, "machine-A");
        assert.equal(stateAfterFailedPreflight.activeEpoch, 1);
        assert.equal(stateAfterFailedPreflight.status, "active");
        assert.isNull(stateAfterFailedPreflight.pendingSwitchId);

        const soul2 = yield* home.commitFile("bot-1", "SOUL.md", "# Soul v2\n", {
          baseVersion: 4,
          epoch: 1,
          activeEpochCheck: authorizedA1,
        });
        assert.equal(soul2.version, 5);

        const inflight = yield* coordinator.recordInflightAction(
          "bot-1",
          "action-1",
          "machine-A",
          1,
          "send chat reply",
        );
        assert.equal(inflight.outcome, "unknown");

        const initiated = yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-1",
          expectedEpoch: 1,
          sourceOffline: true,
        });
        assert.equal(initiated.status, "initiated");
        assert.equal(initiated.fromMachineId, "machine-A");
        assert.equal(initiated.toMachineId, "machine-B");
        assert.equal(initiated.expectedEpoch, 1);
        assert.isTrue(initiated.sourceOffline);
        assert.deepStrictEqual(
          initiated.inFlightActions.map((action) => action.actionId),
          ["action-1"],
        );

        const initiatedAgain = yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-1",
          expectedEpoch: 1,
          sourceOffline: true,
        });
        assert.deepStrictEqual(initiatedAgain, initiated);

        const pausedState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(pausedState.status, "paused_switching");
        assert.equal(pausedState.pendingSwitchId, "switch-1");
        assert.equal(pausedState.activeMachineId, "machine-A");
        assert.equal(pausedState.activeEpoch, 1);

        const staleInitiate = yield* coordinator
          .initiateSwitch("bot-1", "machine-A", {
            switchId: "switch-stale",
            expectedEpoch: 0,
            sourceOffline: false,
          })
          .pipe(Effect.flip);
        assert.equal(staleInitiate._tag, "BotEpochStaleError");

        const committed = yield* coordinator.commitSwitch("bot-1", "switch-1", "machine-B");
        assert.equal(committed.status, "committed");
        assert.equal(committed.newEpoch, 2);
        assert.equal(committed.fromMachineId, "machine-A");
        assert.equal(committed.toMachineId, "machine-B");

        const committedAgain = yield* coordinator.commitSwitch("bot-1", "switch-1", "machine-B");
        assert.equal(committedAgain.newEpoch, 2);
        assert.equal(committedAgain.status, "committed");

        const recoveringState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(recoveringState.status, "recovering");
        assert.equal(recoveringState.activeMachineId, "machine-B");
        assert.equal(recoveringState.activeEpoch, 2);
        assert.equal(recoveringState.pendingSwitchId, "switch-1");

        const staleA = tagged(
          yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 1).pipe(Effect.flip),
          "BotEpochStaleError",
        );
        assert.equal(staleA._tag, "BotEpochStaleError");
        assert.equal(staleA.activeEpoch, 2);
        assert.equal(staleA.activeMachineId, "machine-B");

        const recoveringB = tagged(
          yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-B", 2).pipe(Effect.flip),
          "BotEpochStaleError",
        );
        assert.equal(recoveringB._tag, "BotEpochStaleError");
        assert.equal(recoveringB.status, "recovering");

        const manifest = yield* home.exportSnapshotManifest("bot-1");
        assert.equal(manifest.version, 5);
        assert.equal(manifest.botId, "bot-1");
        assert.equal(
          manifest.manifestDigest,
          Home.computeManifestDigest({
            botId: manifest.botId,
            version: manifest.version,
            files: manifest.files,
          }),
        );

        const targetDir = path.join(env.root, "snapshot-target-b");
        const materialized = yield* Home.materializeReadOnlySnapshot(
          targetDir,
          manifest,
          home.fetchBlob,
        );
        assert.equal(materialized.version, 5);
        assert.equal(materialized.manifestDigest, manifest.manifestDigest);
        assert.equal(materialized.currentPath, path.join(targetDir, "current"));
        assert.equal(
          yield* fs.readLink(materialized.currentPath),
          path.basename(materialized.snapshotDir),
        );
        assert.equal(
          new TextDecoder().decode(
            yield* fs.readFile(path.join(materialized.currentPath, "SOUL.md")),
          ),
          "# Soul v2\n",
        );
        assert.equal(
          new TextDecoder().decode(
            yield* fs.readFile(path.join(materialized.currentPath, "MEMORY.md")),
          ),
          "# Memory v1\n",
        );
        assert.equal(
          new TextDecoder().decode(
            yield* fs.readFile(path.join(materialized.currentPath, "memory", "notes.md")),
          ),
          "note one\n",
        );
        assert.equal(
          new TextDecoder().decode(
            yield* fs.readFile(path.join(materialized.currentPath, "skills", "demo", "SKILL.md")),
          ),
          "---\nname: demo\n---\n",
        );

        const soulStat = yield* fs.stat(path.join(materialized.currentPath, "SOUL.md"));
        assert.equal(soulStat.mode & 0o777, 0o444);
        const snapshotDirStat = yield* fs.stat(materialized.snapshotDir);
        assert.equal(snapshotDirStat.mode & 0o777, 0o555);
        const skillDirStat = yield* fs.stat(path.join(materialized.snapshotDir, "skills", "demo"));
        assert.equal(skillDirStat.mode & 0o777, 0o555);

        const soulEntry = manifest.files.find((entry) => entry.path === "SOUL.md");
        assert.isDefined(soulEntry);
        const tamperedTarget = path.join(env.root, "snapshot-target-tampered");
        const tamperedFetch = (sha256: string) =>
          home.fetchBlob(sha256).pipe(
            Effect.map((bytes) => {
              if (sha256 !== soulEntry?.sha256) return bytes;
              const copy = new Uint8Array(bytes);
              copy[0] = (copy[0] ?? 0) ^ 0xff;
              return copy;
            }),
          );
        const tamperedError = yield* Home.materializeReadOnlySnapshot(
          tamperedTarget,
          manifest,
          tamperedFetch,
        ).pipe(Effect.flip);
        assert.equal(tamperedError._tag, "BotHomeDigestMismatchError");
        assert.isFalse(yield* fs.exists(path.join(tamperedTarget, "current")));

        const badManifest = { ...manifest, manifestDigest: "0".repeat(64) };
        const badManifestError = yield* Home.materializeReadOnlySnapshot(
          targetDir,
          badManifest,
          home.fetchBlob,
        ).pipe(Effect.flip);
        assert.equal(badManifestError._tag, "BotHomeDigestMismatchError");
        assert.equal(
          yield* fs.readLink(materialized.currentPath),
          path.basename(materialized.snapshotDir),
        );
        assert.equal(
          new TextDecoder().decode(
            yield* fs.readFile(path.join(materialized.currentPath, "SOUL.md")),
          ),
          "# Soul v2\n",
        );

        const readyWithWrongMachine = yield* coordinator
          .markTargetReady("bot-1", "switch-1", "machine-A", 2, manifest.manifestDigest)
          .pipe(Effect.flip);
        assert.equal(readyWithWrongMachine._tag, "BotEpochStaleError");
        const readyWithWrongEpoch = yield* coordinator
          .markTargetReady("bot-1", "switch-1", "machine-B", 1, manifest.manifestDigest)
          .pipe(Effect.flip);
        assert.equal(readyWithWrongEpoch._tag, "BotEpochStaleError");

        const ready = yield* coordinator.markTargetReady(
          "bot-1",
          "switch-1",
          "machine-B",
          2,
          manifest.manifestDigest,
        );
        assert.equal(ready.status, "ready");
        assert.equal(ready.newEpoch, 2);
        assert.equal(ready.snapshotDigest, manifest.manifestDigest);

        const readyAgain = yield* coordinator.markTargetReady(
          "bot-1",
          "switch-1",
          "machine-B",
          2,
          manifest.manifestDigest,
        );
        assert.equal(readyAgain.status, "ready");

        const activeState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(activeState.status, "active");
        assert.equal(activeState.activeMachineId, "machine-B");
        assert.equal(activeState.activeEpoch, 2);
        assert.isNull(activeState.pendingSwitchId);

        yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-B", 2);

        const approved = yield* coordinator.commitApproval(
          "bot-1",
          "approval-1",
          "machine-B",
          2,
          "approved",
        );
        assert.equal(approved.status, "approved");

        const bDispatch = yield* coordinator.dispatchAction(
          "bot-1",
          "dispatch-B-1",
          "machine-B",
          2,
          { kind: "reply" },
        );
        assert.equal(bDispatch.epoch, 2);

        const staleResults = yield* runStaleChild(env, manifest.version);
        assert.deepStrictEqual(staleResults, {
          authorize: "BotEpochStaleError",
          commit: "BotEpochStaleError",
          dispatch: "BotEpochStaleError",
          inflight: "BotEpochStaleError",
          createApproval: "BotEpochStaleError",
          commitApproval: "BotEpochStaleError",
        });

        const manifestAfterStale = yield* home.exportSnapshotManifest("bot-1");
        assert.equal(manifestAfterStale.version, 5);
        assert.isTrue(Option.isNone(yield* coordinator.getDispatch("dispatch-A-late")));
        assert.isTrue(Option.isNone(yield* coordinator.getApproval("approval-A-late")));
        assert.equal(
          Option.getOrThrow(yield* coordinator.getDispatch("dispatch-B-1")).machineId,
          "machine-B",
        );

        const bSoul = yield* home.commitFile("bot-1", "SOUL.md", "# Soul v3 from B\n", {
          baseVersion: manifestAfterStale.version,
          epoch: 2,
          activeEpochCheck: coordinator.assertCoordinatorAuthorized("bot-1", "machine-B", 2),
        });
        assert.equal(bSoul.version, 6);

        const bDispatch2 = yield* coordinator.dispatchAction(
          "bot-1",
          "dispatch-B-2",
          "machine-B",
          2,
          { kind: "next" },
        );
        assert.equal(bDispatch2.dispatchId, "dispatch-B-2");

        const manifestAfterB = yield* home.exportSnapshotManifest("bot-1");
        assert.equal(manifestAfterB.version, 6);
        assert.notEqual(manifestAfterB.manifestDigest, manifest.manifestDigest);
        assert.equal(
          Option.getOrThrow(yield* home.readFile("bot-1", "SOUL.md")).content,
          "# Soul v3 from B\n",
        );
      }),
    ),
);

it.effect("baseVersion precondition prevents silent overwrite on H", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const home = yield* Home.BotHomeSnapshot;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      const authorizedA1 = coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 1);

      const first = yield* home.commitFile("bot-1", "MEMORY.md", "remember v1\n", {
        baseVersion: 0,
        epoch: 1,
        activeEpochCheck: authorizedA1,
      });
      assert.equal(first.version, 1);

      const conflict = tagged(
        yield* home
          .commitFile("bot-1", "MEMORY.md", "stale overwrite\n", {
            baseVersion: 0,
            epoch: 1,
            activeEpochCheck: authorizedA1,
          })
          .pipe(Effect.flip),
        "BotHomeVersionConflictError",
      );
      assert.equal(conflict._tag, "BotHomeVersionConflictError");
      assert.equal(conflict.expectedVersion, 0);
      assert.equal(conflict.currentVersion, 1);

      const afterConflict = yield* home.exportSnapshotManifest("bot-1");
      assert.equal(afterConflict.version, 1);
      assert.equal(
        Option.getOrThrow(yield* home.readFile("bot-1", "MEMORY.md")).content,
        "remember v1\n",
      );

      const second = yield* home.commitFile("bot-1", "MEMORY.md", "remember v2\n", {
        baseVersion: 1,
        epoch: 1,
        activeEpochCheck: authorizedA1,
      });
      assert.equal(second.version, 2);
      assert.equal(second.revision, 2);

      const fresh = yield* withFreshHome(env, (freshHome) =>
        freshHome.readFile("bot-1", "MEMORY.md"),
      );
      assert.equal(Option.getOrThrow(fresh).content, "remember v2\n");
    }),
  ),
);

it.effect("syncFile stores committed memory in the snapshot without a baseVersion", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* Home.BotHomeSnapshot;

      // No coordinator state exists for this bot: sync follows `bot_home_files`, not an epoch.
      const first = yield* home.syncFile("bot-1", "memory.md", "# Committed elsewhere\n");
      assert.equal(first.version, 1);
      assert.equal(
        first.sha256,
        Home.sha256Hex(new TextEncoder().encode("# Committed elsewhere\n")),
      );

      const repeat = yield* home.syncFile("bot-1", "memory.md", "# Committed elsewhere\n");
      assert.equal(repeat.version, 1);

      const updated = yield* home.syncFile("bot-1", "memory.md", "# Updated elsewhere\n");
      assert.equal(updated.version, 2);

      const invalidPath = tagged(
        yield* home.syncFile("bot-1", "../escape.md", "nope").pipe(Effect.flip),
        "BotHomeInvalidPathError",
      );
      assert.equal(invalidPath._tag, "BotHomeInvalidPathError");

      const manifest = yield* home.exportSnapshotManifest("bot-1");
      assert.equal(manifest.version, 2);
      assert.deepStrictEqual(
        manifest.files.map((file) => file.path),
        ["memory.md"],
      );

      const materialized = yield* Home.materializeReadOnlySnapshot(
        path.join(env.root, "snapshot-synced"),
        manifest,
        home.fetchBlob,
      );
      assert.equal(
        new TextDecoder().decode(
          yield* fs.readFile(path.join(materialized.currentPath, "memory.md")),
        ),
        "# Updated elsewhere\n",
      );
    }),
  ),
);

it.effect("commitSwitch atomically bumps bots.active_epoch to the new coordinator epoch", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;

      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE bots (
              bot_id TEXT PRIMARY KEY,
              active_epoch INTEGER NOT NULL DEFAULT 1,
              updated_at TEXT NOT NULL
            )
          `;
          yield* sql`
            INSERT INTO bots (bot_id, active_epoch, updated_at)
            VALUES ('bot-1', 0, '1999-01-01T00:00:00.000Z')
          `;
        }),
      );

      const registered = yield* coordinator.registerCoordinator("bot-1", "machine-A");
      assert.equal(registered.activeEpoch, 1);
      const registeredRows = yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ readonly active_epoch: number }>`
            SELECT active_epoch FROM bots WHERE bot_id = 'bot-1'
          `;
        }),
      );
      assert.equal(Number(registeredRows[0]?.active_epoch), 1);

      const initiated = yield* coordinator.initiateSwitch("bot-1", "machine-B", {
        switchId: "switch-epoch-sync",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      assert.equal(initiated.status, "initiated");
      const committed = yield* coordinator.commitSwitch("bot-1", "switch-epoch-sync", "machine-B");
      assert.equal(committed.newEpoch, 2);
      const committedRows = yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ readonly active_epoch: number; readonly updated_at: string }>`
            SELECT active_epoch, updated_at FROM bots WHERE bot_id = 'bot-1'
          `;
        }),
      );
      assert.equal(Number(committedRows[0]?.active_epoch), 2);
      assert.notEqual(committedRows[0]?.updated_at, "1999-01-01T00:00:00.000Z");
    }),
  ),
);

it.effect("switching back to A requires a brand-new higher epoch and never reuses old epochs", () =>
  withSwitch(() =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");

      const report = yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
      assert.isTrue(report.ok);
      assert.equal(report.targetMachineId, "machine-B");

      yield* coordinator.initiateSwitch("bot-1", "machine-B", {
        switchId: "switch-1",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      const committedToB = yield* coordinator.commitSwitch("bot-1", "switch-1", "machine-B");
      assert.equal(committedToB.newEpoch, 2);
      yield* coordinator.markTargetReady("bot-1", "switch-1", "machine-B", 2, "a".repeat(64));
      yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-B", 2);

      const reusedSwitchId = yield* coordinator
        .initiateSwitch("bot-1", "machine-A", {
          switchId: "switch-1",
          expectedEpoch: 2,
          sourceOffline: false,
        })
        .pipe(Effect.flip);
      assert.equal(reusedSwitchId._tag, "BotSwitchConflictError");

      const staleExpected = yield* coordinator
        .initiateSwitch("bot-1", "machine-A", {
          switchId: "switch-back-stale",
          expectedEpoch: 1,
          sourceOffline: false,
        })
        .pipe(Effect.flip);
      assert.equal(staleExpected._tag, "BotEpochStaleError");

      const stillB = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(stillB.status, "active");
      assert.equal(stillB.activeMachineId, "machine-B");
      assert.equal(stillB.activeEpoch, 2);

      const backToA = yield* coordinator.initiateSwitch("bot-1", "machine-A", {
        switchId: "switch-back",
        expectedEpoch: 2,
        sourceOffline: false,
      });
      assert.equal(backToA.fromMachineId, "machine-B");
      assert.equal(backToA.toMachineId, "machine-A");
      assert.equal(backToA.expectedEpoch, 2);

      const committedBack = yield* coordinator.commitSwitch("bot-1", "switch-back", "machine-A");
      assert.equal(committedBack.newEpoch, 3);
      assert.isTrue((committedBack.newEpoch ?? 0) > (committedToB.newEpoch ?? 0));

      const staleB = tagged(
        yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-B", 2).pipe(Effect.flip),
        "BotEpochStaleError",
      );
      assert.equal(staleB._tag, "BotEpochStaleError");
      assert.equal(staleB.activeEpoch, 3);
      assert.equal(staleB.status, "recovering");

      const oldEpochA = yield* coordinator
        .assertCoordinatorAuthorized("bot-1", "machine-A", 1)
        .pipe(Effect.flip);
      assert.equal(oldEpochA._tag, "BotEpochStaleError");

      const recoveringA = tagged(
        yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 3).pipe(Effect.flip),
        "BotEpochStaleError",
      );
      assert.equal(recoveringA._tag, "BotEpochStaleError");
      assert.equal(recoveringA.status, "recovering");

      const readyBack = yield* coordinator.markTargetReady(
        "bot-1",
        "switch-back",
        "machine-A",
        3,
        "b".repeat(64),
      );
      assert.equal(readyBack.status, "ready");
      assert.equal(readyBack.newEpoch, 3);

      yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 3);
      const wrongEpochA = yield* coordinator
        .assertCoordinatorAuthorized("bot-1", "machine-A", 2)
        .pipe(Effect.flip);
      assert.equal(wrongEpochA._tag, "BotEpochStaleError");

      const finalState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(finalState.status, "active");
      assert.equal(finalState.activeMachineId, "machine-A");
      assert.equal(finalState.activeEpoch, 3);
    }),
  ),
);
