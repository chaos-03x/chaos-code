import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PersistedSavedEnvironmentRecord } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const decodeConnectionCatalog = Schema.decodeEffect(
  Schema.fromJsonString(ConnectionCatalogDocument),
);
const encodeLegacySavedEnvironments = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), records: Schema.Array(Schema.Unknown) }),
  ),
);
// `key` models Electron's os_crypt key: replacing it orphans everything encrypted before.
function safeStorageServiceFor(
  available: boolean,
  key: Ref.Ref<string> | null = null,
  onDecrypt?: () => void,
): ElectronSafeStorage.ElectronSafeStorage["Service"] {
  const prefix = Effect.gen(function* () {
    return key === null ? "encrypted:" : `encrypted:${yield* Ref.get(key)}:`;
  });
  return {
    isEncryptionAvailable: Effect.succeed(available),
    encryptString: (value) =>
      prefix.pipe(Effect.map((current) => textEncoder.encode(`${current}${value}`))),
    decryptString: (value) => {
      return Effect.gen(function* () {
        onDecrypt?.();
        const decoded = textDecoder.decode(value);
        const current = yield* prefix;
        if (!decoded.startsWith(current)) {
          return yield* new ElectronSafeStorage.ElectronSafeStorageDecryptError({
            cause: new Error("invalid encrypted catalog"),
          });
        }
        return decoded.slice(current.length);
      });
    },
    selectedStorageBackend: Effect.succeedNone,
  } satisfies ElectronSafeStorage.ElectronSafeStorage["Service"];
}

function layerForService(
  baseDir: string,
  safeStorage: ElectronSafeStorage.ElectronSafeStorage["Service"],
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer,
) {
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
    ),
  );
  const layerDependencies = Layer.mergeAll(
    layerEnvironment,
    Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, safeStorage),
    NodeServices.layer,
    NodeCrypto.layer,
    fileSystemLayer,
  );
  const layerSavedEnvironments = DesktopSavedEnvironments.layer.pipe(
    Layer.provideMerge(layerDependencies),
  );

  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(layerSavedEnvironments),
    Layer.provideMerge(layerDependencies),
  );
}

function layerFor(
  baseDir: string,
  encryptionAvailable = true,
  key: Ref.Ref<string> | null = null,
  onDecrypt?: () => void,
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer,
) {
  return layerForService(
    baseDir,
    safeStorageServiceFor(encryptionAvailable, key, onDecrypt),
    fileSystemLayer,
  );
}

const withStore = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore>,
  encryptionAvailable = true,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-connection-catalog-test-",
    });
    return yield* effect.pipe(Effect.provide(layerFor(baseDir, encryptionAvailable)));
  }).pipe(Effect.provide(NodeServices.layer));

const decodeEncryptedCatalogDocument = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), encryptedCatalog: Schema.String }),
  ),
);

const encryptedCatalogFormat = (raw: string) =>
  ElectronSafeStorage.inspectEncodedSecretFormat(
    decodeEncryptedCatalogDocument(raw).encryptedCatalog,
  );

const bearerCatalog = (token: string) =>
  JSON.stringify({
    schemaVersion: 1,
    targets: [
      {
        _tag: "BearerConnectionTarget",
        environmentId: "remote-environment",
        label: "Remote",
        connectionId: "bearer:remote-environment",
      },
    ],
    profiles: [
      {
        _tag: "BearerConnectionProfile",
        connectionId: "bearer:remote-environment",
        environmentId: "remote-environment",
        label: "Remote",
        httpBaseUrl: "https://remote.example.com/",
        wsBaseUrl: "wss://remote.example.com/",
      },
    ],
    credentials: [
      {
        connectionId: "bearer:remote-environment",
        credential: { _tag: "BearerConnectionCredential", token },
      },
    ],
    remoteDpopTokens: [],
    disabledEnvironmentIds: [],
    pinnedEnvironmentIds: [],
  });

function keychainBridgeFor(options?: {
  readonly available?: boolean;
  readonly decryptError?: unknown;
  readonly onDecrypt?: () => void;
}): ElectronSafeStorage.KeychainSafeStorageBridge {
  return {
    isEncryptionAvailable: () => options?.available ?? true,
    encryptString: (value) => Buffer.from(`v10:${value}`, "utf8"),
    decryptString: (value) => {
      options?.onDecrypt?.();
      if (options?.decryptError !== undefined) throw options.decryptError;
      const decoded = Buffer.from(value).toString("utf8");
      if (!decoded.startsWith("v10:")) {
        throw new Error("not a keychain secret");
      }
      return decoded.slice(4);
    },
  };
}

const localSafeStorageFor = (
  baseDir: string,
  keychain: ElectronSafeStorage.KeychainSafeStorageBridge,
) =>
  ElectronSafeStorage.makeMacAdHocLocalStorage({
    homeDirectory: baseDir,
    env: { CHAOS_CODE_HOME: baseDir },
    keychainSafeStorage: keychain,
  });

const keychainSafeStorageFor = (
  baseDir: string,
  keychain: ElectronSafeStorage.KeychainSafeStorageBridge,
) =>
  ElectronSafeStorage.makeHybridSafeStorageService({
    homeDirectory: baseDir,
    env: { CHAOS_CODE_HOME: baseDir },
    writeFormat: "keychain",
    keychain,
  });

const runStore = <A, E, R>(
  baseDir: string,
  safeStorage: ElectronSafeStorage.ElectronSafeStorage["Service"],
  effect: Effect.Effect<A, E, R | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore>,
) => effect.pipe(Effect.provide(layerForService(baseDir, safeStorage)));

describe("DesktopConnectionCatalogStore", () => {
  const emptyCatalog =
    '{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}';

  it.effect("persists and reads an encrypted connection catalog", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalog = '{"schemaVersion":1,"targets":[]}';

        assert.isTrue(yield* store.set(catalog));
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
      }),
    ),
  );

  it.effect("does not persist when secure storage is unavailable", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        assert.isFalse(yield* store.set("{}"));
        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
      false,
    ),
  );

  it.effect("migrates legacy relay, SSH, bearer profile, and credential data", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const records: readonly PersistedSavedEnvironmentRecord[] = [
          {
            environmentId: EnvironmentId.make("relay-environment"),
            label: "Relay",
            httpBaseUrl: "https://relay.example.com/",
            wsBaseUrl: "wss://relay.example.com/",
            createdAt: "2026-06-01T00:00:00.000Z",
            lastConnectedAt: null,
            relayManaged: { relayUrl: "https://relay-control.example.com/" },
          },
          {
            environmentId: EnvironmentId.make("ssh-environment"),
            label: "SSH",
            httpBaseUrl: "http://127.0.0.1:41773/",
            wsBaseUrl: "ws://127.0.0.1:41773/",
            createdAt: "2026-06-02T00:00:00.000Z",
            lastConnectedAt: null,
            desktopSsh: {
              alias: "devbox",
              hostname: "devbox.example.com",
              username: "julius",
              port: 22,
            },
          },
          {
            environmentId: EnvironmentId.make("bearer-environment"),
            label: "Bearer",
            httpBaseUrl: "https://bearer.example.com/",
            wsBaseUrl: "wss://bearer.example.com/",
            createdAt: "2026-06-03T00:00:00.000Z",
            lastConnectedAt: null,
          },
        ];
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          yield* encodeLegacySavedEnvironments({
            version: 1,
            records: records.map((record) =>
              record.environmentId === "bearer-environment"
                ? {
                    ...record,
                    encryptedBearerToken: Base64.encode(
                      textEncoder.encode("encrypted:legacy-token"),
                    ),
                  }
                : record,
            ),
          }),
        );

        const migrated = yield* store.get;
        assert.isTrue(Option.isSome(migrated));
        if (Option.isNone(migrated)) {
          return;
        }
        const catalog = yield* decodeConnectionCatalog(migrated.value);

        assert.deepInclude(catalog.targets[0], {
          _tag: "RelayConnectionTarget",
          environmentId: EnvironmentId.make("relay-environment"),
          label: "Relay",
        });
        assert.deepInclude(catalog.targets[1], {
          _tag: "SshConnectionTarget",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          connectionId: "ssh:ssh-environment",
        });
        assert.deepInclude(catalog.targets[2], {
          _tag: "BearerConnectionTarget",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          connectionId: "bearer:bearer-environment",
        });
        assert.deepInclude(catalog.profiles[0], {
          _tag: "SshConnectionProfile",
          connectionId: "ssh:ssh-environment",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          target: {
            alias: "devbox",
            hostname: "devbox.example.com",
            username: "julius",
            port: 22,
          },
        });
        assert.deepInclude(catalog.profiles[1], {
          _tag: "BearerConnectionProfile",
          connectionId: "bearer:bearer-environment",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          httpBaseUrl: "https://bearer.example.com/",
          wsBaseUrl: "wss://bearer.example.com/",
        });
        assert.equal(catalog.credentials.length, 1);
        assert.equal(catalog.credentials[0]?.connectionId, "bearer:bearer-environment");
        assert.equal(catalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
        if (catalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
          assert.equal(catalog.credentials[0].credential.token, "legacy-token");
        }

        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          '{"version":1,"records":[]}',
        );
        assert.deepEqual(yield* store.get, migrated);
      }),
    ),
  );

  it.effect(
    "migrates legacy profiles when the ad-hoc local backend cannot decrypt a Chromium bearer token",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-connection-catalog-test-",
        });
        const safeStorage = ElectronSafeStorage.makeMacAdHocLocalStorage({
          homeDirectory: baseDir,
          env: { CHAOS_CODE_HOME: baseDir },
        });
        yield* Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const records: readonly PersistedSavedEnvironmentRecord[] = [
            {
              environmentId: EnvironmentId.make("ssh-environment"),
              label: "SSH",
              httpBaseUrl: "http://127.0.0.1:41773/",
              wsBaseUrl: "ws://127.0.0.1:41773/",
              createdAt: "2026-06-02T00:00:00.000Z",
              lastConnectedAt: null,
              desktopSsh: {
                alias: "devbox",
                hostname: "devbox.example.com",
                username: "julius",
                port: 22,
              },
            },
            {
              environmentId: EnvironmentId.make("legacy-bearer"),
              label: "Legacy Bearer",
              httpBaseUrl: "https://legacy.example.com/",
              wsBaseUrl: "wss://legacy.example.com/",
              createdAt: "2026-06-03T00:00:00.000Z",
              lastConnectedAt: null,
            },
          ];
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          const legacyRegistry = yield* encodeLegacySavedEnvironments({
            version: 1,
            records: records.map((record) =>
              record.environmentId === "legacy-bearer"
                ? {
                    ...record,
                    encryptedBearerToken: Base64.encode(
                      textEncoder.encode("v10:chromium-encrypted-token"),
                    ),
                  }
                : record,
            ),
          });
          const legacyRegistryContents = `${legacyRegistry}\n`;
          yield* fileSystem.writeFileString(
            environment.savedEnvironmentRegistryPath,
            legacyRegistryContents,
          );

          const migrated = yield* store.get;
          assert.isTrue(Option.isSome(migrated));
          if (Option.isNone(migrated)) return;
          const catalog = yield* decodeConnectionCatalog(migrated.value);

          assert.equal(catalog.profiles.length, 2);
          assert.isTrue(
            catalog.profiles.some(
              (profile) =>
                profile._tag === "BearerConnectionProfile" &&
                String(profile.environmentId) === "legacy-bearer",
            ),
          );
          assert.deepEqual(catalog.credentials, []);
          assert.equal(
            yield* fileSystem.readFileString(environment.savedEnvironmentRegistryPath),
            legacyRegistryContents,
          );
        }).pipe(Effect.provide(layerForService(baseDir, safeStorage)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves a catalog encrypted with a lost key and starts a fresh one", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      assert.isTrue(yield* store.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      yield* Ref.set(key, "regenerated-key");

      const results = yield* Effect.all([store.get, store.get], { concurrency: "unbounded" });
      assert.deepStrictEqual(results, [Option.none(), Option.none()]);
      const findBackups = Effect.gen(function* () {
        const backups: Array<string> = [];
        for (const name of yield* fileSystem.readDirectory(stateDir)) {
          const entryPath = path.join(stateDir, name);
          if (
            entryPath !== catalogPath &&
            (yield* fileSystem.readFileString(entryPath)) === original
          ) {
            backups.push(entryPath);
          }
        }
        return backups;
      });
      assert.equal((yield* findBackups).length, 1);

      const fresh = '{"schemaVersion":1,"targets":[],"profiles":[]}';
      assert.isTrue(yield* store.set(fresh));
      assert.deepStrictEqual(yield* store.get, Option.some(fresh));
      assert.equal((yield* findBackups).length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const savedFilesHolding = Effect.fn(function* (stateDir: string, contents: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const kept: string[] = [];
    for (const name of yield* fileSystem.readDirectory(stateDir)) {
      const file = path.join(stateDir, name);
      if ((yield* fileSystem.stat(file)).type !== "File") continue;
      if ((yield* fileSystem.readFileString(file)) === contents) kept.push(name);
    }
    return kept;
  });

  it.effect("keeps a catalog this build cannot decode when the next save replaces it", () =>
    withStore(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
        assert.isTrue(
          yield* store.set(
            '{"schemaVersion":1,"targets":[{"_tag":"FutureConnectionTarget","environmentId":"remote"}],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}',
          ),
        );
        const original = yield* fileSystem.readFileString(catalogPath);

        yield* store.get;
        assert.isTrue(yield* store.set(emptyCatalog));

        assert.isNotEmpty(yield* savedFilesHolding(environment.stateDir, original));
      }),
    ),
  );

  it.effect("does not decrypt an already preserved unreadable catalog again on set", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      let decryptCalls = 0;
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(baseDir, true, key, () => {
            decryptCalls += 1;
          }),
        ),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");

      assert.isTrue(yield* store.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      yield* Ref.set(key, "regenerated-key");

      assert.deepStrictEqual(yield* store.get, Option.none());
      assert.equal(decryptCalls, 1);
      const backupsBeforeSet = yield* savedFilesHolding(stateDir, original);
      assert.isTrue(backupsBeforeSet.some((name) => name.endsWith(".undecryptable")));

      const fresh = '{"schemaVersion":1,"targets":[],"profiles":[]}';
      assert.isTrue(yield* store.set(fresh));
      assert.equal(decryptCalls, 1);
      const backupsAfterSet = yield* savedFilesHolding(stateDir, original);
      assert.equal(backupsAfterSet.length, 1);
      assert.isTrue(backupsAfterSet[0]?.endsWith(".undecryptable"));
      assert.deepStrictEqual(yield* store.get, Option.some(fresh));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "migrates a legacy Keychain catalog to CCLK1 and reads it without Keychain next launch",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-connection-catalog-test-",
        });
        const catalogPath = path.join(baseDir, "userdata", "connection-catalog.json");
        const original = bearerCatalog("legacy-keychain-token");

        yield* runStore(
          baseDir,
          keychainSafeStorageFor(baseDir, keychainBridgeFor()),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            assert.isTrue(yield* store.set(original));
          }),
        );
        assert.equal(
          encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)),
          "keychain",
        );

        let keychainDecrypts = 0;
        yield* runStore(
          baseDir,
          localSafeStorageFor(
            baseDir,
            keychainBridgeFor({
              onDecrypt: () => {
                keychainDecrypts += 1;
              },
            }),
          ),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            assert.deepStrictEqual(yield* store.get, Option.some(original));
          }),
        );
        assert.equal(keychainDecrypts, 1);
        assert.equal(
          encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)),
          "local",
        );

        let keychainCalls = 0;
        yield* runStore(
          baseDir,
          localSafeStorageFor(baseDir, {
            isEncryptionAvailable: () => {
              keychainCalls += 1;
              return false;
            },
            encryptString: () => {
              keychainCalls += 1;
              return Buffer.from("v10:unused");
            },
            decryptString: () => {
              keychainCalls += 1;
              throw new Error("Keychain must not be used for CCLK1 catalogs");
            },
          }),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            assert.deepStrictEqual(yield* store.get, Option.some(original));
          }),
        );
        assert.equal(keychainCalls, 0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("migrates CCLK1 to Keychain on a signed build and back to CCLK1", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const catalogPath = path.join(baseDir, "userdata", "connection-catalog.json");
      const original = bearerCatalog("toggle-token");

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.isTrue(yield* store.set(original));
        }),
      );
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "local");

      yield* runStore(
        baseDir,
        keychainSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.some(original));
        }),
      );
      assert.equal(
        encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)),
        "keychain",
      );

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.some(original));
        }),
      );
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "local");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("migrates a plaintext catalog to the configured format", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const original = bearerCatalog("plain-token");
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(
        catalogPath,
        JSON.stringify({
          version: 1,
          encryptedCatalog: Base64.encode(textEncoder.encode(original)),
        }),
      );
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "plain");

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.some(original));
        }),
      );
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "local");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "bearer credential",
      tamper: (catalog: string) =>
        catalog.replace('"token":"legacy-token"', '"token":"tampered-token"'),
    },
    {
      label: "profile",
      tamper: (catalog: string) =>
        catalog.replace('"label":"Remote","httpBaseUrl"', '"label":"Tampered","httpBaseUrl"'),
    },
  ])("rejects a migration whose $label readback does not match", ({ tamper }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const original = bearerCatalog("legacy-token");
      assert.notEqual(tamper(original), original);

      yield* runStore(
        baseDir,
        keychainSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.isTrue(yield* store.set(original));
        }),
      );
      const originalRaw = yield* fileSystem.readFileString(catalogPath);

      const baseStorage = localSafeStorageFor(baseDir, keychainBridgeFor());
      let tamperNextEncrypt = true;
      const tamperingStorage: ElectronSafeStorage.ElectronSafeStorage["Service"] = {
        ...baseStorage,
        encryptString: (value) =>
          baseStorage.encryptString(tamperNextEncrypt ? tamper(value) : value),
      };
      const error = yield* Effect.flip(
        runStore(
          baseDir,
          tamperingStorage,
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            return yield* store.get;
          }),
        ),
      );
      assert.equal(error._tag, "DesktopConnectionCatalogStoreWriteError");
      if (error._tag === "DesktopConnectionCatalogStoreWriteError") {
        assert.equal(error.operation, "verify-migrated-catalog");
      }
      assert.equal(yield* fileSystem.readFileString(catalogPath), originalRaw);
      assert.deepEqual((yield* fileSystem.readDirectory(stateDir)).sort(), [
        "connection-catalog.json",
      ]);

      tamperNextEncrypt = false;
      yield* runStore(
        baseDir,
        tamperingStorage,
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.some(original));
        }),
      );
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "local");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves a Keychain catalog when authorization is cancelled and retries next launch",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-connection-catalog-test-",
        });
        const stateDir = path.join(baseDir, "userdata");
        const catalogPath = path.join(stateDir, "connection-catalog.json");
        const original = bearerCatalog("cancelled-token");

        yield* runStore(
          baseDir,
          keychainSafeStorageFor(baseDir, keychainBridgeFor()),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            assert.isTrue(yield* store.set(original));
          }),
        );
        const originalRaw = yield* fileSystem.readFileString(catalogPath);

        const cancelledStorage = localSafeStorageFor(
          baseDir,
          keychainBridgeFor({
            decryptError: Object.assign(new Error("User canceled the operation"), { code: -128 }),
          }),
        );
        yield* runStore(
          baseDir,
          cancelledStorage,
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            const getError = yield* Effect.flip(store.get);
            assert.equal(getError._tag, "DesktopConnectionCatalogStoreStorageError");
            if (getError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
            assert.equal(getError.reason, "authorization_cancelled");
            assert.isDefined(getError.backupPath);
            const backupPath = getError.backupPath;
            if (backupPath === undefined) return;
            assert.equal(yield* fileSystem.readFileString(backupPath), originalRaw);

            const setError = yield* Effect.flip(store.set(emptyCatalog));
            assert.equal(setError._tag, "DesktopConnectionCatalogStoreStorageError");
            if (setError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
            assert.equal(setError.reason, "authorization_cancelled");
            assert.equal(setError.backupPath, backupPath);

            const retryError = yield* Effect.flip(store.get);
            assert.equal(retryError._tag, "DesktopConnectionCatalogStoreStorageError");
            if (retryError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
            assert.equal(retryError.reason, "authorization_cancelled");
            assert.equal(retryError.backupPath, backupPath);

            const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
              name.endsWith(".undecryptable"),
            );
            assert.equal(backups.length, 1);
            const backupName = backups[0];
            if (backupName !== undefined) {
              assert.equal(
                yield* fileSystem.readFileString(path.join(stateDir, backupName)),
                originalRaw,
              );
            }
          }),
        );
        assert.equal(yield* fileSystem.readFileString(catalogPath), originalRaw);

        yield* runStore(
          baseDir,
          localSafeStorageFor(baseDir, keychainBridgeFor()),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            assert.deepStrictEqual(yield* store.get, Option.some(original));
            assert.isTrue(yield* store.set(emptyCatalog));
            assert.deepStrictEqual(yield* store.get, Option.some(emptyCatalog));
          }),
        );
        assert.equal(
          encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)),
          "local",
        );
        const backupsAfter = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
          name.endsWith(".undecryptable"),
        );
        assert.equal(backupsAfter.length, 1);
        const backupName = backupsAfter[0];
        if (backupName !== undefined) {
          assert.equal(
            yield* fileSystem.readFileString(path.join(stateDir, backupName)),
            originalRaw,
          );
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "Keychain encryption is unavailable",
      bridge: () => keychainBridgeFor({ available: false }),
    },
    {
      label: "Keychain decryption fails without an authorization signal",
      bridge: () =>
        keychainBridgeFor({
          decryptError: new Error("Error while decrypting the ciphertext."),
        }),
    },
  ])("protects the catalog and reports backend_mismatch when $label", ({ bridge }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const original = bearerCatalog("mismatch-token");

      yield* runStore(
        baseDir,
        keychainSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.isTrue(yield* store.set(original));
        }),
      );
      const originalRaw = yield* fileSystem.readFileString(catalogPath);

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, bridge()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          const getError = yield* Effect.flip(store.get);
          assert.equal(getError._tag, "DesktopConnectionCatalogStoreStorageError");
          if (getError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
          assert.equal(getError.reason, "backend_mismatch");
          assert.isDefined(getError.backupPath);

          const setError = yield* Effect.flip(store.set(emptyCatalog));
          assert.equal(setError._tag, "DesktopConnectionCatalogStoreStorageError");
          if (setError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
          assert.equal(setError.reason, "backend_mismatch");
        }),
      );
      assert.equal(yield* fileSystem.readFileString(catalogPath), originalRaw);
      const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
        name.endsWith(".undecryptable"),
      );
      assert.equal(backups.length, 1);
      const backupName = backups[0];
      if (backupName !== undefined) {
        assert.equal(
          yield* fileSystem.readFileString(path.join(stateDir, backupName)),
          originalRaw,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves a tampered CCLK1 catalog as corrupt and starts fresh", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.isTrue(yield* store.set(bearerCatalog("corrupt-token")));
        }),
      );
      const document = decodeEncryptedCatalogDocument(
        yield* fileSystem.readFileString(catalogPath),
      );
      const encrypted = yield* Effect.fromResult(Base64.decode(document.encryptedCatalog));
      const tampered = Buffer.from(encrypted);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
      const tamperedRaw = `${JSON.stringify({
        version: 1,
        encryptedCatalog: Base64.encode(tampered),
      })}\n`;
      yield* fileSystem.writeFileString(catalogPath, tamperedRaw);

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.none());
          assert.isTrue(yield* store.set(emptyCatalog));
          assert.deepStrictEqual(yield* store.get, Option.some(emptyCatalog));
        }),
      );
      const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
        name.endsWith(".undecryptable"),
      );
      assert.equal(backups.length, 1);
      const backupName = backups[0];
      if (backupName !== undefined) {
        assert.equal(
          yield* fileSystem.readFileString(path.join(stateDir, backupName)),
          tamperedRaw,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves an unrecognized catalog format as corrupt and starts fresh", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const unknownRaw = `${JSON.stringify({
        version: 1,
        encryptedCatalog: Base64.encode(Buffer.from([0xff, 0xfe, 0x00, 0x01])),
      })}\n`;
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(catalogPath, unknownRaw);

      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, keychainBridgeFor()),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, Option.none());
          assert.isTrue(yield* store.set(emptyCatalog));
        }),
      );
      const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
        name.endsWith(".undecryptable"),
      );
      assert.equal(backups.length, 1);
      const backupName = backups[0];
      if (backupName !== undefined) {
        assert.equal(yield* fileSystem.readFileString(path.join(stateDir, backupName)), unknownRaw);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("migrates a Keychain legacy registry token into a CCLK1 catalog", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const registryPath = path.join(stateDir, "saved-environments.json");
      const record: PersistedSavedEnvironmentRecord = {
        environmentId: EnvironmentId.make("legacy-bearer"),
        label: "Legacy Bearer",
        httpBaseUrl: "https://legacy.example.com/",
        wsBaseUrl: "wss://legacy.example.com/",
        createdAt: "2026-06-03T00:00:00.000Z",
        lastConnectedAt: null,
      };
      const registryContents = `${yield* encodeLegacySavedEnvironments({
        version: 1,
        records: [
          {
            ...record,
            encryptedBearerToken: Base64.encode(textEncoder.encode("v10:legacy-token")),
          },
        ],
      })}\n`;
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(registryPath, registryContents);

      let keychainDecrypts = 0;
      const migrated = yield* runStore(
        baseDir,
        localSafeStorageFor(
          baseDir,
          keychainBridgeFor({
            onDecrypt: () => {
              keychainDecrypts += 1;
            },
          }),
        ),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          return yield* store.get;
        }),
      );
      assert.isTrue(Option.isSome(migrated));
      if (Option.isNone(migrated)) return;
      const catalog = yield* decodeConnectionCatalog(migrated.value);
      assert.equal(catalog.profiles.length, 1);
      assert.equal(catalog.profiles[0]?._tag, "BearerConnectionProfile");
      assert.equal(catalog.profiles[0]?.environmentId, "legacy-bearer");
      assert.equal(catalog.credentials.length, 1);
      assert.equal(catalog.credentials[0]?.connectionId, "bearer:legacy-bearer");
      assert.equal(catalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
      if (catalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
        assert.equal(catalog.credentials[0].credential.token, "legacy-token");
      }
      assert.equal(keychainDecrypts, 1);
      assert.equal(encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)), "local");
      assert.equal(yield* fileSystem.readFileString(registryPath), registryContents);

      let keychainCalls = 0;
      yield* runStore(
        baseDir,
        localSafeStorageFor(baseDir, {
          isEncryptionAvailable: () => {
            keychainCalls += 1;
            return false;
          },
          encryptString: () => {
            keychainCalls += 1;
            return Buffer.from("v10:unused");
          },
          decryptString: () => {
            keychainCalls += 1;
            throw new Error("Keychain must not be used for CCLK1 catalogs");
          },
        }),
        Effect.gen(function* () {
          const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
          assert.deepStrictEqual(yield* store.get, migrated);
        }),
      );
      assert.equal(keychainCalls, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves the legacy registry when Keychain authorization is cancelled and retries next launch",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-connection-catalog-test-",
        });
        const stateDir = path.join(baseDir, "userdata");
        const catalogPath = path.join(stateDir, "connection-catalog.json");
        const registryPath = path.join(stateDir, "saved-environments.json");
        const record: PersistedSavedEnvironmentRecord = {
          environmentId: EnvironmentId.make("legacy-bearer"),
          label: "Legacy Bearer",
          httpBaseUrl: "https://legacy.example.com/",
          wsBaseUrl: "wss://legacy.example.com/",
          createdAt: "2026-06-03T00:00:00.000Z",
          lastConnectedAt: null,
        };
        const registryContents = `${yield* encodeLegacySavedEnvironments({
          version: 1,
          records: [
            {
              ...record,
              encryptedBearerToken: Base64.encode(textEncoder.encode("v10:legacy-token")),
            },
          ],
        })}\n`;
        yield* fileSystem.makeDirectory(stateDir, { recursive: true });
        yield* fileSystem.writeFileString(registryPath, registryContents);

        yield* runStore(
          baseDir,
          localSafeStorageFor(
            baseDir,
            keychainBridgeFor({
              decryptError: Object.assign(new Error("User canceled the operation"), { code: -128 }),
            }),
          ),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            const getError = yield* Effect.flip(store.get);
            assert.equal(getError._tag, "DesktopConnectionCatalogStoreStorageError");
            if (getError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
            assert.equal(getError.reason, "authorization_cancelled");
            assert.isUndefined(getError.backupPath);

            const setError = yield* Effect.flip(store.set(emptyCatalog));
            assert.equal(setError._tag, "DesktopConnectionCatalogStoreStorageError");
            if (setError._tag !== "DesktopConnectionCatalogStoreStorageError") return;
            assert.equal(setError.reason, "authorization_cancelled");
            assert.isUndefined(setError.backupPath);
          }),
        );
        assert.isFalse(yield* fileSystem.exists(catalogPath));
        assert.equal(yield* fileSystem.readFileString(registryPath), registryContents);

        let keychainDecrypts = 0;
        yield* runStore(
          baseDir,
          localSafeStorageFor(
            baseDir,
            keychainBridgeFor({
              onDecrypt: () => {
                keychainDecrypts += 1;
              },
            }),
          ),
          Effect.gen(function* () {
            const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
            const migrated = yield* store.get;
            assert.isTrue(Option.isSome(migrated));
            if (Option.isNone(migrated)) return;
            const catalog = yield* decodeConnectionCatalog(migrated.value);
            assert.equal(catalog.credentials.length, 1);
            assert.equal(catalog.credentials[0]?.connectionId, "bearer:legacy-bearer");
            assert.equal(catalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
            if (catalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
              assert.equal(catalog.credentials[0].credential.token, "legacy-token");
            }
            assert.isTrue(yield* store.set(emptyCatalog));
          }),
        );
        assert.equal(keychainDecrypts, 1);
        assert.equal(
          encryptedCatalogFormat(yield* fileSystem.readFileString(catalogPath)),
          "local",
        );
        assert.equal(yield* fileSystem.readFileString(registryPath), registryContents);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
