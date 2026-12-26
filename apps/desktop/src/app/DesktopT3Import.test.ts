// oxlint-disable effecttsgo/node-builtin-import -- The tests build throwaway staged imports and inspect backup files directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { applyPendingT3ImportIfPresent } from "./DesktopT3Import.ts";

const layerForStateDir = (root: string, stateDir: string) =>
  Layer.succeed(
    DesktopEnvironment.DesktopEnvironment,
    DesktopEnvironment.DesktopEnvironment.of({
      homeDirectory: root,
      stateDir,
      isDevelopment: false,
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
  );

const makeTempDir = (prefix: string) => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));

const listFiles = async (directory: string): Promise<ReadonlyArray<string>> => {
  try {
    return (await NodeFSP.readdir(directory)).sort();
  } catch {
    return [];
  }
};

describe("DesktopT3Import", () => {
  it.effect("returns immediately without touching disk when no pending import exists", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-noop-"));
      try {
        const stateDir = NodePath.join(root, ".chaos-code", "userdata");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(stateDir, "statev2.sqlite"), "existing-db");
          await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "{}");
        });
        const filesBefore = yield* Effect.promise(() => listFiles(stateDir));
        const applied = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );

        assert.isFalse(applied);
        assert.deepEqual(yield* Effect.promise(() => listFiles(stateDir)), filesBefore);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "statev2.sqlite"), "utf8"),
          ),
          "existing-db",
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "applies a staged import atomically, backs up existing state, and clears the pending folder",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-apply-"));
        try {
          const stateDir = NodePath.join(root, ".chaos-code", "userdata");
          const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(pendingDir, "attachments"), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(pendingDir, "themes"), { recursive: true });
            await NodeFSP.mkdir(stateDir, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(stateDir, "statev2.sqlite"), "old-db");
            await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "old-settings");
            await NodeFSP.writeFile(NodePath.join(stateDir, "statev2.sqlite-wal"), "stale-wal");
            await NodeFSP.writeFile(NodePath.join(stateDir, "statev2.sqlite-shm"), "stale-shm");
            await NodeFSP.writeFile(
              NodePath.join(stateDir, "statev2.sqlite-journal"),
              "stale-journal",
            );
            await NodeFSP.writeFile(NodePath.join(pendingDir, "statev2.sqlite"), "new-db");
            await NodeFSP.writeFile(NodePath.join(pendingDir, "settings.json"), "new-settings");
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "keybindings.json"),
              "new-keybindings",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "attachments", "a.bin"),
              "new-attachment",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "themes", "nightfall.json"),
              "new-theme",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "ready.json"),
              JSON.stringify({ version: 1 }),
            );
          });

          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isTrue(applied);

          const files = yield* Effect.promise(() => listFiles(stateDir));
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "statev2.sqlite"), "utf8"),
            ),
            "new-db",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "settings.json"), "utf8"),
            ),
            "new-settings",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "keybindings.json"), "utf8"),
            ),
            "new-keybindings",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "attachments", "a.bin"), "utf8"),
            ),
            "new-attachment",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "themes", "nightfall.json"), "utf8"),
            ),
            "new-theme",
          );
          assert.isFalse(files.includes("statev2.sqlite-wal"));
          assert.isFalse(files.includes("statev2.sqlite-shm"));
          assert.isFalse(files.includes("statev2.sqlite-journal"));
          assert.isFalse(files.includes(".pending-t3-import"));

          const dbBackups = files.filter((name) =>
            /^statev2\.sqlite\.pre-import-.+\.bak$/.test(name),
          );
          const settingsBackups = files.filter((name) =>
            /^settings\.json\.pre-import-.+\.bak$/.test(name),
          );
          assert.equal(dbBackups.length, 1);
          assert.equal(settingsBackups.length, 1);
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, dbBackups[0]!), "utf8"),
            ),
            "old-db",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, settingsBackups[0]!), "utf8"),
            ),
            "old-settings",
          );

          const second = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isFalse(second);
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
  );
});
