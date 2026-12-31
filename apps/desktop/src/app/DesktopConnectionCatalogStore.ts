// oxlint-disable effecttsgo/node-builtin-import -- `node:crypto` names the backup of an undecryptable catalog by its content.
import * as NodeCrypto from "node:crypto";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  ConnectionCatalogDocument as RuntimeConnectionCatalogDocument,
  type ConnectionCatalogDocument as RuntimeConnectionCatalogDocumentType,
} from "@t3tools/client-runtime/platform";
import type { PersistedSavedEnvironmentRecord } from "@t3tools/contracts/ipc";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const EncryptedConnectionCatalogDocument = Schema.Struct({
  version: Schema.Literal(1),
  encryptedCatalog: Schema.String,
});
type EncryptedConnectionCatalogDocument = typeof EncryptedConnectionCatalogDocument.Type;

const EncryptedConnectionCatalogDocumentJson = fromLenientJson(EncryptedConnectionCatalogDocument);
const decodeEncryptedConnectionCatalogDocumentJson = Schema.decodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const encodeEncryptedConnectionCatalogDocumentJson = Schema.encodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const RuntimeConnectionCatalogDocumentJson = Schema.fromJsonString(
  RuntimeConnectionCatalogDocument,
);
const encodeRuntimeConnectionCatalogDocumentJson = Schema.encodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);
const decodeRuntimeConnectionCatalogDocumentJson = Schema.decodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);

const DesktopConnectionCatalogStoreWriteOperation = Schema.Literals([
  "create-temporary-file-name",
  "encode-document",
  "create-directory",
  "write-temporary-file",
  "replace-catalog-file",
  "verify-migrated-catalog",
  "preserve-undecryptable-catalog",
  "keep-unreadable-catalog",
]);

const DesktopConnectionCatalogStoreMigrationOperation = Schema.Literals([
  "read-legacy-registry",
  "read-legacy-secret",
  "encode-catalog",
  "persist-catalog",
]);

const DesktopConnectionCatalogStoreProtectionOperation = Schema.Literals([
  "check-encryption-availability",
  "encrypt-catalog",
]);

export class DesktopConnectionCatalogStoreWriteError extends Schema.TaggedError<DesktopConnectionCatalogStoreWriteError>()(
  "DesktopConnectionCatalogStoreWriteError",
  {
    operation: DesktopConnectionCatalogStoreWriteOperation,
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog write failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopConnectionCatalogStoreDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDecodeError>()(
  "DesktopConnectionCatalogStoreDecodeError",
  {
    resource: Schema.Literal("encryptedCatalog"),
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource} for the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreReadError extends Schema.TaggedError<DesktopConnectionCatalogStoreReadError>()(
  "DesktopConnectionCatalogStoreReadError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreDocumentDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDocumentDecodeError>()(
  "DesktopConnectionCatalogStoreDocumentDecodeError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode the desktop connection catalog document at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreMigrationError extends Schema.TaggedError<DesktopConnectionCatalogStoreMigrationError>()(
  "DesktopConnectionCatalogStoreMigrationError",
  {
    operation: DesktopConnectionCatalogStoreMigrationOperation,
    catalogPath: Schema.String,
    environmentId: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const environment =
      this.environmentId === undefined ? "" : ` for environment ${this.environmentId}`;
    return `Legacy desktop saved-environment migration failed during ${this.operation}${environment} into ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreProtectionError extends Schema.TaggedError<DesktopConnectionCatalogStoreProtectionError>()(
  "DesktopConnectionCatalogStoreProtectionError",
  {
    operation: DesktopConnectionCatalogStoreProtectionOperation,
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog protection failed during ${this.operation} at ${this.catalogPath}.`;
  }
}

export const DesktopConnectionCatalogStoreStorageFailureReason = Schema.Literals([
  "backend_mismatch",
  "authorization_cancelled",
  "corrupt_file",
]);
export type DesktopConnectionCatalogStoreStorageFailureReason =
  typeof DesktopConnectionCatalogStoreStorageFailureReason.Type;

export class DesktopConnectionCatalogStoreStorageError extends Schema.TaggedError<DesktopConnectionCatalogStoreStorageError>()(
  "DesktopConnectionCatalogStoreStorageError",
  {
    reason: DesktopConnectionCatalogStoreStorageFailureReason,
    catalogPath: Schema.String,
    backupPath: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const backup = this.backupPath === undefined ? "" : ` (backup: ${this.backupPath})`;
    return `Desktop connection catalog storage failure (${this.reason}) at ${this.catalogPath}${backup}.`;
  }
}

export class DesktopConnectionCatalogStore extends Context.Service<
  DesktopConnectionCatalogStore,
  {
    readonly get: Effect.Effect<
      Option.Option<string>,
      | DesktopConnectionCatalogStoreReadError
      | DesktopConnectionCatalogStoreDocumentDecodeError
      | DesktopConnectionCatalogStoreDecodeError
      | DesktopConnectionCatalogStoreMigrationError
      | DesktopConnectionCatalogStoreProtectionError
      | DesktopConnectionCatalogStoreWriteError
      | DesktopConnectionCatalogStoreStorageError
    >;
    readonly set: (
      catalog: string,
    ) => Effect.Effect<
      boolean,
      | DesktopConnectionCatalogStoreWriteError
      | DesktopConnectionCatalogStoreProtectionError
      | DesktopConnectionCatalogStoreStorageError
    >;
  }
>()("@t3tools/desktop/app/DesktopConnectionCatalogStore") {}

function decodeSecretBytes(
  catalogPath: string,
  encoded: string,
): Effect.Effect<Uint8Array, DesktopConnectionCatalogStoreDecodeError> {
  return Effect.fromResult(Base64.decode(encoded)).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreDecodeError({
          resource: "encryptedCatalog",
          catalogPath,
          cause,
        }),
    ),
  );
}

const readDocument = (fileSystem: FileSystem.FileSystem, catalogPath: string) =>
  fileSystem.readFileString(catalogPath).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed<string | null>(null)
        : Effect.fail(
            new DesktopConnectionCatalogStoreReadError({
              catalogPath,
              cause: error,
            }),
          ),
    ),
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeedNone
        : decodeEncryptedConnectionCatalogDocumentJson(raw).pipe(
            Effect.map((document) => ({ document, raw })),
            Effect.asSome,
            Effect.mapError(
              (cause) =>
                new DesktopConnectionCatalogStoreDocumentDecodeError({
                  catalogPath,
                  cause,
                }),
            ),
          ),
    ),
  );

const writeDocument = Effect.fn("desktop.connectionCatalogStore.writeDocument")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly catalogPath: string;
  readonly contents: string;
  readonly suffix: string;
  readonly verifyTemporaryFile?: (
    tempPath: string,
  ) => Effect.Effect<void, DesktopConnectionCatalogStoreWriteError>;
}): Effect.fn.Return<void, DesktopConnectionCatalogStoreWriteError> {
  const directory = input.path.dirname(input.catalogPath);
  const tempPath = `${input.catalogPath}.${process.pid}.${input.suffix}.tmp`;
  yield* input.fileSystem.makeDirectory(directory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreWriteError({
          operation: "create-directory",
          path: directory,
          cause,
        }),
    ),
  );
  yield* Effect.gen(function* () {
    yield* input.fileSystem.writeFileString(tempPath, input.contents).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "write-temporary-file",
            path: tempPath,
            cause,
          }),
      ),
    );
    if (input.verifyTemporaryFile !== undefined) {
      yield* input.verifyTemporaryFile(tempPath);
    }
    yield* input.fileSystem.rename(tempPath, input.catalogPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "replace-catalog-file",
            path: input.catalogPath,
            cause,
          }),
      ),
    );
  }).pipe(
    Effect.ensuring(
      input.fileSystem.remove(tempPath, { force: true }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove a temporary connection catalog file.", {
            tempPath,
            error,
          }),
        ),
      ),
    ),
  );
});

function connectionId(prefix: "bearer" | "ssh", environmentId: string): string {
  return `${prefix}:${environmentId}`;
}

function skipUnreadableLegacySecret(
  environmentId: string,
  catalogPath: string,
  reason: string,
): Effect.Effect<Option.Option<string>> {
  return Effect.logWarning(
    "Skipping an unreadable legacy bearer credential during connection catalog migration; the legacy registry is preserved.",
    { catalogPath, environmentId, reason },
  ).pipe(Effect.as(Option.none<string>()));
}

function decryptFailureReasonFromCause(
  cause: unknown,
): ElectronSafeStorage.ElectronSafeStorageDecryptReason | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  if ((cause as { readonly _tag?: unknown })._tag !== "ElectronSafeStorageDecryptError") {
    return undefined;
  }
  const reason = (cause as { readonly reason?: unknown }).reason;
  return reason === "backend_mismatch" ||
    reason === "authorization_cancelled" ||
    reason === "corrupt_file"
    ? reason
    : undefined;
}

const migrateSavedEnvironmentRecords = Effect.fn(
  "desktop.connectionCatalogStore.migrateSavedEnvironmentRecords",
)(function* (
  records: readonly PersistedSavedEnvironmentRecord[],
  savedEnvironments: DesktopSavedEnvironments.DesktopSavedEnvironments["Service"],
  catalogPath: string,
): Effect.fn.Return<
  RuntimeConnectionCatalogDocumentType,
  DesktopConnectionCatalogStoreMigrationError | DesktopConnectionCatalogStoreStorageError
> {
  const targets: Array<RuntimeConnectionCatalogDocumentType["targets"][number]> = [];
  const profiles: Array<RuntimeConnectionCatalogDocumentType["profiles"][number]> = [];
  const credentials: Array<RuntimeConnectionCatalogDocumentType["credentials"][number]> = [];

  for (const record of records) {
    if (record.relayManaged !== undefined) {
      targets.push(
        new RelayConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
        }),
      );
      continue;
    }

    if (record.desktopSsh !== undefined) {
      const id = connectionId("ssh", record.environmentId);
      targets.push(
        new SshConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
          connectionId: id,
        }),
      );
      profiles.push(
        new SshConnectionProfile({
          connectionId: id,
          environmentId: record.environmentId,
          label: record.label,
          target: record.desktopSsh,
        }),
      );
      continue;
    }

    const id = connectionId("bearer", record.environmentId);
    targets.push(
      new BearerConnectionTarget({
        environmentId: record.environmentId,
        label: record.label,
        connectionId: id,
      }),
    );
    profiles.push(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId: record.environmentId,
        label: record.label,
        httpBaseUrl: record.httpBaseUrl,
        wsBaseUrl: record.wsBaseUrl,
      }),
    );
    const token = yield* savedEnvironments.getSecret(record.environmentId).pipe(
      Effect.catchTags({
        DesktopSavedEnvironmentSecretDecodeError: (error) =>
          skipUnreadableLegacySecret(record.environmentId, catalogPath, error._tag),
        DesktopSavedEnvironmentSecretProtectionError: (error) => {
          const reason = decryptFailureReasonFromCause(error.cause);
          if (reason === "authorization_cancelled") {
            return Effect.fail(
              new DesktopConnectionCatalogStoreStorageError({
                reason,
                catalogPath,
                cause: error,
              }),
            );
          }
          return skipUnreadableLegacySecret(record.environmentId, catalogPath, error._tag);
        },
      }),
      Effect.mapError((cause) =>
        cause._tag === "DesktopConnectionCatalogStoreStorageError"
          ? cause
          : new DesktopConnectionCatalogStoreMigrationError({
              operation: "read-legacy-secret",
              catalogPath,
              environmentId: record.environmentId,
              cause,
            }),
      ),
    );
    if (Option.isSome(token)) {
      credentials.push({
        connectionId: id,
        credential: new BearerConnectionCredential({ token: token.value }),
      });
    }
  }

  return {
    schemaVersion: 1,
    targets,
    profiles,
    credentials,
    remoteDpopTokens: [],
    disabledEnvironmentIds: [],
    pinnedEnvironmentIds: [],
  };
});

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const savedEnvironments = yield* DesktopSavedEnvironments.DesktopSavedEnvironments;
  const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
  const encryptionAvailable = safeStorage.isEncryptionAvailable.pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreProtectionError({
          operation: "check-encryption-availability",
          catalogPath,
          cause,
        }),
    ),
  );
  const preservedUnreadableCatalog = yield* Ref.make<string | null>(null);
  const protectedCatalog = yield* Ref.make<{
    readonly raw: string;
    readonly reason: "backend_mismatch" | "authorization_cancelled";
    readonly backupPath: string;
  } | null>(null);
  const protectedLegacyCatalogMigration =
    yield* Ref.make<DesktopConnectionCatalogStoreStorageError | null>(null);

  // An unreadable catalog may still hold another build's saved environments and credentials.
  const keepUnreadableCatalogFile = Effect.gen(function* () {
    const keptPath = `${catalogPath}.unreadable-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem.copyFile(catalogPath, keptPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "keep-unreadable-catalog",
            path: keptPath,
            cause,
          }),
      ),
    );
    yield* Effect.logWarning("Kept an unreadable connection catalog before replacing it.", {
      keptPath,
    });
  });

  const encodeEncryptedCatalogDocument = Effect.fn(
    "desktop.connectionCatalogStore.encodeEncryptedCatalogDocument",
  )(function* (catalog: string) {
    const encryptedCatalog = Base64.encode(
      yield* safeStorage.encryptString(catalog).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreProtectionError({
              operation: "encrypt-catalog",
              catalogPath,
              cause,
            }),
        ),
      ),
    );
    return yield* encodeEncryptedConnectionCatalogDocumentJson({
      version: 1,
      encryptedCatalog,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "encode-document",
            path: catalogPath,
            cause,
          }),
      ),
    );
  });

  const writeCatalog = Effect.fn("desktop.connectionCatalogStore.writeCatalog")(function* (
    catalog: string,
  ) {
    const encoded = yield* encodeEncryptedCatalogDocument(catalog);
    const suffix = (yield* random.uuidV4()).replace(/-/g, "");
    yield* writeDocument({
      fileSystem,
      path,
      catalogPath,
      contents: `${encoded}\n`,
      suffix,
    });
  });

  const verifyMigratedCatalog = Effect.fn("desktop.connectionCatalogStore.verifyMigratedCatalog")(
    function* (expectedCatalog: string, actualCatalog: string) {
      const verifyError = (cause: unknown) =>
        new DesktopConnectionCatalogStoreWriteError({
          operation: "verify-migrated-catalog",
          path: catalogPath,
          cause,
        });
      const expectedDocument = yield* decodeRuntimeConnectionCatalogDocumentJson(
        expectedCatalog,
      ).pipe(Effect.mapError(verifyError));
      const actualDocument = yield* decodeRuntimeConnectionCatalogDocumentJson(actualCatalog).pipe(
        Effect.mapError(verifyError),
      );
      const expected = yield* encodeRuntimeConnectionCatalogDocumentJson(expectedDocument).pipe(
        Effect.mapError(verifyError),
      );
      const actual = yield* encodeRuntimeConnectionCatalogDocumentJson(actualDocument).pipe(
        Effect.mapError(verifyError),
      );
      if (expected !== actual) {
        return yield* verifyError(
          new Error(
            "Migrated connection catalog readback did not match the original profiles and bearer credentials.",
          ),
        );
      }
    },
  );

  const verifyTemporaryCatalogFile = Effect.fn(
    "desktop.connectionCatalogStore.verifyTemporaryCatalogFile",
  )(function* (expectedCatalog: string, tempPath: string) {
    const verifyError = (cause: unknown) =>
      new DesktopConnectionCatalogStoreWriteError({
        operation: "verify-migrated-catalog",
        path: catalogPath,
        cause,
      });
    const raw = yield* fileSystem.readFileString(tempPath).pipe(Effect.mapError(verifyError));
    const snapshot = yield* decodeEncryptedConnectionCatalogDocumentJson(raw).pipe(
      Effect.mapError(verifyError),
    );
    const encryptedCatalog = yield* decodeSecretBytes(catalogPath, snapshot.encryptedCatalog).pipe(
      Effect.mapError(verifyError),
    );
    const readBack = yield* safeStorage
      .decryptString(encryptedCatalog)
      .pipe(Effect.mapError(verifyError));
    yield* verifyMigratedCatalog(expectedCatalog, readBack);
  });

  const writeMigratedCatalog = Effect.fn("desktop.connectionCatalogStore.writeMigratedCatalog")(
    function* (catalog: string) {
      const encoded = yield* encodeEncryptedCatalogDocument(catalog);
      const suffix = (yield* random.uuidV4()).replace(/-/g, "");
      yield* writeDocument({
        fileSystem,
        path,
        catalogPath,
        contents: `${encoded}\n`,
        suffix,
        verifyTemporaryFile: (tempPath) => verifyTemporaryCatalogFile(catalog, tempPath),
      });
    },
  );

  // Electron regenerates its key when the OS keyring entry is lost, orphaning the catalog for
  // good. Read it as empty so the user can reconnect, but keep a copy first: the catalog stays
  // in place until the next save replaces it, and the content-derived name keeps repeated and
  // concurrent reads to one backup.
  const preserveUndecryptableCatalog = Effect.fn(
    "desktop.connectionCatalogStore.preserveUndecryptableCatalog",
  )(function* (
    contents: string,
    encryptedCatalog: Uint8Array,
    decryptError: ElectronSafeStorage.ElectronSafeStorageDecryptError,
  ) {
    const digest = NodeCrypto.createHash("sha256").update(encryptedCatalog).digest("hex");
    const backupPath = `${catalogPath}.${digest}.undecryptable`;
    const preserveError = (cause: unknown) =>
      new DesktopConnectionCatalogStoreWriteError({
        operation: "preserve-undecryptable-catalog",
        path: backupPath,
        cause,
      });
    if (!(yield* fileSystem.exists(backupPath).pipe(Effect.mapError(preserveError)))) {
      const suffix = (yield* random.uuidV4()).replace(/-/g, "");
      // Back up the document that failed to decrypt, not the file at `catalogPath`: a
      // concurrent `set` may already have replaced it.
      yield* writeDocument({ fileSystem, path, catalogPath: backupPath, contents, suffix }).pipe(
        Effect.mapError(preserveError),
      );
      yield* Effect.logWarning(
        "The desktop connection catalog could not be decrypted; preserved a backup copy.",
        {
          catalogPath,
          backupPath,
          reason: decryptError.reason ?? decryptError._tag,
        },
      );
    }
    return backupPath;
  });

  const handleDecryptError = Effect.fn("desktop.connectionCatalogStore.handleDecryptError")(
    function* (
      snapshot: { readonly raw: string },
      encryptedCatalog: Uint8Array,
      decryptError: ElectronSafeStorage.ElectronSafeStorageDecryptError,
    ) {
      const backupPath = yield* preserveUndecryptableCatalog(
        snapshot.raw,
        encryptedCatalog,
        decryptError,
      );
      const reason = decryptError.reason;
      if (reason === "backend_mismatch" || reason === "authorization_cancelled") {
        yield* Ref.set(protectedCatalog, { raw: snapshot.raw, reason, backupPath });
        return yield* new DesktopConnectionCatalogStoreStorageError({
          reason,
          catalogPath,
          backupPath,
          cause: decryptError,
        });
      }
      yield* Ref.set(preservedUnreadableCatalog, snapshot.raw);
      return Option.none<string>();
    },
  );

  const decryptDocument = Effect.fn("desktop.connectionCatalogStore.decryptDocument")(function* (
    snapshot: {
      readonly document: EncryptedConnectionCatalogDocument;
      readonly raw: string;
    },
    options: { readonly migrateFormat: boolean },
  ) {
    const encryptedCatalog = yield* decodeSecretBytes(
      catalogPath,
      snapshot.document.encryptedCatalog,
    );
    const format = ElectronSafeStorage.inspectSecretBlobFormat(encryptedCatalog);
    const targetFormat = safeStorage.secretStorageFormat;
    const decrypted = yield* safeStorage.decryptString(encryptedCatalog).pipe(
      Effect.asSome,
      Effect.catchTags({
        ElectronSafeStorageDecryptError: (error) =>
          handleDecryptError(snapshot, encryptedCatalog, error),
      }),
    );
    if (Option.isNone(decrypted)) {
      return Option.none<string>();
    }
    if (
      options.migrateFormat &&
      targetFormat !== undefined &&
      format !== "unknown" &&
      format !== targetFormat &&
      (yield* encryptionAvailable)
    ) {
      yield* writeMigratedCatalog(decrypted.value);
    }
    yield* Ref.set(protectedCatalog, null);
    yield* Ref.set(protectedLegacyCatalogMigration, null);
    return decrypted;
  });

  const keepUnreadableCatalog = readDocument(fileSystem, catalogPath).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (snapshot) => decryptDocument(snapshot, { migrateFormat: false }),
      }),
    ),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (catalog) =>
          decodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(Effect.asVoid),
      }),
    ),
    Effect.catchTags({
      DesktopConnectionCatalogStoreReadError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDocumentDecodeError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDecodeError: () => keepUnreadableCatalogFile,
      SchemaError: () => keepUnreadableCatalogFile,
    }),
  );

  const migrateLegacyCatalog = Effect.gen(function* () {
    const records = yield* savedEnvironments.getRegistry.pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "read-legacy-registry",
            catalogPath,
            cause,
          }),
      ),
    );
    if (records.length === 0) {
      yield* Ref.set(protectedLegacyCatalogMigration, null);
      return Option.none<string>();
    }
    if (!(yield* encryptionAvailable)) {
      const error = new DesktopConnectionCatalogStoreStorageError({
        reason: "backend_mismatch",
        catalogPath,
        cause: new Error(
          "Encryption is unavailable while migrating legacy desktop saved environments.",
        ),
      });
      yield* Ref.set(protectedLegacyCatalogMigration, error);
      return yield* error;
    }
    const catalog = yield* migrateSavedEnvironmentRecords(
      records,
      savedEnvironments,
      catalogPath,
    ).pipe(
      Effect.tapError((error) =>
        error._tag === "DesktopConnectionCatalogStoreStorageError"
          ? Ref.set(protectedLegacyCatalogMigration, error)
          : Effect.void,
      ),
    );
    const encoded = yield* encodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "encode-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    yield* writeMigratedCatalog(encoded).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "persist-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    yield* Ref.set(protectedLegacyCatalogMigration, null);
    return Option.some(encoded);
  });

  return DesktopConnectionCatalogStore.of({
    get: Effect.gen(function* () {
      const document = yield* readDocument(fileSystem, catalogPath);
      if (Option.isNone(document)) {
        return yield* migrateLegacyCatalog;
      }
      return yield* decryptDocument(document.value, { migrateFormat: true });
    }).pipe(Effect.withSpan("desktop.connectionCatalogStore.get")),
    set: Effect.fn("desktop.connectionCatalogStore.set")(function* (catalog) {
      if (!(yield* encryptionAvailable)) {
        return false;
      }
      const protectedLegacy = yield* Ref.get(protectedLegacyCatalogMigration);
      if (protectedLegacy !== null) {
        const currentDocument = yield* readDocument(fileSystem, catalogPath).pipe(
          Effect.catch(() => Effect.succeedNone),
        );
        if (Option.isNone(currentDocument)) {
          return yield* new DesktopConnectionCatalogStoreStorageError({
            reason: protectedLegacy.reason,
            catalogPath,
            cause: new Error(
              "Refusing to write a new connection catalog while legacy saved environments are awaiting authorization.",
            ),
          });
        }
        yield* Ref.set(protectedLegacyCatalogMigration, null);
      }
      const protectedSnapshot = yield* Ref.get(protectedCatalog);
      if (protectedSnapshot !== null) {
        const currentDocument = yield* readDocument(fileSystem, catalogPath).pipe(
          Effect.catch(() => Effect.succeedNone),
        );
        if (Option.exists(currentDocument, (snapshot) => snapshot.raw === protectedSnapshot.raw)) {
          return yield* new DesktopConnectionCatalogStoreStorageError({
            reason: protectedSnapshot.reason,
            catalogPath,
            backupPath: protectedSnapshot.backupPath,
            cause: new Error(
              "Refusing to overwrite a protected connection catalog before it is unlocked.",
            ),
          });
        }
        yield* Ref.set(protectedCatalog, null);
      }
      const preservedRaw = yield* Ref.get(preservedUnreadableCatalog);
      let alreadyPreserved = false;
      if (preservedRaw !== null) {
        const currentDocument = yield* readDocument(fileSystem, catalogPath).pipe(
          Effect.catch(() => Effect.succeedNone),
        );
        alreadyPreserved = Option.exists(
          currentDocument,
          (snapshot) => snapshot.raw === preservedRaw,
        );
      }
      if (preservedRaw !== null && !alreadyPreserved) {
        yield* Ref.set(preservedUnreadableCatalog, null);
      }
      if (!alreadyPreserved) yield* keepUnreadableCatalog;
      yield* writeCatalog(catalog);
      yield* Ref.set(preservedUnreadableCatalog, null);
      yield* Ref.set(protectedCatalog, null);
      return true;
    }),
  });
});

export const layer = Layer.effect(DesktopConnectionCatalogStore, make);
