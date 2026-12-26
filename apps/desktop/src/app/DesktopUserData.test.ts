import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

it.effect("uses a distinct Chaos Code profile and migrates only Chaos Code legacy keys", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "chaos-code-profile-" });
    const destination = path.join(directory, "chaos-code");
    const state = '{"os_crypt":{"encrypted_key":"test-encrypted-key"}}';
    const officialSource = path.join(directory, "t3code");
    const legacySource = path.join(directory, "Chaos Code (Alpha)");
    yield* fs.makeDirectory(path.join(legacySource, "IndexedDB"), { recursive: true });
    yield* fs.makeDirectory(path.join(officialSource, "IndexedDB"), { recursive: true });
    yield* fs.writeFileString(path.join(legacySource, "Local State"), state);
    yield* fs.writeFileString(path.join(officialSource, "Local State"), "official T3");
    yield* fs.writeFileString(
      path.join(legacySource, "IndexedDB", "LOCK"),
      "V1 owns this database",
    );
    const resolved = yield* resolveUserDataPath({
      appDataDirectory: directory,
      isDevelopment: false,
      platform: "win32",
    });
    assert.equal(resolved, destination);
    assert.equal(yield* fs.readFileString(path.join(destination, "Local State")), state);
    assert.isFalse(yield* fs.exists(path.join(destination, "IndexedDB")));
    yield* fs.writeFileString(path.join(destination, "Local State"), "existing Chaos Code state");
    yield* resolveUserDataPath({
      appDataDirectory: directory,
      isDevelopment: false,
      platform: "win32",
    });
    assert.equal(
      yield* fs.readFileString(path.join(destination, "Local State")),
      "existing Chaos Code state",
    );
    const officialOnlyDirectory = yield* fs.makeTempDirectoryScoped({
      prefix: "chaos-code-official-only-",
    });
    yield* fs.makeDirectory(path.join(officialOnlyDirectory, "T3 Code (Alpha)"), {
      recursive: true,
    });
    yield* fs.writeFileString(
      path.join(officialOnlyDirectory, "T3 Code (Alpha)", "Local State"),
      "official T3",
    );
    yield* fs.makeDirectory(path.join(officialOnlyDirectory, "t3code"), { recursive: true });
    yield* fs.writeFileString(
      path.join(officialOnlyDirectory, "t3code", "Local State"),
      "official T3",
    );
    const isolated = yield* resolveUserDataPath({
      appDataDirectory: officialOnlyDirectory,
      isDevelopment: false,
      platform: "win32",
    });
    assert.equal(isolated, path.join(officialOnlyDirectory, "chaos-code"));
    assert.isFalse(yield* fs.exists(path.join(isolated, "Local State")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([{ profile: "written by Electron 44.10.0", marker: "44.10.0" }])(
  "clears GPU caches $profile once when Electron 44.10.1 starts",
  ({ marker }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
      for (const name of gpuCacheDirectories) {
        yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
        yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
      }
      yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
      yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
      if (marker !== undefined) {
        yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
      }

      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

      const survivingCaches: Array<string> = [];
      for (const name of gpuCacheDirectories) {
        if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
      }
      assert.deepStrictEqual(survivingCaches, []);
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
        "profile",
      );
      assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

      yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
      yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
        "44.10.1 shaders",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
