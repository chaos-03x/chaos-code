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

export const ElectronSafeStorageDecryptReason = Schema.Literals([
  "backend_mismatch",
  "authorization_cancelled",
  "corrupt_file",
]);
export type ElectronSafeStorageDecryptReason = typeof ElectronSafeStorageDecryptReason.Type;

export const SecretStorageFormat = Schema.Literals(["local", "keychain", "plain", "unknown"]);
export type SecretStorageFormat = typeof SecretStorageFormat.Type;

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
    reason: Schema.optionalKey(ElectronSafeStorageDecryptReason),
  },
) {
  override get message(): string {
    return this.reason === undefined
      ? "Electron safe storage failed to decrypt a string."
      : `Electron safe storage failed to decrypt a string (${this.reason}).`;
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
    /** Preferred write backend; persisted blob formats are still detected before reading. */
    readonly secretStorageFormat?: "local" | "keychain";
  }
>()("@t3tools/desktop/electron/ElectronSafeStorage") {}

export interface MacAdHocLocalKeyStorageInput {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly execPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readCodesignOutput?: (execPath: string) => string;
}

export interface KeychainSafeStorageBridge {
  readonly isEncryptionAvailable: () => boolean;
  readonly encryptString: (value: string) => Uint8Array;
  readonly decryptString: (value: Uint8Array) => string;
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
const CHROMIUM_KEYCHAIN_PREFIX_BYTES = 3;
const CHROMIUM_KEYCHAIN_PREFIXES = new Set(["v10", "v11", "v20"]);
const KEYCHAIN_AUTHORIZATION_FAILURE_CODES = new Set([
  "-128",
  "-25293",
  "-25308",
  "EACCES",
  "EPERM",
  "ERR_SEC_USER_CANCELED",
  "ERR_SEC_AUTH_FAILED",
  "ERR_SEC_INTERACTION_NOT_ALLOWED",
]);
const KEYCHAIN_AUTHORIZATION_FAILURE_PATTERN =
  /(cancel|denied|not authoriz|unauthoriz|authorization|interaction not allowed|user interaction|keychain.*locked|errsec|eacces|eperm)/i;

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

export function inspectSecretBlobFormat(value: Uint8Array): SecretStorageFormat {
  const buffer = Buffer.from(value);
  if (
    buffer.length >= LOCAL_SECRET_MAGIC.length &&
    buffer.subarray(0, LOCAL_SECRET_MAGIC.length).equals(LOCAL_SECRET_MAGIC)
  ) {
    return "local";
  }
  if (
    buffer.length >= CHROMIUM_KEYCHAIN_PREFIX_BYTES &&
    CHROMIUM_KEYCHAIN_PREFIXES.has(
      buffer.subarray(0, CHROMIUM_KEYCHAIN_PREFIX_BYTES).toString("ascii"),
    )
  ) {
    return "keychain";
  }
  if (isPrintableUtf8(buffer)) return "plain";
  return "unknown";
}

export function inspectEncodedSecretFormat(encoded: string): SecretStorageFormat {
  return inspectSecretBlobFormat(Buffer.from(encoded, "base64"));
}

function isPrintableUtf8(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    if (text.length === 0) return false;
    for (const character of text) {
      const codePoint = character.codePointAt(0)!;
      if (codePoint === 9 || codePoint === 10 || codePoint === 13) continue;
      if (codePoint < 32 || codePoint === 127) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? ((error as { readonly code?: unknown }).code as string | undefined)
    : undefined;
}

function errorCodeValue(error: unknown): string | number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { readonly message?: unknown }).message ?? "");
  }
  return "";
}

/**
 * Electron/Chromium collapses most macOS Keychain failures into one generic decrypt error. Explicit
 * cancel/auth codes and messages are distinguished; other failures are treated as a backend mismatch
 * so the catalog is preserved instead of being reset as corrupt.
 */
export function classifyKeychainDecryptError(error: unknown): ElectronSafeStorageDecryptReason {
  const code = errorCodeValue(error);
  if (
    (code !== undefined && KEYCHAIN_AUTHORIZATION_FAILURE_CODES.has(String(code))) ||
    KEYCHAIN_AUTHORIZATION_FAILURE_PATTERN.test(errorMessage(error))
  ) {
    return "authorization_cancelled";
  }
  return "backend_mismatch";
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

function readExistingLocalSecretKey(keyPath: string): Buffer | null {
  try {
    return readLocalSecretKey(keyPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function loadOrCreateLocalSecretKey(keyPath: string): Buffer {
  const existing = readExistingLocalSecretKey(keyPath);
  if (existing !== null) return existing;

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

class SafeStorageDecryptFailure {
  readonly reason: ElectronSafeStorageDecryptReason;
  readonly originalCause: unknown;

  constructor(reason: ElectronSafeStorageDecryptReason, originalCause: unknown) {
    this.reason = reason;
    this.originalCause = originalCause;
  }
}

function getElectronSafeStorage(): typeof Electron.safeStorage {
  const safeStorage = (Electron as { readonly safeStorage?: typeof Electron.safeStorage })
    .safeStorage;
  if (safeStorage === undefined) {
    throw new Error("Electron safeStorage is unavailable.");
  }
  return safeStorage;
}

function createElectronSafeStorageBridge(): KeychainSafeStorageBridge {
  return {
    isEncryptionAvailable: () => getElectronSafeStorage().isEncryptionAvailable(),
    encryptString: (value) => getElectronSafeStorage().encryptString(value),
    decryptString: (value) => getElectronSafeStorage().decryptString(Buffer.from(value)),
  };
}

/** @public */
export const makeHybridSafeStorageService = (input: {
  readonly homeDirectory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly writeFormat: "local" | "keychain";
  readonly keychain: KeychainSafeStorageBridge;
  readonly selectedStorageBackend?: Effect.Effect<Option.Option<string>>;
}): ElectronSafeStorage["Service"] => {
  const keyPath = NodePath.join(
    resolveChaosHomeDirectory(input.homeDirectory, input.env),
    LOCAL_SECRET_KEY_FILE_NAME,
  );
  let cachedLocalKey: Buffer | null = null;
  const localKeyForEncrypt = (): Buffer => {
    cachedLocalKey ??= loadOrCreateLocalSecretKey(keyPath);
    return cachedLocalKey;
  };
  const localKeyForDecrypt = (): Buffer | null => {
    if (cachedLocalKey !== null) return cachedLocalKey;
    const existing = readExistingLocalSecretKey(keyPath);
    if (existing === null) return null;
    cachedLocalKey = existing;
    return existing;
  };

  const decryptStoredSecret = (value: Uint8Array): string => {
    const buffer = Buffer.from(value);
    const format = inspectSecretBlobFormat(buffer);
    switch (format) {
      case "local": {
        let key: Buffer | null;
        try {
          key = localKeyForDecrypt();
        } catch (cause) {
          throw new SafeStorageDecryptFailure("backend_mismatch", cause);
        }
        if (key === null) {
          throw new SafeStorageDecryptFailure(
            "backend_mismatch",
            new Error(`Local secret key at ${keyPath} is missing.`),
          );
        }
        try {
          return decryptWithLocalKey(key, buffer);
        } catch (cause) {
          throw new SafeStorageDecryptFailure("corrupt_file", cause);
        }
      }
      case "keychain": {
        let available: boolean;
        try {
          available = input.keychain.isEncryptionAvailable();
        } catch (cause) {
          throw new SafeStorageDecryptFailure("backend_mismatch", cause);
        }
        if (!available) {
          throw new SafeStorageDecryptFailure(
            "backend_mismatch",
            new Error("System keychain encryption is unavailable."),
          );
        }
        try {
          return input.keychain.decryptString(buffer);
        } catch (cause) {
          throw new SafeStorageDecryptFailure(classifyKeychainDecryptError(cause), cause);
        }
      }
      case "plain":
        return buffer.toString("utf8");
      case "unknown": {
        if (input.writeFormat === "keychain" && buffer.length > 0) {
          let available: boolean;
          try {
            available = input.keychain.isEncryptionAvailable();
          } catch (cause) {
            throw new SafeStorageDecryptFailure("backend_mismatch", cause);
          }
          if (!available) {
            throw new SafeStorageDecryptFailure(
              "backend_mismatch",
              new Error("System keychain encryption is unavailable."),
            );
          }
          try {
            return input.keychain.decryptString(buffer);
          } catch (cause) {
            const reason = classifyKeychainDecryptError(cause);
            throw new SafeStorageDecryptFailure(
              reason === "authorization_cancelled" ? "authorization_cancelled" : "corrupt_file",
              cause,
            );
          }
        }
        throw new SafeStorageDecryptFailure(
          "corrupt_file",
          new Error("Stored secret has an unrecognized encryption format."),
        );
      }
    }
  };

  const encryptString =
    input.writeFormat === "local"
      ? (value: string): Uint8Array => encryptWithLocalKey(localKeyForEncrypt(), value)
      : (value: string): Uint8Array => input.keychain.encryptString(value);

  return {
    isEncryptionAvailable:
      input.writeFormat === "local"
        ? Effect.succeed(true)
        : Effect.try({
            try: () => input.keychain.isEncryptionAvailable(),
            catch: (cause) => new ElectronSafeStorageAvailabilityError({ cause }),
          }),
    encryptString: Effect.fn("ElectronSafeStorage.encryptString")(function (value) {
      return Effect.try({
        try: () => encryptString(value),
        catch: (cause) => new ElectronSafeStorageEncryptError({ cause }),
      });
    }),
    decryptString: Effect.fn("ElectronSafeStorage.decryptString")(function (value) {
      return Effect.try({
        try: () => decryptStoredSecret(value),
        catch: (cause) => {
          if (cause instanceof SafeStorageDecryptFailure) {
            return new ElectronSafeStorageDecryptError({
              cause: cause.originalCause,
              reason: cause.reason,
            });
          }
          return new ElectronSafeStorageDecryptError({ cause, reason: "corrupt_file" });
        },
      });
    }),
    selectedStorageBackend: input.selectedStorageBackend ?? Effect.succeedNone,
    secretStorageFormat: input.writeFormat,
  };
};

/** @public */
export const makeMacAdHocLocalStorage = (input: {
  readonly homeDirectory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly keychainSafeStorage?: KeychainSafeStorageBridge;
}): ElectronSafeStorage["Service"] =>
  makeHybridSafeStorageService({
    homeDirectory: input.homeDirectory,
    env: input.env,
    writeFormat: "local",
    keychain: input.keychainSafeStorage ?? createElectronSafeStorageBridge(),
  });

const electronSelectedStorageBackend = Effect.sync((): Option.Option<string> => {
  try {
    const safeStorage = (Electron as { readonly safeStorage?: typeof Electron.safeStorage })
      .safeStorage;
    if (safeStorage === undefined) return Option.none();
    return Option.fromNullishOr(safeStorage.getSelectedStorageBackend());
  } catch {
    return Option.none();
  }
});

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const executablePath = yield* HostProcess.ExecutablePath;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const usesLocalKeyStorage = shouldUseMacAdHocLocalKeyStorage({
    platform,
    isPackaged: Electron.app.isPackaged,
    execPath: executablePath,
    env: environment,
  });
  if (usesLocalKeyStorage) {
    return ElectronSafeStorage.of(
      makeMacAdHocLocalStorage({
        homeDirectory,
        env: environment,
      }),
    );
  }

  return ElectronSafeStorage.of(
    makeHybridSafeStorageService({
      homeDirectory,
      env: environment,
      writeFormat: "keychain",
      keychain: createElectronSafeStorageBridge(),
      ...(platform === "linux" ? { selectedStorageBackend: electronSelectedStorageBackend } : {}),
    }),
  );
});

export const layer = Layer.effect(ElectronSafeStorage, make);
