import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as Home from "./BotHomeSnapshot.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";

interface TestEnv {
  readonly root: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly blobDir: string;
  readonly targetDir: string;
}

const appLayer = (env: TestEnv) => {
  const sqlite = NodeSqliteClient.layer({ filename: env.dbPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.stateDir,
    dbPath: env.dbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  return Layer.mergeAll(
    BotRepository.layer.pipe(Layer.provide(database)),
    database,
    Home.layer(env.blobDir),
  ).pipe(Layer.provideMerge(sqlite), Layer.provide(NodeServices.layer));
};

type AppServices =
  | BotRepository.BotRepository
  | BotPersistence.BotDatabase
  | Home.BotHomeSnapshot
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path;

const withTestEnv = <A, E>(
  use: (env: TestEnv) => Effect.Effect<A, E, AppServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-home-snapshot-" });
    const env: TestEnv = {
      root,
      stateDir: path.join(root, "state"),
      dbPath: path.join(root, "state", "bots.sqlite"),
      blobDir: path.join(root, "home-blobs"),
      targetDir: path.join(root, "snapshot-target"),
    };
    yield* fs.makeDirectory(env.stateDir, { recursive: true });
    return yield* use(env).pipe(
      Effect.provide(appLayer(env)),
      Effect.ensuring(
        Home.makeSnapshotTreeWritable(root).pipe(
          Effect.andThen(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const writeHome = (
  repo: BotRepository.BotRepository["Service"],
  botId: string,
  path: string,
  content: string,
) => repo.writeHomeFile({ botId, path, content });

it.effect(
  "exports authoritative bot_home_files without syncFile, fetches its blob, and materializes read-only",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* BotRepository.BotRepository;
        const home = yield* Home.BotHomeSnapshot;
        const bot = yield* repo.createBot({ botId: "bot-1", name: "Files" });
        const content = "Stored directly in bot_home_files";
        yield* writeHome(repo, bot.botId, "MEMORY.md", content);
        yield* writeHome(repo, bot.botId, "memory/notes.md", "nested note\n");

        const manifest = yield* home.exportSnapshotManifest(bot.botId);
        const file = manifest.files.find((entry) => entry.path === "MEMORY.md");
        assert.isDefined(file);
        const nested = manifest.files.find((entry) => entry.path === "memory/notes.md");
        assert.isDefined(nested);
        const bytes = new TextEncoder().encode(content);
        assert.equal(file?.bytes, bytes.byteLength);
        assert.equal(file?.sha256, Home.sha256Hex(bytes));
        assert.equal(file?.revision, 1);
        assert.equal(nested?.sha256, Home.sha256Hex(new TextEncoder().encode("nested note\n")));
        assert.equal(manifest.version, 2);
        assert.equal(
          manifest.manifestDigest,
          Home.computeManifestDigest({
            botId: manifest.botId,
            version: manifest.version,
            files: manifest.files,
          }),
        );

        const fetched = yield* home.fetchBlob(file?.sha256 ?? "");
        assert.equal(new TextDecoder().decode(fetched), content);
        assert.isTrue(yield* fs.exists(path.join(env.blobDir, "blobs", file?.sha256 ?? "")));

        const materialized = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );
        const materializedFile = path.join(materialized.currentPath, "MEMORY.md");
        assert.equal(yield* fs.readFileString(materializedFile), content);
        assert.equal(
          yield* fs.readFileString(path.join(materialized.currentPath, "memory", "notes.md")),
          "nested note\n",
        );
        const fileInfo = yield* fs.lstat(materializedFile);
        assert.equal(fileInfo.mode & 0o777, 0o444);
        const dirInfo = yield* fs.lstat(materialized.snapshotDir);
        assert.equal(dirInfo.mode & 0o777, 0o555);
        const nestedDirInfo = yield* fs.lstat(path.join(materialized.snapshotDir, "memory"));
        assert.equal(nestedDirInfo.mode & 0o777, 0o555);
        const currentInfo = yield* fs.lstat(materialized.currentPath);
        assert.equal(currentInfo.type, "SymbolicLink");
      }),
    ),
);

it.effect(
  "excludes internal memory guard state from snapshot manifests and materialized trees",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* BotRepository.BotRepository;
        const home = yield* Home.BotHomeSnapshot;
        const sql = yield* SqlClient.SqlClient;
        const bot = yield* repo.createBot({ botId: "bot-guard-state", name: "Guard state" });
        yield* writeHome(repo, bot.botId, "MEMORY.md", "- durable fact\n");
        yield* BotMemoryState.writeBotMemoryState(
          sql,
          bot.botId,
          BotMemoryState.emptyBotMemoryState(),
          "2027-01-01T00:00:00.000Z",
        );

        const manifest = yield* home.exportSnapshotManifest(bot.botId);
        assert.deepStrictEqual(
          manifest.files.map((file) => file.path),
          ["MEMORY.md"],
        );
        assert.equal(manifest.version, 1);
        const materialized = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(materialized.currentPath, BotMemoryState.BOT_MEMORY_STATE_PATH),
          ),
        );
        const stateRow = yield* sql<{ readonly content: string }>`
          SELECT content FROM bot_home_files
          WHERE bot_id = ${bot.botId} AND path = ${BotMemoryState.BOT_MEMORY_STATE_PATH}
        `;
        assert.isDefined(stateRow[0]);
      }),
    ),
);

const memoryStateBlob = (state: BotMemoryState.BotMemoryState) => {
  const bytes = new TextEncoder().encode(BotMemoryState.encodeBotMemoryState(state));
  return {
    key: Home.sha256Hex(bytes),
    payload: Home.encodeSnapshotBlobPayload(bytes),
  } as const;
};

const buildStaleMemoryBundle = (
  botId: string,
  memory: string,
): {
  readonly manifest: Home.BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
} => {
  const contents = [
    { path: "MEMORY.md", content: memory, revision: 1 },
    { path: "SOUL.md", content: "# Soul\n", revision: 2 },
  ];
  const files = contents.map((file) => {
    const bytes = new TextEncoder().encode(file.content);
    return {
      path: file.path,
      sha256: Home.sha256Hex(bytes),
      bytes: bytes.byteLength,
      revision: file.revision,
    };
  });
  const blobs: Record<string, string> = {};
  for (const file of contents) {
    const bytes = new TextEncoder().encode(file.content);
    blobs[Home.sha256Hex(bytes)] = Home.encodeSnapshotBlobPayload(bytes);
  }
  const stateBlob = memoryStateBlob(
    BotMemoryState.addMemoryTombstone(
      BotMemoryState.emptyBotMemoryState(),
      "forgotten fact",
      4_102_444_800_000,
      "forget-transfer",
    ).state,
  );
  blobs[stateBlob.key] = stateBlob.payload;
  const manifest: Home.BotHomeSnapshotManifest = {
    botId,
    version: 2,
    files,
    manifestDigest: Home.computeManifestDigest({ botId, version: 2, files }),
  };
  return { manifest, blobs };
};

it.effect(
  "snapshot bundle carries the internal memory guard outside the manifest and refuses forgotten plaintext",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const home = yield* Home.BotHomeSnapshot;
        const botId = "bot-memory-bundle";
        const bot = yield* repo.createBot({ botId, name: "Memory Bundle" });
        yield* writeHome(repo, bot.botId, "MEMORY.md", "# Memory\n- forgotten fact\n- keep\n");
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.writeBotMemoryState(
              sql,
              bot.botId,
              BotMemoryState.addMemoryTombstone(
                BotMemoryState.emptyBotMemoryState(),
                "forgotten fact",
                4_102_444_800_000,
                "forget-bundle",
              ).state,
              "2027-01-01T00:00:00.000Z",
            ),
          ),
        );

        const bundle = yield* home.exportSnapshotBundle(bot.botId);
        assert.deepStrictEqual(
          bundle.manifest.files.map((file) => file.path),
          ["MEMORY.md"],
        );
        const decodedState = Home.decodeTransferredBotMemoryState(bundle.blobs, bundle.manifest);
        assert.isTrue(decodedState.ok);
        if (decodedState.ok) {
          assert.isDefined(decodedState.state);
          assert.lengthOf(decodedState.state?.forgotten ?? [], 1);
        }
        const memoryEntry = bundle.manifest.files.find((file) => file.path === "MEMORY.md");
        const memoryPayload = bundle.blobs[memoryEntry?.sha256 ?? ""] ?? "";
        const memoryBytes = Home.decodeSnapshotBlobPayload(memoryPayload);
        assert.isNotNull(memoryBytes);
        assert.equal(
          new TextDecoder().decode(memoryBytes ?? new Uint8Array()),
          "# Memory\n- keep\n",
        );
        assert.notInclude(memoryPayload, "forgotten fact");

        const received = yield* Home.receiveSnapshotBundle({
          stateDir: path.join(env.root, "memory-bundle-received"),
          botId: bot.botId,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
        });
        assert.isFalse(
          yield* fs.exists(
            path.join(received.materializedDir, BotMemoryState.BOT_MEMORY_STATE_PATH),
          ),
        );
        assert.equal(
          yield* fs.readFileString(path.join(received.materializedDir, "MEMORY.md")),
          "# Memory\n- keep\n",
        );

        const referencedBlobs = new Set(bundle.manifest.files.map((file) => file.sha256));
        const stateKey = Object.keys(bundle.blobs).find((key) => !referencedBlobs.has(key));
        assert.isDefined(stateKey);
        const tampered = {
          ...bundle.blobs,
          [stateKey ?? ""]: Home.encodeSnapshotBlobPayload(new TextEncoder().encode("{}")),
        };
        const tamperedResult = yield* Effect.flip(
          Home.receiveSnapshotBundle({
            stateDir: path.join(env.root, "memory-bundle-tampered"),
            botId: bot.botId,
            manifest: bundle.manifest,
            blobs: tampered,
          }),
        );
        assert.equal(tamperedResult._tag, "BotHomeDigestMismatchError");
        if (tamperedResult._tag === "BotHomeDigestMismatchError") {
          assert.equal(tamperedResult.reason, "memory_state_invalid");
        }
        assert.isFalse(
          yield* fs.exists(
            path.join(env.root, "memory-bundle-tampered", "snapshots", bot.botId, "current"),
          ),
        );

        const stale = buildStaleMemoryBundle(bot.botId, "# Memory\n- forgotten fact\n- keep\n");
        const staleResult = yield* Effect.flip(
          Home.receiveSnapshotBundle({
            stateDir: path.join(env.root, "memory-bundle-stale"),
            botId: bot.botId,
            manifest: stale.manifest,
            blobs: stale.blobs,
          }),
        );
        assert.equal(staleResult._tag, "BotHomeDigestMismatchError");
        if (staleResult._tag === "BotHomeDigestMismatchError") {
          assert.equal(staleResult.reason, "forgotten_plaintext_in_snapshot");
        }
        assert.isFalse(
          yield* fs.exists(
            path.join(env.root, "memory-bundle-stale", "snapshots", bot.botId, "current"),
          ),
        );
      }),
    ),
);

it.effect(
  "activation transfers tombstones, scrubs stale snapshot plaintext and fences stale peer activation",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const botId = "bot-memory-transfer";
        const stale = buildStaleMemoryBundle(botId, "# Memory\n- forgotten fact\n- keep\n");
        const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
        const prepared = yield* prepare({
          machineId: "machine-B",
          botId,
          switchId: "switch-memory-transfer",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: stale.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: stale.manifest.files.length,
          },
          manifest: stale.manifest,
          blobs: stale.blobs,
          homeChatId: "home-memory-transfer",
          homeMachineId: "machine-H",
          leaseExpiresAt: 4_102_444_800_000,
        });
        assert.isTrue(prepared.prepared);

        // Malformed internal state blobs fail before any prepare row is created.
        const malformedKey = "0".repeat(64);
        const malformed = yield* prepare({
          machineId: "machine-B",
          botId,
          switchId: "switch-memory-malformed",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: stale.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: stale.manifest.files.length,
          },
          manifest: stale.manifest,
          blobs: { ...stale.blobs, [malformedKey]: "utf8:{}" },
          homeMachineId: "machine-H",
          leaseExpiresAt: 4_102_444_800_000,
        }).pipe(Effect.flip);
        assert.equal(malformed._tag, "BotSwitchPeerError");
        if (malformed._tag === "BotSwitchPeerError") {
          assert.equal(malformed.code, "memory_state_invalid");
        }

        const activate = BotSwitchPeerHttp.makeActivateLocalCoordinator(database);
        const activated = yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-memory-transfer",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: stale.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: stale.manifest.files.length,
          },
          manifest: stale.manifest,
          blobs: stale.blobs,
          homeChatId: "home-memory-transfer",
          homeMachineId: "machine-H",
          leaseExpiresAt: 4_102_444_800_000,
        });
        assert.isTrue(activated.activated);

        const rows = yield* sql<{ readonly path: string; readonly content: string }>`
          SELECT path, content FROM bot_home_files
          WHERE bot_id = ${botId} ORDER BY path ASC
        `;
        const byPath = new Map(rows.map((row) => [row.path, row.content]));
        assert.equal(byPath.get("MEMORY.md"), "# Memory\n- keep\n");
        assert.equal(byPath.get("SOUL.md"), "# Soul\n");
        const stateRow = byPath.get(BotMemoryState.BOT_MEMORY_STATE_PATH);
        assert.isDefined(stateRow);
        const restoredState = BotMemoryState.decodeBotMemoryState(stateRow ?? "");
        assert.isNotNull(restoredState);
        assert.lengthOf(restoredState?.forgotten ?? [], 1);

        // A stale peer at an older epoch or another machine at the same epoch cannot touch the
        // transferred guard state, and a mismatched Home authority is refused before prepare.
        for (const attempt of [
          {
            machineId: "machine-C",
            expectedNewEpoch: 2,
            switchId: "switch-memory-stale-peer",
          },
          {
            machineId: "machine-B",
            expectedNewEpoch: 1,
            switchId: "switch-memory-stale-epoch",
          },
        ]) {
          const refused = yield* activate({
            machineId: attempt.machineId,
            botId,
            switchId: attempt.switchId,
            expectedNewEpoch: attempt.expectedNewEpoch,
            transfer: {
              snapshotDigest: stale.manifest.manifestDigest,
              materializedDir: `${env.root}/snapshots/${botId}`,
              verifiedFiles: stale.manifest.files.length,
            },
            manifest: stale.manifest,
            blobs: stale.blobs,
            homeMachineId: "machine-H",
          }).pipe(Effect.flip);
          assert.equal(refused._tag, "BotSwitchPeerError");
          if (refused._tag === "BotSwitchPeerError") {
            assert.equal(refused.code, "epoch_stale");
          }
        }
        const wrongHome = yield* prepare({
          machineId: "machine-B",
          botId,
          switchId: "switch-memory-wrong-home",
          expectedNewEpoch: 3,
          transfer: {
            snapshotDigest: stale.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: stale.manifest.files.length,
          },
          manifest: stale.manifest,
          blobs: stale.blobs,
          homeMachineId: "machine-OTHER",
          leaseExpiresAt: 4_102_444_800_000,
        }).pipe(Effect.flip);
        assert.equal(wrongHome._tag, "BotSwitchPeerError");
        if (wrongHome._tag === "BotSwitchPeerError") {
          assert.equal(wrongHome.code, "home_authority_mismatch");
        }
        const after = yield* sql<{ readonly path: string; readonly content: string }>`
          SELECT path, content FROM bot_home_files
          WHERE bot_id = ${botId} ORDER BY path ASC
        `;
        assert.deepStrictEqual(
          after.map((row) => [row.path, row.content]),
          rows.map((row) => [row.path, row.content]),
        );
      }),
    ),
);

it.effect(
  "activation omits empty memory-state rows, keeps meaningful transfers, clears stale guards and preserves old-peer state",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repo = yield* BotRepository.BotRepository;
        const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
        const activate = BotSwitchPeerHttp.makeActivateLocalCoordinator(database);
        const makeBundle = (botId: string, state: BotMemoryState.BotMemoryState | null) => {
          const contents = [
            { path: "MEMORY.md", content: "# Memory\n- forgotten fact\n- keep\n", revision: 1 },
            { path: "SOUL.md", content: "# Soul\n", revision: 2 },
          ];
          const files = contents.map((file) => {
            const bytes = new TextEncoder().encode(file.content);
            return {
              path: file.path,
              sha256: Home.sha256Hex(bytes),
              bytes: bytes.byteLength,
              revision: file.revision,
            };
          });
          const blobs: Record<string, string> = {};
          for (const file of contents) {
            const bytes = new TextEncoder().encode(file.content);
            blobs[Home.sha256Hex(bytes)] = Home.encodeSnapshotBlobPayload(bytes);
          }
          if (state !== null) {
            const stateBlob = memoryStateBlob(state);
            blobs[stateBlob.key] = stateBlob.payload;
          }
          const manifest: Home.BotHomeSnapshotManifest = {
            botId,
            version: 2,
            files,
            manifestDigest: Home.computeManifestDigest({ botId, version: 2, files }),
          };
          return { manifest, blobs };
        };
        const runActivation = (
          botId: string,
          switchId: string,
          bundle: ReturnType<typeof makeBundle>,
        ) =>
          Effect.gen(function* () {
            const input = {
              machineId: "machine-B",
              botId,
              switchId,
              expectedNewEpoch: 2,
              transfer: {
                snapshotDigest: bundle.manifest.manifestDigest,
                materializedDir: `${env.root}/snapshots/${botId}`,
                verifiedFiles: bundle.manifest.files.length,
              },
              manifest: bundle.manifest,
              blobs: bundle.blobs,
              homeChatId: `home:${botId}`,
              homeMachineId: "machine-H",
              leaseExpiresAt: 4_102_444_800_000,
            };
            assert.isTrue((yield* prepare(input)).prepared);
            assert.isTrue((yield* activate(input)).activated);
          });
        const memoryStateRow = (botId: string) =>
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly content: string }>`
              SELECT content FROM bot_home_files
              WHERE bot_id = ${botId} AND path = ${BotMemoryState.BOT_MEMORY_STATE_PATH}
            `;
            return rows[0]?.content ?? null;
          });

        const emptyBotId = "bot-empty-state";
        yield* runActivation(
          emptyBotId,
          "switch-empty-state",
          makeBundle(emptyBotId, BotMemoryState.emptyBotMemoryState()),
        );
        assert.isNull(
          yield* memoryStateRow(emptyBotId),
          "an empty transfer does not create an internal memory-state row",
        );
        const emptyFiles = yield* sql<{ readonly path: string }>`
          SELECT path FROM bot_home_files WHERE bot_id = ${emptyBotId} ORDER BY path
        `;
        assert.deepStrictEqual(
          emptyFiles.map((row) => row.path),
          ["MEMORY.md", "SOUL.md"],
        );

        const meaningfulBotId = "bot-meaningful-state";
        const meaningfulState = BotMemoryState.addMemoryTombstone(
          BotMemoryState.emptyBotMemoryState(),
          "forgotten fact",
          4_102_444_800_000,
          "forget-transfer",
        ).state;
        yield* runActivation(
          meaningfulBotId,
          "switch-meaningful-state",
          makeBundle(meaningfulBotId, meaningfulState),
        );
        const meaningfulRow = yield* memoryStateRow(meaningfulBotId);
        assert.isNotNull(meaningfulRow);
        assert.deepStrictEqual(
          BotMemoryState.decodeBotMemoryState(meaningfulRow ?? ""),
          meaningfulState,
        );
        const scrubbedMemory = yield* sql<{ readonly content: string }>`
          SELECT content FROM bot_home_files
          WHERE bot_id = ${meaningfulBotId} AND path = 'MEMORY.md'
        `;
        assert.equal(scrubbedMemory[0]?.content, "# Memory\n- keep\n");

        const staleBotId = "bot-stale-state";
        yield* repo.createBot({ botId: staleBotId, name: "Stale Guard" });
        const staleState = BotMemoryState.addMemoryTombstone(
          BotMemoryState.emptyBotMemoryState(),
          "stale fact",
          4_102_444_800_000,
          "forget-stale",
        ).state;
        yield* BotMemoryState.writeBotMemoryState(
          sql,
          staleBotId,
          staleState,
          "2027-01-01T00:00:00.000Z",
        );
        yield* runActivation(
          staleBotId,
          "switch-clear-stale",
          makeBundle(staleBotId, BotMemoryState.emptyBotMemoryState()),
        );
        assert.isNull(
          yield* memoryStateRow(staleBotId),
          "an authoritative empty new-sender guard clears stale local state without an empty row",
        );

        const oldPeerBotId = "bot-old-peer-state";
        yield* repo.createBot({ botId: oldPeerBotId, name: "Old Peer Guard" });
        yield* BotMemoryState.writeBotMemoryState(
          sql,
          oldPeerBotId,
          staleState,
          "2027-01-01T00:00:00.000Z",
        );
        yield* runActivation(oldPeerBotId, "switch-old-peer", makeBundle(oldPeerBotId, null));
        const oldPeerRow = yield* memoryStateRow(oldPeerBotId);
        assert.isNotNull(oldPeerRow);
        assert.deepStrictEqual(BotMemoryState.decodeBotMemoryState(oldPeerRow ?? ""), staleState);
      }),
    ),
);

it.effect("detects tampered cached snapshot content and rebuilds it cleanly", () =>
  withTestEnv((env) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* BotRepository.BotRepository;
      const home = yield* Home.BotHomeSnapshot;
      const bot = yield* repo.createBot({ botId: "bot-tamper", name: "Tamper" });
      yield* writeHome(repo, bot.botId, "SOUL.md", "# Original soul\n");
      const manifest = yield* home.exportSnapshotManifest(bot.botId);
      const first = yield* Home.materializeReadOnlySnapshot(
        env.targetDir,
        manifest,
        home.fetchBlob,
      );
      const cachedFile = path.join(first.snapshotDir, "SOUL.md");
      yield* fs.chmod(cachedFile, 0o644);
      yield* fs.writeFileString(cachedFile, "# Tampered soul\n");
      yield* fs.chmod(cachedFile, 0o444);
      yield* fs.chmod(first.snapshotDir, 0o555);

      const rebuilt = yield* Home.materializeReadOnlySnapshot(
        env.targetDir,
        manifest,
        home.fetchBlob,
      );
      assert.equal(rebuilt.snapshotDir, first.snapshotDir);
      assert.equal(
        yield* fs.readFileString(path.join(rebuilt.currentPath, "SOUL.md")),
        "# Original soul\n",
      );
      assert.equal((yield* fs.lstat(rebuilt.snapshotDir)).mode & 0o777, 0o555);
      assert.equal(
        (yield* fs.lstat(path.join(rebuilt.snapshotDir, "SOUL.md"))).mode & 0o777,
        0o444,
      );
      assert.isFalse(yield* fs.exists(path.join(env.targetDir, "STRAY.md")));
    }),
  ),
);

it.effect(
  "detects an extra file, writable permissions, and a symlink in cached snapshot and rebuilds",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* BotRepository.BotRepository;
        const home = yield* Home.BotHomeSnapshot;
        const bot = yield* repo.createBot({ botId: "bot-tamper-2", name: "Tamper 2" });
        yield* writeHome(repo, bot.botId, "SOUL.md", "# Real soul\n");
        const manifest = yield* home.exportSnapshotManifest(bot.botId);
        const first = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );

        yield* fs.chmod(first.snapshotDir, 0o755);
        yield* fs.writeFileString(path.join(first.snapshotDir, "STRAY.md"), "stray", {
          mode: 0o444,
        });
        yield* fs.chmod(first.snapshotDir, 0o555);
        const extraRebuilt = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );
        assert.isFalse(yield* fs.exists(path.join(extraRebuilt.snapshotDir, "STRAY.md")));
        assert.equal((yield* fs.lstat(extraRebuilt.snapshotDir)).mode & 0o777, 0o555);

        yield* fs.chmod(path.join(extraRebuilt.snapshotDir, "SOUL.md"), 0o644);
        const writableRebuilt = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );
        assert.equal(
          (yield* fs.lstat(path.join(writableRebuilt.snapshotDir, "SOUL.md"))).mode & 0o777,
          0o444,
        );
        assert.equal((yield* fs.lstat(writableRebuilt.snapshotDir)).mode & 0o777, 0o555);

        const outsideTarget = path.join(env.root, "outside-secret.txt");
        yield* fs.writeFileString(outsideTarget, "outside secret");
        const soulPath = path.join(writableRebuilt.snapshotDir, "SOUL.md");
        yield* fs.chmod(writableRebuilt.snapshotDir, 0o755);
        yield* fs.remove(soulPath);
        yield* fs.symlink(outsideTarget, soulPath);
        yield* fs.chmod(writableRebuilt.snapshotDir, 0o555);
        const symlinkRebuilt = yield* Home.materializeReadOnlySnapshot(
          env.targetDir,
          manifest,
          home.fetchBlob,
        );
        const rebuiltSoul = path.join(symlinkRebuilt.snapshotDir, "SOUL.md");
        assert.equal((yield* fs.lstat(rebuiltSoul)).type, "File");
        assert.equal(yield* fs.readFileString(rebuiltSoul), "# Real soul\n");
        assert.equal(yield* fs.readFileString(outsideTarget), "outside secret");
        assert.equal((yield* fs.lstat(symlinkRebuilt.snapshotDir)).mode & 0o777, 0o555);
      }),
    ),
);

it.effect("exports snapshot-only rows while rejecting bots with unresolved Home conflicts", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const repo = yield* BotRepository.BotRepository;
      const home = yield* Home.BotHomeSnapshot;
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* repo.createBot({ botId: "bot-conflict", name: "Conflict" });
      yield* writeHome(repo, bot.botId, "SOUL.md", "authoritative soul");
      yield* writeHome(repo, bot.botId, "MEMORY.md", "authoritative memory");

      const insertConflict = (path: string) => sql`
        INSERT INTO bot_home_conflicts (
          conflict_id,
          bot_id,
          path,
          authoritative_revision,
          authoritative_sha256,
          authoritative_bytes,
          authoritative_source,
          snapshot_revision,
          snapshot_sha256,
          snapshot_bytes,
          snapshot_source,
          detected_at,
          resolved
        ) VALUES (
          ${`home-conflict:${bot.botId}:${path}`},
          ${bot.botId},
          ${path},
          1,
          ${"a".repeat(64)},
          10,
          'bot_home_files',
          0,
          ${"b".repeat(64)},
          0,
          'bot_home_snapshot_files',
          '2026-01-01T00:00:00.000Z',
          0
        )
      `;
      yield* insertConflict("SOUL.md");
      yield* insertConflict("MEMORY.md");

      const error = yield* Effect.flip(home.exportSnapshotManifest(bot.botId));
      assert.equal(error._tag, "BotHomeConflictUnresolvedError");
      if (error._tag === "BotHomeConflictUnresolvedError") {
        assert.deepStrictEqual(error.paths, ["MEMORY.md", "SOUL.md"]);
      }
      assert.include(error.message, "MEMORY.md");
      assert.include(error.message, "SOUL.md");

      yield* sql`
        UPDATE bot_home_conflicts
        SET resolved = 1, resolved_at = '2026-01-01T00:00:00.000Z', resolution = 'authoritative'
        WHERE bot_id = ${bot.botId}
      `;
      const manifest = yield* home.exportSnapshotManifest(bot.botId);
      assert.deepStrictEqual(
        manifest.files.map((file) => file.path),
        ["MEMORY.md", "SOUL.md"],
      );

      yield* sql`
        INSERT INTO bot_home_snapshot_files (
          bot_id, path, revision, sha256, bytes, updated_at
        ) VALUES (
          ${bot.botId},
          'snapshot-only.md',
          3,
          ${Home.sha256Hex(new TextEncoder().encode("snapshot-only\n"))},
          ${new TextEncoder().encode("snapshot-only\n").byteLength},
          '2026-01-01T00:00:00.000Z'
        )
      `;
      const withSnapshotOnly = yield* home.exportSnapshotManifest(bot.botId);
      assert.deepStrictEqual(
        withSnapshotOnly.files.map((file) => file.path),
        ["MEMORY.md", "SOUL.md", "snapshot-only.md"],
      );
      assert.equal(withSnapshotOnly.version, 3);
    }),
  ),
);

it.effect("commitFile updates authoritative bot_home_files without version drift", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const repo = yield* BotRepository.BotRepository;
      const home = yield* Home.BotHomeSnapshot;
      const bot = yield* repo.createBot({ botId: "bot-sync", name: "Sync" });
      yield* writeHome(repo, bot.botId, "SOUL.md", "base soul");

      const committed = yield* home.commitFile("bot-sync", "MEMORY.md", "committed memory\n", {
        baseVersion: 1,
        epoch: 1,
        activeEpochCheck: Effect.void,
      });
      assert.equal(committed.version, 2);
      const authoritative = yield* repo.readHomeFile("bot-sync", "MEMORY.md");
      assert.equal(authoritative.content, "committed memory\n");
      assert.equal(authoritative.revision, 2);

      const manifest = yield* home.exportSnapshotManifest("bot-sync");
      assert.equal(manifest.version, 2);
      const file = manifest.files.find((entry) => entry.path === "MEMORY.md");
      assert.equal(file?.sha256, Home.sha256Hex(new TextEncoder().encode("committed memory\n")));
      assert.equal(file?.bytes, new TextEncoder().encode("committed memory\n").byteLength);
    }),
  ),
);

it.effect(
  "exports a verified bundle and a receiver materializes it only after its own digest checks",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repo = yield* BotRepository.BotRepository;
        const home = yield* Home.BotHomeSnapshot;
        const bot = yield* repo.createBot({ botId: "bot-bundle", name: "Bundle" });
        const binary = new Uint8Array([0, 255, 128, 1, 254]);
        yield* home.syncFile(bot.botId, "SOUL.md", "# Soul\n");
        yield* home.syncFile(bot.botId, "assets/bin.dat", binary);

        const bundle = yield* home.exportSnapshotBundle(bot.botId);
        const soulEntry = bundle.manifest.files.find((entry) => entry.path === "SOUL.md");
        const binaryEntry = bundle.manifest.files.find((entry) => entry.path === "assets/bin.dat");
        assert.isDefined(soulEntry);
        assert.isDefined(binaryEntry);
        assert.isTrue(bundle.blobs[soulEntry?.sha256 ?? ""]?.startsWith("utf8:"));
        assert.isTrue(bundle.blobs[binaryEntry?.sha256 ?? ""]?.startsWith("base64:"));
        const decodedBinary =
          Home.decodeSnapshotBlobPayload(bundle.blobs[binaryEntry?.sha256 ?? ""] ?? "") ??
          new Uint8Array();
        assert.deepStrictEqual([...decodedBinary], [...binary]);

        const received = yield* Home.receiveSnapshotBundle({
          stateDir: path.join(env.root, "peer-b"),
          botId: bot.botId,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
        });
        assert.equal(received.snapshotDigest, bundle.manifest.manifestDigest);
        assert.equal(received.verifiedFiles, 2);
        assert.deepStrictEqual(
          [...(yield* fs.readFile(path.join(received.materializedDir, "assets", "bin.dat")))],
          [...binary],
        );
        assert.equal(
          yield* fs.readFileString(path.join(received.materializedDir, "SOUL.md")),
          "# Soul\n",
        );
        assert.equal((yield* fs.lstat(received.materializedDir)).mode & 0o777, 0o555);

        const liedManifest = { ...bundle.manifest, manifestDigest: "0".repeat(64) };
        const manifestMismatch = yield* Effect.flip(
          Home.receiveSnapshotBundle({
            stateDir: path.join(env.root, "peer-lying-manifest"),
            botId: bot.botId,
            manifest: liedManifest,
            blobs: bundle.blobs,
          }),
        );
        assert.equal(manifestMismatch._tag, "BotHomeDigestMismatchError");
        assert.isFalse(
          yield* fs.exists(
            path.join(env.root, "peer-lying-manifest", "snapshots", bot.botId, "current"),
          ),
        );

        const tamperedBlobs = {
          ...bundle.blobs,
          [soulEntry?.sha256 ?? ""]: "utf8:# Tampered\n",
        };
        const blobMismatch = yield* Effect.flip(
          Home.receiveSnapshotBundle({
            stateDir: path.join(env.root, "peer-tampered-blob"),
            botId: bot.botId,
            manifest: bundle.manifest,
            blobs: tamperedBlobs,
          }),
        );
        assert.equal(blobMismatch._tag, "BotHomeDigestMismatchError");
        assert.isFalse(
          yield* fs.exists(
            path.join(env.root, "peer-tampered-blob", "snapshots", bot.botId, "current"),
          ),
        );
      }),
    ),
);

it.effect(
  "refuses a traversal bot id in the peer handler and receiver before anything reaches the disk",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "peer-state");
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
        });
        const content = new TextEncoder().encode("# Soul\n");
        const files = [
          {
            path: "SOUL.md",
            sha256: Home.sha256Hex(content),
            bytes: content.byteLength,
            revision: 1,
          },
        ];
        const botId = "../../escaped-outside-stateDir";
        const manifest = {
          botId,
          version: 1,
          files,
          manifestDigest: Home.computeManifestDigest({ botId, version: 1, files }),
        };
        const blobs = { [files[0]?.sha256 ?? ""]: "utf8:# Soul\n" };
        const response = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId,
            switchId: "switch-traversal",
            expectedNewEpoch: 2,
            manifest,
            blobs,
          }),
        });
        assert.equal(response.status, 400);
        assert.equal((response.body as { readonly error: string }).error, "invalid_bot_id");
        assert.isFalse(yield* fs.exists(path.join(env.root, "escaped-outside-stateDir")));
        assert.isFalse(yield* fs.exists(path.join(env.root, "..", "escaped-outside-stateDir")));
        assert.isFalse(yield* fs.exists(stateDir), "the handler wrote nothing at all");

        const direct = yield* Home.receiveSnapshotBundle({
          stateDir,
          botId,
          manifest,
          blobs,
        }).pipe(Effect.flip);
        assert.equal(direct._tag, "BotHomeInvalidPathError");
        assert.isFalse(yield* fs.exists(stateDir));

        const invalidIds = ["", ".", "..", "a/b", "a\\b", ".hidden", "nul\0byte", "x".repeat(129)];
        for (const invalid of invalidIds) {
          const error = yield* Home.validateSnapshotBotId(invalid).pipe(Effect.flip);
          assert.equal(error._tag, "BotHomeInvalidPathError", `${invalid} must be refused`);
        }
        yield* Home.validateSnapshotBotId("Bot_1.v2-x");
        assert.isTrue(Home.isSnapshotBotIdSafe("bot-1"));
        assert.isFalse(Home.isSnapshotBotIdSafe("../bot-1"));
      }),
    ),
);

it.effect("peer handler bounds bundle sizes without a token gate of its own", () =>
  withTestEnv((env) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = path.join(env.root, "peer-auth-state");
      const probe = () =>
        Effect.succeed({
          modelAvailable: true,
          repoMapped: true,
          availableTools: [],
          authValid: true,
        });

      const handler = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-B",
        snapshotTarget: { stateDir },
        probeLocalCapabilities: probe,
      });

      const sha = Home.sha256Hex(new TextEncoder().encode("small"));
      const oversizedFiles = [
        {
          path: "MEMORY.md",
          sha256: sha,
          bytes: Home.SNAPSHOT_MAX_BLOB_BYTES + 1,
          revision: 1,
        },
      ];
      const oversizedManifest = {
        botId: "bot-1",
        version: 1,
        files: oversizedFiles,
        manifestDigest: Home.computeManifestDigest({
          botId: "bot-1",
          version: 1,
          files: oversizedFiles,
        }),
      };
      const oversized = yield* handler({
        method: "POST",
        path: Home.BOT_SWITCH_TRANSFER_PATH,
        headers: {},
        body: JSON.stringify({
          targetMachineId: "machine-B",
          botId: "bot-1",
          switchId: "switch-oversized",
          expectedNewEpoch: 2,
          manifest: oversizedManifest,
          blobs: { [sha]: "utf8:small" },
        }),
      });
      assert.equal(oversized.status, 413);
      assert.equal((oversized.body as { readonly reason: string }).reason, "blob_bytes");

      const crowdedFiles = Array.from(
        { length: Home.SNAPSHOT_MAX_MANIFEST_FILES + 1 },
        (_, index) => ({
          path: `notes/${index}.md`,
          sha256: sha,
          bytes: 5,
          revision: 1,
        }),
      );
      const crowdedManifest = {
        botId: "bot-1",
        version: 1,
        files: crowdedFiles,
        manifestDigest: Home.computeManifestDigest({
          botId: "bot-1",
          version: 1,
          files: crowdedFiles,
        }),
      };
      const crowded = yield* handler({
        method: "POST",
        path: Home.BOT_SWITCH_TRANSFER_PATH,
        headers: {},
        body: JSON.stringify({
          targetMachineId: "machine-B",
          botId: "bot-1",
          switchId: "switch-crowded",
          expectedNewEpoch: 2,
          manifest: crowdedManifest,
          blobs: { [sha]: "utf8:small" },
        }),
      });
      assert.equal(crowded.status, 413);
      assert.equal((crowded.body as { readonly reason: string }).reason, "manifest_files");
      assert.isFalse(yield* fs.exists(stateDir), "no rejected bundle wrote anything");

      const receiverTooLarge = yield* Home.receiveSnapshotBundle({
        stateDir,
        botId: "bot-1",
        manifest: oversizedManifest,
        blobs: { [sha]: "utf8:small" },
      }).pipe(Effect.flip);
      assert.equal(receiverTooLarge._tag, "BotHomeSnapshotTooLargeError");
      assert.isFalse(yield* fs.exists(stateDir));
    }),
  ),
);

it.effect(
  "home-write accepts nested memory paths and refuses traversal, absolute and malformed paths",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "peer-home-write-path-state");
        const committed: Array<{ readonly path: string }> = [];
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          commitHomeWriteIntent: (input) => {
            committed.push({ path: input.path });
            return Effect.succeed({ committed: true as const, revision: 1, replayed: false });
          },
        });
        const peer = { sessionId: "peer", label: "peer", peerEnvironmentId: "machine-A" };
        const post = (filePath: string) =>
          handler({
            method: "POST",
            path: Home.BOT_SWITCH_HOME_WRITE_PATH,
            headers: {},
            body: JSON.stringify({
              targetMachineId: "machine-B",
              botId: "bot-path",
              path: filePath,
              baseVersion: 0,
              content: "note\n",
              clientRequestId: "creq-1",
              executionEpoch: 1,
              switchId: "switch-1",
            }),
            authenticatedPeer: peer,
          });

        const accepted = yield* post("memory/notes.md");
        assert.equal(accepted.status, 200);
        assert.deepStrictEqual(accepted.body, { committed: true, revision: 1, replayed: false });
        assert.deepStrictEqual(committed, [{ path: "memory/notes.md" }]);

        for (const invalid of ["../SOUL.md", "/etc/passwd", "memory\\bad.md", "memory/bad\0.md"]) {
          const rejected = yield* post(invalid);
          assert.equal(rejected.status, 400, invalid);
          assert.equal(
            (rejected.body as { readonly error: string }).error,
            "invalid_path",
            invalid,
          );
        }
        assert.equal(committed.length, 1, "no rejected path reached the commit handler");
      }),
    ),
);

it.effect(
  "H home-write authority enforces memory guards, replays and conflicts and rejects a stale peer",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repo = yield* BotRepository.BotRepository;
        const botId = "bot-h-write-guard";
        const bot = yield* repo.createBot({ botId, name: "H Guard" });
        yield* repo.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "# Memory\n- forgotten fact\n- tidy removed line\n- keep\n",
          clientRequestId: "seed-h-guard",
        });
        yield* repo.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "# Memory\n- keep\n",
          baseVersion: 1,
          clientRequestId: "trim-h-guard",
        });
        const activeAt = 4_102_444_800_000;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.writeBotMemoryState(
              sql,
              bot.botId,
              BotMemoryState.recordTidyUpRemovedLines(
                BotMemoryState.addMemoryTombstone(
                  BotMemoryState.emptyBotMemoryState(),
                  "forgotten fact",
                  activeAt,
                  "forget-h-guard",
                ).state,
                ["- tidy removed line"],
                activeAt,
                activeAt,
              ),
              "2027-01-01T00:00:00.000Z",
            ),
          ),
        );
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id,
            updated_at, active_switch_id, home_machine_id
          ) VALUES (
            ${bot.botId}, 'machine-B', 2, 'active', NULL,
            '2027-01-01T00:00:00.000Z', 'switch-h', 'machine-H'
          )
        `;
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-H",
          snapshotTarget: { stateDir: `${env.root}/peer-h-write-state` },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          commitHomeWriteIntent: BotSwitchPeerHttp.makeCommitHomeWriteIntent({
            localMachineId: "machine-H",
            database,
          }),
        });
        const peerB = { sessionId: "peer-b", label: "B", peerEnvironmentId: "machine-B" };
        const peerC = { sessionId: "peer-c", label: "C", peerEnvironmentId: "machine-C" };
        const post = (
          body: {
            readonly baseVersion: number;
            readonly content: string;
            readonly clientRequestId: string;
            readonly executionEpoch?: number;
          },
          peer: typeof peerB,
        ) =>
          handler({
            method: "POST",
            path: Home.BOT_SWITCH_HOME_WRITE_PATH,
            headers: {},
            body: JSON.stringify({
              targetMachineId: "machine-H",
              botId: bot.botId,
              path: "MEMORY.md",
              executionEpoch: 2,
              switchId: "switch-h",
              ...body,
            }),
            authenticatedPeer: peer,
          });

        const committed = yield* post(
          {
            baseVersion: 2,
            content: "# Memory\n- keep\n- fresh fact\n",
            clientRequestId: "intent-ok",
          },
          peerB,
        );
        assert.deepStrictEqual(committed.body, {
          committed: true,
          revision: 3,
          replayed: false,
        });
        const replay = yield* post(
          {
            baseVersion: 2,
            content: "# Memory\n- keep\n- fresh fact\n",
            clientRequestId: "intent-ok",
          },
          peerB,
        );
        assert.deepStrictEqual(replay.body, {
          committed: true,
          revision: 3,
          replayed: true,
        });
        const conflict = yield* post(
          {
            baseVersion: 2,
            content: "# Memory\n- stale overwrite\n",
            clientRequestId: "intent-stale",
          },
          peerB,
        );
        assert.deepStrictEqual(conflict.body, {
          committed: false,
          reason: "version_conflict",
          currentVersion: 3,
          currentRevision: 3,
          currentContent: "# Memory\n- keep\n- fresh fact\n",
        });
        for (const [content, code] of [
          ["# Memory\n- keep\n- fresh fact\n- forgotten fact\n", "forgotten_fact:"],
          ["# Memory\n- keep\n- fresh fact\n- tidy removed line\n", "tidy_up_guard:"],
        ] as const) {
          const refused = yield* post(
            {
              baseVersion: 3,
              content,
              clientRequestId: `intent-${code}`,
            },
            peerB,
          );
          assert.equal((refused.body as { readonly committed: boolean }).committed, false);
          assert.equal((refused.body as { readonly reason: string }).reason, "authority_rejected");
          assert.isTrue((refused.body as { readonly detail: string }).detail.startsWith(code));
        }
        const stalePeer = yield* post(
          {
            baseVersion: 3,
            content: "# Memory\n- peer overwrite\n",
            clientRequestId: "intent-stale-peer",
          },
          peerC,
        );
        assert.equal((stalePeer.body as { readonly reason: string }).reason, "authority_rejected");
        assert.isTrue(
          (stalePeer.body as { readonly detail: string }).detail.startsWith(
            "coordinator_unavailable:",
          ),
        );
        const wrongEpoch = yield* post(
          {
            baseVersion: 3,
            content: "# Memory\n- epoch overwrite\n",
            clientRequestId: "intent-wrong-epoch",
            executionEpoch: 1,
          },
          peerB,
        );
        assert.isTrue(
          (wrongEpoch.body as { readonly detail: string }).detail.startsWith("epoch_mismatch:"),
        );

        const finalFile = yield* repo.readHomeFile(bot.botId, "MEMORY.md");
        assert.equal(finalFile.content, "# Memory\n- keep\n- fresh fact\n");
        assert.equal(finalFile.revision, 3);
        const state = yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.readBotMemoryState(sql, bot.botId),
          ),
        );
        assert.lengthOf(state.forgotten, 1);
        assert.lengthOf(state.tidyUpRemoved, 1);
      }),
    ),
);

it.effect(
  "revoke endpoint refuses to acknowledge without a local callback and confirms when installed",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "peer-revoke-state");
        const probe = () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          });
        const requestBody = JSON.stringify({
          machineId: "review-target",
          botId: "bot-revoke",
          supersededByEpoch: 2,
        });

        const unconfigured = Home.createBotSwitchPeerHttpHandler({
          machineId: "review-target",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
        });
        const refused = yield* unconfigured({
          method: "POST",
          path: Home.BOT_SWITCH_REVOKE_PATH,
          headers: {},
          body: requestBody,
        });
        assert.equal(refused.status, 501);
        assert.deepStrictEqual(refused.body, {
          revoked: false,
          enforcedLocally: false,
          error: "revoke_handler_not_configured",
        });

        const calls: Array<{
          readonly machineId: string;
          readonly botId: string;
          readonly supersededByEpoch: number;
        }> = [];
        const configured = Home.createBotSwitchPeerHttpHandler({
          machineId: "review-target",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          revokeLocalCoordinator: (input) =>
            Effect.sync(() => {
              calls.push(input);
            }),
        });
        const confirmed = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_REVOKE_PATH,
          headers: {},
          body: requestBody,
        });
        assert.equal(confirmed.status, 200);
        assert.deepStrictEqual(confirmed.body, { revoked: true, enforcedLocally: true });
        assert.deepStrictEqual(calls, [
          { machineId: "review-target", botId: "bot-revoke", supersededByEpoch: 2 },
        ]);
      }),
    ),
);

it.effect(
  "answers H's run-status and interrupt pulls only for a verified, bot-scoped request",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "peer-run-status-state");
        const probe = () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          });
        const nowMs = yield* Clock.currentTimeMillis;
        // The handler sees only what the HTTP layer dispatched: a verified purpose and the ids.
        const statusBody = (request: unknown) => ({
          targetMachineId: "review-target",
          botId: "bot-pull",
          commandId: "bot-automation:run-pull",
          threadId: "thread-pull",
          expectedEpoch: 2,
          switchId: "switch-pull",
          runId: "run-pull",
          ...(request === undefined ? {} : { request }),
        });
        const interruptBody = (request: unknown) => ({
          targetMachineId: "review-target",
          botId: "bot-pull",
          commandId: "bot-automation:run-pull",
          threadId: "thread-pull",
          expectedEpoch: 2,
          switchId: "switch-pull",
          runId: "run-pull",
          reason: "H stopped waiting",
          ...(request === undefined ? {} : { request }),
        });
        const peer = {
          sessionId: "peer-session",
          label: "peer",
          peerEnvironmentId: "machine-H",
        };

        // 501 stays for a machine that has no handler at all — but only after the envelope passes.
        const unconfigured = Home.createBotSwitchPeerHttpHandler({
          machineId: "review-target",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
        });
        const refusedStatus = yield* unconfigured({
          method: "POST",
          path: Home.BOT_SWITCH_RUN_STATUS_PATH,
          headers: {},
          body: JSON.stringify(statusBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest: {
            purpose: "run-status",
            switchId: "switch-pull",
            issuer: "machine-H",
            expiresAt: nowMs + 60_000,
            epoch: 2,
          },
        });
        assert.equal(refusedStatus.status, 501);
        assert.equal(
          (refusedStatus.body as { readonly error: string }).error,
          "run_status_handler_not_configured",
        );
        const refusedInterrupt = yield* unconfigured({
          method: "POST",
          path: Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          headers: {},
          body: JSON.stringify(interruptBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest: {
            purpose: "interrupt-run",
            switchId: "switch-pull",
            issuer: "machine-H",
            expiresAt: nowMs + 60_000,
            epoch: 2,
          },
        });
        assert.equal(refusedInterrupt.status, 501);
        assert.equal(
          (refusedInterrupt.body as { readonly error: string }).error,
          "interrupt_handler_not_configured",
        );

        const interrupts: Array<{ readonly runId: string; readonly reason: string }> = [];
        const reads: Array<{ readonly botId: string; readonly threadId: string }> = [];
        const ownedThreads = new Set(["thread-pull"]);
        const configured = Home.createBotSwitchPeerHttpHandler({
          machineId: "review-target",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          threadBelongsToBot: (input) =>
            Effect.succeed(input.botId === "bot-pull" && ownedThreads.has(input.threadId)),
          readRunStatus: (input) => {
            const threadId = input.threadId ?? "thread-pull";
            reads.push({ botId: input.botId, threadId });
            return Effect.succeed({
              state: "readable" as const,
              threadId,
              runs: [{ id: "run-pull", status: "completed", completedAt: null }],
              messages: [
                {
                  id: "message-pull",
                  role: "assistant",
                  runId: "run-pull",
                  text: "Pulled reply",
                  streaming: false,
                },
              ],
            });
          },
          interruptRun: (input) =>
            Effect.sync(() => {
              interrupts.push({ runId: input.runId, reason: input.reason });
              return { state: "interrupted" as const, threadId: input.threadId };
            }),
        });
        const post = (
          route: string,
          body: unknown,
          authenticatedPeer: Home.BotSwitchAuthenticatedPeer | undefined,
        ) =>
          configured({
            method: "POST",
            path: route,
            headers: {},
            body: JSON.stringify(body),
            ...(authenticatedPeer === undefined ? {} : { authenticatedPeer }),
          });

        // The handler only acts on an envelope the HTTP layer verified. Without one it refuses
        // outright: the payload's own ids are never enough authority.
        const noVerified = yield* post(
          Home.BOT_SWITCH_RUN_STATUS_PATH,
          statusBody(undefined),
          peer,
        );
        assert.equal(noVerified.status, 403);
        assert.equal((noVerified.body as { readonly error: string }).error, "request_invalid");
        const verifiedRequest = {
          purpose: "run-status" as const,
          switchId: "switch-pull",
          issuer: "machine-H",
          expiresAt: nowMs + 60_000,
          epoch: 2,
        };
        // A verified request with no `penv` on the session still has no proven origin.
        const noIdentity = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_RUN_STATUS_PATH,
          headers: {},
          body: JSON.stringify(statusBody(undefined)),
          authenticatedPeer: { sessionId: "peer-session", label: "peer" },
          verifiedRequest,
        });
        assert.equal(noIdentity.status, 403);
        assert.equal(
          (noIdentity.body as { readonly error: string }).error,
          "peer_identity_required",
        );
        // An envelope verified for one purpose cannot be presented to the other route.
        const crossPurpose = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          headers: {},
          body: JSON.stringify(interruptBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest,
        });
        assert.equal(crossPurpose.status, 403);
        assert.equal((crossPurpose.body as { readonly error: string }).error, "request_invalid");

        // A thread this bot does not execute is never answered, even with a valid envelope.
        ownedThreads.clear();
        const notOwned = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_RUN_STATUS_PATH,
          headers: {},
          body: JSON.stringify(statusBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest,
        });
        assert.equal(notOwned.status, 404);
        assert.equal((notOwned.body as { readonly error: string }).error, "not_here");
        const notOwnedInterrupt = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          headers: {},
          body: JSON.stringify(interruptBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest: { ...verifiedRequest, purpose: "interrupt-run" },
        });
        assert.equal(notOwnedInterrupt.status, 404);
        assert.deepStrictEqual(reads, []);
        assert.deepStrictEqual(interrupts, []);

        // The correct envelope reads and interrupts this bot's own execution.
        ownedThreads.add("thread-pull");
        const pulled = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_RUN_STATUS_PATH,
          headers: {},
          body: JSON.stringify(statusBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest,
        });
        assert.equal(pulled.status, 200);
        assert.deepStrictEqual(pulled.body, {
          state: "readable",
          threadId: "thread-pull",
          runs: [{ id: "run-pull", status: "completed", completedAt: null }],
          messages: [
            {
              id: "message-pull",
              role: "assistant",
              runId: "run-pull",
              text: "Pulled reply",
              streaming: false,
            },
          ],
        });
        assert.deepStrictEqual(reads, [{ botId: "bot-pull", threadId: "thread-pull" }]);
        const interrupted = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          headers: {},
          body: JSON.stringify(interruptBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest: { ...verifiedRequest, purpose: "interrupt-run" },
        });
        assert.equal(interrupted.status, 200);
        assert.deepStrictEqual(interrupted.body, { state: "interrupted", threadId: "thread-pull" });
        assert.deepStrictEqual(interrupts, [{ runId: "run-pull", reason: "H stopped waiting" }]);
        // A run-status envelope is refused by the interrupt route, so neither route can borrow
        // the other's authority.
        const statusAtInterrupt = yield* configured({
          method: "POST",
          path: Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          headers: {},
          body: JSON.stringify(interruptBody(undefined)),
          authenticatedPeer: peer,
          verifiedRequest,
        });
        assert.equal(statusAtInterrupt.status, 403);
        assert.equal(
          (statusAtInterrupt.body as { readonly error: string }).error,
          "request_invalid",
        );
      }),
    ),
);

it.effect("a run-status answer holds only the named execution, not the whole thread", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const bot = yield* repository.createBot({ botId: "bot-scope", name: "Scope" });
      const read = BotSwitchPeerHttp.makeReadRunStatus({
        localMachineId: "machine-A",
        threadManagement: {
          getThreadShell: () => Effect.succeed({ projectId: "project-scope" }),
          getThreadProjection: () =>
            Effect.succeed({
              runs: [
                { id: "run-a", status: "completed" },
                // A later, unrelated turn in the same thread.
                { id: "run-b", status: "completed" },
                // A usage-limit continuation of run-a, which is part of the same execution.
                { id: "run-a2", status: "completed", usageLimitContinuationOfRunId: "run-a" },
              ],
              messages: [
                { id: "u-a", role: "user", runId: "run-a", text: "first question" },
                { id: "a-a", role: "assistant", runId: "run-a", text: "first answer" },
                { id: "a-a2", role: "assistant", runId: "run-a2", text: "continued answer" },
                { id: "u-b", role: "user", runId: "run-b", text: "unrelated later question" },
                { id: "a-b", role: "assistant", runId: "run-b", text: "unrelated later answer" },
              ],
            } as never),
        } as unknown as Parameters<
          typeof BotSwitchPeerHttp.makeReadRunStatus
        >[0]["threadManagement"],
      });
      const status = yield* read({
        botId: bot.botId,
        commandId: "cmd-scope",
        threadId: "thread-scope",
        runId: "run-a",
        userMessageId: "u-a",
      });
      assert.equal(status.state, "readable");
      if (status.state !== "readable") return;
      // The chain of the named run is answered; the later turn is not.
      assert.deepStrictEqual(status.runs.map((run) => run.id).sort(), ["run-a", "run-a2"]);
      assert.deepStrictEqual(
        status.messages.map((message) => message.id),
        ["u-a", "a-a", "a-a2"],
      );
      // A run this thread does not have answers about nothing, never about everything.
      const missing = yield* read({
        botId: bot.botId,
        commandId: "cmd-scope",
        threadId: "thread-scope",
        runId: "run-nobody-has",
      });
      assert.equal(missing.state, "not_here");
    }),
  ),
);

it.effect(
  "revokeLocalCoordinator fences the coordinator with a sentinel, syncs bots.active_epoch, and keeps worker bindings",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repo = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        yield* repo.createBot({ botId: "bot-revoke-state", name: "Revoke State" });
        const now = "2026-01-01T00:00:00.000Z";
        yield* sql`
          UPDATE bots
          SET active_epoch = 1,
            updated_at = ${now}
          WHERE bot_id = 'bot-revoke-state'
        `;
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          )
          VALUES ('bot-revoke-state', 'machine-old', 1, 'active', 'switch-pending', ${now})
        `;
        yield* sql`
          INSERT INTO chats (chat_id, bot_id, kind, status, created_at, updated_at)
          VALUES
            ('chat-stale-ready', 'bot-revoke-state', 'side', 'open', ${now}, ${now}),
            ('chat-stale-old', 'bot-revoke-state', 'side', 'open', ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO chat_bindings (
            chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
            is_current, failure_json, created_at, updated_at
          )
          VALUES
            ('chat-stale-ready', 1, 'bot-revoke-state', 'machine-old', 'thread-stale',
              'ready', 'chat-op-1', 1, NULL, ${now}, ${now}),
            ('chat-stale-old', 1, 'bot-revoke-state', 'machine-old', 'thread-old',
              'ready', 'chat-op-2', 0, NULL, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO bot_session_bindings (
            bot_id, session_id, created_at, environment_id, thread_id, provider_instance_id,
            provider_session_id, bot_epoch, role_kind, status, updated_at
          )
          VALUES
            ('bot-revoke-state', 'session-conversation', ${now}, 'machine-old', 'thread-conv',
              'codex', 'provider-conv', 1, 'conversation', 'active', ${now}),
            ('bot-revoke-state', 'session-work', ${now}, 'machine-old', 'thread-work',
              'codex', 'provider-work', 1, 'work', 'active', ${now})
        `;
        yield* sql`
          INSERT INTO bot_outbox_actions (
            action_id, idempotency_key, target_environment_id, command_type, payload_json,
            payload_digest, bot_id, bot_epoch, status, created_at, updated_at
          )
          VALUES
            ('first-greeting:bot-revoke-state', 'first-greeting:bot-revoke-state',
              'machine-old', 'first.greeting', '{}', 'digest-greeting',
              'bot-revoke-state', 1, 'pending', ${now}, ${now}),
            ('worker-report:bot-revoke-state', 'worker-report:bot-revoke-state',
              'machine-old', 'worker.report', '{}', 'digest-report',
              'bot-revoke-state', 1, 'pending', ${now}, ${now})
        `;

        const revoke = BotSwitchPeerHttp.makeRevokeLocalCoordinator(database);
        yield* revoke({
          machineId: "machine-old",
          botId: "bot-revoke-state",
          supersededByEpoch: 2,
        });

        const bindings = yield* sql<{
          readonly session_id: string;
          readonly role_kind: string;
          readonly status: string;
          readonly revoked_at: string | null;
        }>`
          SELECT session_id, role_kind, status, revoked_at
          FROM bot_session_bindings
          WHERE bot_id = 'bot-revoke-state'
          ORDER BY session_id ASC
        `;
        assert.equal(bindings.length, 2);
        const conversation = bindings.find((row) => row.session_id === "session-conversation");
        const work = bindings.find((row) => row.session_id === "session-work");
        assert.equal(conversation?.role_kind, "conversation");
        assert.equal(conversation?.status, "revoked");
        assert.isString(conversation?.revoked_at);
        assert.equal(work?.role_kind, "work");
        assert.equal(work?.status, "active");
        assert.isNull(work?.revoked_at ?? null);

        const states = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly pending_switch_id: string | null;
        }>`
          SELECT active_machine_id, active_epoch, status, pending_switch_id
          FROM bot_coordinator_state
          WHERE bot_id = 'bot-revoke-state'
        `;
        assert.deepStrictEqual(
          states.map((row) => ({
            activeMachineId: row.active_machine_id,
            activeEpoch: Number(row.active_epoch),
            status: row.status,
            pendingSwitchId: row.pending_switch_id,
          })),
          [
            {
              activeMachineId: "revoked-superseded",
              activeEpoch: 2,
              status: "recovering",
              pendingSwitchId: null,
            },
          ],
        );
        const bots = yield* sql<{ readonly active_epoch: number }>`
          SELECT active_epoch FROM bots WHERE bot_id = 'bot-revoke-state'
        `;
        assert.equal(Number(bots[0]?.active_epoch), 2);

        const wakeRows = yield* sql<{
          readonly action_id: string;
          readonly status: string;
          readonly last_error: string | null;
        }>`
          SELECT action_id, status, last_error
          FROM bot_outbox_actions
          WHERE bot_id = 'bot-revoke-state'
          ORDER BY action_id ASC
        `;
        assert.equal(wakeRows.length, 2);
        for (const row of wakeRows) {
          assert.equal(row.status, "cancelled");
          assert.include(row.last_error ?? "", "epoch 2");
        }
        const stuckRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM bot_outbox_actions
          WHERE bot_id = 'bot-revoke-state'
            AND status IN ('pending', 'frozen_unknown')
        `;
        assert.equal(Number(stuckRows[0]?.count ?? 0), 0);

        const chatBindings = yield* sql<{
          readonly chat_id: string;
          readonly status: string;
          readonly is_current: number;
        }>`
          SELECT chat_id, status, is_current
          FROM chat_bindings
          WHERE bot_id = 'bot-revoke-state'
          ORDER BY chat_id ASC
        `;
        assert.deepStrictEqual(
          chatBindings.map((row) => ({
            chatId: row.chat_id,
            status: row.status,
            isCurrent: Number(row.is_current),
          })),
          [
            { chatId: "chat-stale-old", status: "ready", isCurrent: 0 },
            { chatId: "chat-stale-ready", status: "closed", isCurrent: 0 },
          ],
        );
      }),
    ),
);

interface TransferBundle {
  readonly manifest: Home.BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
}

const buildTransferBundle = (botId: string): TransferBundle => {
  const contents: ReadonlyArray<{ readonly path: string; readonly content: string }> = [
    { path: "MEMORY.md", content: "# Memory\n" },
    { path: "SOUL.md", content: "# Soul\n" },
    { path: "memory/notes.md", content: "nested note\n" },
  ];
  const entries = contents.map((file, index) => {
    const bytes = new TextEncoder().encode(file.content);
    return {
      file: {
        path: file.path,
        sha256: Home.sha256Hex(bytes),
        bytes: bytes.byteLength,
        revision: index + 1,
      },
      payload: Home.encodeSnapshotBlobPayload(bytes),
    };
  });
  const files = entries.map((entry) => entry.file);
  const version = files.reduce((max, file) => Math.max(max, file.revision), 1);
  const manifest: Home.BotHomeSnapshotManifest = {
    botId,
    version,
    files,
    manifestDigest: Home.computeManifestDigest({ botId, version, files }),
  };
  const blobs: Record<string, string> = {};
  for (const entry of entries) blobs[entry.file.sha256] = entry.payload;
  return { manifest, blobs };
};

it.effect(
  "transfer handler prepares the received snapshot and maps a stale coordinator epoch to 409",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const botId = "bot-transfer-activate";
        const bundle = buildTransferBundle(botId);
        const stateDir = path.join(env.root, "peer-transfer-state");
        const prepares: Array<Home.BotSwitchPeerPrepareLocalCoordinatorInput> = [];
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          prepareLocalCoordinator: (input) =>
            Effect.sync(() => {
              prepares.push(input);
            }).pipe(
              Effect.as({
                prepared: true as const,
                snapshotDigest: input.transfer.snapshotDigest,
                materializedDir: input.transfer.materializedDir,
                verifiedFiles: input.transfer.verifiedFiles,
                leaseExpiresAt: input.leaseExpiresAt,
              }),
            ),
        });
        const body = JSON.stringify({
          targetMachineId: "machine-B",
          botId,
          switchId: "switch-activate",
          expectedNewEpoch: 3,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            templateId: "template-1",
            mascot: "fox",
            projectBindings: [{ projectId: "project-1" }],
            status: "active",
          },
          homeChatId: "chat-home-1",
          openWaits: [
            {
              wait_id: "wait-1",
              kind: "event",
              reason: "Need the owner",
              status: "active",
              metadata_json: "{}",
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
        const response = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body,
        });
        assert.equal(response.status, 200);
        const answer = response.body as {
          readonly prepared: boolean;
          readonly snapshotDigest: string;
          readonly materializedDir: string;
          readonly verifiedFiles: number;
          readonly leaseExpiresAt: number;
        };
        assert.equal(answer.snapshotDigest, bundle.manifest.manifestDigest);
        assert.isTrue(answer.prepared);
        assert.isAbove(answer.leaseExpiresAt, 0);
        assert.equal(answer.verifiedFiles, bundle.manifest.files.length);
        assert.isTrue(answer.materializedDir.includes(botId));
        assert.lengthOf(prepares, 1);
        assert.equal(prepares[0]?.machineId, "machine-B");
        assert.equal(prepares[0]?.botId, botId);
        assert.equal(prepares[0]?.switchId, "switch-activate");
        assert.equal(prepares[0]?.expectedNewEpoch, 3);
        assert.equal(prepares[0]?.botProfile?.name, "Moved Bot");
        assert.equal(prepares[0]?.homeChatId, "chat-home-1");
        assert.deepStrictEqual(prepares[0]?.openWaits, [
          {
            wait_id: "wait-1",
            kind: "event",
            reason: "Need the owner",
            status: "active",
            metadata_json: "{}",
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ]);

        const stale = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          prepareLocalCoordinator: () =>
            Effect.fail(
              new Home.BotSwitchPeerError({
                machineId: "machine-B",
                operation: "prepareLocalCoordinator",
                reason: "coordinator epoch 5 belongs to machine-C",
                code: "epoch_stale",
              }),
            ),
        });
        const staleResponse = yield* stale({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body,
        });
        assert.equal(staleResponse.status, 409);
        assert.equal((staleResponse.body as { readonly error: string }).error, "epoch_stale");

        const tooManyWaits = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId: `${botId}-waits`,
            switchId: "switch-waits",
            expectedNewEpoch: 3,
            manifest: { ...bundle.manifest, botId: `${botId}-waits` },
            blobs: bundle.blobs,
            openWaits: Array.from(
              { length: Home.BOT_SWITCH_MAX_TRANSFER_WAITS + 1 },
              (_, index) => ({
                wait_id: `wait-${index}`,
                reason: "x",
              }),
            ),
          }),
        });
        assert.equal(tooManyWaits.status, 400);
        assert.equal((tooManyWaits.body as { readonly error: string }).error, "too_many_waits");

        const unsafeWait = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId: `${botId}-unsafe`,
            switchId: "switch-unsafe",
            expectedNewEpoch: 3,
            manifest: { ...bundle.manifest, botId: `${botId}-unsafe` },
            blobs: bundle.blobs,
            openWaits: [{ wait_id: "../escape", reason: "x" }],
          }),
        });
        assert.equal(unsafeWait.status, 400);
        assert.equal((unsafeWait.body as { readonly error: string }).error, "invalid_wait_record");
      }),
    ),
);

it.effect("transfer handler carries typed model preferences and rejects malformed selections", () =>
  withTestEnv((env) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const botId = "bot-transfer-prefs";
      const bundle = buildTransferBundle(botId);
      const stateDir = path.join(env.root, "peer-prefs-state");
      const prepares: Array<Home.BotSwitchPeerPrepareLocalCoordinatorInput> = [];
      const handler = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-B",
        snapshotTarget: { stateDir },
        probeLocalCapabilities: () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          }),
        prepareLocalCoordinator: (input) =>
          Effect.sync(() => {
            prepares.push(input);
          }).pipe(
            Effect.as({
              prepared: true as const,
              snapshotDigest: input.transfer.snapshotDigest,
              materializedDir: input.transfer.materializedDir,
              verifiedFiles: input.transfer.verifiedFiles,
              leaseExpiresAt: input.leaseExpiresAt,
            }),
          ),
      });
      const modelPreferences = {
        botDefaultModelSelection: null,
        workerDefaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      };
      const response = yield* handler({
        method: "POST",
        path: Home.BOT_SWITCH_TRANSFER_PATH,
        headers: {},
        body: JSON.stringify({
          targetMachineId: "machine-B",
          botId,
          switchId: "switch-prefs",
          expectedNewEpoch: 2,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: { name: "Moved Bot", modelPreferences },
        }),
      });
      assert.equal(response.status, 200);
      assert.lengthOf(prepares, 1);
      assert.deepStrictEqual(prepares[0]?.botProfile?.modelPreferences, modelPreferences);
      assert.isTrue(
        Object.hasOwn(prepares[0]?.botProfile?.modelPreferences ?? {}, "botDefaultModelSelection"),
      );
      assert.isNull(prepares[0]?.botProfile?.modelPreferences?.botDefaultModelSelection);

      const invalid = yield* handler({
        method: "POST",
        path: Home.BOT_SWITCH_TRANSFER_PATH,
        headers: {},
        body: JSON.stringify({
          targetMachineId: "machine-B",
          botId: `${botId}-invalid`,
          switchId: "switch-prefs-invalid",
          expectedNewEpoch: 2,
          manifest: { ...bundle.manifest, botId: `${botId}-invalid` },
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            modelPreferences: {
              workerDefaultModelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "   ",
              },
            },
          },
        }),
      });
      assert.equal(invalid.status, 400);
      assert.equal((invalid.body as { readonly error: string }).error, "invalid_request");
    }),
  ),
);

it.effect(
  "activation preserves receiver model preferences for old peers and round-trips explicit null resets",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        const botId = "bot-model-prefs-transfer";
        const botSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
          options: [{ id: "reasoningEffort", value: "high" }],
        } as const;
        const workerSelection = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        } as const;
        yield* repository.createBot({
          botId,
          name: "Model Prefs Bot",
          modelPreferences: {
            botDefaultModelSelection: botSelection,
            workerDefaultModelSelection: workerSelection,
          },
        });
        const bundle = buildTransferBundle(botId);
        const transfer = {
          snapshotDigest: bundle.manifest.manifestDigest,
          materializedDir: `${env.root}/snapshots/${botId}`,
          verifiedFiles: bundle.manifest.files.length,
        };
        const activate = BotSwitchPeerHttp.makeActivateLocalCoordinator(database);
        const readRaw = () =>
          sql<{ readonly model_preferences_json: string | null }>`
            SELECT model_preferences_json FROM bots WHERE bot_id = ${botId}
          `.pipe(Effect.map((rows) => JSON.parse(rows[0]?.model_preferences_json ?? "null")));

        yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-prefs-old-peer",
          expectedNewEpoch: 2,
          transfer,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: { name: "Moved Bot" },
        });
        assert.deepStrictEqual(yield* readRaw(), {
          botDefaultModelSelection: botSelection,
          workerDefaultModelSelection: workerSelection,
        });

        yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-prefs-reset-bot",
          expectedNewEpoch: 3,
          transfer,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            modelPreferences: { botDefaultModelSelection: null },
          },
        });
        assert.deepStrictEqual(yield* readRaw(), {
          botDefaultModelSelection: null,
          workerDefaultModelSelection: workerSelection,
        });

        yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-prefs-reset-worker",
          expectedNewEpoch: 4,
          transfer,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            modelPreferences: { workerDefaultModelSelection: null },
          },
        });
        assert.deepStrictEqual(yield* readRaw(), {
          botDefaultModelSelection: null,
          workerDefaultModelSelection: null,
        });

        const nextBotSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.1-codex",
          options: [{ id: "reasoningEffort", value: "low" }],
        } as const;
        const nextWorkerSelection = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-5",
        } as const;
        yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-prefs-updated",
          expectedNewEpoch: 5,
          transfer,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            modelPreferences: {
              botDefaultModelSelection: nextBotSelection,
              workerDefaultModelSelection: nextWorkerSelection,
            },
          },
        });
        assert.deepStrictEqual((yield* repository.getBot(botId)).modelPreferences, {
          botDefaultModelSelection: nextBotSelection,
          workerDefaultModelSelection: nextWorkerSelection,
        });
      }),
    ),
);

it.effect("prepare/commit carries model preferences through the stored profile JSON", () =>
  withTestEnv((env) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const database = yield* BotPersistence.BotDatabase;
      const repository = yield* BotRepository.BotRepository;
      const botId = "bot-model-prefs-prepare";
      yield* repository.createBot({ botId, name: "Prepared Bot" });
      const bundle = buildTransferBundle(botId);
      const workerSelection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        options: [{ id: "fastMode", value: true }],
      } as const;
      const transfer = {
        snapshotDigest: bundle.manifest.manifestDigest,
        materializedDir: `${env.root}/snapshots/${botId}`,
        verifiedFiles: bundle.manifest.files.length,
      };
      const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
      const prepared = yield* prepare({
        machineId: "machine-B",
        botId,
        switchId: "switch-prefs-prepare",
        expectedNewEpoch: 2,
        transfer,
        manifest: bundle.manifest,
        blobs: bundle.blobs,
        botProfile: {
          name: "Prepared Moved Bot",
          modelPreferences: {
            botDefaultModelSelection: null,
            workerDefaultModelSelection: workerSelection,
          },
        },
        leaseExpiresAt: 4_102_444_800_000,
      });
      assert.isTrue(prepared.prepared);
      const storedProfiles = yield* sql<{ readonly bot_profile_json: string | null }>`
          SELECT bot_profile_json FROM bot_switch_prepares
          WHERE switch_id = 'switch-prefs-prepare'
        `;
      assert.deepStrictEqual(
        JSON.parse(storedProfiles[0]?.bot_profile_json ?? "null").modelPreferences,
        {
          botDefaultModelSelection: null,
          workerDefaultModelSelection: workerSelection,
        },
      );

      const commit = BotSwitchPeerHttp.makeCommitLocalCoordinator(database);
      yield* commit({
        machineId: "machine-B",
        botId,
        switchId: "switch-prefs-prepare",
        expectedNewEpoch: 2,
        snapshotDigest: bundle.manifest.manifestDigest,
      });
      assert.deepStrictEqual((yield* repository.getBot(botId)).modelPreferences, {
        botDefaultModelSelection: null,
        workerDefaultModelSelection: workerSelection,
      });
    }),
  ),
);

it.effect(
  "makeActivateLocalCoordinator durably activates a bot without ever writing a schedule",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const botId = "bot-activated";
        const now = "2026-01-01T00:00:00.000Z";
        const bundle = buildTransferBundle(botId);

        // Pre-existing H-owned state on B: a stale bot row, an old conversation binding, and a
        // schedule that must never be copied or re-created here.
        yield* sql`
          INSERT INTO bots (bot_id, name, created_at, updated_at)
          VALUES (${botId}, 'Stale name', ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO bot_session_bindings (
            bot_id, session_id, created_at, environment_id, thread_id, provider_instance_id,
            provider_session_id, bot_epoch, role_kind, status, updated_at
          )
          VALUES
            (${botId}, 'session-old-conversation', ${now}, 'machine-A', 'thread-old',
              'codex', 'provider-old', 1, 'conversation', 'active', ${now}),
            (${botId}, 'session-old-work', ${now}, 'machine-A', 'thread-work',
              'codex', 'provider-work', 1, 'work', 'active', ${now})
        `;
        yield* sql`
          INSERT INTO automations (automation_id, bot_id, name, time_zone, created_at, updated_at)
          VALUES ('automation-h-only', ${botId}, 'H schedule', 'UTC', ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO bot_automation_runs (
            run_id, automation_id, bot_id, trigger, dedupe_key, status, created_at, updated_at
          ) VALUES (
            'run-h-only', 'automation-h-only', ${botId}, 'schedule', 'dedupe-h', 'scheduled',
            ${now}, ${now}
          )
        `;

        const activate = BotSwitchPeerHttp.makeActivateLocalCoordinator(database);
        const first = yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-activate",
          expectedNewEpoch: 3,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Moved Bot",
            templateId: "template-1",
            mascot: "fox",
            projectBindings: [{ projectId: "project-1" }],
            status: "active",
          },
          homeChatId: "chat-home-1",
          openWaits: [
            {
              wait_id: "wait-1",
              kind: "event",
              reason: "Need the owner",
              status: "active",
              metadata_json: '{"itemId":"ignored"}',
              created_at: now,
              updated_at: now,
            },
            { wait_id: "wait-2", kind: "event", reason: "Already done", status: "resolved" },
          ],
        });
        assert.isTrue(first.activated);
        assert.equal(first.homeChatId, "chat-home-1");

        const bots = yield* sql<{
          readonly name: string;
          readonly template_id: string | null;
          readonly mascot: string | null;
          readonly default_machine: string | null;
          readonly project_bindings_json: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly home_version: number;
          readonly kickoff_status: string | null;
        }>`
          SELECT name, template_id, mascot, default_machine, project_bindings_json,
            active_epoch, status, home_version, kickoff_status
          FROM bots WHERE bot_id = ${botId}
        `;
        assert.equal(bots[0]?.name, "Moved Bot");
        assert.equal(bots[0]?.template_id, "template-1");
        assert.equal(bots[0]?.mascot, "fox");
        assert.equal(bots[0]?.default_machine, "machine-B");
        assert.deepStrictEqual(JSON.parse(bots[0]?.project_bindings_json ?? "[]"), [
          { projectId: "project-1" },
        ]);
        assert.equal(Number(bots[0]?.active_epoch), 3);
        assert.equal(bots[0]?.status, "active");
        assert.equal(Number(bots[0]?.home_version), bundle.manifest.version);
        assert.equal(bots[0]?.kickoff_status, "delivered");

        const states = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly pending_switch_id: string | null;
          readonly home_snapshot_version: number | null;
        }>`
          SELECT active_machine_id, active_epoch, status, pending_switch_id, home_snapshot_version
          FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(
          states.map((row) => ({
            machine: row.active_machine_id,
            epoch: Number(row.active_epoch),
            status: row.status,
            pending: row.pending_switch_id,
            homeVersion: Number(row.home_snapshot_version),
          })),
          [
            {
              machine: "machine-B",
              epoch: 3,
              status: "active",
              pending: null,
              homeVersion: bundle.manifest.version,
            },
          ],
        );

        const homeFiles = yield* sql<{
          readonly path: string;
          readonly content: string;
          readonly revision: number;
        }>`
          SELECT path, content, revision FROM bot_home_files
          WHERE bot_id = ${botId} ORDER BY path ASC
        `;
        assert.deepStrictEqual(
          homeFiles.map((row) => [row.path, row.content]),
          [
            ["MEMORY.md", "# Memory\n"],
            ["SOUL.md", "# Soul\n"],
            ["memory/notes.md", "nested note\n"],
          ],
        );
        for (const row of homeFiles) {
          const expected = bundle.manifest.files.find((file) => file.path === row.path);
          assert.isAtLeast(Number(row.revision), Number(expected?.revision ?? 0));
        }

        const chats = yield* sql<{
          readonly chat_id: string;
          readonly kind: string;
          readonly status: string;
        }>`
          SELECT chat_id, kind, status FROM chats WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(
          chats.map((row) => [row.chat_id, row.kind, row.status]),
          [["chat-home-1", "home", "open"]],
        );

        const waits = yield* sql<{
          readonly wait_id: string;
          readonly status: string;
          readonly chat_id: string | null;
        }>`
          SELECT wait_id, status, chat_id FROM waits WHERE bot_id = ${botId} ORDER BY wait_id ASC
        `;
        assert.deepStrictEqual(
          waits.map((row) => [row.wait_id, row.status]),
          [
            ["wait-1", "active"],
            // An existing terminal wait is never resurrected by a replayed activation.
            ["wait-2", "resolved"],
          ],
        );

        const bindings = yield* sql<{
          readonly session_id: string;
          readonly role_kind: string;
          readonly status: string;
          readonly revoked_at: string | null;
        }>`
          SELECT session_id, role_kind, status, revoked_at FROM bot_session_bindings
          WHERE bot_id = ${botId} ORDER BY session_id ASC
        `;
        assert.equal(
          bindings.find((row) => row.session_id === "session-old-conversation")?.status,
          "revoked",
        );
        assert.isString(
          bindings.find((row) => row.session_id === "session-old-conversation")?.revoked_at,
        );
        assert.equal(
          bindings.find((row) => row.session_id === "session-old-work")?.status,
          "active",
        );

        const automations = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM automations WHERE bot_id = ${botId}
        `;
        const automationRuns = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_automation_runs WHERE bot_id = ${botId}
        `;
        assert.equal(Number(automations[0]?.count), 1, "activation never duplicates a schedule");
        assert.equal(Number(automationRuns[0]?.count), 1, "activation never copies schedule runs");

        // A replay at the same epoch is idempotent: same chat, same waits, same file revisions.
        yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-activate",
          expectedNewEpoch: 3,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          homeChatId: "chat-home-1",
          openWaits: [{ wait_id: "wait-1", kind: "event", reason: "Need the owner" }],
        });
        const replayedChats = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM chats WHERE bot_id = ${botId}
        `;
        const replayedWaits = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM waits WHERE bot_id = ${botId}
        `;
        const replayedFiles = yield* sql<{ readonly path: string; readonly revision: number }>`
          SELECT path, revision FROM bot_home_files WHERE bot_id = ${botId} ORDER BY path ASC
        `;
        assert.equal(Number(replayedChats[0]?.count), 1);
        assert.equal(Number(replayedWaits[0]?.count), 2);
        assert.deepStrictEqual(
          replayedFiles.map((row) => [row.path, Number(row.revision)]),
          homeFiles.map((row) => [row.path, Number(row.revision)]),
        );

        // A newer local epoch, or another live machine at the same epoch, is never overwritten.
        const staleEpoch = yield* activate({
          machineId: "machine-B",
          botId,
          switchId: "switch-activate",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
        }).pipe(Effect.flip);
        assert.equal(staleEpoch._tag, "BotSwitchPeerError");
        if (staleEpoch._tag === "BotSwitchPeerError") {
          assert.equal(staleEpoch.code, "epoch_stale");
        }
        const busyEpoch = yield* activate({
          machineId: "machine-C",
          botId,
          switchId: "switch-activate",
          expectedNewEpoch: 3,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: `${env.root}/snapshots/${botId}`,
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
        }).pipe(Effect.flip);
        assert.equal(busyEpoch._tag, "BotSwitchPeerError");
        if (busyEpoch._tag === "BotSwitchPeerError") {
          assert.equal(busyEpoch.code, "epoch_stale");
        }
        const finalState = yield* sql<{ readonly active_machine_id: string }>`
          SELECT active_machine_id FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.equal(finalState[0]?.active_machine_id, "machine-B");
      }),
    ),
);

it.effect(
  "two-phase prepare/commit enforces lease, authority, readiness, paused state, pruning and replay",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        const botId = "bot-two-phase";
        const nowIso = "2026-01-01T00:00:00.000Z";
        const bundle = buildTransferBundle(botId);
        const [soulFile] = bundle.manifest.files.filter((file) => file.path === "SOUL.md");
        assert.ok(soulFile);
        yield* repository.createBot({ botId, name: "Stale name" });
        yield* sql`
          UPDATE bots
          SET status = 'paused', paused_at = ${nowIso}, updated_at = ${nowIso}
          WHERE bot_id = ${botId}
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES
            (${botId}, 'SOUL.md', '# Old soul
', ${nowIso}, 7),
            (${botId}, 'STALE.md', '# Delete me
', ${nowIso}, 3)
        `;

        const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
        const commit = BotSwitchPeerHttp.makeCommitLocalCoordinator(database, {
          requireReady: true,
          ensureReady: (input) =>
            database
              .transaction(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (tx) =>
                    tx`
                    INSERT INTO chat_bindings (
                      chat_id, generation, bot_id, environment_id, thread_id, status,
                      operation_id, is_current, failure_json, created_at, updated_at
                    ) VALUES (
                      ${input.homeChatId}, 1, ${input.botId}, ${input.machineId},
                      'thread-two-phase', 'ready', 'op-two-phase', 1, NULL, ${nowIso}, ${nowIso}
                    )
                    ON CONFLICT(chat_id, generation) DO UPDATE SET
                      status = 'ready',
                      environment_id = excluded.environment_id,
                      thread_id = excluded.thread_id,
                      is_current = 1,
                      updated_at = excluded.updated_at
                  `,
                ),
              )
              .pipe(
                Effect.orDie,
                Effect.as({ homeChatId: input.homeChatId, homeThreadId: "thread-two-phase" }),
              ),
        });
        const transfer = {
          snapshotDigest: bundle.manifest.manifestDigest,
          materializedDir: `${env.root}/snapshots/${botId}`,
          verifiedFiles: bundle.manifest.files.length,
        };
        const preparedInput = {
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          transfer,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          botProfile: {
            name: "Paused Bot",
            status: "paused",
            pausedAt: nowIso,
          },
          homeChatId: "home-two-phase",
          homeMachineId: "machine-H",
          leaseExpiresAt: 4_102_444_800_000,
        };
        const precheck = BotSwitchPeerHttp.makePrecheckLocalPrepare(database);
        assert.isNull(
          yield* precheck({
            machineId: "machine-B",
            botId,
            switchId: "switch-two-phase",
            expectedNewEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
            homeMachineId: "machine-H",
          }),
        );
        const prepared = yield* prepare(preparedInput);
        assert.isTrue(prepared.prepared);
        assert.equal(prepared.snapshotDigest, bundle.manifest.manifestDigest);
        assert.isTrue(prepared.materializedDir.includes(botId));
        assert.equal(prepared.verifiedFiles, bundle.manifest.files.length);
        assert.equal(prepared.leaseExpiresAt, 4_102_444_800_000);
        const replayPrepare = yield* prepare(preparedInput);
        assert.deepStrictEqual(replayPrepare, prepared);
        const changedDigest = yield* prepare({
          ...preparedInput,
          transfer: { ...transfer, snapshotDigest: "a".repeat(64) },
        }).pipe(Effect.flip);
        assert.equal(changedDigest._tag, "BotSwitchPeerError");
        if (changedDigest._tag === "BotSwitchPeerError") {
          assert.equal(changedDigest.code, "snapshot_digest_mismatch");
        }
        const unprepared = yield* BotSwitchPeerHttp.makeCommitLocalCoordinator(database)({
          machineId: "machine-B",
          botId,
          switchId: "switch-never-prepared",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        }).pipe(Effect.flip);
        assert.equal(unprepared._tag, "BotSwitchPeerError");
        if (unprepared._tag === "BotSwitchPeerError") {
          assert.equal(unprepared.code, "activation_not_prepared");
        }

        // An expired prepare lease is refused before any coordinator activation.
        yield* sql`
          UPDATE bot_switch_prepares
          SET lease_expires_at = 0
          WHERE switch_id = 'switch-two-phase'
        `;
        const expired = yield* commit({
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        }).pipe(Effect.flip);
        assert.equal(expired._tag, "BotSwitchPeerError");
        if (expired._tag === "BotSwitchPeerError") {
          assert.equal(expired.code, "lease_expired");
        }
        const noActive = yield* sql<{
          readonly active_machine_id: string;
          readonly status: string;
        }>`
          SELECT active_machine_id, status FROM bot_coordinator_state
          WHERE bot_id = ${botId}
        `;
        assert.lengthOf(noActive, 0, "expired activation leaves no coordinator row");

        const renewed = yield* BotSwitchPeerHttp.makeRenewLocalCoordinatorLease(database)({
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        });
        assert.isTrue(renewed.renewed);
        assert.isAbove(renewed.leaseExpiresAt, 1);

        const activated = yield* commit({
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        });
        assert.isTrue(activated.activated);
        assert.isTrue(activated.ready);
        assert.isAtLeast(activated.activeSessionBindings, 1);
        assert.equal(activated.homeThreadId, "thread-two-phase");
        assert.equal(activated.snapshotDigest, bundle.manifest.manifestDigest);
        assert.deepStrictEqual(
          yield* commit({
            machineId: "machine-B",
            botId,
            switchId: "switch-two-phase",
            expectedNewEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
            homeMachineId: "machine-H",
          }),
          activated,
        );

        const botRow = yield* sql<{
          readonly status: string;
          readonly paused_at: string | null;
          readonly active_epoch: number;
        }>`
          SELECT status, paused_at, active_epoch FROM bots WHERE bot_id = ${botId}
        `;
        assert.equal(botRow[0]?.status, "paused");
        assert.equal(botRow[0]?.paused_at, nowIso);
        assert.equal(Number(botRow[0]?.active_epoch), 2);
        const coordinator = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly home_machine_id: string | null;
        }>`
          SELECT active_machine_id, active_epoch, status, home_machine_id
          FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(
          coordinator.map((row) => ({ ...row, active_epoch: Number(row.active_epoch) })),
          [
            {
              active_machine_id: "machine-B",
              active_epoch: 2,
              status: "active",
              home_machine_id: "machine-H",
            },
          ],
        );
        const homeFiles = yield* sql<{
          readonly path: string;
          readonly revision: number;
        }>`
          SELECT path, revision FROM bot_home_files WHERE bot_id = ${botId} ORDER BY path
        `;
        assert.deepStrictEqual(
          homeFiles.map((row) => row.path),
          ["MEMORY.md", "SOUL.md", "memory/notes.md"],
          "stale Home rows are pruned while the manifest rows stay",
        );
        assert.isAtLeast(
          Number(homeFiles.find((row) => row.path === "SOUL.md")?.revision),
          8,
          "revision never goes backwards",
        );
        const readyBindings = yield* sql<{
          readonly status: string;
          readonly bot_epoch: number;
        }>`
          SELECT status, bot_epoch FROM bot_session_bindings
          WHERE bot_id = ${botId} AND environment_id = 'machine-B'
            AND role_kind = 'conversation'
        `;
        assert.isTrue(
          readyBindings.some((row) => row.status === "active" && Number(row.bot_epoch) === 2),
          "readiness records an active binding at the new epoch",
        );

        // Compensation clears the activated coordinator row and revokes its bindings.
        const abort = BotSwitchPeerHttp.makeAbortLocalCoordinator(database);
        const compensated = yield* abort({
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        });
        assert.isTrue(compensated.aborted);
        assert.isTrue(compensated.clearedCoordinator);
        assert.lengthOf(yield* sql`SELECT 1 FROM bot_coordinator_state WHERE bot_id = ${botId}`, 0);
        assert.isTrue(
          (yield* sql<{ readonly status: string }>`
            SELECT status FROM bot_session_bindings
            WHERE bot_id = ${botId} AND environment_id = 'machine-B' AND bot_epoch = 2
          `).every((row) => row.status === "revoked"),
        );
        const replayAbort = yield* abort({
          machineId: "machine-B",
          botId,
          switchId: "switch-two-phase",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-H",
        });
        assert.isFalse(replayAbort.clearedCoordinator);
      }),
    ),
);

it.effect(
  "home authority mismatch is refused with 403 home_authority_mismatch and no mutation",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const botId = "bot-home-authority";
        const bundle = buildTransferBundle(botId);
        const nowIso = "2026-01-01T00:00:00.000Z";
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id,
            updated_at, active_switch_id, home_machine_id
          ) VALUES (
            ${botId}, 'machine-B', 1, 'active', NULL, ${nowIso}, 'switch-old',
            'machine-HOME'
          )
        `;
        const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
        const refused = yield* prepare({
          machineId: "machine-B",
          botId,
          switchId: "switch-home-conflict",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: "/should-not-exist",
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          homeMachineId: "machine-OTHER",
          leaseExpiresAt: 4_102_444_800_000,
        }).pipe(Effect.flip);
        assert.equal(refused._tag, "BotSwitchPeerError");
        if (refused._tag === "BotSwitchPeerError") {
          assert.equal(refused.code, "home_authority_mismatch");
        }
        const state = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly home_machine_id: string | null;
        }>`
          SELECT active_machine_id, active_epoch, status, home_machine_id
          FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(state, [
          {
            active_machine_id: "machine-B",
            active_epoch: 1,
            status: "active",
            home_machine_id: "machine-HOME",
          },
        ]);
        const prepareTables = yield* sql`
          SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name = 'bot_switch_prepares'
        `;
        assert.lengthOf(prepareTables, 0, "refused prepare must not create the ledger");
        const foreignCommit = yield* BotSwitchPeerHttp.makeCommitLocalCoordinator(database)({
          machineId: "machine-B",
          botId,
          switchId: "switch-unprepared-foreign",
          expectedNewEpoch: 2,
          snapshotDigest: bundle.manifest.manifestDigest,
          homeMachineId: "machine-OTHER",
        }).pipe(Effect.flip);
        assert.equal(foreignCommit._tag, "BotSwitchPeerError");
        if (foreignCommit._tag === "BotSwitchPeerError") {
          assert.equal(foreignCommit.code, "home_authority_mismatch");
        }
        // Reinstalling the same home keeps its recorded home identity stable across prepare.
        const sameHomePrepared = yield* prepare({
          machineId: "machine-B",
          botId,
          switchId: "switch-home-same-machine",
          expectedNewEpoch: 2,
          transfer: {
            snapshotDigest: bundle.manifest.manifestDigest,
            materializedDir: "/tmp/same-home",
            verifiedFiles: bundle.manifest.files.length,
          },
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          homeMachineId: "machine-HOME",
          leaseExpiresAt: 4_102_444_800_000,
        });
        assert.isTrue(sameHomePrepared.prepared);
        const sameHomeState = yield* sql<{
          readonly home_machine_id: string | null;
        }>`
          SELECT home_machine_id
          FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(sameHomeState, [{ home_machine_id: "machine-HOME" }]);
      }),
    ),
);

it.effect(
  "the payload's Home authority is recorded instead of the sender identity, and revoke accepts an unrecorded Home",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const botId = "bot-home-authority-payload";
        const nowIso = "2026-01-01T00:00:00.000Z";
        const bundle = buildTransferBundle(botId);
        const stateDir = `${env.root}/peer-authority-payload`;

        // B starts with no coordinator row at all: the original Home (A) has home=NULL, and this
        // transfer names A as the Home authority while the peer session belongs to someone else.
        const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
        const commit = BotSwitchPeerHttp.makeCommitLocalCoordinator(database);
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          precheckLocalPrepare: BotSwitchPeerHttp.makePrecheckLocalPrepare(database),
          prepareLocalCoordinator: prepare,
          commitLocalCoordinator: commit,
          revokeLocalCoordinator: BotSwitchPeerHttp.makeRevokeLocalCoordinator(database),
        });
        const transferBody = JSON.stringify({
          targetMachineId: "machine-B",
          botId,
          switchId: "switch-authority-payload",
          expectedNewEpoch: 2,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          homeMachineId: "machine-A",
        });
        const prepared = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body: transferBody,
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-B",
          },
        });
        assert.equal(prepared.status, 200);
        const committed = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_COMMIT_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId,
            switchId: "switch-authority-payload",
            expectedEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
            homeMachineId: "machine-A",
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-B",
          },
        });
        assert.equal(committed.status, 200);
        const recorded = yield* sql<{ readonly home_machine_id: string | null }>`
          SELECT home_machine_id FROM bot_coordinator_state WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(recorded, [{ home_machine_id: "machine-A" }]);

        // An unsafe Home id in the payload is refused instead of falling back to the identity.
        const invalidHome = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_COMMIT_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId,
            switchId: "switch-authority-payload",
            expectedEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
            homeMachineId: "../escape",
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-B",
          },
        });
        assert.equal(invalidHome.status, 400);
        assert.deepStrictEqual(invalidHome.body, { error: "invalid_home_machine_id" });

        // A legacy peer without the field still works: its authenticated identity is the fallback.
        const legacyBotId = "bot-home-authority-legacy";
        const legacyBundle = buildTransferBundle(legacyBotId);
        const legacyPrepared = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId: legacyBotId,
            switchId: "switch-authority-legacy",
            expectedNewEpoch: 2,
            manifest: legacyBundle.manifest,
            blobs: legacyBundle.blobs,
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-A",
          },
        });
        assert.equal(legacyPrepared.status, 200);
        const legacyCommitted = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_COMMIT_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-B",
            botId: legacyBotId,
            switchId: "switch-authority-legacy",
            expectedEpoch: 2,
            snapshotDigest: legacyBundle.manifest.manifestDigest,
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-A",
          },
        });
        assert.equal(legacyCommitted.status, 200);
        const legacyRecorded = yield* sql<{ readonly home_machine_id: string | null }>`
          SELECT home_machine_id FROM bot_coordinator_state WHERE bot_id = ${legacyBotId}
        `;
        assert.deepStrictEqual(legacyRecorded, [{ home_machine_id: "machine-A" }]);

        // Revoke on a machine whose recorded Home is NULL succeeds: the original Home never
        // recorded itself, so a non-Home sender's revoke must not fail on that unset column.
        const revokeBotId = "bot-revoke-null-home";
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${revokeBotId}, 'machine-B', 1, 'active', NULL, ${nowIso}, 'switch-revoke-null',
            NULL
          )
        `;
        const nullHomeRevoke = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_REVOKE_PATH,
          headers: {},
          body: JSON.stringify({
            machineId: "machine-B",
            botId: revokeBotId,
            supersededByEpoch: 2,
            switchId: "switch-revoke-null",
            homeMachineId: "machine-H",
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-A",
          },
        });
        assert.equal(nullHomeRevoke.status, 200);
        assert.deepStrictEqual(nullHomeRevoke.body, { revoked: true, enforcedLocally: true });

        // Revoke on a machine whose recorded Home matches the expected authority also succeeds.
        const matchingBotId = "bot-revoke-matching-home";
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${matchingBotId}, 'machine-B', 1, 'active', NULL, ${nowIso}, 'switch-revoke-match',
            'machine-H'
          )
        `;
        const matchingRevoke = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_REVOKE_PATH,
          headers: {},
          body: JSON.stringify({
            machineId: "machine-B",
            botId: matchingBotId,
            supersededByEpoch: 2,
            switchId: "switch-revoke-match",
            homeMachineId: "machine-H",
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-A",
          },
        });
        assert.equal(matchingRevoke.status, 200);

        // A recorded Home that names another machine is still a mismatch.
        const mismatchBotId = "bot-revoke-mismatch-home";
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${mismatchBotId}, 'machine-B', 1, 'active', NULL, ${nowIso}, 'switch-revoke-mismatch',
            'machine-HOME'
          )
        `;
        const mismatch = yield* handler({
          method: "POST",
          path: Home.BOT_SWITCH_REVOKE_PATH,
          headers: {},
          body: JSON.stringify({
            machineId: "machine-B",
            botId: mismatchBotId,
            supersededByEpoch: 2,
            switchId: "switch-revoke-mismatch",
            homeMachineId: "machine-OTHER",
          }),
          authenticatedPeer: {
            sessionId: "peer-session",
            label: "peer",
            peerEnvironmentId: "machine-OTHER",
          },
        });
        assert.equal(mismatch.status, 403);
        assert.equal(
          (mismatch.body as { readonly error: string }).error,
          "home_authority_mismatch",
        );
      }),
    ),
);

it.effect(
  "demotes only enabled active schedule rows on a non-H machine and restores them exactly",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        const botId = "bot-source-demotion";
        const nowIso = "2026-01-01T00:00:00.000Z";
        yield* repository.createBot({ botId, name: "Source Demotion" });
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${botId}, 'machine-A', 2, 'active', NULL, ${nowIso}, 'switch-to-b',
            'machine-H'
          )
        `;
        yield* sql`
          INSERT INTO automations (
            automation_id, bot_id, name, time_zone, enabled, status, updated_at, created_at
          ) VALUES
            ('auto-active', ${botId}, 'Active', 'UTC', 1, 'active', '2026-01-01T00:00:01.000Z', ${nowIso}),
            ('auto-disabled', ${botId}, 'Disabled', 'UTC', 0, 'active', '2026-01-01T00:00:02.000Z', ${nowIso}),
            ('auto-archived', ${botId}, 'Archived', 'UTC', 1, 'archived', '2026-01-01T00:00:03.000Z', ${nowIso}),
            ('auto-paused', ${botId}, 'Paused', 'UTC', 0, 'paused', '2026-01-01T00:00:04.000Z', ${nowIso})
        `;
        const originalLook = '{"on":true,"every":"every-4h","focus":"watch"}';
        const originalTidy = '{"on":false,"at":"03:00"}';
        yield* sql`
          INSERT INTO bot_proactive_settings (
            bot_id, look_around_json, tidy_up_json, updated_at
          ) VALUES (
            ${botId}, ${originalLook}, ${originalTidy}, '2026-01-01T00:00:05.000Z'
          )
        `;
        const demote = BotSwitchPeerHttp.makeDemoteSourceSchedules(database, "machine-A");
        const restore = BotSwitchPeerHttp.makeRestoreSourceSchedules(database);
        const input = {
          machineId: "machine-A",
          botId,
          switchId: "switch-demote",
          expectedEpoch: 2,
        };
        const demoted = yield* demote(input);
        assert.isTrue(demoted.demoted);
        const rowsAfterDemote = yield* sql<{
          readonly automation_id: string;
          readonly enabled: number;
          readonly status: string;
          readonly updated_at: string;
        }>`
          SELECT automation_id, enabled, status, updated_at FROM automations
          WHERE bot_id = ${botId} ORDER BY automation_id
        `;
        const byId = (id: string) => rowsAfterDemote.find((row) => row.automation_id === id);
        assert.equal(Number(byId("auto-active")?.enabled), 0);
        assert.equal(byId("auto-active")?.status, "paused");
        assert.notEqual(byId("auto-active")?.updated_at, "2026-01-01T00:00:01.000Z");
        assert.equal(Number(byId("auto-disabled")?.enabled), 0);
        assert.equal(byId("auto-disabled")?.status, "active");
        assert.equal(byId("auto-disabled")?.updated_at, "2026-01-01T00:00:02.000Z");
        assert.equal(Number(byId("auto-archived")?.enabled), 1);
        assert.equal(byId("auto-archived")?.status, "archived");
        assert.equal(byId("auto-archived")?.updated_at, "2026-01-01T00:00:03.000Z");
        assert.equal(Number(byId("auto-paused")?.enabled), 0);
        assert.equal(byId("auto-paused")?.status, "paused");
        assert.equal(byId("auto-paused")?.updated_at, "2026-01-01T00:00:04.000Z");
        const proactiveAfterDemote = yield* sql<{
          readonly look_around_json: string | null;
          readonly tidy_up_json: string | null;
          readonly updated_at: string;
        }>`
          SELECT look_around_json, tidy_up_json, updated_at FROM bot_proactive_settings
          WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(JSON.parse(proactiveAfterDemote[0]?.look_around_json ?? "{}"), {
          on: false,
          every: "every-4h",
          focus: "watch",
        });
        assert.equal(proactiveAfterDemote[0]?.tidy_up_json, originalTidy);
        assert.notEqual(proactiveAfterDemote[0]?.updated_at, "2026-01-01T00:00:05.000Z");

        yield* restore(input);
        const rowsAfterRestore = yield* sql<{
          readonly automation_id: string;
          readonly enabled: number;
          readonly status: string;
          readonly updated_at: string;
        }>`
          SELECT automation_id, enabled, status, updated_at FROM automations
          WHERE bot_id = ${botId} ORDER BY automation_id
        `;
        assert.deepStrictEqual(rowsAfterRestore, [
          {
            automation_id: "auto-active",
            enabled: 1,
            status: "active",
            updated_at: "2026-01-01T00:00:01.000Z",
          },
          {
            automation_id: "auto-archived",
            enabled: 1,
            status: "archived",
            updated_at: "2026-01-01T00:00:03.000Z",
          },
          {
            automation_id: "auto-disabled",
            enabled: 0,
            status: "active",
            updated_at: "2026-01-01T00:00:02.000Z",
          },
          {
            automation_id: "auto-paused",
            enabled: 0,
            status: "paused",
            updated_at: "2026-01-01T00:00:04.000Z",
          },
        ]);
        const proactiveAfterRestore = yield* sql<{
          readonly look_around_json: string | null;
          readonly tidy_up_json: string | null;
          readonly updated_at: string;
        }>`
          SELECT look_around_json, tidy_up_json, updated_at FROM bot_proactive_settings
          WHERE bot_id = ${botId}
        `;
        assert.deepStrictEqual(proactiveAfterRestore, [
          {
            look_around_json: originalLook,
            tidy_up_json: originalTidy,
            updated_at: "2026-01-01T00:00:05.000Z",
          },
        ]);
        yield* restore(input);

        // A machine that cannot tell whether it is H fails closed before touching any row.
        yield* sql`
          UPDATE bot_coordinator_state
          SET home_machine_id = NULL
          WHERE bot_id = ${botId}
        `;
        const unknownHome = yield* demote({
          ...input,
          switchId: "switch-demote-unknown",
        }).pipe(Effect.flip);
        assert.equal(unknownHome._tag, "BotSwitchPeerError");
        if (unknownHome._tag === "BotSwitchPeerError") {
          assert.equal(unknownHome.code, "home_authority_unknown");
        }
        const afterUnknown = yield* sql<{
          readonly enabled: number;
          readonly status: string;
        }>`
          SELECT enabled, status FROM automations
          WHERE bot_id = ${botId} AND automation_id = 'auto-active'
        `;
        assert.deepStrictEqual(afterUnknown, [{ enabled: 1, status: "active" }]);

        // H itself is never demoted, even when it is the source machine.
        yield* sql`
          UPDATE bot_coordinator_state
          SET home_machine_id = 'machine-A'
          WHERE bot_id = ${botId}
        `;
        const homeNoop = yield* demote({ ...input, switchId: "switch-demote-home" });
        assert.isFalse(homeNoop.demoted);
        assert.deepStrictEqual(
          yield* sql`SELECT enabled, status FROM automations
            WHERE bot_id = ${botId} AND automation_id = 'auto-active'`,
          [{ enabled: 1, status: "active" }],
        );
        assert.equal(
          (yield* sql<{ readonly look_around_json: string }>`
            SELECT look_around_json FROM bot_proactive_settings WHERE bot_id = ${botId}
          `)[0]?.look_around_json,
          originalLook,
        );
      }),
    ),
);

it.effect("activation routes answer a stable 503 bots_disabled when the bots DB is disabled", () =>
  withTestEnv((env) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const stateDir = path.join(env.root, "disabled-activation-handler-unused");
      const handler = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-B",
        snapshotTarget: { stateDir },
        probeLocalCapabilities: () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          }),
      });
      const bundle = buildTransferBundle("bot-disabled");
      const requests: Array<{ readonly path: string; readonly body: unknown }> = [
        {
          path: Home.BOT_SWITCH_TRANSFER_PATH,
          body: {
            targetMachineId: "machine-B",
            botId: "bot-disabled",
            switchId: "switch-disabled",
            expectedNewEpoch: 2,
            manifest: bundle.manifest,
            blobs: bundle.blobs,
          },
        },
        {
          path: Home.BOT_SWITCH_COMMIT_PATH,
          body: {
            targetMachineId: "machine-B",
            botId: "bot-disabled",
            switchId: "switch-disabled",
            expectedEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
          },
        },
        {
          path: Home.BOT_SWITCH_ABORT_PATH,
          body: {
            targetMachineId: "machine-B",
            botId: "bot-disabled",
            switchId: "switch-disabled",
            expectedNewEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
          },
        },
        {
          path: Home.BOT_SWITCH_RENEW_LEASE_PATH,
          body: {
            targetMachineId: "machine-B",
            botId: "bot-disabled",
            switchId: "switch-disabled",
            expectedNewEpoch: 2,
            snapshotDigest: bundle.manifest.manifestDigest,
          },
        },
        {
          path: Home.BOT_SWITCH_DEMOTE_SCHEDULES_PATH,
          body: {
            machineId: "machine-B",
            botId: "bot-disabled",
            switchId: "switch-disabled",
            expectedEpoch: 2,
          },
        },
      ];
      for (const request of requests) {
        const response = yield* handler({
          method: "POST",
          path: request.path,
          headers: {},
          body: JSON.stringify(request.body),
          authenticatedPeer: {
            sessionId: "disabled-peer",
            label: "disabled peer",
            peerEnvironmentId: "machine-H",
          },
        });
        assert.equal(response.status, 503, request.path);
        assert.equal((response.body as { readonly error: string }).error, "bots_disabled");
      }
    }),
  ),
);

it.effect(
  "execute-turn refuses an unconfigured handler, a wrong machine, and any non-active coordinator",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const now = "2026-01-01T00:00:00.000Z";
        const request = (overrides: Record<string, unknown> = {}) => ({
          method: "POST",
          path: Home.BOT_SWITCH_EXECUTE_TURN_PATH,
          headers: {},
          body: JSON.stringify({
            targetMachineId: "machine-A",
            botId: "bot-gate",
            expectedEpoch: 2,
            commandId: "command-1",
            text: "Say hello",
            ...overrides,
          }),
        });
        const probe = () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          });

        const unconfigured = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-A",
          snapshotTarget: { stateDir: "/tmp/unused" },
          probeLocalCapabilities: probe,
        });
        const refused = yield* unconfigured(request());
        assert.equal(refused.status, 501);
        assert.equal(
          (refused.body as { readonly error: string }).error,
          "execute_handler_not_configured",
        );

        const turns: Array<Home.BotSwitchPeerExecuteLocalTurnInput> = [];
        const configured = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-A",
          snapshotTarget: { stateDir: "/tmp/unused" },
          probeLocalCapabilities: probe,
          executeLocalTurn: (input) =>
            Effect.sync(() => {
              turns.push(input);
            }).pipe(
              Effect.as({
                chatId: "chat-home-1",
                threadId: "thread-1",
                generation: 1,
                runId: "run-1",
                replyText: "Hello",
                events: [{ originEventId: "event-1", role: "assistant", text: "Hello" }],
              }),
            ),
        });
        const wrongMachine = yield* configured(request({ targetMachineId: "machine-B" }));
        assert.equal(wrongMachine.status, 409);
        assert.equal((wrongMachine.body as { readonly error: string }).error, "wrong_machine");
        const unsafeBot = yield* configured(request({ botId: "../escape" }));
        assert.equal(unsafeBot.status, 400);
        assert.equal((unsafeBot.body as { readonly error: string }).error, "invalid_bot_id");
        const emptyText = yield* configured(request({ text: "   " }));
        assert.equal(emptyText.status, 400);
        assert.equal((emptyText.body as { readonly error: string }).error, "invalid_text");
        const invalidEpoch = yield* configured(request({ expectedEpoch: 0 }));
        assert.equal(invalidEpoch.status, 400);
        assert.equal((invalidEpoch.body as { readonly error: string }).error, "invalid_epoch");
        const accepted = yield* configured(request());
        assert.equal(accepted.status, 200);
        assert.deepStrictEqual(accepted.body, {
          ok: true,
          machineId: "machine-A",
          botId: "bot-gate",
          botEpoch: 2,
          chatId: "chat-home-1",
          threadId: "thread-1",
          generation: 1,
          runId: "run-1",
          replyText: "Hello",
          events: [{ originEventId: "event-1", role: "assistant", text: "Hello" }],
        });
        assert.lengthOf(turns, 1);

        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          ) VALUES ('bot-gate', 'machine-A', 2, 'active', NULL, ${now})
        `;
        const gated = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-A",
          snapshotTarget: { stateDir: "/tmp/unused" },
          probeLocalCapabilities: probe,
          executeLocalTurn: BotSwitchPeerHttp.makeExecuteLocalTurnGate({
            database,
            localMachineId: "machine-A",
            execute: (input) =>
              Effect.succeed({
                chatId: input.target?.chatId ?? "chat-home-1",
                threadId: "thread-gated",
                generation: 1,
                runId: "run-gated",
                replyText: "gated reply",
                events: [{ originEventId: "event-gated", role: "assistant" }],
              }),
          }),
        });
        const staleEpoch = yield* gated(request({ expectedEpoch: 1 }));
        assert.equal(staleEpoch.status, 409);
        assert.equal(
          (staleEpoch.body as { readonly error: string }).error,
          "coordinator_not_active",
        );
        const active = yield* gated(request());
        assert.equal(active.status, 200);
        const activeBody = active.body as { readonly threadId: string; readonly botEpoch: number };
        assert.equal(activeBody.threadId, "thread-gated");
        assert.equal(activeBody.botEpoch, 2);

        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = 'revoked-superseded', status = 'recovering', active_epoch = 2
          WHERE bot_id = 'bot-gate'
        `;
        const revoked = yield* gated(request());
        assert.equal(revoked.status, 409);
        assert.equal((revoked.body as { readonly error: string }).error, "coordinator_not_active");

        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = 'machine-C', status = 'active', active_epoch = 4
          WHERE bot_id = 'bot-gate'
        `;
        const otherMachine = yield* gated(request({ expectedEpoch: 4 }));
        assert.equal(otherMachine.status, 409);
        assert.equal(
          (otherMachine.body as { readonly error: string }).error,
          "coordinator_not_active",
        );

        yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = 'bot-gate'`;
        const unknownBot = yield* gated(request());
        assert.equal(unknownBot.status, 409);
        assert.equal(
          (unknownBot.body as { readonly error: string }).error,
          "coordinator_not_active",
        );
      }),
    ),
);

it.effect(
  "forwarded local turns apply the intent's session mode on the machine that executes them",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        const bot = yield* repository.createBot({ botId: "bot-mode", name: "Mode" });
        const chat = yield* repository.getHomeChat(bot.botId);
        yield* sql`
          INSERT INTO bot_session_bindings (
            bot_id, session_id, environment_id, thread_id, session_mode, status, created_at,
            updated_at
          ) VALUES (
            ${bot.botId}, 'session-mode', 'machine-A', 'thread-mode', '', 'active',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          )
        `;
        const waits: Array<number | undefined> = [];
        const execute = BotSwitchPeerHttp.makeExecuteLocalTurn({
          localMachineId: "machine-A",
          repository,
          conversation: {
            ensureChatReady: () => Effect.succeed({ threadId: "thread-mode", chat }),
            getChatLocation: () => Effect.succeedNone,
          } as unknown as Parameters<
            typeof BotSwitchPeerHttp.makeExecuteLocalTurn
          >[0]["conversation"],
          threadManagement: {
            getThreadShell: () => Effect.succeed({ projectId: "project-mode" }),
            sendToThread: () => Effect.succeed({ run: { id: "run-mode" } }),
            waitForThread: (input: unknown) => {
              waits.push((input as { readonly timeoutMs?: number }).timeoutMs);
              return Effect.succeed({ timedOut: false, messages: [] });
            },
            getThreadProjection: () =>
              Effect.succeed({
                runs: [{ id: "run-mode", status: "completed" as const }],
                messages: [
                  {
                    id: "message-mode",
                    role: "assistant" as const,
                    runId: "run-mode",
                    text: "Looked around",
                    streaming: false,
                  },
                ],
              }),
          } as unknown as Parameters<
            typeof BotSwitchPeerHttp.makeExecuteLocalTurn
          >[0]["threadManagement"],
        });
        yield* execute({
          targetMachineId: "machine-A",
          botId: bot.botId,
          expectedEpoch: 1,
          commandId: "cmd-mode",
          text: "look around",
          target: { chatId: chat.chatId, kind: "home" },
          sessionMode: "look_around",
        });
        const binding = yield* sql<{ readonly session_mode: string }>`
          SELECT session_mode FROM bot_session_bindings
          WHERE bot_id = ${bot.botId} AND thread_id = 'thread-mode'
        `;
        // The tool restriction is what keeps a moved bot safe: it must be on this machine, not
        // only on the one that sent the intent.
        assert.equal(binding[0]?.session_mode, "look_around");
        const chatRow = yield* sql<{ readonly metadata_json: string }>`
          SELECT metadata_json FROM chats WHERE chat_id = ${chat.chatId}
        `;
        assert.include(chatRow[0]?.metadata_json ?? "", "look_around");
        // The same runner serves this path, so the intent's timeout bounds the wait here too.
        assert.deepEqual(waits, [30_000]);
      }),
    ),
);

it.effect("forwarded local turns force proactive target chats into approval-required/plan", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const bot = yield* repository.createBot({ botId: "bot-proactive-modes", name: "Modes" });
      const ensureOptions: Array<unknown> = [];
      const execute = BotSwitchPeerHttp.makeExecuteLocalTurn({
        localMachineId: "machine-A",
        repository,
        conversation: {
          ensureChatReady: (_botId: string, chatId: string, options?: unknown) => {
            ensureOptions.push(options);
            return Effect.succeed({
              threadId: "thread-proactive",
              generation: 1,
              chat: { chatId },
            });
          },
          getChatLocation: () => Effect.succeedNone,
        } as unknown as Parameters<
          typeof BotSwitchPeerHttp.makeExecuteLocalTurn
        >[0]["conversation"],
        threadManagement: {
          getThreadShell: () => Effect.succeed({ projectId: "project-proactive" }),
          sendToThread: () => Effect.succeed({ run: { id: "run-proactive" } }),
          waitForThread: () => Effect.succeed({ timedOut: false, messages: [] }),
          getThreadProjection: () =>
            Effect.succeed({
              runs: [{ id: "run-proactive", status: "completed" as const }],
              messages: [
                {
                  id: "message-proactive",
                  role: "assistant" as const,
                  runId: "run-proactive",
                  text: "Done",
                  streaming: false,
                },
              ],
            }),
        } as unknown as Parameters<
          typeof BotSwitchPeerHttp.makeExecuteLocalTurn
        >[0]["threadManagement"],
      });
      yield* execute({
        targetMachineId: "machine-A",
        botId: bot.botId,
        expectedEpoch: 1,
        commandId: "cmd-proactive-look",
        text: "look around",
        target: {
          chatId: "chat-proactive-look",
          kind: "side",
          title: "Look around",
          metadata: { proactiveKind: "look_around", hidden: true, sessionMode: "look_around" },
        },
      });
      yield* execute({
        targetMachineId: "machine-A",
        botId: bot.botId,
        expectedEpoch: 1,
        commandId: "cmd-proactive-tidy",
        text: "tidy up",
        target: {
          chatId: "chat-proactive-tidy",
          kind: "side",
          title: "Memory upkeep",
          metadata: { proactiveKind: "tidy_up", hidden: true, sessionMode: "reply_only" },
        },
      });
      assert.deepEqual(ensureOptions, [
        { runtimeMode: "approval-required", interactionMode: "plan" },
        { runtimeMode: "approval-required", interactionMode: "plan" },
      ]);
    }),
  ),
);

it.effect("forwarded local turns refuse paused and archived bots", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const bot = yield* repository.createBot({ botId: "bot-turn-status", name: "Status" });
      const conversation = {
        ensureChatReady: () => Effect.die("a non-active bot must not ensure a chat"),
      } as unknown as Parameters<typeof BotSwitchPeerHttp.makeExecuteLocalTurn>[0]["conversation"];
      const threadManagement = {} as unknown as Parameters<
        typeof BotSwitchPeerHttp.makeExecuteLocalTurn
      >[0]["threadManagement"];
      const execute = BotSwitchPeerHttp.makeExecuteLocalTurn({
        localMachineId: "machine-A",
        repository,
        conversation,
        threadManagement,
      });
      const request = (commandId: string) => ({
        targetMachineId: "machine-A",
        botId: bot.botId,
        expectedEpoch: 1,
        commandId,
        text: "hello",
      });
      yield* repository.updateBot({ botId: bot.botId, status: "paused" });
      const paused = yield* Effect.flip(execute(request("cmd-paused")));
      assert.equal(paused._tag, "BotSwitchPeerError");
      if (paused._tag === "BotSwitchPeerError") {
        assert.equal(paused.code, "bot_not_active");
      }
      yield* repository.updateBot({ botId: bot.botId, status: "archived" });
      const archived = yield* Effect.flip(execute(request("cmd-archived")));
      assert.equal(archived._tag, "BotSwitchPeerError");
      if (archived._tag === "BotSwitchPeerError") {
        assert.equal(archived.code, "bot_not_active");
      }
    }),
  ),
);

it.effect(
  "checkLocalCoordinatorActive refuses paused and archived bots and fails closed on query failure",
  () =>
    withTestEnv(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        const bot = yield* repository.createBot({ botId: "bot-gate-status", name: "Gate Status" });
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id
          ) VALUES (
            ${bot.botId}, 'machine-A', 2, 'active', NULL, '2026-01-01T00:00:00.000Z',
            'switch-gate'
          )
        `;
        const active = yield* BotSwitchPeerHttp.checkLocalCoordinatorActive(database, "machine-A", {
          botId: bot.botId,
          expectedEpoch: 2,
          expectedSwitchId: "switch-gate",
        });
        assert.equal(active.activeMachineId, "machine-A");
        const wrongSwitch = yield* Effect.flip(
          BotSwitchPeerHttp.checkLocalCoordinatorActive(database, "machine-A", {
            botId: bot.botId,
            expectedEpoch: 2,
            expectedSwitchId: "switch-other",
          }),
        );
        assert.equal(wrongSwitch._tag, "BotSwitchPeerError");
        if (wrongSwitch._tag === "BotSwitchPeerError") {
          assert.equal(wrongSwitch.code, "coordinator_not_active");
        }
        yield* repository.updateBot({ botId: bot.botId, status: "paused" });
        const paused = yield* Effect.flip(
          BotSwitchPeerHttp.checkLocalCoordinatorActive(database, "machine-A", {
            botId: bot.botId,
            expectedEpoch: 2,
          }),
        );
        assert.equal(paused._tag, "BotSwitchPeerError");
        if (paused._tag === "BotSwitchPeerError") {
          assert.equal(paused.code, "bot_not_active");
        }
        yield* repository.updateBot({ botId: bot.botId, status: "archived" });
        const archived = yield* Effect.flip(
          BotSwitchPeerHttp.checkLocalCoordinatorActive(database, "machine-A", {
            botId: bot.botId,
            expectedEpoch: 2,
          }),
        );
        assert.equal(archived._tag, "BotSwitchPeerError");
        if (archived._tag === "BotSwitchPeerError") {
          assert.equal(archived.code, "bot_not_active");
        }
        yield* repository.updateBot({ botId: bot.botId, status: "active" });
        const restored = yield* BotSwitchPeerHttp.checkLocalCoordinatorActive(
          database,
          "machine-A",
          { botId: bot.botId, expectedEpoch: 2 },
        );
        assert.equal(restored.status, "active");

        yield* sql`DROP TABLE bot_coordinator_state`;
        yield* sql`CREATE TABLE bot_coordinator_state (broken TEXT)`;
        const unreadable = yield* Effect.flip(
          BotSwitchPeerHttp.checkLocalCoordinatorActive(database, "machine-A", {
            botId: bot.botId,
            expectedEpoch: 2,
          }),
        );
        assert.equal(unreadable._tag, "BotSwitchPeerError");
        if (unreadable._tag === "BotSwitchPeerError") {
          assert.equal(unreadable.code, "coordinator_unavailable");
        }
      }),
    ),
);

it.live(
  "peer routes accept only a structured unsigned request whose issuer is the session's penv",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "route-state");
        let capturedAuth: EnvironmentAuth.EnvironmentAuth["Service"] | undefined;
        let capturedDb: BotPersistence.BotDatabase["Service"] | undefined;
        const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-http-" });
        const nodeLayers = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);
        const secretLayer = ServerSecretStore.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(nodeLayers),
        );
        const authLayer = EnvironmentAuth.layer.pipe(
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(Sqlite.layerMemory),
          Layer.provideMerge(secretLayer),
          Layer.provideMerge(
            Layer.succeed(
              ServerEnvironment.ServerEnvironmentIdentity,
              ServerEnvironment.ServerEnvironmentIdentity.of({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("machine-A")),
              }),
            ),
          ),
          Layer.provide(configLayer),
        );
        const databaseLayer = BotPersistence.layerBotDatabaseFromSqlClient({
          stateDir,
          dbPath: path.join(env.root, "route-bots.sqlite"),
          migrations: BotSchema.BOT_FULL_MIGRATIONS,
        }).pipe(Layer.provide(Sqlite.layerMemory));
        const serverEnvironment = ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("machine-A")),
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("machine-A"),
            label: "A",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "test",
            capabilities: {},
          } as never),
        });
        const routeLayer = Layer.mergeAll(BotSwitchPeerHttp.layer).pipe(
          Layer.provideMerge(authLayer),
          Layer.provideMerge(databaseLayer),
          Layer.provideMerge(configLayer),
          Layer.provideMerge(Layer.succeed(ServerEnvironment.ServerEnvironment, serverEnvironment)),
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provideMerge(ProviderInstanceRegistry.layerEmpty),
          Layer.provideMerge(nodeLayers),
          Layer.tap((context) =>
            Effect.sync(() => {
              capturedAuth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
              capturedDb = Context.get(context, BotPersistence.BotDatabase);
            }),
          ),
        );
        const { handler, dispose } = HttpRouter.toWebHandler(routeLayer, {
          disableLogger: true,
        });
        const post = (route: string, body: unknown, token: string | undefined) =>
          Effect.promise(() =>
            handler(
              new Request(`http://127.0.0.1${route}`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
                },
                body: JSON.stringify(body),
              }),
            ),
          ).pipe(
            Effect.flatMap((response) =>
              Effect.promise(async () => ({
                status: response.status,
                body: (await response.json()) as Record<string, unknown>,
              })),
            ),
          );
        yield* Effect.gen(function* () {
          const warm = yield* post("/bot-switch/probe", {}, undefined);
          assert.equal(warm.status, 401);
          if (capturedAuth === undefined || capturedDb === undefined) {
            return yield* Effect.die("peer route layer did not capture its services");
          }
          const auth = capturedAuth;
          const db = capturedDb;
          const readOnly = yield* auth.issueMcpClientSession({
            label: "read-only peer",
            access: "read-only",
            peerLink: true,
            peerEnvironmentId: "machine-H",
            client: { deviceType: "bot" },
          });
          const readOnlyCheck = yield* auth
            .authenticateMcpClient(
              HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/mcp", {
                  headers: { authorization: `Bearer ${readOnly.token}` },
                }),
              ),
            )
            .pipe(Effect.result);
          assert.equal(
            readOnlyCheck._tag,
            "Success",
            readOnlyCheck._tag === "Failure" ? String(readOnlyCheck.failure) : undefined,
          );
          const selfClaim = yield* auth
            .issueMcpClientSession({
              label: "self-claiming peer",
              access: "auto",
              peerLink: true,
              peerEnvironmentId: "machine-A",
              client: { deviceType: "bot" },
            })
            .pipe(Effect.flip);
          assert.equal(selfClaim._tag, "ServerAuthInvalidCredentialError");
          const operate = yield* auth.issueMcpClientSession({
            label: "operate peer",
            access: "auto",
            peerLink: true,
            peerEnvironmentId: "machine-H",
            client: { deviceType: "bot" },
          });
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO bots (bot_id, name, created_at, updated_at, status, active_epoch)
                  VALUES (
                    'bot-guard', 'Guard', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
                    'active', 2
                  )
                `;
                yield* sql`
                  INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
                  VALUES (
                    'bot-guard', 'SOUL.md', '# Original\n', '2026-01-01T00:00:00.000Z', 1
                  )
                `;
                yield* sql`
                  INSERT INTO bot_coordinator_state (
                    bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                    active_switch_id
                  ) VALUES (
                    'bot-guard', 'machine-H', 2, 'active', NULL, '2026-01-01T00:00:00.000Z',
                    'switch-1'
                  )
                `;
                yield* sql`
                  INSERT INTO bots (bot_id, name, created_at, updated_at, status, active_epoch)
                  VALUES (
                    'bot-revoke', 'Revoke', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
                    'active', 2
                  )
                `;
                yield* sql`
                  INSERT INTO bot_coordinator_state (
                    bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                    active_switch_id, home_machine_id
                  ) VALUES (
                    'bot-revoke', 'machine-A', 2, 'active', NULL, '2026-01-01T00:00:00.000Z',
                    'switch-2', 'machine-H'
                  )
                `;
              }),
            ),
          );
          const readOnlyCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
            [
              Home.BOT_SWITCH_TRANSFER_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedNewEpoch: 3,
                manifest: {
                  botId: "bot-guard",
                  version: 1,
                  files: [],
                  manifestDigest: Home.computeManifestDigest({
                    botId: "bot-guard",
                    version: 1,
                    files: [],
                  }),
                },
                blobs: {},
              },
            ],
            [
              Home.BOT_SWITCH_EXECUTE_TURN_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                expectedEpoch: 2,
                commandId: "cmd-1",
                text: "hello",
              },
            ],
            [
              Home.BOT_SWITCH_REVOKE_PATH,
              {
                machineId: "machine-A",
                botId: "bot-guard",
                supersededByEpoch: 3,
                switchId: "switch-1",
              },
            ],
            [
              Home.BOT_SWITCH_RUN_STATUS_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                commandId: "cmd-1",
                threadId: "thread-1",
                expectedEpoch: 2,
                switchId: "switch-1",
              },
            ],
            [
              Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                commandId: "cmd-1",
                runId: "run-1",
                threadId: "thread-1",
                expectedEpoch: 2,
                switchId: "switch-1",
                reason: "stop",
              },
            ],
            [
              Home.BOT_SWITCH_COMMIT_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedEpoch: 3,
                snapshotDigest: "a".repeat(64),
              },
            ],
            [
              Home.BOT_SWITCH_ABORT_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedNewEpoch: 3,
                snapshotDigest: "a".repeat(64),
              },
            ],
            [
              Home.BOT_SWITCH_RENEW_LEASE_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedNewEpoch: 3,
                snapshotDigest: "a".repeat(64),
              },
            ],
            [
              Home.BOT_SWITCH_CONFIRM_COORDINATOR_PATH,
              {
                targetMachineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedEpoch: 2,
              },
            ],
            [
              Home.BOT_SWITCH_DEMOTE_SCHEDULES_PATH,
              {
                machineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedEpoch: 2,
              },
            ],
            [
              Home.BOT_SWITCH_RESTORE_SCHEDULES_PATH,
              {
                machineId: "machine-A",
                botId: "bot-guard",
                switchId: "switch-1",
                expectedEpoch: 2,
              },
            ],
          ];
          for (const [route, body] of readOnlyCases) {
            const response = yield* post(route, body, readOnly.token);
            assert.equal(response.status, 403, `${route} must refuse a read-only link`);
            assert.equal(response.body["error"], "insufficient_scope");
          }
          const probe = yield* post(
            Home.BOT_SWITCH_PROBE_PATH,
            { targetMachineId: "machine-A", botId: "bot-guard", sourceEpoch: 2 },
            readOnly.token,
          );
          assert.equal(probe.status, 200);
          const untouched = yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const files = yield* sql<{ readonly path: string; readonly content: string }>`
                  SELECT path, content FROM bot_home_files WHERE bot_id = 'bot-guard'
                `;
                const coordinator = yield* sql<{
                  readonly active_machine_id: string;
                  readonly status: string;
                  readonly active_epoch: number;
                }>`
                  SELECT active_machine_id, status, active_epoch
                  FROM bot_coordinator_state WHERE bot_id = 'bot-guard'
                `;
                const bots = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM bots
                `;
                return { files, coordinator, bots: Number(bots[0]?.count ?? 0) };
              }),
            ),
          );
          assert.deepEqual(untouched.files, [{ path: "SOUL.md", content: "# Original\n" }]);
          assert.equal(untouched.coordinator[0]?.active_machine_id, "machine-H");
          assert.equal(untouched.coordinator[0]?.status, "active");
          assert.equal(untouched.coordinator[0]?.active_epoch, 2);
          assert.equal(untouched.bots, 2);
          assert.isFalse(yield* fs.exists(path.join(stateDir, "snapshots")));

          const nowMs = yield* Clock.currentTimeMillis;
          const revokeBody = {
            machineId: "machine-A",
            botId: "bot-revoke",
            supersededByEpoch: 3,
            switchId: "switch-2",
          };
          const requestFor = (overrides: Record<string, unknown> = {}) => ({
            v: 2,
            purpose: "revoke",
            issuer: "machine-H",
            targetMachineId: "machine-A",
            botId: "bot-revoke",
            epoch: 3,
            switchId: "switch-2",
            expiresAt: nowMs + 60_000,
            ...overrides,
          });
          // An old peer that still sends a signed grant gets a specific version-mismatch message.
          const legacy = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            { ...revokeBody, grant: "cGF5bG9hZA.c2lnbmF0dXJl" },
            operate.token,
          );
          assert.equal(legacy.status, 409);
          assert.equal(legacy.body["error"], "protocol_version_mismatch");
          assert.match(String(legacy.body["message"]), /Update both machines/);
          const wrongVersion = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            { ...revokeBody, request: requestFor({ v: 1 }) },
            operate.token,
          );
          assert.equal(wrongVersion.status, 409);
          assert.equal(wrongVersion.body["error"], "protocol_version_mismatch");
          assert.match(String(wrongVersion.body["message"]), /protocol v2/);
          const missing = yield* post(Home.BOT_SWITCH_REVOKE_PATH, revokeBody, operate.token);
          assert.equal(missing.status, 400);
          assert.equal(missing.body["error"], "invalid_request");
          const wrongIssuer = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            { ...revokeBody, request: requestFor({ issuer: "machine-OTHER" }) },
            operate.token,
          );
          assert.equal(wrongIssuer.status, 403);
          assert.equal(wrongIssuer.body["error"], "issuer_mismatch");
          assert.match(String(wrongIssuer.body["message"]), /environment id changed/);
          const expired = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            { ...revokeBody, request: requestFor({ expiresAt: nowMs - 1_000 }) },
            operate.token,
          );
          assert.equal(expired.status, 403);
          assert.equal(expired.body["error"], "request_expired");
          for (const [label, override] of [
            ["botId", { botId: "bot-guard" }],
            ["purpose", { purpose: "execute-turn" }],
            ["epoch", { epoch: 4 }],
            ["switchId", { switchId: "switch-other" }],
          ] as const) {
            const mismatch = yield* post(
              Home.BOT_SWITCH_REVOKE_PATH,
              { ...revokeBody, request: requestFor(override) },
              operate.token,
            );
            assert.equal(mismatch.status, 403, label);
            assert.equal(mismatch.body["error"], "request_scope_mismatch", label);
          }
          const stillActive = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly active_machine_id: string; readonly status: string }>`
                SELECT active_machine_id, status FROM bot_coordinator_state
                WHERE bot_id = 'bot-revoke'
              `,
            ),
          );
          assert.equal(stillActive[0]?.active_machine_id, "machine-A");
          assert.equal(stillActive[0]?.status, "active");

          // An unsigned request whose issuer equals the session's penv is accepted.
          const revoked = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            { ...revokeBody, request: requestFor() },
            operate.token,
          );
          assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
          assert.deepEqual(revoked.body, { revoked: true, enforcedLocally: true });
          const afterRevoke = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly active_machine_id: string;
                  readonly status: string;
                  readonly active_epoch: number;
                }>`
                SELECT active_machine_id, status, active_epoch FROM bot_coordinator_state
                WHERE bot_id = 'bot-revoke'
              `,
            ),
          );
          assert.equal(afterRevoke[0]?.active_machine_id, "revoked-superseded");
          assert.equal(afterRevoke[0]?.status, "recovering");
          assert.equal(Number(afterRevoke[0]?.active_epoch), 3);

          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                INSERT INTO bots (bot_id, name, created_at, updated_at, status, active_epoch)
                VALUES (
                  'bot-foreign', 'Foreign', '2026-01-01T00:00:00.000Z',
                  '2026-01-01T00:00:00.000Z', 'active', 3
                )
              `;
                yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  active_switch_id, home_machine_id
                ) VALUES (
                  'bot-foreign', 'machine-A', 3, 'active', NULL, '2026-01-01T00:00:00.000Z',
                  'switch-3', 'machine-OTHER'
                )
              `;
              }),
            ),
          );
          const foreignRevoke = yield* post(
            Home.BOT_SWITCH_REVOKE_PATH,
            {
              machineId: "machine-A",
              botId: "bot-foreign",
              supersededByEpoch: 4,
              switchId: "switch-3",
              request: requestFor({ botId: "bot-foreign", epoch: 4, switchId: "switch-3" }),
            },
            operate.token,
          );
          assert.equal(foreignRevoke.status, 403);
          assert.equal(foreignRevoke.body["error"], "home_authority_mismatch");
          const foreignState = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly active_machine_id: string;
                  readonly status: string;
                  readonly active_epoch: number;
                }>`
              SELECT active_machine_id, status, active_epoch FROM bot_coordinator_state
              WHERE bot_id = 'bot-foreign'
            `,
            ),
          );
          assert.equal(foreignState[0]?.active_machine_id, "machine-A");
          assert.equal(foreignState[0]?.status, "active");
          assert.equal(Number(foreignState[0]?.active_epoch), 3);

          // The two run-scoped routes reject every envelope a linked peer could improvise.
          const runBody = (extra: Record<string, unknown> = {}) => ({
            targetMachineId: "machine-A",
            botId: "bot-guard",
            commandId: "cmd-run",
            threadId: "thread-run",
            expectedEpoch: 2,
            switchId: "switch-1",
            runId: "run-scoped",
            ...extra,
          });
          const runRequestFor = (overrides: Record<string, unknown> = {}) => ({
            v: 2,
            purpose: "run-status",
            issuer: "machine-H",
            targetMachineId: "machine-A",
            botId: "bot-guard",
            epoch: 2,
            switchId: "switch-1",
            expiresAt: nowMs + 60_000,
            commandId: "cmd-run",
            threadId: "thread-run",
            runId: "run-scoped",
            ...overrides,
          });
          for (const route of [
            Home.BOT_SWITCH_RUN_STATUS_PATH,
            Home.BOT_SWITCH_INTERRUPT_RUN_PATH,
          ] as const) {
            // No envelope: a bare payload is never enough authority.
            const bare = yield* post(route, runBody(), operate.token);
            assert.equal(bare.status, 400, route);
            assert.equal(bare.body["error"], "invalid_request", route);
            // A v1 signed grant is a protocol mismatch with a specific message.
            const grant = yield* post(
              route,
              { ...runBody(), grant: "cGF5bG9hZA.c2lnbmF0dXJl" },
              operate.token,
            );
            assert.equal(grant.status, 409, route);
            assert.equal(grant.body["error"], "protocol_version_mismatch", route);
            const v1 = yield* post(
              route,
              { ...runBody(), request: runRequestFor({ v: 1 }) },
              operate.token,
            );
            assert.equal(v1.status, 409, route);
            assert.equal(v1.body["error"], "protocol_version_mismatch", route);
            // Origin must be the link session's own `penv`.
            const issuer = yield* post(
              route,
              { ...runBody(), request: runRequestFor({ issuer: "machine-OTHER" }) },
              operate.token,
            );
            assert.equal(issuer.status, 403, route);
            assert.equal(issuer.body["error"], "issuer_mismatch", route);
            const expired = yield* post(
              route,
              { ...runBody(), request: runRequestFor({ expiresAt: nowMs - 1_000 }) },
              operate.token,
            );
            assert.equal(expired.status, 403, route);
            assert.equal(expired.body["error"], "request_expired", route);
            // A home-write envelope replayed here, and this route's envelope at the other route.
            const wrongPurpose = yield* post(
              route,
              { ...runBody(), request: runRequestFor({ purpose: "home-write" }) },
              operate.token,
            );
            assert.equal(wrongPurpose.status, 403, route);
            assert.equal(wrongPurpose.body["error"], "request_scope_mismatch", route);
            for (const [label, override] of [
              ["threadId", { threadId: "thread-other" }],
              ["runId", { runId: "run-other" }],
              ["commandId", { commandId: "cmd-other" }],
              ["epoch", { epoch: 3 }],
            ] as const) {
              const mismatch = yield* post(
                route,
                { ...runBody(), request: runRequestFor(override) },
                operate.token,
              );
              assert.equal(mismatch.status, 403, `${route} ${label}`);
              assert.equal(mismatch.body["error"], "request_scope_mismatch", `${route} ${label}`);
            }
            // Nothing reached a handler on any of the refused paths.
            const untouchedThreads = yield* db.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_thread_control
                  `,
              ),
            );
            assert.equal(Number(untouchedThreads[0]?.count ?? 0), 0);
          }
        }).pipe(Effect.ensuring(Effect.promise(() => dispose())));
      }),
    ),
);

it.effect(
  "home-mcp and ensure-chat routes fail closed, validate payloads, and map peer errors",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(env.root, "peer-home-mcp-state");
        const nowMs = yield* Clock.currentTimeMillis;
        const probe = () =>
          Effect.succeed({
            modelAvailable: true,
            repoMapped: true,
            availableTools: [],
            authValid: true,
          });
        const peerB = {
          sessionId: "peer-b",
          label: "machine-B",
          peerEnvironmentId: "machine-B",
        };
        const peerH = {
          sessionId: "peer-h",
          label: "machine-H",
          peerEnvironmentId: "machine-H",
        };
        const homeMcpVerified = {
          purpose: "home-mcp" as const,
          switchId: "switch-1",
          issuer: "machine-B",
          expiresAt: nowMs + 60_000,
          epoch: 2,
        };
        const ensureChatVerified = {
          purpose: "ensure-chat" as const,
          switchId: "switch-1",
          issuer: "machine-H",
          expiresAt: nowMs + 60_000,
          epoch: 2,
        };
        const homeMcpBody = (overrides: Record<string, unknown> = {}) => ({
          targetMachineId: "machine-H",
          botId: "bot-mcp",
          epoch: 2,
          switchId: "switch-1",
          operation: "item.list",
          mode: "read",
          roleKind: "conversation",
          sessionMode: "look_around",
          bindingId: "binding-1",
          environmentId: "machine-B",
          threadId: "thread-1",
          callerNamespace: "bot:bot-mcp",
          payload: { status: "active" },
          ...overrides,
        });
        const ensureChatBody = (overrides: Record<string, unknown> = {}) => ({
          targetMachineId: "machine-B",
          botId: "bot-mcp",
          chatId: "chat-1",
          chatKind: "home",
          title: null,
          metadata: { source: "moved" },
          generation: 2,
          runtimeMode: "default",
          interactionMode: "default",
          expectedEpoch: 2,
          switchId: "switch-1",
          ...overrides,
        });

        const unconfiguredHome = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-H",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
        });
        const homeUnconfigured = yield* unconfiguredHome({
          method: "POST",
          path: Home.BOT_SWITCH_HOME_MCP_PATH,
          headers: {},
          body: JSON.stringify(homeMcpBody()),
          authenticatedPeer: peerB,
          verifiedRequest: homeMcpVerified,
        });
        assert.equal(homeUnconfigured.status, 501);
        assert.deepStrictEqual(homeUnconfigured.body, {
          error: "home_mcp_handler_not_configured",
        });

        const unconfiguredExecutor = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
        });
        const chatUnconfigured = yield* unconfiguredExecutor({
          method: "POST",
          path: Home.BOT_SWITCH_ENSURE_CHAT_PATH,
          headers: {},
          body: JSON.stringify(ensureChatBody()),
          authenticatedPeer: peerH,
          verifiedRequest: ensureChatVerified,
        });
        assert.equal(chatUnconfigured.status, 501);
        assert.deepStrictEqual(chatUnconfigured.body, {
          error: "ensure_chat_handler_not_configured",
        });

        const mcpCalls: Array<Home.BotSwitchPeerHomeMcpInput> = [];
        const homeHandler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-H",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          executeHomeMcp: (input) =>
            Effect.sync(() => {
              mcpCalls.push(input);
              return { ok: true as const, result: { items: [{ itemId: "item-1" }] } };
            }),
        });
        const postHomeMcp = (
          body: unknown,
          options: {
            readonly peer?: Home.BotSwitchAuthenticatedPeer | undefined;
            readonly verified?:
              | NonNullable<Home.BotSwitchPeerHttpRequest["verifiedRequest"]>
              | undefined;
            readonly rawBody?: string;
          } = {},
        ) =>
          homeHandler({
            method: "POST",
            path: Home.BOT_SWITCH_HOME_MCP_PATH,
            headers: {},
            body: options.rawBody ?? JSON.stringify(body),
            ...(options.peer === undefined ? {} : { authenticatedPeer: options.peer }),
            ...(options.verified === undefined ? {} : { verifiedRequest: options.verified }),
          });

        const malformed = yield* postHomeMcp(undefined, {
          rawBody: "{not json",
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(malformed.status, 400);
        assert.equal((malformed.body as { readonly error: string }).error, "invalid_request");

        const badOperation = yield* postHomeMcp(homeMcpBody({ operation: "not.an.operation" }), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(badOperation.status, 400);
        assert.equal((badOperation.body as { readonly error: string }).error, "invalid_request");

        const wrongMachine = yield* postHomeMcp(homeMcpBody({ targetMachineId: "machine-OTHER" }), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(wrongMachine.status, 409);
        assert.equal((wrongMachine.body as { readonly error: string }).error, "wrong_machine");

        const unsafeBot = yield* postHomeMcp(homeMcpBody({ botId: "../escape" }), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(unsafeBot.status, 400);
        assert.equal((unsafeBot.body as { readonly error: string }).error, "invalid_bot_id");

        const invalidEpoch = yield* postHomeMcp(homeMcpBody({ epoch: 0 }), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(invalidEpoch.status, 400);
        assert.equal((invalidEpoch.body as { readonly error: string }).error, "invalid_epoch");

        const invalidThread = yield* postHomeMcp(homeMcpBody({ threadId: "../thread" }), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(invalidThread.status, 400);
        assert.equal((invalidThread.body as { readonly error: string }).error, "invalid_thread_id");

        const noIdentity = yield* postHomeMcp(homeMcpBody(), {
          peer: { sessionId: "peer-b", label: "machine-B" },
          verified: homeMcpVerified,
        });
        assert.equal(noIdentity.status, 403);
        assert.equal(
          (noIdentity.body as { readonly error: string }).error,
          "peer_identity_required",
        );

        const noVerified = yield* postHomeMcp(homeMcpBody(), { peer: peerB });
        assert.equal(noVerified.status, 403);
        assert.equal((noVerified.body as { readonly error: string }).error, "request_invalid");

        const wrongPurpose = yield* postHomeMcp(homeMcpBody(), {
          peer: peerB,
          verified: { ...homeMcpVerified, purpose: "execute-turn" },
        });
        assert.equal(wrongPurpose.status, 403);
        assert.equal((wrongPurpose.body as { readonly error: string }).error, "request_invalid");

        for (const override of [
          { epoch: 3 },
          { switchId: "switch-other" },
          { issuer: "machine-OTHER" },
        ]) {
          const mismatch = yield* postHomeMcp(homeMcpBody(), {
            peer: peerB,
            verified: { ...homeMcpVerified, ...override },
          });
          assert.equal(mismatch.status, 403, JSON.stringify(override));
          assert.equal(
            (mismatch.body as { readonly error: string }).error,
            "request_invalid",
            JSON.stringify(override),
          );
        }

        const oversized = yield* postHomeMcp(
          homeMcpBody({
            payload: { content: "x".repeat(Home.BOT_SWITCH_MAX_HOME_MCP_PAYLOAD_CHARS + 1) },
          }),
          { peer: peerB, verified: homeMcpVerified },
        );
        assert.equal(oversized.status, 413);
        assert.equal((oversized.body as { readonly error: string }).error, "payload_too_large");

        const happy = yield* postHomeMcp(homeMcpBody(), {
          peer: peerB,
          verified: homeMcpVerified,
        });
        assert.equal(happy.status, 200);
        assert.deepStrictEqual(happy.body, {
          ok: true,
          result: { items: [{ itemId: "item-1" }] },
        });
        assert.lengthOf(mcpCalls, 1);
        assert.deepStrictEqual(mcpCalls[0], {
          botId: "bot-mcp",
          operation: "item.list",
          mode: "read",
          roleKind: "conversation",
          sessionMode: "look_around",
          bindingId: "binding-1",
          environmentId: "machine-B",
          threadId: "thread-1",
          epoch: 2,
          switchId: "switch-1",
          callerNamespace: "bot:bot-mcp",
          payload: { status: "active" },
        });

        const failingHome = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-H",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          executeHomeMcp: () =>
            Effect.fail(
              new Home.BotSwitchPeerError({
                machineId: "machine-B",
                operation: "executeHomeMcp",
                reason: "coordinator epoch is stale",
                code: "epoch_stale",
              }),
            ),
        });
        const mappedError = yield* failingHome({
          method: "POST",
          path: Home.BOT_SWITCH_HOME_MCP_PATH,
          headers: {},
          body: JSON.stringify(homeMcpBody()),
          authenticatedPeer: peerB,
          verifiedRequest: homeMcpVerified,
        });
        assert.equal(mappedError.status, 409);
        assert.equal((mappedError.body as { readonly error: string }).error, "epoch_stale");

        for (const [code, status] of [
          ["not_home", 403],
          ["authority_rejected", 409],
        ] as const) {
          const failingCodeHome = Home.createBotSwitchPeerHttpHandler({
            machineId: "machine-H",
            snapshotTarget: { stateDir },
            probeLocalCapabilities: probe,
            executeHomeMcp: () =>
              Effect.fail(
                new Home.BotSwitchPeerError({
                  machineId: "machine-B",
                  operation: "executeHomeMcp",
                  reason: `home refused ${code}`,
                  code,
                }),
              ),
          });
          const mappedCode = yield* failingCodeHome({
            method: "POST",
            path: Home.BOT_SWITCH_HOME_MCP_PATH,
            headers: {},
            body: JSON.stringify(homeMcpBody()),
            authenticatedPeer: peerB,
            verifiedRequest: homeMcpVerified,
          });
          assert.equal(mappedCode.status, status, code);
          assert.equal((mappedCode.body as { readonly error: string }).error, code);
          assert.equal((mappedCode.body as { readonly code: string }).code, code);
        }

        const chatCalls: Array<Home.BotSwitchPeerEnsureChatInput> = [];
        const chatHandler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          ensureLocalChat: (input) =>
            Effect.sync(() => {
              chatCalls.push(input);
              return {
                chatId: input.chatId,
                environmentId: "machine-B",
                threadId: "thread-2",
                generation: input.generation,
              };
            }),
        });
        const postEnsureChat = (
          body: unknown,
          options: {
            readonly peer?: Home.BotSwitchAuthenticatedPeer | undefined;
            readonly verified?:
              | NonNullable<Home.BotSwitchPeerHttpRequest["verifiedRequest"]>
              | undefined;
            readonly rawBody?: string;
          } = {},
        ) =>
          chatHandler({
            method: "POST",
            path: Home.BOT_SWITCH_ENSURE_CHAT_PATH,
            headers: {},
            body: options.rawBody ?? JSON.stringify(body),
            ...(options.peer === undefined ? {} : { authenticatedPeer: options.peer }),
            ...(options.verified === undefined ? {} : { verifiedRequest: options.verified }),
          });

        const chatMalformed = yield* postEnsureChat(undefined, {
          rawBody: "not json",
          peer: peerH,
          verified: ensureChatVerified,
        });
        assert.equal(chatMalformed.status, 400);
        assert.equal((chatMalformed.body as { readonly error: string }).error, "invalid_request");

        const chatWrongMachine = yield* postEnsureChat(
          ensureChatBody({ targetMachineId: "machine-OTHER" }),
          { peer: peerH, verified: ensureChatVerified },
        );
        assert.equal(chatWrongMachine.status, 409);
        assert.equal((chatWrongMachine.body as { readonly error: string }).error, "wrong_machine");

        const chatInvalidId = yield* postEnsureChat(ensureChatBody({ chatId: "../chat" }), {
          peer: peerH,
          verified: ensureChatVerified,
        });
        assert.equal(chatInvalidId.status, 400);
        assert.equal((chatInvalidId.body as { readonly error: string }).error, "invalid_chat_id");

        const chatInvalidGeneration = yield* postEnsureChat(ensureChatBody({ generation: -1 }), {
          peer: peerH,
          verified: ensureChatVerified,
        });
        assert.equal(chatInvalidGeneration.status, 400);
        assert.equal(
          (chatInvalidGeneration.body as { readonly error: string }).error,
          "invalid_generation",
        );

        const chatInvalidTitle = yield* postEnsureChat(
          ensureChatBody({
            title: "x".repeat(Home.BOT_SWITCH_MAX_ENSURE_CHAT_TITLE_CHARS + 1),
          }),
          { peer: peerH, verified: ensureChatVerified },
        );
        assert.equal(chatInvalidTitle.status, 400);
        assert.equal((chatInvalidTitle.body as { readonly error: string }).error, "invalid_title");

        const chatOversizedMetadata = yield* postEnsureChat(
          ensureChatBody({
            metadata: {
              content: "x".repeat(Home.BOT_SWITCH_MAX_ENSURE_CHAT_METADATA_CHARS + 1),
            },
          }),
          { peer: peerH, verified: ensureChatVerified },
        );
        assert.equal(chatOversizedMetadata.status, 413);
        assert.equal(
          (chatOversizedMetadata.body as { readonly error: string }).error,
          "metadata_too_large",
        );

        const chatNoVerified = yield* postEnsureChat(ensureChatBody(), { peer: peerH });
        assert.equal(chatNoVerified.status, 403);
        assert.equal((chatNoVerified.body as { readonly error: string }).error, "request_invalid");

        const chatScopeMismatch = yield* postEnsureChat(ensureChatBody(), {
          peer: peerH,
          verified: { ...ensureChatVerified, epoch: 3 },
        });
        assert.equal(chatScopeMismatch.status, 403);
        assert.equal(
          (chatScopeMismatch.body as { readonly error: string }).error,
          "request_invalid",
        );

        const chatHappy = yield* postEnsureChat(ensureChatBody(), {
          peer: peerH,
          verified: ensureChatVerified,
        });
        assert.equal(chatHappy.status, 200);
        assert.deepStrictEqual(chatHappy.body, {
          chatId: "chat-1",
          environmentId: "machine-B",
          threadId: "thread-2",
          generation: 2,
        });
        assert.lengthOf(chatCalls, 1);
        assert.deepStrictEqual(chatCalls[0], {
          botId: "bot-mcp",
          chatId: "chat-1",
          chatKind: "home",
          title: null,
          metadata: { source: "moved" },
          generation: 2,
          runtimeMode: "default",
          interactionMode: "default",
          expectedEpoch: 2,
          switchId: "switch-1",
        });

        const failingChat = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          ensureLocalChat: () =>
            Effect.fail(
              new Home.BotSwitchPeerError({
                machineId: "machine-H",
                operation: "ensureLocalChat",
                reason: "bot is homed on another machine",
                code: "home_authority_mismatch",
              }),
            ),
        });
        const mappedChatError = yield* failingChat({
          method: "POST",
          path: Home.BOT_SWITCH_ENSURE_CHAT_PATH,
          headers: {},
          body: JSON.stringify(ensureChatBody()),
          authenticatedPeer: peerH,
          verifiedRequest: ensureChatVerified,
        });
        assert.equal(mappedChatError.status, 403);
        assert.equal(
          (mappedChatError.body as { readonly error: string }).error,
          "home_authority_mismatch",
        );
      }),
    ),
);

const decodeHomeMcpOperation = Schema.decodeEffect(Home.BotHomeMcpOperationSchema);

it.effect("accepts room operations on the trusted Home MCP operation schema", () =>
  Effect.gen(function* () {
    for (const operation of Home.BOT_HOME_ROOM_MCP_OPERATIONS) {
      const decoded = yield* decodeHomeMcpOperation(operation);
      assert.equal(decoded, operation);
    }
    assert.deepEqual(
      [...Home.BOT_HOME_ROOM_MCP_OPERATIONS],
      ["room.list", "room.read", "room.post"],
    );
  }),
);
