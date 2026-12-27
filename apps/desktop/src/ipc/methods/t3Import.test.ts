// oxlint-disable effecttsgo/node-builtin-import -- The tests build throwaway T3 and Chaos data folders with node:sqlite and inspect files directly.
/* oxlint-disable t3code/no-mock-soup-in-tests -- Electron's shell.openPath is a native boundary; this test mocks only electron and invokes the IPC handlers directly against real temp folders */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { DesktopT3ImportProgressSchema, DesktopT3ImportStatusSchema } from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

const { openPath } = vi.hoisted(() => ({
  openPath: vi.fn(async (_path: string) => ""),
}));

vi.mock("electron", () => ({
  shell: { openPath },
  clipboard: { writeText: async () => undefined },
}));

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import {
  getT3ImportProgress,
  getT3ImportStatus,
  openChaosDataFolder,
  relaunchForT3Import,
  startT3Import,
} from "./t3Import.ts";

const exists = async (path: string): Promise<boolean> =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

const decodeStatus = Schema.decodeUnknownEffect(DesktopT3ImportStatusSchema);
const decodeProgress = Schema.decodeUnknownEffect(DesktopT3ImportProgressSchema);

const makeFixture = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-desktop-t3-import-"));
  const sourceDir = NodePath.join(root, ".t3", "userdata");
  const targetDir = NodePath.join(root, ".chaos-code", "userdata");
  await NodeFSP.mkdir(NodePath.join(sourceDir, "attachments"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sourceDir, "themes"), { recursive: true });
  const database = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
  database.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY);
    CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY);
    CREATE TABLE auth_sessions (session_id TEXT PRIMARY KEY);
    INSERT INTO projection_projects VALUES ('p1');
    INSERT INTO projection_threads VALUES ('t1'), ('t2');
    INSERT INTO auth_sessions VALUES ('secret-session');
  `);
  database.close();
  await NodeFSP.writeFile(
    NodePath.join(sourceDir, "settings.json"),
    JSON.stringify({ theme: "dark" }),
  );
  await NodeFSP.writeFile(NodePath.join(sourceDir, "keybindings.json"), JSON.stringify({}));
  await NodeFSP.writeFile(NodePath.join(sourceDir, "themes", "nightfall.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "attachments", "a.bin"), "attachment");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "environment-id"), "official\n");
  await NodeFSP.mkdir(NodePath.join(sourceDir, "secrets"), { recursive: true });
  return { root, sourceDir, targetDir };
};

const makeLayer = (input: {
  readonly root: string;
  readonly targetDir: string;
  readonly sourceDir: string;
  readonly relaunchReasons: Array<string>;
}) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(HostProcess.Environment, { CHAOS_CODE_T3_DATA_DIR: input.sourceDir }),
    Layer.succeed(
      DesktopEnvironment.DesktopEnvironment,
      DesktopEnvironment.DesktopEnvironment.of({
        homeDirectory: input.root,
        stateDir: input.targetDir,
        isDevelopment: false,
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
    ),
    Layer.succeed(
      DesktopLifecycle.DesktopLifecycle,
      DesktopLifecycle.DesktopLifecycle.of({
        relaunch: (reason) =>
          Effect.sync(() => {
            input.relaunchReasons.push(reason);
          }),
        register: () => Effect.void,
      }),
    ),
    DesktopShutdown.layer,
    DesktopState.layer,
    Layer.succeed(
      DesktopWindow.DesktopWindow,
      DesktopWindow.DesktopWindow.of({} as DesktopWindow.DesktopWindow["Service"]),
    ),
    Layer.succeed(
      ElectronApp.ElectronApp,
      ElectronApp.ElectronApp.of({} as ElectronApp.ElectronApp["Service"]),
    ),
    Layer.succeed(
      ElectronTheme.ElectronTheme,
      ElectronTheme.ElectronTheme.of({} as ElectronTheme.ElectronTheme["Service"]),
    ),
  );

describe("T3 import desktop IPC", () => {
  it.effect("inspects the detected or chosen T3 data folder without copying it", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(makeFixture);
      try {
        const relaunchReasons: Array<string> = [];
        const layer = makeLayer({
          root: fixture.root,
          targetDir: fixture.targetDir,
          sourceDir: fixture.sourceDir,
          relaunchReasons,
        });
        const status = yield* getT3ImportStatus
          .handler(undefined)
          .pipe(Effect.flatMap(decodeStatus), Effect.provide(layer));
        assert.equal(status.sourceDir, fixture.sourceDir);
        assert.equal(status.targetDir, fixture.targetDir);
        assert.isTrue(status.sourceExists);
        assert.isAbove(status.databaseBytes, 0);
        assert.equal(status.attachmentBytes, "attachment".length);
        assert.isTrue(status.hasSettings);
        assert.isTrue(status.hasKeybindings);
        assert.isTrue(status.hasThemes);
        assert.isFalse(status.targetDatabaseExists);
        assert.equal(status.targetDatabaseBytes, 0);
        assert.isFalse(status.pendingImportReady);
        for (const skipped of ["auth_*", "peer_environment_links", "environment-id", "secrets"]) {
          assert.include(status.skippedFiles, skipped);
        }
        assert.equal(status.progress.phase, "idle");
        assert.isFalse(yield* Effect.promise(() => exists(fixture.targetDir)));

        const missingDir = NodePath.join(fixture.root, "other-t3");
        const missing = yield* getT3ImportStatus
          .handler(missingDir)
          .pipe(Effect.flatMap(decodeStatus), Effect.provide(layer));
        assert.equal(missing.sourceDir, missingDir);
        assert.isFalse(missing.sourceExists);
        assert.equal(missing.databaseBytes, 0);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("starts config_only imports immediately and leaves the database alone", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(makeFixture);
      try {
        const relaunchReasons: Array<string> = [];
        const layer = makeLayer({
          root: fixture.root,
          targetDir: fixture.targetDir,
          sourceDir: fixture.sourceDir,
          relaunchReasons,
        });
        const status = yield* startT3Import
          .handler({ mode: "config_only" })
          .pipe(Effect.flatMap(decodeStatus), Effect.provide(layer));
        assert.equal(status.progress.phase, "completed");
        assert.equal(status.progress.mode, "config_only");
        const targetExists = (path: string) => Effect.promise(() => exists(path));
        assert.isTrue(yield* targetExists(NodePath.join(fixture.targetDir, "settings.json")));
        assert.isTrue(yield* targetExists(NodePath.join(fixture.targetDir, "keybindings.json")));
        assert.isTrue(
          yield* targetExists(NodePath.join(fixture.targetDir, "themes", "nightfall.json")),
        );
        assert.isFalse(yield* targetExists(NodePath.join(fixture.targetDir, "statev2.sqlite")));
        assert.isFalse(yield* targetExists(NodePath.join(fixture.targetDir, "attachments")));
        const progress = yield* getT3ImportProgress
          .handler(undefined)
          .pipe(Effect.flatMap(decodeProgress), Effect.provide(layer));
        assert.equal(progress.phase, "completed");
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "stages a full_snapshot for relaunch, opens the data folder, and relaunches Chaos",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(makeFixture);
        try {
          const relaunchReasons: Array<string> = [];
          const layer = makeLayer({
            root: fixture.root,
            targetDir: fixture.targetDir,
            sourceDir: fixture.sourceDir,
            relaunchReasons,
          });
          const status = yield* startT3Import
            .handler({ mode: "full_snapshot" })
            .pipe(Effect.flatMap(decodeStatus), Effect.provide(layer));
          assert.equal(status.progress.phase, "ready_to_relaunch");
          assert.equal(status.progress.mode, "full_snapshot");
          assert.isTrue(status.pendingImportReady);
          assert.isTrue(
            yield* Effect.promise(() =>
              exists(NodePath.join(fixture.targetDir, ".pending-t3-import", "ready.json")),
            ),
          );
          assert.isFalse(
            yield* Effect.promise(() => exists(NodePath.join(fixture.targetDir, "statev2.sqlite"))),
          );
          const progress = yield* getT3ImportProgress
            .handler(undefined)
            .pipe(Effect.flatMap(decodeProgress), Effect.provide(layer));
          assert.equal(progress.phase, "ready_to_relaunch");

          openPath.mockClear();
          yield* openChaosDataFolder.handler(undefined).pipe(Effect.provide(layer));
          assert.deepEqual(openPath.mock.calls, [[fixture.targetDir]]);

          yield* relaunchForT3Import.handler(undefined).pipe(Effect.provide(layer));
          assert.deepEqual(relaunchReasons, ["t3-import"]);
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
        }
      }),
  );

  it.effect("marks the progress as failed when the source database is missing", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(makeFixture);
      try {
        const relaunchReasons: Array<string> = [];
        const layer = makeLayer({
          root: fixture.root,
          targetDir: fixture.targetDir,
          sourceDir: NodePath.join(fixture.root, "missing-t3"),
          relaunchReasons,
        });
        const result = yield* startT3Import
          .handler({ mode: "full_snapshot" })
          .pipe(Effect.provide(layer), Effect.result);
        assert.equal(result._tag, "Failure");
        const progress = yield* getT3ImportProgress
          .handler(undefined)
          .pipe(Effect.flatMap(decodeProgress), Effect.provide(layer));
        assert.equal(progress.phase, "failed");
        assert.isNotNull(progress.error);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
      }
    }),
  );
});
