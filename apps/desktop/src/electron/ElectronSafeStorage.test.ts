// oxlint-disable effecttsgo/node-builtin-import -- Isolated local-key tests inspect POSIX modes and clean up temporary homes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import * as ElectronSafeStorage from "./ElectronSafeStorage.ts";

const AD_HOC_CODESIGN_OUTPUT =
  "Executable=/Applications/Chaos.app/Contents/MacOS/Chaos\n" +
  "Format=app bundle with Mach-O thin (arm64)\n" +
  "Signature=adhoc\n" +
  "TeamIdentifier=not set\n";

let executableCounter = 0;
const tempHomes: string[] = [];

function nextExecutablePath(): string {
  executableCounter += 1;
  return `/Applications/Chaos-${executableCounter}.app/Contents/MacOS/Chaos`;
}

function createTempHome(): string {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-safe-storage-test-"));
  tempHomes.push(home);
  return home;
}

afterEach(() => {
  for (const home of tempHomes.splice(0)) {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
});

describe("ElectronSafeStorage", () => {
  it.each([
    {
      label: "an ad-hoc signature",
      output: "Identifier=com.chaoscode.desktop\nSignature=adhoc\n",
      expected: true,
    },
    {
      label: "a signed build without a team identifier",
      output: "Signature=Developer ID Application\nTeamIdentifier=not set\n",
      expected: false,
    },
    {
      label: "an explicit ad-hoc signature",
      output: "Signature=adhoc\nTeamIdentifier=not set\n",
      expected: true,
    },
    {
      label: "conflicting signature lines",
      output: "Signature=adhoc\nSignature=Developer ID Application\n",
      expected: false,
    },
    {
      label: "a real team identifier",
      output: "Signature=Developer ID Application\nTeamIdentifier=TEAM123456\n",
      expected: false,
    },
    {
      label: "empty output",
      output: "",
      expected: false,
    },
    {
      label: "codesign error output",
      output: "codesign: code object is not signed at all",
      expected: false,
    },
  ])("detects ad-hoc codesign output for $label", ({ output, expected }) => {
    expect(ElectronSafeStorage.isMacAdHocCodesignOutput(output)).toBe(expected);
  });

  it("requires macOS, packaging, ad-hoc signing, and no Keychain opt-out", () => {
    const readCodesignOutput = vi.fn(() => "Signature=adhoc");
    const baseInput = {
      isPackaged: true,
      execPath: nextExecutablePath(),
      env: {},
      readCodesignOutput,
    };

    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        ...baseInput,
        platform: "linux",
      }),
    ).toBe(false);
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        ...baseInput,
        platform: "darwin",
        isPackaged: false,
      }),
    ).toBe(false);
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        ...baseInput,
        platform: "darwin",
        env: { CHAOS_MACOS_USE_KEYCHAIN: "1" },
      }),
    ).toBe(false);
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        ...baseInput,
        platform: "darwin",
        readCodesignOutput: () => "Signature=Developer ID Application\nTeamIdentifier=TEAM123456\n",
      }),
    ).toBe(false);
    expect(readCodesignOutput).not.toHaveBeenCalled();
  });

  it("fails closed when the codesign probe throws or returns error output", () => {
    const throwingReader = vi.fn(() => {
      throw new Error("codesign unavailable");
    });
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        platform: "darwin",
        isPackaged: true,
        execPath: nextExecutablePath(),
        env: {},
        readCodesignOutput: throwingReader,
      }),
    ).toBe(false);
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        platform: "darwin",
        isPackaged: true,
        execPath: nextExecutablePath(),
        env: {},
        readCodesignOutput: () => "codesign: code object is not signed at all",
      }),
    ).toBe(false);
    expect(
      ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage({
        platform: "darwin",
        isPackaged: true,
        execPath: nextExecutablePath(),
        env: {},
        readCodesignOutput: () => "Signature=Developer ID Application\nTeamIdentifier=not set\n",
      }),
    ).toBe(false);
  });

  it("memoizes the codesign probe per process executable", () => {
    const readCodesignOutput = vi.fn(() => AD_HOC_CODESIGN_OUTPUT);
    const input = {
      platform: "darwin" as const,
      isPackaged: true,
      execPath: nextExecutablePath(),
      env: {},
      readCodesignOutput,
    };

    expect(ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage(input)).toBe(true);
    expect(ElectronSafeStorage.shouldUseMacAdHocLocalKeyStorage(input)).toBe(true);
    expect(readCodesignOutput).toHaveBeenCalledTimes(1);
  });

  effectIt.effect("round-trips local AES-256-GCM storage and persists a 0600 key", () =>
    Effect.gen(function* () {
      const homeDirectory = createTempHome();
      const env = { CHAOS_CODE_HOME: homeDirectory };
      const storage = ElectronSafeStorage.makeMacAdHocLocalStorage({ homeDirectory, env });

      assert.isTrue(yield* storage.isEncryptionAvailable);
      const first = yield* storage.encryptString("local secret");
      const second = yield* storage.encryptString("local secret");
      assert.equal(Buffer.from(first).subarray(0, 6).toString("utf8"), "CCLK1:");
      assert.notEqual(Buffer.from(first).toString("hex"), Buffer.from(second).toString("hex"));
      assert.equal(yield* storage.decryptString(first), "local secret");

      const keyPath = NodePath.join(homeDirectory, "local-secret.key");
      assert.equal(NodeFS.statSync(keyPath).size, 32);
      if (HostProcess.Platform.defaultValue() !== "win32") {
        assert.equal(NodeFS.statSync(keyPath).mode & 0o777, 0o600);
      }

      const restarted = ElectronSafeStorage.makeMacAdHocLocalStorage({ homeDirectory, env });
      assert.equal(yield* restarted.decryptString(first), "local secret");
    }),
  );

  effectIt.effect("rejects a symlinked local key file", () =>
    Effect.gen(function* () {
      if (HostProcess.Platform.defaultValue() === "win32") return;
      const homeDirectory = createTempHome();
      const keyPath = NodePath.join(homeDirectory, "local-secret.key");
      const targetPath = NodePath.join(homeDirectory, "real-secret.key");
      NodeFS.writeFileSync(targetPath, Buffer.alloc(32, 7), { mode: 0o600 });
      NodeFS.symlinkSync(targetPath, keyPath);
      const storage = ElectronSafeStorage.makeMacAdHocLocalStorage({
        homeDirectory,
        env: { CHAOS_CODE_HOME: homeDirectory },
      });
      const error = yield* Effect.flip(storage.encryptString("local secret"));
      assert.equal(error._tag, "ElectronSafeStorageEncryptError");
    }),
  );

  effectIt.effect("rejects an overly permissive local key file", () =>
    Effect.gen(function* () {
      if (HostProcess.Platform.defaultValue() === "win32") return;
      const homeDirectory = createTempHome();
      const keyPath = NodePath.join(homeDirectory, "local-secret.key");
      NodeFS.writeFileSync(keyPath, Buffer.alloc(32, 7), { mode: 0o600 });
      NodeFS.chmodSync(keyPath, 0o644);
      const storage = ElectronSafeStorage.makeMacAdHocLocalStorage({
        homeDirectory,
        env: { CHAOS_CODE_HOME: homeDirectory },
      });
      const error = yield* Effect.flip(storage.encryptString("local secret"));
      assert.equal(error._tag, "ElectronSafeStorageEncryptError");
    }),
  );

  effectIt.effect("accepts an existing 0600 local key file", () =>
    Effect.gen(function* () {
      if (HostProcess.Platform.defaultValue() === "win32") return;
      const homeDirectory = createTempHome();
      const keyPath = NodePath.join(homeDirectory, "local-secret.key");
      NodeFS.writeFileSync(keyPath, Buffer.alloc(32, 9), { mode: 0o600 });
      NodeFS.chmodSync(keyPath, 0o600);
      const storage = ElectronSafeStorage.makeMacAdHocLocalStorage({
        homeDirectory,
        env: { CHAOS_CODE_HOME: homeDirectory },
      });
      const encrypted = yield* storage.encryptString("local secret");
      assert.equal(yield* storage.decryptString(encrypted), "local secret");
    }),
  );

  effectIt.effect("rejects tampered and Chromium v10 ciphertexts as decrypt errors", () =>
    Effect.gen(function* () {
      const homeDirectory = createTempHome();
      const storage = ElectronSafeStorage.makeMacAdHocLocalStorage({
        homeDirectory,
        env: { T3CODE_HOME: homeDirectory },
      });
      const tampered = Buffer.from(yield* storage.encryptString("local secret"));
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;

      const tamperError = yield* Effect.flip(storage.decryptString(tampered));
      assert.equal(tamperError._tag, "ElectronSafeStorageDecryptError");

      const v10Error = yield* Effect.flip(
        storage.decryptString(Buffer.from("v10:not-a-local-key-blob")),
      );
      assert.equal(v10Error._tag, "ElectronSafeStorageDecryptError");
    }),
  );
});
