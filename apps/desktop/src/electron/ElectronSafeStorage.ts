// oxlint-disable effecttsgo/node-builtin-import -- Main-process safe storage needs synchronous local key IO and a pre-ready codesign probe.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";

const electronSafeStorageErrorFields = {
  cause: Schema.Defect(),
};

export class ElectronSafeStorageAvailabilityError extends Schema.TaggedError<ElectronSafeStorageAvailabilityError>()(
  "ElectronSafeStorageAvailabilityError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to check encryption availability.";
  }
}

export class ElectronSafeStorageEncryptError extends Schema.TaggedError<ElectronSafeStorageEncryptError>()(
  "ElectronSafeStorageEncryptError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to encrypt a string.";
  }
}

export class ElectronSafeStorageDecryptError extends Schema.TaggedError<ElectronSafeStorageDecryptError>()(
  "ElectronSafeStorageDecryptError",
  {
    ...electronSafeStorageErrorFields,
  },
) {
  override get message(): string {
    return "Electron safe storage failed to decrypt a string.";
  }
}

export class ElectronSafeStorage extends Context.Service<
  ElectronSafeStorage,
  {
    readonly isEncryptionAvailable: Effect.Effect<boolean, ElectronSafeStorageAvailabilityError>;
    readonly encryptString: (
      value: string,
    ) => Effect.Effect<Uint8Array, ElectronSafeStorageEncryptError>;
    readonly decryptString: (
      value: Uint8Array,
    ) => Effect.Effect<string, ElectronSafeStorageDecryptError>;
    readonly selectedStorageBackend: Effect.Effect<Option.Option<string>>;
  }
>()("@t3tools/desktop/electron/ElectronSafeStorage") {}

export interface MacAdHocLocalKeyStorageInput {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly execPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readCodesignOutput?: (execPath: string) => string;
}

const MAC_KEYCHAIN_OPT_OUT_ENV = "CHAOS_MACOS_USE_KEYCHAIN";
const DEFAULT_CHAOS_HOME_DIRECTORY = ".chaos-code";
const LOCAL_SECRET_KEY_FILE_NAME = "local-secret.key";
const LOCAL_SECRET_KEY_BYTES = 32;
const LOCAL_SECRET_CIPHER = "aes-256-gcm";
const LOCAL_SECRET_IV_BYTES = 12;
const LOCAL_SECRET_AUTH_TAG_BYTES = 16;
const LOCAL_SECRET_MAGIC = Buffer.from("CCLK1:", "utf8");
const LOCAL_SECRET_ENVELOPE_PREFIX_BYTES =
  LOCAL_SECRET_MAGIC.length + LOCAL_SECRET_IV_BYTES + LOCAL_SECRET_AUTH_TAG_BYTES;

interface MacLocalKeyStorageDecision {
  readonly execPath: string;
  readonly reader: (execPath: string) => string;
  readonly result: boolean;
}

let cachedMacLocalKeyStorageDecision: MacLocalKeyStorageDecision | null = null;

function readMacCodesignOutput(execPath: string): string {
  try {
    const result = NodeChildProcess.spawnSync("codesign", ["-dv", execPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 2_000,
      maxBuffer: 64 * 1024,
    });
    if (result.error !== undefined || result.status !== 0) return "";
    return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  } catch {
    return "";
  }
}

export function isMacAdHocCodesignOutput(output: string): boolean {
  if (typeof output !== "string") return false;
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.some((line) => /^codesign:/i.test(line))) return false;
  const signatureLines = lines.filter((line) => line.startsWith("Signature="));
  if (signatureLines.length !== 1) return false;
  if (signatureLines[0]!.slice("Signature=".length).trim() !== "adhoc") return false;
  const teamLines = lines.filter((line) => line.startsWith("TeamIdentifier="));
  if (teamLines.length > 1) return false;
  if (
    teamLines.length === 1 &&
    teamLines[0]!.slice("TeamIdentifier=".length).trim() !== "not set"
  ) {
    return false;
  }
  return true;
}

export function shouldUseMacAdHocLocalKeyStorage(input: MacAdHocLocalKeyStorageInput): boolean {
  if (
    input.platform !== "darwin" ||
    !input.isPackaged ||
    input.env[MAC_KEYCHAIN_OPT_OUT_ENV] === "1"
  ) {
    return false;
  }

  const reader = input.readCodesignOutput ?? readMacCodesignOutput;
  if (
    cachedMacLocalKeyStorageDecision?.execPath === input.execPath &&
    cachedMacLocalKeyStorageDecision.reader === reader
  ) {
    return cachedMacLocalKeyStorageDecision.result;
  }

  let output = "";
  try {
    const probed = reader(input.execPath);
    output = typeof probed === "string" ? probed : "";
  } catch {
    output = "";
  }
  const result = isMacAdHocCodesignOutput(output);
  cachedMacLocalKeyStorageDecision = {
    execPath: input.execPath,
    reader,
    result,
  };
  return result;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? ((error as { readonly code?: unknown }).code as string | undefined)
    : undefined;
}

function resolveChaosHomeDirectory(
  homeDirectory: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const configured = env.CHAOS_CODE_HOME?.trim() || env.T3CODE_HOME?.trim();
  return configured === undefined || configured.length === 0
    ? NodePath.join(homeDirectory, DEFAULT_CHAOS_HOME_DIRECTORY)
    : NodePath.resolve(configured);
}

function readLocalSecretKey(keyPath: string): Buffer {
  const openFlags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
  const descriptor = NodeFS.openSync(keyPath, openFlags);
  try {
    const stat = NodeFS.fstatSync(descriptor);
    if (!stat.isFile()) {
      throw new Error(`Local secret key at ${keyPath} must be a regular file.`);
    }
    const expectedUid = typeof process.getuid === "function" ? process.getuid() : null;
    if (expectedUid !== null) {
      if (stat.uid !== expectedUid) {
        throw new Error(`Local secret key at ${keyPath} must be owned by the current user.`);
      }
      if ((stat.mode & 0o077) !== 0) {
        throw new Error(`Local secret key at ${keyPath} must not be accessible by other users.`);
      }
    }
    const key = NodeFS.readFileSync(descriptor);
    if (key.length !== LOCAL_SECRET_KEY_BYTES) {
      throw new Error(
        `Local secret key at ${keyPath} must be exactly ${LOCAL_SECRET_KEY_BYTES} bytes.`,
      );
    }
    return key;
  } finally {
    NodeFS.closeSync(descriptor);
  }
}

function loadOrCreateLocalSecretKey(keyPath: string): Buffer {
  try {
    return readLocalSecretKey(keyPath);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }

  NodeFS.mkdirSync(NodePath.dirname(keyPath), { recursive: true, mode: 0o700 });
  const key = NodeCrypto.randomBytes(LOCAL_SECRET_KEY_BYTES);
  const tempPath = `${keyPath}.${process.pid}.${NodeCrypto.randomBytes(8).toString("hex")}.tmp`;
  let descriptor: number | null = null;
  try {
    descriptor = NodeFS.openSync(
      tempPath,
      NodeFS.constants.O_WRONLY | NodeFS.constants.O_CREAT | NodeFS.constants.O_EXCL,
      0o600,
    );
    NodeFS.fchmodSync(descriptor, 0o600);
    NodeFS.writeFileSync(descriptor, key);
    NodeFS.fsyncSync(descriptor);
    NodeFS.closeSync(descriptor);
    descriptor = null;
    try {
      NodeFS.linkSync(tempPath, keyPath);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    return readLocalSecretKey(keyPath);
  } finally {
    if (descriptor !== null) {
      try {
        NodeFS.closeSync(descriptor);
      } catch {}
    }
    try {
      NodeFS.unlinkSync(tempPath);
    } catch {}
  }
}

function encryptWithLocalKey(key: Buffer, value: string): Buffer {
  const iv = NodeCrypto.randomBytes(LOCAL_SECRET_IV_BYTES);
  const cipher = NodeCrypto.createCipheriv(LOCAL_SECRET_CIPHER, key, iv, {
    authTagLength: LOCAL_SECRET_AUTH_TAG_BYTES,
  });
  cipher.setAAD(LOCAL_SECRET_MAGIC);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([LOCAL_SECRET_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

function decryptWithLocalKey(key: Buffer, encrypted: Uint8Array): string {
  const envelope = Buffer.from(encrypted);
  if (
    envelope.length < LOCAL_SECRET_ENVELOPE_PREFIX_BYTES ||
    !envelope.subarray(0, LOCAL_SECRET_MAGIC.length).equals(LOCAL_SECRET_MAGIC)
  ) {
    throw new Error("Encrypted value is not a local Chaos safe-storage blob.");
  }
  const ivStart = LOCAL_SECRET_MAGIC.length;
  const tagStart = ivStart + LOCAL_SECRET_IV_BYTES;
  const ciphertextStart = tagStart + LOCAL_SECRET_AUTH_TAG_BYTES;
  const decipher = NodeCrypto.createDecipheriv(
    LOCAL_SECRET_CIPHER,
    key,
    envelope.subarray(ivStart, tagStart),
    { authTagLength: LOCAL_SECRET_AUTH_TAG_BYTES },
  );
  decipher.setAAD(LOCAL_SECRET_MAGIC);
  decipher.setAuthTag(envelope.subarray(tagStart, ciphertextStart));
  return Buffer.concat([
    decipher.update(envelope.subarray(ciphertextStart)),
    decipher.final(),
  ]).toString("utf8");
}

function createLocalKeyStorage(keyPath: string) {
  let cachedKey: Buffer | null = null;
  const loadKey = (): Buffer => {
    cachedKey ??= loadOrCreateLocalSecretKey(keyPath);
    return cachedKey;
  };
  return {
    encryptString: (value: string): Uint8Array => encryptWithLocalKey(loadKey(), value),
    decryptString: (value: Uint8Array): string => decryptWithLocalKey(loadKey(), value),
  };
}

/** @public */
export const makeMacAdHocLocalStorage = (input: {
  readonly homeDirectory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): ElectronSafeStorage["Service"] => {
  const storage = createLocalKeyStorage(
    NodePath.join(
      resolveChaosHomeDirectory(input.homeDirectory, input.env),
      LOCAL_SECRET_KEY_FILE_NAME,
    ),
  );
  return {
    isEncryptionAvailable: Effect.succeed(true),
    encryptString: Effect.fn("ElectronSafeStorage.encryptString.localMacAdHoc")(function (value) {
      return Effect.try({
        try: () => storage.encryptString(value),
        catch: (cause) => new ElectronSafeStorageEncryptError({ cause }),
      });
    }),
    decryptString: Effect.fn("ElectronSafeStorage.decryptString.localMacAdHoc")(function (value) {
      return Effect.try({
        try: () => storage.decryptString(value),
        catch: (cause) => new ElectronSafeStorageDecryptError({ cause }),
      });
    }),
    selectedStorageBackend: Effect.succeed(Option.none<string>()),
  };
};

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const executablePath = yield* HostProcess.ExecutablePath;
  const usesLocalKeyStorage = shouldUseMacAdHocLocalKeyStorage({
    platform,
    isPackaged: Electron.app.isPackaged,
    execPath: executablePath,
    env: environment,
  });
  if (usesLocalKeyStorage) {
    const homeDirectory = yield* HostProcess.HomeDirectory;
    return ElectronSafeStorage.of(
      makeMacAdHocLocalStorage({
        homeDirectory,
        env: environment,
      }),
    );
  }

  return ElectronSafeStorage.of({
    isEncryptionAvailable: Effect.try({
      try: () => Electron.safeStorage.isEncryptionAvailable(),
      catch: (cause) => new ElectronSafeStorageAvailabilityError({ cause }),
    }),
    encryptString: Effect.fn("ElectronSafeStorage.encryptString")(function (value) {
      return Effect.try({
        try: () => Electron.safeStorage.encryptString(value),
        catch: (cause) => new ElectronSafeStorageEncryptError({ cause }),
      });
    }),
    decryptString: Effect.fn("ElectronSafeStorage.decryptString")(function (value) {
      return Effect.try({
        try: () => Electron.safeStorage.decryptString(Buffer.from(value)),
        catch: (cause) => new ElectronSafeStorageDecryptError({ cause }),
      });
    }),
    selectedStorageBackend: Effect.sync(() => {
      if (platform !== "linux") {
        return Option.none();
      }
      try {
        return Option.fromNullishOr(Electron.safeStorage.getSelectedStorageBackend());
      } catch {
        return Option.none();
      }
    }),
  });
});

export const layer = Layer.effect(ElectronSafeStorage, make);
