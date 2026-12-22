import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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

it.effect(
  "peer handler fails closed on an empty token, accepts mixed-case headers, and bounds bundle sizes",
  () =>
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
        const probeRequest = (headers: Record<string, string>) => ({
          method: "POST",
          path: Home.BOT_SWITCH_PROBE_PATH,
          headers,
          body: JSON.stringify({ targetMachineId: "machine-B", botId: "bot-1", sourceEpoch: 1 }),
        });

        const closedHandler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          authToken: "",
        });
        for (const headers of [
          {},
          { authorization: "Bearer " },
          { authorization: "" },
          { "x-bot-switch-token": "" },
          { authorization: "Bearer anything" },
        ]) {
          const answer = yield* closedHandler(probeRequest(headers));
          assert.equal(answer.status, 401, `empty configured token must never admit ${headers}`);
        }

        const token = "s3cret-peer-token";
        const handler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-B",
          snapshotTarget: { stateDir },
          probeLocalCapabilities: probe,
          authToken: token,
        });
        const wrongToken = yield* handler(
          probeRequest({ authorization: "Bearer s3cret-peer-tokeX" }),
        );
        assert.equal(wrongToken.status, 401);
        const missingToken = yield* handler(probeRequest({}));
        assert.equal(missingToken.status, 401);
        const mixedCaseAuthorization = yield* handler(
          probeRequest({ Authorization: `Bearer ${token}` }),
        );
        assert.equal(mixedCaseAuthorization.status, 200);
        const mixedCaseHeaderToken = yield* handler(probeRequest({ "X-Bot-Switch-Token": token }));
        assert.equal(mixedCaseHeaderToken.status, 200);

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
          headers: { authorization: `Bearer ${token}` },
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
          headers: { "X-Bot-Switch-Token": token },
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
      }),
    ),
);
