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
import * as TestClock from "effect/testing/TestClock";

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

const appLayer = (env: SwitchEnv, options?: Coordinator.BotCoordinatorSwitchOptions) =>
  Layer.mergeAll(Home.layer(env.blobDir), Coordinator.layerWithOptions(options)).pipe(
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
  options?: Coordinator.BotCoordinatorSwitchOptions,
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
      Effect.provide(appLayer(env, options)),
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

        const passingPreflight = yield* coordinator.preflight(
          "bot-1",
          "machine-B",
          preflightProbe(),
        );
        assert.isTrue(passingPreflight.ok);

        const initiated = yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-1",
          expectedEpoch: 1,
          sourceOffline: true,
        });
        assert.equal(initiated.status, "initiated");
        assert.equal(initiated.preflightVerifiedAt, passingPreflight.checkedAt);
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

      yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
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

      const preflightForA = yield* coordinator.preflight("bot-1", "machine-A", preflightProbe());
      assert.isTrue(preflightForA.ok);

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

it.effect(
  "unreachable target preflight failure keeps the coordinator active and rejects initiateSwitch",
  () =>
    withSwitch(() =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        const before = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));

        const preflightError = tagged(
          yield* coordinator
            .preflight("bot-1", "machine-B", preflightProbe({ connected: false }))
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(preflightError.failures.includes("connectivity"));

        const initiateError = tagged(
          yield* coordinator
            .initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-unreachable",
              expectedEpoch: 1,
              sourceOffline: false,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(initiateError.failures.includes("preflight_failed"));
        assert.isTrue(initiateError.failures.includes("connectivity"));

        const after = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(after.status, "active");
        assert.equal(after.activeMachineId, before.activeMachineId);
        assert.equal(after.activeEpoch, before.activeEpoch);
        assert.isNull(after.pendingSwitchId);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-unreachable")));
      }),
    ),
);

it.effect(
  "never-preflighted targets and inline failed preflights are rejected without pausing the source",
  () =>
    withSwitch(() =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-1", "machine-A");

        const missing = tagged(
          yield* coordinator
            .initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-never-preflighted",
              expectedEpoch: 1,
              sourceOffline: false,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(missing.failures.includes("preflight_missing"));

        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
        const inlineFailed = tagged(
          yield* coordinator
            .initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-inline-failed",
              expectedEpoch: 1,
              sourceOffline: false,
              preflight: { ok: false, failures: ["caller_reported_failure"] },
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(inlineFailed.failures.includes("caller_reported_failure"));

        const inlinePassedWithoutRecord = tagged(
          yield* coordinator
            .initiateSwitch("bot-1", "machine-C", {
              switchId: "switch-inline-only",
              expectedEpoch: 1,
              sourceOffline: false,
              preflight: { ok: true },
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(inlinePassedWithoutRecord.failures.includes("preflight_missing"));

        const after = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(after.status, "active");
        assert.equal(after.activeMachineId, "machine-A");
        assert.equal(after.activeEpoch, 1);
        assert.isNull(after.pendingSwitchId);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-never-preflighted")));
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-inline-failed")));
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-inline-only")));
      }),
    ),
);

it.effect("expired passing preflight is rejected by initiateSwitch", () =>
  withSwitch(() =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      const report = yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
      assert.isTrue(report.ok);

      yield* TestClock.adjust("6 minutes");
      const expired = tagged(
        yield* coordinator
          .initiateSwitch("bot-1", "machine-B", {
            switchId: "switch-expired",
            expectedEpoch: 1,
            sourceOffline: false,
          })
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(expired.failures.includes("preflight_expired"));

      const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(state.status, "active");
      assert.equal(state.activeMachineId, "machine-A");
      assert.equal(state.activeEpoch, 1);
      assert.isNull(state.pendingSwitchId);
      assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-expired")));
    }),
  ),
);

it.effect("preflight TTL is configurable through layer options", () =>
  withSwitch(
    () =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
        yield* TestClock.adjust("2 seconds");
        const expired = tagged(
          yield* coordinator
            .initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-short-ttl",
              expectedEpoch: 1,
              sourceOffline: false,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(expired.failures.includes("preflight_expired"));
        const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(state.status, "active");
        assert.equal(state.activeMachineId, "machine-A");
        assert.equal(state.activeEpoch, 1);
      }),
    { preflightTtlMs: 1000 },
  ),
);

it.effect("preflight scoped to machine B does not authorize a replaced target machine C", () =>
  withSwitch(() =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      const reportB = yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
      assert.isTrue(reportB.ok);

      const replaced = tagged(
        yield* coordinator
          .initiateSwitch("bot-1", "machine-C", {
            switchId: "switch-replaced",
            expectedEpoch: 1,
            sourceOffline: false,
          })
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(replaced.failures.includes("preflight_missing"));

      const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(state.status, "active");
      assert.equal(state.activeMachineId, "machine-A");
      assert.equal(state.activeEpoch, 1);
      assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-replaced")));
    }),
  ),
);

it.effect("failed preflight invalidates an earlier passing preflight for the same target", () =>
  withSwitch(() =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      const passed = yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
      assert.isTrue(passed.ok);
      const persistedPassed = Option.getOrThrow(
        yield* coordinator.getPreflight("bot-1", 1, "machine-B"),
      );
      assert.isTrue(persistedPassed.ok);

      yield* coordinator
        .preflight("bot-1", "machine-B", preflightProbe({ authValid: false }))
        .pipe(Effect.flip);
      const persistedFailed = Option.getOrThrow(
        yield* coordinator.getPreflight("bot-1", 1, "machine-B"),
      );
      assert.isFalse(persistedFailed.ok);
      assert.isTrue(persistedFailed.reasons.includes("auth"));

      const invalidated = tagged(
        yield* coordinator
          .initiateSwitch("bot-1", "machine-B", {
            switchId: "switch-invalidated",
            expectedEpoch: 1,
            sourceOffline: false,
          })
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(invalidated.failures.includes("preflight_failed"));
      assert.isTrue(invalidated.failures.includes("auth"));

      const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(state.status, "active");
      assert.equal(state.activeMachineId, "machine-A");
      assert.equal(state.activeEpoch, 1);
      assert.isNull(state.pendingSwitchId);
    }),
  ),
);

it.effect("unresolved bot_home_conflicts block preflight and switch initiation", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE IF NOT EXISTS bot_home_conflicts (
              conflict_id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL,
              path TEXT NOT NULL,
              resolved INTEGER NOT NULL DEFAULT 0
            )
          `;
          yield* sql`
            INSERT INTO bot_home_conflicts (conflict_id, bot_id, path, resolved)
            VALUES ('conflict-1', 'bot-1', 'MEMORY.md', 0)
          `;
        }),
      );

      const conflictError = tagged(
        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe()).pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(conflictError.failures.includes("unresolved_home_conflict:MEMORY.md"));
      const failedRecord = Option.getOrThrow(
        yield* coordinator.getPreflight("bot-1", 1, "machine-B"),
      );
      assert.isFalse(failedRecord.ok);
      assert.isTrue(failedRecord.checks.unresolvedHomeConflicts.includes("MEMORY.md"));

      const blockedInitiate = tagged(
        yield* coordinator
          .initiateSwitch("bot-1", "machine-B", {
            switchId: "switch-conflict-1",
            expectedEpoch: 1,
            sourceOffline: false,
          })
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(blockedInitiate.failures.includes("unresolved_home_conflict:MEMORY.md"));

      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE bot_home_conflicts SET resolved = 1 WHERE conflict_id = 'conflict-1'`;
        }),
      );
      const report = yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
      assert.isTrue(report.ok);

      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO bot_home_conflicts (conflict_id, bot_id, path, resolved)
            VALUES ('conflict-2', 'bot-1', 'SOUL.md', 0)
          `;
        }),
      );
      const blockedAfterPassingPreflight = tagged(
        yield* coordinator
          .initiateSwitch("bot-1", "machine-B", {
            switchId: "switch-conflict-2",
            expectedEpoch: 1,
            sourceOffline: false,
          })
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(
        blockedAfterPassingPreflight.failures.includes("unresolved_home_conflict:SOUL.md"),
      );

      const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(state.status, "active");
      assert.equal(state.activeMachineId, "machine-A");
      assert.equal(state.activeEpoch, 1);
      assert.isNull(state.pendingSwitchId);
      assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-conflict-1")));
      assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-conflict-2")));
    }),
  ),
);

it.effect(
  "direct commitSwitch after preflight expiry or invalidation fails without entering recovering",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;

        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-expired-commit",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        yield* TestClock.adjust("6 minutes");
        const expiredCommit = tagged(
          yield* coordinator
            .commitSwitch("bot-1", "switch-expired-commit", "machine-B")
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(expiredCommit.failures.includes("preflight_expired"));
        const stillPaused = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(stillPaused.status, "paused_switching");
        assert.equal(stillPaused.activeMachineId, "machine-A");
        assert.equal(stillPaused.activeEpoch, 1);
        assert.equal(stillPaused.pendingSwitchId, "switch-expired-commit");
        const expiredSwitch = Option.getOrThrow(
          yield* coordinator.getSwitch("switch-expired-commit"),
        );
        assert.equal(expiredSwitch.status, "initiated");
        assert.isNull(expiredSwitch.newEpoch);

        const cancelled = yield* coordinator.cancelSwitch("bot-1", "switch-expired-commit");
        assert.equal(cancelled.status, "failed");
        const afterCancel = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(afterCancel.status, "active");
        assert.equal(afterCancel.activeMachineId, "machine-A");
        assert.equal(afterCancel.activeEpoch, 1);
        assert.isNull(afterCancel.pendingSwitchId);

        yield* coordinator.registerCoordinator("bot-2", "machine-A");
        yield* coordinator.preflight("bot-2", "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch("bot-2", "machine-B", {
          switchId: "switch-invalidated-commit",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        yield* coordinator
          .preflight("bot-2", "machine-B", preflightProbe({ connected: false }))
          .pipe(Effect.flip);
        const invalidatedCommit = tagged(
          yield* coordinator
            .commitSwitch("bot-2", "switch-invalidated-commit", "machine-B")
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(invalidatedCommit.failures.includes("preflight_failed"));
        assert.isTrue(invalidatedCommit.failures.includes("connectivity"));
        const pausedBot2 = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-2"));
        assert.equal(pausedBot2.status, "paused_switching");
        assert.equal(pausedBot2.activeMachineId, "machine-A");
        assert.equal(pausedBot2.activeEpoch, 1);
        const aborted = yield* coordinator.abortSwitch("bot-2", "switch-invalidated-commit");
        assert.equal(aborted.status, "failed");
        const activeBot2 = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-2"));
        assert.equal(activeBot2.status, "active");
        assert.equal(activeBot2.activeMachineId, "machine-A");
        assert.equal(activeBot2.activeEpoch, 1);
        assert.isNull(activeBot2.pendingSwitchId);

        yield* coordinator.registerCoordinator("bot-3", "machine-A");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
            INSERT INTO bot_switch_log (
              switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
              source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
              created_at, updated_at
            )
            VALUES (
              'switch-legacy-commit', 'bot-3', 'machine-A', 'machine-B', 1, NULL,
              0, 'initiated', '[]', NULL, NULL,
              '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
            )
          `;
            yield* sql`
            UPDATE bot_coordinator_state
            SET status = 'paused_switching',
              pending_switch_id = 'switch-legacy-commit'
            WHERE bot_id = 'bot-3'
          `;
          }),
        );
        const legacyCommit = tagged(
          yield* coordinator
            .commitSwitch("bot-3", "switch-legacy-commit", "machine-B")
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(legacyCommit.failures.includes("switch_preflight_unverified"));
        assert.isTrue(legacyCommit.failures.includes("preflight_missing"));
        const legacyState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-3"));
        assert.equal(legacyState.status, "paused_switching");
        assert.equal(legacyState.activeMachineId, "machine-A");
        assert.equal(legacyState.activeEpoch, 1);

        yield* coordinator.registerCoordinator("bot-4", "machine-A");
        yield* coordinator.preflight("bot-4", "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch("bot-4", "machine-B", {
          switchId: "switch-conflict-commit",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
            CREATE TABLE IF NOT EXISTS bot_home_conflicts (
              conflict_id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL,
              path TEXT NOT NULL,
              resolved INTEGER NOT NULL DEFAULT 0
            )
          `;
            yield* sql`
            INSERT INTO bot_home_conflicts (conflict_id, bot_id, path, resolved)
            VALUES ('conflict-commit', 'bot-4', 'MEMORY.md', 0)
          `;
          }),
        );
        const conflictCommit = tagged(
          yield* coordinator
            .commitSwitch("bot-4", "switch-conflict-commit", "machine-B")
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(conflictCommit.failures.includes("unresolved_home_conflict:MEMORY.md"));
        const pausedBot4 = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-4"));
        assert.equal(pausedBot4.status, "paused_switching");
        assert.equal(pausedBot4.activeMachineId, "machine-A");
        assert.equal(pausedBot4.activeEpoch, 1);
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE bot_home_conflicts SET resolved = 1 WHERE conflict_id = 'conflict-commit'`;
          }),
        );
        const committed = yield* coordinator.commitSwitch(
          "bot-4",
          "switch-conflict-commit",
          "machine-B",
        );
        assert.equal(committed.status, "committed");
        assert.equal(committed.newEpoch, 2);
      }),
    ),
);

it.effect(
  "cancelSwitch restores the source and committed recovering switches require readiness or an incremented rollback epoch",
  () =>
    withSwitch(() =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-cancel",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        const cancelled = yield* coordinator.cancelSwitch("bot-1", "switch-cancel");
        assert.equal(cancelled.status, "failed");
        const activeAgain = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(activeAgain.status, "active");
        assert.equal(activeAgain.activeMachineId, "machine-A");
        assert.equal(activeAgain.activeEpoch, 1);
        assert.isNull(activeAgain.pendingSwitchId);
        const cancelledReplay = yield* coordinator.cancelSwitch("bot-1", "switch-cancel");
        assert.equal(cancelledReplay.status, "failed");
        const preflightAfterCancel = Option.getOrThrow(
          yield* coordinator.getPreflight("bot-1", 1, "machine-B"),
        );
        assert.isTrue(preflightAfterCancel.ok);

        yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-commit-cancel",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        const committed = yield* coordinator.commitSwitch(
          "bot-1",
          "switch-commit-cancel",
          "machine-B",
        );
        assert.equal(committed.status, "committed");
        assert.equal(committed.newEpoch, 2);

        const cancelCommitted = tagged(
          yield* coordinator.cancelSwitch("bot-1", "switch-commit-cancel").pipe(Effect.flip),
          "BotSwitchIllegalStateError",
        );
        assert.equal(cancelCommitted.status, "recovering");
        const recovering = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(recovering.status, "recovering");
        assert.equal(recovering.activeMachineId, "machine-B");
        assert.equal(recovering.activeEpoch, 2);

        const wrongRestore = tagged(
          yield* coordinator
            .rollbackSwitch("bot-1", "switch-commit-cancel", "machine-B")
            .pipe(Effect.flip),
          "BotSwitchConflictError",
        );
        assert.match(wrongRestore.reason, /rollback must restore source machine/);
        const stillRecovering = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(stillRecovering.status, "recovering");
        assert.equal(stillRecovering.activeEpoch, 2);

        const rolledBack = yield* coordinator.rollbackSwitch(
          "bot-1",
          "switch-commit-cancel",
          "machine-A",
        );
        assert.equal(rolledBack.status, "failed");
        assert.equal(rolledBack.newEpoch, 3);
        const rolledBackState = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(rolledBackState.status, "active");
        assert.equal(rolledBackState.activeMachineId, "machine-A");
        assert.equal(rolledBackState.activeEpoch, 3);
        assert.isNull(rolledBackState.pendingSwitchId);
        yield* coordinator.assertCoordinatorAuthorized("bot-1", "machine-A", 3);
        assert.equal(
          (yield* coordinator
            .assertCoordinatorAuthorized("bot-1", "machine-A", 1)
            .pipe(Effect.flip))._tag,
          "BotEpochStaleError",
        );
        assert.equal(
          (yield* coordinator
            .assertCoordinatorAuthorized("bot-1", "machine-B", 2)
            .pipe(Effect.flip))._tag,
          "BotEpochStaleError",
        );
        const rollbackReplay = yield* coordinator.rollbackSwitch(
          "bot-1",
          "switch-commit-cancel",
          "machine-A",
        );
        assert.equal(rollbackReplay.status, "failed");
        assert.equal(rollbackReplay.newEpoch, 3);
      }),
    ),
);

it.effect("markTargetReady requires a verified preflight and refuses unverified commits", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      const expectedDigest = "a".repeat(64);

      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      yield* coordinator.preflight(
        "bot-1",
        "machine-B",
        preflightProbe({ snapshotDigest: expectedDigest }),
      );
      yield* coordinator.initiateSwitch("bot-1", "machine-B", {
        switchId: "switch-digest",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      yield* coordinator.commitSwitch("bot-1", "switch-digest", "machine-B");

      const digestMismatch = tagged(
        yield* coordinator
          .markTargetReady("bot-1", "switch-digest", "machine-B", 2, "b".repeat(64))
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(digestMismatch.failures.includes("snapshot_digest_mismatch"));
      const stillRecovering = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(stillRecovering.status, "recovering");
      assert.equal(stillRecovering.activeMachineId, "machine-B");
      assert.equal(stillRecovering.activeEpoch, 2);

      const ready = yield* coordinator.markTargetReady(
        "bot-1",
        "switch-digest",
        "machine-B",
        2,
        expectedDigest,
      );
      assert.equal(ready.status, "ready");
      assert.equal(ready.snapshotDigest, expectedDigest);
      const active = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(active.status, "active");
      assert.equal(active.activeMachineId, "machine-B");
      assert.equal(active.activeEpoch, 2);

      yield* coordinator.registerCoordinator("bot-2", "machine-A");
      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO bot_switch_log (
              switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
              source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
              created_at, updated_at
            )
            VALUES (
              'switch-legacy-ready', 'bot-2', 'machine-A', 'machine-B', 1, 2,
              0, 'committed', '[]', NULL, NULL,
              '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
            )
          `;
          yield* sql`
            UPDATE bot_coordinator_state
            SET active_machine_id = 'machine-B',
              active_epoch = 2,
              status = 'recovering',
              pending_switch_id = 'switch-legacy-ready'
            WHERE bot_id = 'bot-2'
          `;
        }),
      );
      const legacyReady = tagged(
        yield* coordinator
          .markTargetReady("bot-2", "switch-legacy-ready", "machine-B", 2, "c".repeat(64))
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(legacyReady.failures.includes("switch_preflight_unverified"));
      assert.isTrue(legacyReady.failures.includes("preflight_missing"));
      const legacyRecovering = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-2"));
      assert.equal(legacyRecovering.status, "recovering");
      assert.equal(legacyRecovering.activeMachineId, "machine-B");
      assert.equal(legacyRecovering.activeEpoch, 2);
      const recoveredLegacy = yield* coordinator.rollbackSwitch("bot-2", "switch-legacy-ready");
      assert.equal(recoveredLegacy.status, "failed");
      assert.equal(recoveredLegacy.newEpoch, 3);
      const legacyActive = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-2"));
      assert.equal(legacyActive.status, "active");
      assert.equal(legacyActive.activeMachineId, "machine-A");
      assert.equal(legacyActive.activeEpoch, 3);

      yield* coordinator.registerCoordinator("bot-3", "machine-A");
      yield* coordinator.preflight("bot-3", "machine-B", preflightProbe());
      yield* coordinator.initiateSwitch("bot-3", "machine-B", {
        switchId: "switch-ready-conflict",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      yield* coordinator.commitSwitch("bot-3", "switch-ready-conflict", "machine-B");
      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE IF NOT EXISTS bot_home_conflicts (
              conflict_id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL,
              path TEXT NOT NULL,
              resolved INTEGER NOT NULL DEFAULT 0
            )
          `;
          yield* sql`
            INSERT INTO bot_home_conflicts (conflict_id, bot_id, path, resolved)
            VALUES ('conflict-ready', 'bot-3', 'SOUL.md', 0)
          `;
        }),
      );
      const blockedReady = tagged(
        yield* coordinator
          .markTargetReady("bot-3", "switch-ready-conflict", "machine-B", 2, "d".repeat(64))
          .pipe(Effect.flip),
        "BotPreflightFailedError",
      );
      assert.isTrue(blockedReady.failures.includes("unresolved_home_conflict:SOUL.md"));
      const stillRecoveringBot3 = Option.getOrThrow(
        yield* coordinator.getCoordinatorState("bot-3"),
      );
      assert.equal(stillRecoveringBot3.status, "recovering");
      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE bot_home_conflicts SET resolved = 1 WHERE conflict_id = 'conflict-ready'`;
        }),
      );
      const readyBot3 = yield* coordinator.markTargetReady(
        "bot-3",
        "switch-ready-conflict",
        "machine-B",
        2,
        "d".repeat(64),
      );
      assert.equal(readyBot3.status, "ready");
    }),
  ),
);

it.effect(
  "moveBot rejects a stale epoch or same-machine target before it probes or writes a preflight",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const probes: Array<Coordinator.BotSwitchPeerProbeTargetInput> = [];
        const transport: Coordinator.BotSwitchPeerTransport = {
          probeTarget: (input) =>
            Effect.sync(() => {
              probes.push(input);
            }).pipe(
              Effect.as({
                connected: true,
                modelAvailable: true,
                repoMapped: true,
                requiredTools: [],
                availableTools: [],
                authValid: true,
                unresolvedHomeConflicts: [],
              } satisfies Coordinator.PreflightChecks),
            ),
          transferSnapshotAndMaterialize: () =>
            Effect.fail(
              new Coordinator.BotSwitchPeerError({
                machineId: "machine-B",
                operation: "transferSnapshotAndMaterialize",
                reason: "a refused move must never transfer a snapshot",
              }),
            ),
          commitSnapshotActivation: (input) =>
            Effect.succeed({
              activated: true as const,
              snapshotDigest: input.snapshotDigest,
              materializedDir: "/refused",
              verifiedFiles: 0,
              leaseExpiresAt: 4_102_444_800_000,
              ready: true,
              activeSessionBindings: 1,
            }),
          abortSnapshotActivation: () =>
            Effect.succeed({ aborted: true as const, clearedCoordinator: false }),
          demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
          restoreSourceSchedules: () => Effect.void,
        };
        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        yield* home.syncFile("bot-1", "SOUL.md", "# Soul\n");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              CREATE TABLE IF NOT EXISTS bot_requests (
                caller_namespace TEXT NOT NULL,
                operation TEXT NOT NULL,
                client_request_id TEXT NOT NULL,
                payload_digest TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'in_progress',
                result_kind TEXT,
                result_id TEXT,
                result_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (caller_namespace, operation, client_request_id)
              )
            `;
          }),
        );

        const staleEpoch = tagged(
          yield* coordinator
            .moveBot({
              botId: "bot-1",
              targetMachineId: "machine-B",
              switchId: "switch-move-stale",
              expectedEpoch: 0,
              clientRequestId: "move-refused-stale",
              peerTransport: transport,
              homeSnapshot: home,
            })
            .pipe(Effect.flip),
          "BotEpochStaleError",
        );
        assert.equal(staleEpoch.activeEpoch, 1);

        const sameMachine = yield* coordinator
          .moveBot({
            botId: "bot-1",
            targetMachineId: "machine-A",
            switchId: "switch-move-same",
            expectedEpoch: 1,
            clientRequestId: "move-refused-same",
            peerTransport: transport,
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(sameMachine._tag, "BotSwitchConflictError");

        assert.lengthOf(probes, 0, "no refused move may contact the target");
        assert.isTrue(Option.isNone(yield* coordinator.getPreflight("bot-1", 1, "machine-B")));
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-move-stale")));
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-move-same")));
        assert.deepStrictEqual(
          yield* runSql(
            env.dbPath,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const preflights = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM bot_switch_preflights WHERE bot_id = 'bot-1'
          `;
              const requests = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM bot_requests
            WHERE client_request_id IN ('move-refused-stale', 'move-refused-same')
          `;
              return [Number(preflights[0]?.count ?? 0), Number(requests[0]?.count ?? 0)];
            }),
          ),
          [0, 0],
        );
        const stillActive = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(stillActive.status, "active");
        assert.equal(stillActive.activeMachineId, "machine-A");
        assert.equal(stillActive.activeEpoch, 1);
      }),
    ),
);

it.effect(
  "reconfirmCoordinator refuses an unverified machine for pending-switch and restored recovering rows",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;

        yield* coordinator.registerCoordinator("bot-1", "machine-A");
        yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch("bot-1", "machine-B", {
          switchId: "switch-reconfirm-guard",
          expectedEpoch: 1,
          sourceOffline: false,
        });
        yield* coordinator.commitSwitch("bot-1", "switch-reconfirm-guard", "machine-B");

        const pendingHijack = tagged(
          yield* coordinator
            .reconfirmCoordinator({
              botId: "bot-1",
              machineId: "machine-never-verified",
              expectedEpoch: 2,
            })
            .pipe(Effect.flip),
          "BotSwitchConflictError",
        );
        assert.match(pendingHijack.reason, /machine-B/);
        const stillRecovering = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(stillRecovering.status, "recovering");
        assert.equal(stillRecovering.activeMachineId, "machine-B");
        assert.equal(stillRecovering.activeEpoch, 2);
        assert.equal(stillRecovering.pendingSwitchId, "switch-reconfirm-guard");

        const confirmedTarget = yield* coordinator.reconfirmCoordinator({
          botId: "bot-1",
          machineId: "machine-B",
          expectedEpoch: 2,
        });
        assert.equal(confirmedTarget.status, "active");
        assert.equal(confirmedTarget.activeMachineId, "machine-B");
        assert.equal(confirmedTarget.activeEpoch, 3);

        yield* coordinator.registerCoordinator("bot-restored", "env-A");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_coordinator_state
              SET status = 'recovering',
                pending_switch_id = NULL
              WHERE bot_id = 'bot-restored'
            `;
          }),
        );
        const restoredHijack = tagged(
          yield* coordinator
            .reconfirmCoordinator({
              botId: "bot-restored",
              machineId: "env-C",
              expectedEpoch: 1,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(restoredHijack.failures.includes("preflight_missing"));
        const restoredStillRecovering = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-restored"),
        );
        assert.equal(restoredStillRecovering.status, "recovering");
        assert.equal(restoredStillRecovering.activeMachineId, "env-A");
        assert.equal(restoredStillRecovering.activeEpoch, 1);

        yield* coordinator.registerCoordinator("bot-restored-self", "env-A");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_coordinator_state
              SET status = 'recovering',
                pending_switch_id = NULL
              WHERE bot_id = 'bot-restored-self'
            `;
          }),
        );
        const restoredSelf = yield* coordinator.reconfirmCoordinator({
          botId: "bot-restored-self",
          machineId: "env-A",
          expectedEpoch: 1,
        });
        assert.equal(restoredSelf.status, "active");
        assert.equal(restoredSelf.activeMachineId, "env-A");
        assert.equal(restoredSelf.activeEpoch, 2);

        yield* coordinator.preflight("bot-restored", "env-C", preflightProbe());
        const preflightedTarget = yield* coordinator.reconfirmCoordinator({
          botId: "bot-restored",
          machineId: "env-C",
          expectedEpoch: 1,
        });
        assert.equal(preflightedTarget.status, "active");
        assert.equal(preflightedTarget.activeMachineId, "env-C");
        assert.equal(preflightedTarget.activeEpoch, 2);
      }),
    ),
);

it.effect(
  "reconfirmCoordinator requires a verified unexpired preflight for restore-pending rows",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-restore-pending", "env-A");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_coordinator_state
              SET active_machine_id = 'restore-pending',
                status = 'recovering',
                active_epoch = 1,
                pending_switch_id = NULL
              WHERE bot_id = 'bot-restore-pending'
            `;
          }),
        );

        const missing = tagged(
          yield* coordinator
            .reconfirmCoordinator({
              botId: "bot-restore-pending",
              machineId: "env-A",
              expectedEpoch: 1,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(missing.failures.includes("preflight_missing"));
        const stillRecovering = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-restore-pending"),
        );
        assert.equal(stillRecovering.status, "recovering");
        assert.equal(stillRecovering.activeMachineId, "restore-pending");
        assert.equal(stillRecovering.activeEpoch, 1);

        const report = yield* coordinator.preflight(
          "bot-restore-pending",
          "env-A",
          preflightProbe(),
        );
        assert.isTrue(report.ok);
        const recovered = yield* coordinator.reconfirmCoordinator({
          botId: "bot-restore-pending",
          machineId: "env-A",
          expectedEpoch: 1,
        });
        assert.equal(recovered.status, "active");
        assert.equal(recovered.activeMachineId, "env-A");
        assert.equal(recovered.activeEpoch, 2);
        assert.isNull(recovered.pendingSwitchId);
      }),
    ),
);

it.effect(
  "reconfirmCoordinator rejects sentinel targets and requires a fresh preflight for revoked-superseded hosts",
  () =>
    withSwitch((env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-revoked-host", "machine-A");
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
                active_epoch INTEGER NOT NULL DEFAULT 1
              )
            `;
            const nowIso = "2026-01-01T00:00:00.000Z";
            yield* sql`
              INSERT OR REPLACE INTO bots (
                bot_id, name, created_at, updated_at, active_epoch
              )
              VALUES ('bot-revoked-host', 'Revoked Host', ${nowIso}, ${nowIso}, 2)
            `;
            yield* sql`
              UPDATE bot_coordinator_state
              SET active_machine_id = 'revoked-superseded',
                status = 'recovering',
                active_epoch = 2,
                pending_switch_id = NULL
              WHERE bot_id = 'bot-revoked-host'
            `;
          }),
        );

        for (const sentinel of ["restore-pending", "revoked-superseded"]) {
          const rejected = tagged(
            yield* coordinator
              .reconfirmCoordinator({
                botId: "bot-revoked-host",
                machineId: sentinel,
                expectedEpoch: 2,
              })
              .pipe(Effect.flip),
            "BotSwitchConflictError",
          );
          assert.match(rejected.reason, /sentinel/);
        }

        const stillFenced = Option.getOrThrow(
          yield* coordinator.getCoordinatorState("bot-revoked-host"),
        );
        assert.equal(stillFenced.status, "recovering");
        assert.equal(stillFenced.activeMachineId, "revoked-superseded");
        assert.equal(stillFenced.activeEpoch, 2);
        assert.isNull(stillFenced.pendingSwitchId);

        const missing = tagged(
          yield* coordinator
            .reconfirmCoordinator({
              botId: "bot-revoked-host",
              machineId: "machine-A",
              expectedEpoch: 2,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(missing.failures.includes("preflight_missing"));

        const report = yield* coordinator.preflight(
          "bot-revoked-host",
          "machine-A",
          preflightProbe(),
        );
        assert.isTrue(report.ok);
        yield* TestClock.adjust("6 minutes");
        const expired = tagged(
          yield* coordinator
            .reconfirmCoordinator({
              botId: "bot-revoked-host",
              machineId: "machine-A",
              expectedEpoch: 2,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(expired.failures.includes("preflight_expired"));

        const fresh = yield* coordinator.preflight(
          "bot-revoked-host",
          "machine-A",
          preflightProbe(),
        );
        assert.isTrue(fresh.ok);
        const recovered = yield* coordinator.reconfirmCoordinator({
          botId: "bot-revoked-host",
          machineId: "machine-A",
          expectedEpoch: 2,
        });
        assert.equal(recovered.status, "active");
        assert.equal(recovered.activeMachineId, "machine-A");
        assert.equal(recovered.activeEpoch, 3);
        assert.isNull(recovered.pendingSwitchId);
        const botEpoch = yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{ readonly active_epoch: number }>`
              SELECT active_epoch FROM bots WHERE bot_id = 'bot-revoked-host'
            `;
            return Number(rows[0]?.active_epoch);
          }),
        );
        assert.equal(botEpoch, 3);
      }),
    ),
);

it.effect("moveBot sends the bot profile, Home chat and open waits but never a schedule", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const home = yield* Home.BotHomeSnapshot;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      const now = "2026-01-01T00:00:00.000Z";
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      yield* home.syncFile("bot-1", "SOUL.md", "# Soul\n");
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
          yield* sql`
              CREATE TABLE IF NOT EXISTS automations (
                automation_id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                name TEXT NOT NULL,
                time_zone TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
              )
            `;
          yield* sql`
              CREATE TABLE IF NOT EXISTS bot_automation_runs (
                run_id TEXT PRIMARY KEY,
                automation_id TEXT NOT NULL,
                bot_id TEXT NOT NULL,
                trigger TEXT NOT NULL,
                dedupe_key TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
              )
            `;
          yield* sql`
              INSERT INTO bots (
                bot_id, name, created_at, updated_at, active_epoch, template_id, mascot,
                project_bindings_json, status
              ) VALUES (
                'bot-1', 'Moved Bot', ${now}, ${now}, 1, 'tpl-1', 'fox',
                '[{"projectId":"p1"}]', 'active'
              )
            `;
          yield* sql`
              INSERT INTO chats (chat_id, bot_id, kind, title, status, created_at, updated_at)
              VALUES ('chat-home-1', 'bot-1', 'home', 'Home', 'open', ${now}, ${now})
            `;
          yield* sql`
              INSERT INTO waits (
                wait_id, bot_id, chat_id, kind, reason, status, metadata_json, created_at, updated_at
              ) VALUES (
                'wait-1', 'bot-1', 'chat-home-1', 'event', 'Need the owner', 'active', '{}',
                ${now}, ${now}
              )
            `;
          yield* sql`
              INSERT INTO automations (automation_id, bot_id, name, time_zone, created_at, updated_at)
              VALUES ('automation-h-only', 'bot-1', 'H schedule', 'UTC', ${now}, ${now})
            `;
          yield* sql`
              INSERT INTO bot_automation_runs (
                run_id, automation_id, bot_id, trigger, dedupe_key, status, created_at, updated_at
              ) VALUES (
                'run-h-only', 'automation-h-only', 'bot-1', 'schedule', 'dedupe-h', 'scheduled',
                ${now}, ${now}
              )
            `;
        }),
      );

      const transfers: Array<Coordinator.BotSwitchPeerTransferSnapshotInput> = [];
      const transport: Coordinator.BotSwitchPeerTransport = {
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
      };
      const moved = yield* coordinator.moveBot({
        botId: "bot-1",
        targetMachineId: "machine-B",
        switchId: "switch-move-context",
        expectedEpoch: 1,
        peerTransport: transport,
        homeSnapshot: home,
      });
      assert.equal(moved.replayed, false);
      assert.equal(moved.newEpoch, 2);
      assert.equal(moved.toMachineId, "machine-B");

      assert.lengthOf(transfers, 1);
      const transfer = transfers[0];
      assert.equal(transfer?.expectedNewEpoch, 2);
      assert.deepStrictEqual(transfer?.botProfile, {
        name: "Moved Bot",
        templateId: "tpl-1",
        mascot: "fox",
        projectBindings: [{ projectId: "p1" }],
        status: "active",
      });
      assert.equal(transfer?.homeChatId, "chat-home-1");
      assert.lengthOf(transfer?.openWaits ?? [], 1);
      assert.equal(transfer?.openWaits?.[0]?.["wait_id"], "wait-1");
      assert.isFalse(
        Object.hasOwn(transfer ?? {}, "automations"),
        "a move never carries the schedule authority",
      );

      const untouched = yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const automations = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM automations WHERE bot_id = 'bot-1'
            `;
          const runs = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM bot_automation_runs WHERE bot_id = 'bot-1'
            `;
          return [Number(automations[0]?.count ?? 0), Number(runs[0]?.count ?? 0)];
        }),
      );
      assert.deepStrictEqual(untouched, [1, 1]);
    }),
  ),
);

it.effect("moveBot leaves a remote source recovering when post-commit readiness fails", () =>
  withSwitch(
    (env) =>
      Effect.gen(function* () {
        const home = yield* Home.BotHomeSnapshot;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        yield* coordinator.registerCoordinator("bot-1", "machine-remote");
        yield* home.syncFile("bot-1", "SOUL.md", "# Soul\n");
        yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
                CREATE TABLE IF NOT EXISTS bot_home_conflicts (
                  conflict_id TEXT PRIMARY KEY,
                  bot_id TEXT NOT NULL,
                  path TEXT NOT NULL,
                  resolved INTEGER NOT NULL DEFAULT 0
                )
              `;
            yield* sql`
                CREATE TRIGGER fail_after_commit
                AFTER UPDATE OF status ON bot_coordinator_state
                WHEN NEW.status = 'recovering' AND NEW.pending_switch_id IS NOT NULL
                BEGIN
                  INSERT INTO bot_home_conflicts (conflict_id, bot_id, path, resolved)
                  VALUES ('conflict-after-commit', NEW.bot_id, 'SOUL.md', 0);
                END
              `;
          }),
        );
        let aborts = 0;
        let restores = 0;
        const transport: Coordinator.BotSwitchPeerTransport = {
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
            Effect.succeed({
              snapshotDigest: input.manifest.manifestDigest,
              materializedDir: `${env.root}/materialized`,
              verifiedFiles: input.manifest.files.length,
            }),
          commitSnapshotActivation: (input) =>
            Effect.succeed({
              activated: true as const,
              snapshotDigest: input.snapshotDigest,
              materializedDir: `${env.root}/materialized`,
              verifiedFiles: 1,
              leaseExpiresAt: 4_102_444_800_000,
              ready: true,
              activeSessionBindings: 1,
            }),
          abortSnapshotActivation: () =>
            Effect.sync(() => {
              aborts += 1;
            }).pipe(Effect.as({ aborted: true as const, clearedCoordinator: false })),
          demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
          restoreSourceSchedules: () =>
            Effect.sync(() => {
              restores += 1;
            }),
        };
        const failure = tagged(
          yield* coordinator
            .moveBot({
              botId: "bot-1",
              targetMachineId: "machine-target",
              switchId: "switch-post-commit",
              expectedEpoch: 1,
              peerTransport: transport,
              homeSnapshot: home,
            })
            .pipe(Effect.flip),
          "BotPreflightFailedError",
        );
        assert.isTrue(
          failure.failures.some((reason) => reason.includes("unresolved_home_conflict")),
        );
        assert.equal(aborts, 1);
        assert.equal(restores, 1);
        const state = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
        assert.equal(state.status, "recovering");
        assert.equal(state.activeMachineId, "machine-remote");
        assert.equal(state.activeEpoch, 2);
        assert.isNull(state.pendingSwitchId);
        const raw = yield* runSql(
          env.dbPath,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{
              readonly active_switch_id: string | null;
              readonly status: string;
              readonly active_machine_id: string;
              readonly active_epoch: number;
            }>`
                SELECT active_switch_id, status, active_machine_id, active_epoch
                FROM bot_coordinator_state
                WHERE bot_id = 'bot-1'
              `;
            return rows[0];
          }),
        );
        assert.equal(raw?.status, "recovering");
        assert.equal(raw?.active_machine_id, "machine-remote");
        assert.equal(Number(raw?.active_epoch), 2);
        assert.isNull(raw?.active_switch_id ?? null);
        const switchRow = Option.getOrThrow(yield* coordinator.getSwitch("switch-post-commit"));
        assert.equal(switchRow.status, "failed");
      }),
    { localMachineId: "machine-local" },
  ),
);

it.effect("MoveBotResult exposes homeChatId and homeThreadId on move and idempotent replay", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const home = yield* Home.BotHomeSnapshot;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      yield* home.syncFile("bot-1", "SOUL.md", "# Soul\n");

      let commits = 0;
      let transfers = 0;
      const transport: Coordinator.BotSwitchPeerTransport = {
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
            transfers += 1;
            return {
              snapshotDigest: input.manifest.manifestDigest,
              materializedDir: `${env.root}/materialized`,
              verifiedFiles: input.manifest.files.length,
            };
          }),
        commitSnapshotActivation: (input) =>
          Effect.sync(() => {
            commits += 1;
            return {
              activated: true as const,
              homeChatId: "chat-home-1",
              homeThreadId: "thread-home-1",
              snapshotDigest: input.snapshotDigest,
              materializedDir: `${env.root}/materialized`,
              verifiedFiles: 1,
              leaseExpiresAt: 4_102_444_800_000,
              ready: true,
              activeSessionBindings: 1,
            };
          }),
        abortSnapshotActivation: () =>
          Effect.succeed({ aborted: true as const, clearedCoordinator: false }),
        demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
        restoreSourceSchedules: () => Effect.void,
      };

      const input = {
        botId: "bot-1",
        targetMachineId: "machine-B",
        switchId: "switch-move-home-ids",
        expectedEpoch: 1,
        peerTransport: transport,
        homeSnapshot: home,
      } as const;
      const moved = yield* coordinator.moveBot(input);
      assert.equal(moved.replayed, false);
      assert.equal(moved.homeChatId, "chat-home-1");
      assert.equal(moved.homeThreadId, "thread-home-1");

      const replayed = yield* coordinator.moveBot(input);
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.homeChatId, "chat-home-1");
      assert.equal(replayed.homeThreadId, "thread-home-1");
      assert.equal(commits, 1);
      assert.equal(transfers, 1);
    }),
  ),
);

it.effect("coordinator state exposes recordedHomeMachineId only when it is recorded", () =>
  withSwitch((env) =>
    Effect.gen(function* () {
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      yield* coordinator.registerCoordinator("bot-1", "machine-A");
      const initial = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.isUndefined(initial.recordedHomeMachineId);

      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            UPDATE bot_coordinator_state
            SET home_machine_id = 'machine-home'
            WHERE bot_id = 'bot-1'
          `;
        }),
      );
      const recorded = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.equal(recorded.recordedHomeMachineId, "machine-home");

      yield* runSql(
        env.dbPath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            UPDATE bot_coordinator_state
            SET home_machine_id = '   '
            WHERE bot_id = 'bot-1'
          `;
        }),
      );
      const blank = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
      assert.isUndefined(blank.recordedHomeMachineId);
    }),
  ),
);

it.effect(
  "cancelling a paused switch best-effort aborts the target activation and revokes a possibly active target",
  () =>
    Effect.gen(function* () {
      const aborts: Array<Coordinator.BotSwitchPeerAbortSnapshotInput> = [];
      const revokes: Array<Coordinator.BotSwitchPeerRevokeInput> = [];
      let abortBehavior: "cleared" | "not_cleared" | "fail" = "cleared";
      let revokeFails = false;
      const transport: Coordinator.BotSwitchPeerTransport = {
        probeTarget: () => Effect.die("cancelSwitch must not probe the target"),
        transferSnapshotAndMaterialize: () =>
          Effect.die("cancelSwitch must not transfer a snapshot"),
        commitSnapshotActivation: () => Effect.die("cancelSwitch must not commit the target"),
        abortSnapshotActivation: (input) =>
          Effect.suspend(() => {
            aborts.push(input);
            if (abortBehavior === "fail") {
              return Effect.fail(
                new Coordinator.BotSwitchPeerError({
                  machineId: input.targetMachineId,
                  operation: "abortSnapshotActivation",
                  reason: "target unreachable",
                }),
              );
            }
            return Effect.succeed({
              aborted: true as const,
              clearedCoordinator: abortBehavior === "cleared",
            });
          }),
        revokeOldCoordinator: (input) =>
          Effect.suspend(() => {
            revokes.push(input);
            return revokeFails
              ? Effect.fail(
                  new Coordinator.BotSwitchPeerError({
                    machineId: input.machineId,
                    operation: "revokeOldCoordinator",
                    reason: "target unreachable",
                  }),
                )
              : Effect.void;
          }),
        demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
        restoreSourceSchedules: () => Effect.void,
      };
      yield* withSwitch(
        () =>
          Effect.gen(function* () {
            const coordinator = yield* Coordinator.BotCoordinatorSwitch;
            yield* coordinator.registerCoordinator("bot-1", "machine-A");
            yield* coordinator.preflight("bot-1", "machine-B", preflightProbe());

            yield* coordinator.initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-cancel-target-live",
              expectedEpoch: 1,
              sourceOffline: false,
            });
            const cleared = yield* coordinator.cancelSwitch("bot-1", "switch-cancel-target-live");
            assert.equal(cleared.status, "failed");
            assert.lengthOf(aborts, 1);
            assert.deepEqual(aborts[0], {
              targetMachineId: "machine-B",
              botId: "bot-1",
              switchId: "switch-cancel-target-live",
              expectedEpoch: 2,
            });
            assert.lengthOf(revokes, 0, "a target that was not active needs no revoke request");

            abortBehavior = "not_cleared";
            yield* coordinator.initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-cancel-target-activated",
              expectedEpoch: 1,
              sourceOffline: false,
            });
            const revoked = yield* coordinator.cancelSwitch(
              "bot-1",
              "switch-cancel-target-activated",
            );
            assert.equal(revoked.status, "failed");
            assert.lengthOf(aborts, 2);
            assert.lengthOf(revokes, 1);
            assert.deepEqual(revokes[0], {
              machineId: "machine-B",
              botId: "bot-1",
              supersededByEpoch: 3,
              switchId: "switch-cancel-target-activated",
            });

            abortBehavior = "fail";
            revokeFails = true;
            yield* coordinator.initiateSwitch("bot-1", "machine-B", {
              switchId: "switch-cancel-target-unreachable",
              expectedEpoch: 1,
              sourceOffline: false,
            });
            const degraded = yield* coordinator.cancelSwitch(
              "bot-1",
              "switch-cancel-target-unreachable",
            );
            assert.equal(degraded.status, "failed");
            assert.lengthOf(aborts, 3);
            assert.lengthOf(revokes, 2);
            const restored = Option.getOrThrow(yield* coordinator.getCoordinatorState("bot-1"));
            assert.equal(restored.status, "active");
            assert.equal(restored.activeMachineId, "machine-A");
            assert.isNull(restored.pendingSwitchId);
          }),
        { localMachineId: "machine-A", peerTransport: transport },
      );
    }),
);
