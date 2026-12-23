import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as Home from "./BotHomeSnapshot.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";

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
  "transfer handler activates the received bot and maps a stale coordinator epoch to 409",
  () =>
    withTestEnv((env) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const botId = "bot-transfer-activate";
        const bundle = buildTransferBundle(botId);
        const stateDir = path.join(env.root, "peer-transfer-state");
        const activations: Array<Home.BotSwitchPeerActivateLocalCoordinatorInput> = [];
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
          activateLocalCoordinator: (input) =>
            Effect.sync(() => {
              activations.push(input);
            }).pipe(
              Effect.as({
                activated: true,
                homeChatId: "chat-home-1",
                homeThreadId: "thread-home-1",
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
          readonly snapshotDigest: string;
          readonly activated: boolean;
          readonly homeChatId: string;
          readonly homeThreadId: string;
        };
        assert.equal(answer.snapshotDigest, bundle.manifest.manifestDigest);
        assert.isTrue(answer.activated);
        assert.equal(answer.homeChatId, "chat-home-1");
        assert.equal(answer.homeThreadId, "thread-home-1");
        assert.lengthOf(activations, 1);
        assert.equal(activations[0]?.machineId, "machine-B");
        assert.equal(activations[0]?.botId, botId);
        assert.equal(activations[0]?.switchId, "switch-activate");
        assert.equal(activations[0]?.expectedNewEpoch, 3);
        assert.equal(activations[0]?.botProfile?.name, "Moved Bot");
        assert.equal(activations[0]?.homeChatId, "chat-home-1");
        assert.deepStrictEqual(activations[0]?.openWaits, [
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
          activateLocalCoordinator: () =>
            Effect.fail(
              new Home.BotSwitchPeerError({
                machineId: "machine-B",
                operation: "activateLocalCoordinator",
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
                memoryFiles: [{ path: "MEMORY.md", content: "# Memory\n", revision: 2 }],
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
          memoryFiles: [{ path: "MEMORY.md", content: "# Memory\n", revision: 2 }],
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
                chatId: input.chatId ?? "chat-home-1",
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

it.effect("mirror-events fences mirror writes to the proven active coordinator", () =>
  withTestEnv(() =>
    Effect.gen(function* () {
      const now = "2026-01-01T00:00:00.000Z";
      const sql = yield* SqlClient.SqlClient;
      const database = yield* BotPersistence.BotDatabase;
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: "bot-mirror", name: "Mirror" });
      const probe = () =>
        Effect.succeed({
          modelAvailable: true,
          repoMapped: true,
          availableTools: [],
          authValid: true,
        });
      const matchingPeer: Home.BotSwitchAuthenticatedPeer = {
        sessionId: "peer-session",
        label: "T3 Code · EX",
        peerEnvironmentId: "machine-EX",
      };
      const request = (
        overrides: Record<string, unknown> = {},
        peer: Home.BotSwitchAuthenticatedPeer | null = matchingPeer,
      ) => ({
        method: "POST",
        path: Home.BOT_SWITCH_MIRROR_EVENTS_PATH,
        headers: {},
        body: JSON.stringify({
          botId: "bot-mirror",
          chatId: "chat-home-1",
          sourceMachineId: "machine-EX",
          events: [
            {
              originEventId: "event-1",
              originSeq: 1,
              role: "user",
              text: "hi",
              occurredAt: now,
            },
          ],
          ...overrides,
        }),
        ...(peer === null ? {} : { authenticatedPeer: peer }),
      });

      const unconfigured = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-A",
        snapshotTarget: { stateDir: "/tmp/unused" },
        probeLocalCapabilities: probe,
      });
      const missing = yield* unconfigured(request());
      assert.equal(missing.status, 501);
      assert.equal(
        (missing.body as { readonly error: string }).error,
        "mirror_handler_not_configured",
      );

      const batches: Array<Home.BotSwitchPeerMirrorEventsInput> = [];
      const configured = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-A",
        snapshotTarget: { stateDir: "/tmp/unused" },
        probeLocalCapabilities: probe,
        ingestMirrorEvents: (input) =>
          Effect.sync(() => {
            batches.push(input);
          }).pipe(Effect.as({ accepted: 1, deduplicated: 0, cursor: 1 })),
      });
      const unsafeBot = yield* configured(request({ botId: "../escape" }));
      assert.equal(unsafeBot.status, 400);
      assert.equal((unsafeBot.body as { readonly error: string }).error, "invalid_bot_id");
      const unsafeChat = yield* configured(request({ chatId: "" }));
      assert.equal(unsafeChat.status, 400);
      assert.equal((unsafeChat.body as { readonly error: string }).error, "invalid_chat_id");
      const unsafeSource = yield* configured(request({ sourceMachineId: "../escape" }));
      assert.equal(unsafeSource.status, 400);
      assert.equal(
        (unsafeSource.body as { readonly error: string }).error,
        "invalid_source_machine_id",
      );
      const missingPeer = yield* configured(request({}, null));
      assert.equal(missingPeer.status, 409);
      assert.equal(
        (missingPeer.body as { readonly error: string }).error,
        "coordinator_not_active",
      );
      const wrongPeer = yield* configured(
        request({}, { ...matchingPeer, peerEnvironmentId: "machine-OTHER" }),
      );
      assert.equal(wrongPeer.status, 409);
      assert.equal((wrongPeer.body as { readonly error: string }).error, "coordinator_not_active");
      const crowded = yield* configured(
        request({
          events: Array.from({ length: Home.BOT_SWITCH_MAX_MIRROR_EVENTS + 1 }, (_, index) => ({
            originEventId: `event-${index}`,
            originSeq: index,
            role: "user",
            text: "x",
            occurredAt: now,
          })),
        }),
      );
      assert.equal(crowded.status, 400);
      assert.equal((crowded.body as { readonly error: string }).error, "too_many_events");
      const unsafeHomeFile = yield* configured(
        request({ homeFiles: [{ path: "../escape.md", content: "x" }] }),
      );
      assert.equal(unsafeHomeFile.status, 400);
      assert.equal((unsafeHomeFile.body as { readonly error: string }).error, "invalid_path");
      const ok = yield* configured(
        request({ homeFiles: [{ path: "MEMORY.md", content: "# Memory\n" }] }),
      );
      assert.equal(ok.status, 200);
      assert.deepStrictEqual(ok.body, { ok: true, accepted: 1, deduplicated: 0, cursor: 1 });
      assert.lengthOf(batches, 1);
      assert.equal(batches[0]?.botId, "bot-mirror");
      assert.equal(batches[0]?.chatId, "chat-home-1");
      assert.equal(batches[0]?.sourceMachineId, "machine-EX");
      assert.deepStrictEqual(batches[0]?.homeFiles, [{ path: "MEMORY.md", content: "# Memory\n" }]);

      interface MirrorScope {
        readonly chatId: string;
        readonly generation: number;
        readonly environmentId: string;
        readonly threadId: string;
        readonly events: number;
      }
      const scopes: Array<MirrorScope> = [];
      const mirror: Parameters<typeof BotSwitchPeerHttp.makeIngestMirrorEvents>[0]["mirror"] = {
        attachmentDir: "/tmp/attachments",
        ingestRemoteEvents: (input) =>
          Effect.sync(() => {
            scopes.push({
              chatId: input.chatId,
              generation: input.generation,
              environmentId: input.environmentId,
              threadId: input.threadId,
              events: input.events.length,
            });
          }).pipe(
            Effect.as({
              chatId: input.chatId,
              generation: input.generation,
              environmentId: input.environmentId,
              threadId: input.threadId,
              inserted: 2,
              duplicates: 1,
              upgraded: 0,
              storedAttachments: 0,
              cursor: Option.some({
                chatId: input.chatId,
                generation: input.generation,
                environmentId: input.environmentId,
                threadId: input.threadId,
                lastOriginSeq: 7,
                lastOriginEventId: "event-7",
                updatedAt: now,
              }),
            }),
          ),
        readChatHistory: () => Effect.succeed([]),
        readAttachmentBlob: () => Effect.succeed(new Uint8Array()),
        getCursor: () => Effect.succeedNone,
      };
      const real = Home.createBotSwitchPeerHttpHandler({
        machineId: "machine-A",
        snapshotTarget: { stateDir: "/tmp/unused" },
        probeLocalCapabilities: probe,
        ingestMirrorEvents: BotSwitchPeerHttp.makeIngestMirrorEvents({ mirror, database }),
      });
      yield* sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
        ) VALUES ('bot-mirror', 'machine-EX', 5, 'active', NULL, ${now})
      `;
      const activeRequest = request({
        epoch: 5,
        homeFiles: [{ path: "MEMORY.md", content: "# Active memory\n" }],
        events: [
          {
            originEventId: "event-1",
            originSeq: 1,
            role: "user",
            text: "hi",
            occurredAt: now,
            generation: 5,
            environmentId: "machine-EX",
            threadId: "thread-EX",
          },
        ],
      });
      const ingested = yield* real(activeRequest);
      assert.equal(ingested.status, 200);
      assert.deepStrictEqual(ingested.body, { ok: true, accepted: 2, deduplicated: 1, cursor: 7 });
      assert.deepStrictEqual(scopes, [
        {
          chatId: "chat-home-1",
          generation: 5,
          environmentId: "machine-EX",
          threadId: "thread-EX",
          events: 1,
        },
      ]);
      const homes = yield* sql<{ readonly content: string }>`
        SELECT content FROM bot_home_files WHERE bot_id = 'bot-mirror' AND path = 'MEMORY.md'
      `;
      assert.equal(homes[0]?.content, "# Active memory\n");

      const staleEpoch = yield* real({
        ...activeRequest,
        body: JSON.stringify({ ...JSON.parse(activeRequest.body), epoch: 4, homeFiles: [] }),
      });
      assert.equal(staleEpoch.status, 409);
      assert.equal((staleEpoch.body as { readonly error: string }).error, "epoch_stale");
      assert.lengthOf(scopes, 1);

      yield* sql`
        UPDATE bot_coordinator_state
        SET status = 'paused_switching'
        WHERE bot_id = 'bot-mirror'
      `;
      const paused = yield* real({
        ...activeRequest,
        body: JSON.stringify({
          ...JSON.parse(activeRequest.body),
          homeFiles: [{ path: "SOUL.md", content: "# Must not write\n" }],
        }),
      });
      assert.equal(paused.status, 409);
      assert.equal((paused.body as { readonly error: string }).error, "coordinator_not_active");
      assert.lengthOf(scopes, 1);
      const unwritten = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM bot_home_files
        WHERE bot_id = 'bot-mirror' AND path = 'SOUL.md'
      `;
      assert.equal(Number(unwritten[0]?.count), 0);

      yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = 'bot-mirror'`;
      const noRow = yield* real(activeRequest);
      assert.equal(noRow.status, 409);
      assert.equal((noRow.body as { readonly error: string }).error, "coordinator_not_active");
      assert.lengthOf(scopes, 1);

      yield* sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
        ) VALUES ('bot-mirror', 'machine-EX', 5, 'active', NULL, ${now})
      `;
      const scopeMissing = yield* real(request());
      assert.equal(scopeMissing.status, 400);
      assert.equal((scopeMissing.body as { readonly error: string }).error, "peer_error");

      yield* sql`DROP TABLE bot_coordinator_state`;
      const unreadable = yield* real(activeRequest);
      assert.equal(unreadable.status, 503);
      assert.equal(
        (unreadable.body as { readonly error: string }).error,
        "coordinator_unavailable",
      );
      assert.lengthOf(scopes, 1);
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
