import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ServerConfig from "./config.ts";

it.effect("derives state files under the Chaos Code home's userdata directory", () =>
  Effect.gen(function* () {
    const paths = yield* ServerConfig.deriveServerPaths("/home/alice/.chaos-code", undefined);
    assert.equal(paths.stateDir, "/home/alice/.chaos-code/userdata");
    assert.equal(paths.dbPath, "/home/alice/.chaos-code/userdata/statev2.sqlite");
    assert.equal(paths.attachmentsDir, "/home/alice/.chaos-code/userdata/attachments");
    assert.equal(paths.settingsPath, "/home/alice/.chaos-code/userdata/settings.json");
    assert.equal(paths.keybindingsConfigPath, "/home/alice/.chaos-code/userdata/keybindings.json");
    assert.equal(paths.environmentThemesDir, "/home/alice/.chaos-code/userdata/themes");
    assert.equal(paths.environmentIdPath, "/home/alice/.chaos-code/userdata/environment-id");
    assert.equal(
      paths.serverRuntimeStatePath,
      "/home/alice/.chaos-code/userdata/server-runtime.json",
    );
    assert.equal(paths.secretsDir, "/home/alice/.chaos-code/userdata/secrets");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps implicit dev state separate unless the base dir was explicit", () =>
  Effect.gen(function* () {
    const devUrl = new URL("http://localhost:5173");
    const implicit = yield* ServerConfig.deriveServerPaths("/home/alice/.chaos-code", devUrl);
    const explicit = yield* ServerConfig.deriveServerPaths("/home/alice/.chaos-code", devUrl, {
      baseDirIsExplicit: true,
    });
    assert.equal(implicit.stateDir, "/home/alice/.chaos-code/dev");
    assert.equal(explicit.stateDir, "/home/alice/.chaos-code/userdata");
  }).pipe(Effect.provide(NodeServices.layer)),
);
