import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const {
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  spawnSyncMock,
  readFileSyncMock,
  symlinkSyncMock,
  readlinkSyncMock,
} = vi.hoisted(() => ({
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  spawnSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
  readlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    on: vi.fn(),
    once: vi.fn(),
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: true,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
  readlinkSync: readlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
  spawnSync: spawnSyncMock,
}));

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

const MAC_STATE_DIR = "/Users/alice/.chaos-code/userdata";
const MAC_CATALOG_PATH = `${MAC_STATE_DIR}/connection-catalog.json`;
const MAC_REGISTRY_PATH = `${MAC_STATE_DIR}/saved-environments.json`;
const legacyKeychainCatalog = JSON.stringify({
  version: 1,
  encryptedCatalog: Buffer.from("v10:keychain-catalog").toString("base64"),
});
const legacyKeychainRegistry = JSON.stringify({
  version: 1,
  records: [
    {
      encryptedBearerToken: Buffer.from("v10:keychain-token").toString("base64"),
    },
  ],
});
const localCatalog = JSON.stringify({
  version: 1,
  encryptedCatalog: Buffer.from("CCLK1:local-catalog").toString("base64"),
});
let macExecutableCounter = 0;

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    spawnSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    symlinkSyncMock.mockReset();
    readlinkSyncMock.mockReset();
  });

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "com.chaoscode.ChaosCode.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/com.chaoscode.ChaosCode.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/com.chaoscode.ChaosCode.desktop")
        desktopEntry = String(contents);
      if (path === "/xdg/com.chaoscode.ChaosCode/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(Layer.succeed(HostProcess.HomeDirectory, "/home/alice")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
                T3CODE_HOME: " ~/.t3-desktop ",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "com.chaoscode.ChaosCode.desktop");
        assert.include(identity.desktopEntry ?? "", "StartupNotify=true");
        assert.include(
          identity.desktopEntry ?? "",
          "Exec=/xdg/com.chaoscode.ChaosCode/open-url %U",
        );
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.handler ?? "", "T3CODE_HOME='/home/alice/.t3-desktop'");
        assert.include(identity.desktopEntry ?? "", "Name=Chaos (Beta)");
        assert.include(
          identity.desktopEntry ?? "",
          "MimeType=x-scheme-handler/t3code;x-scheme-handler/t3code-dev;x-scheme-handler/chaos-code;",
        );
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/com.chaoscode.ChaosCode.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each([{ relaunchedByUpdater: "true", restored: true }])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/com.chaoscode.ChaosCode.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/T3-Code-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/T3-Code-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["T3-Code-x86_64.AppImage", "/Applications/T3-Code-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/com.chaoscode.ChaosCode/open-url"),
            "app='/Applications/T3-Code-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );

  it.effect("keeps the .deb entry on the link a running instance registered", () => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    const execPath = process.execPath;
    process.execPath = "/opt/Chaos (Beta)/chaos-code";
    readlinkSyncMock.mockReturnValue(process.execPath);

    return Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(DesktopConfig.layerTest({ XDG_DATA_HOME: "/xdg" })),
          ),
        );
        const entry = writeFileSyncMock.mock.calls.find(([path]) => path.endsWith(".desktop"))?.[1];
        assert.include(String(entry), "Exec=/xdg/com.chaoscode.ChaosCode/chaos-code %U");
      }),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.execPath = execPath;
          vi.unstubAllEnvs();
        }),
      ),
    );
  });

  it.effect("keeps Chromium safeStorage when codesign has no ad-hoc signature", () => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    const execPath = process.execPath;
    return Effect.scoped(
      Effect.gen(function* () {
        const outputs = [
          {
            execPath: "/Applications/Chaos-Signed.app/Contents/MacOS/Chaos",
            result: {
              error: undefined,
              status: 0,
              stdout:
                "Executable=Chaos\nSignature=Developer ID Application\nTeamIdentifier=not set\n",
              stderr: "",
            },
          },
          {
            execPath: "/Applications/Chaos-Probe-Error.app/Contents/MacOS/Chaos",
            result: { error: undefined, status: 1, stdout: "", stderr: "codesign failed" },
          },
        ];
        for (const output of outputs) {
          process.execPath = output.execPath;
          appendSwitchMock.mockClear();
          spawnSyncMock.mockReturnValue(output.result);
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
              Layer.provide(Layer.succeed(HostProcess.HomeDirectory, "/Users/alice")),
              Layer.provide(DesktopConfig.layerTest({})),
            ),
          );
          assert.isFalse(
            appendSwitchMock.mock.calls.some(([name]) => name === "use-mock-keychain"),
          );
        }
      }),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.execPath = execPath;
          vi.unstubAllEnvs();
        }),
      ),
    );
  });

  it.effect("ignores a relative XDG_DATA_HOME for the Linux desktop entry", () => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");

    return Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(Layer.succeed(HostProcess.HomeDirectory, "/home/alice")),
            Layer.provide(DesktopConfig.layerTest({ XDG_DATA_HOME: "data" })),
          ),
        );
        const entryPath = writeFileSyncMock.mock.calls.find(([path]) =>
          path.endsWith(".desktop"),
        )?.[0];
        assert.equal(
          entryPath,
          "/home/alice/.local/share/applications/com.chaoscode.ChaosCode.desktop",
        );
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each<{
    label: string;
    files: Readonly<Record<string, string>>;
    expectedMockKeychain: boolean;
  }>([
    { label: "a fresh install", files: {}, expectedMockKeychain: true },
    {
      label: "a legacy Keychain catalog",
      files: { [MAC_CATALOG_PATH]: legacyKeychainCatalog },
      expectedMockKeychain: false,
    },
    {
      label: "a legacy Keychain registry without a catalog",
      files: { [MAC_REGISTRY_PATH]: legacyKeychainRegistry },
      expectedMockKeychain: false,
    },
    {
      label: "a CCLK1 catalog with a leftover Keychain registry",
      files: {
        [MAC_CATALOG_PATH]: localCatalog,
        [MAC_REGISTRY_PATH]: legacyKeychainRegistry,
      },
      expectedMockKeychain: true,
    },
  ])(
    "$label appends use-mock-keychain: $expectedMockKeychain",
    ({ files, expectedMockKeychain }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      vi.stubEnv("CHAOS_CODE_HOME", "");
      vi.stubEnv("T3CODE_HOME", "");
      vi.stubEnv("CHAOS_MACOS_USE_KEYCHAIN", "");
      getSwitchValueMock.mockReturnValue("");
      readFileSyncMock.mockImplementation((path: string) => {
        const contents = files[path];
        if (contents !== undefined) return contents;
        throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      });
      spawnSyncMock.mockReturnValue({
        error: undefined,
        status: 0,
        stdout: "Executable=Chaos\nSignature=adhoc\nTeamIdentifier=not set\n",
        stderr: "",
      });
      const execPath = process.execPath;
      macExecutableCounter += 1;
      process.execPath = `/Applications/Chaos-MockKeychain-${macExecutableCounter}.app/Contents/MacOS/Chaos`;

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
              Layer.provide(Layer.succeed(HostProcess.HomeDirectory, "/Users/alice")),
              Layer.provide(DesktopConfig.layerTest({})),
            ),
          );
          assert.equal(
            appendSwitchMock.mock.calls.some(([name]) => name === "use-mock-keychain"),
            expectedMockKeychain,
          );
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            process.execPath = execPath;
            vi.unstubAllEnvs();
          }),
        ),
      );
    },
  );
});
