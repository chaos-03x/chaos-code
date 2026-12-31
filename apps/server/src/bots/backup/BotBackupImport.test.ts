// oxlint-disable effecttsgo/node-builtin-import -- Tests create backup fixtures and inspect restored SQLite files directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotBackup from "./BotBackupService.ts";
import * as BotImport from "./BotImportService.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";

class TestFixtureError extends Schema.TaggedError<TestFixtureError>()("TestFixtureError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Test fixture operation failed: ${this.detail}`;
  }
}

const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, TestFixtureError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new TestFixtureError({
        detail: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

const sha256Bytes = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const botLayerFor = (stateDir: string) =>
  BotRepository.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const botLayerWithHomeSnapshotFor = (stateDir: string, blobDir: string) => {
  const dbPath = NodePath.join(stateDir, "bots.sqlite");
  const sqlite = NodeSqliteClient.layer({ filename: dbPath });
  return Layer.mergeAll(
    BotRepository.layer.pipe(
      Layer.provide(
        BotPersistence.layerBotDatabaseFromSqlClient({
          stateDir,
          dbPath,
          migrations: BotSchema.BOT_FULL_MIGRATIONS,
        }),
      ),
    ),
    BotHomeSnapshot.layer(blobDir),
  ).pipe(Layer.provideMerge(sqlite), Layer.provide(NodeServices.layer));
};

const botLayerWithImportSnapshotFor = (stateDir: string, blobDir: string) => {
  const dbPath = NodePath.join(stateDir, "bots.sqlite");
  const sqlite = NodeSqliteClient.layer({ filename: dbPath });
  const snapshot = BotHomeSnapshot.layer(blobDir);
  return Layer.mergeAll(
    BotRepository.layer.pipe(
      Layer.provide(
        BotPersistence.layerBotDatabaseFromSqlClient({
          stateDir,
          dbPath,
          migrations: BotSchema.BOT_FULL_MIGRATIONS,
        }),
      ),
    ),
    snapshot,
    BotImport.layer.pipe(Layer.provide(snapshot)),
  ).pipe(Layer.provideMerge(sqlite), Layer.provide(NodeServices.layer));
};

const withTempRoot = <A, E>(
  use: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | TestFixtureError | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-backup-" });
    return yield* use(root).pipe(
      Effect.ensuring(
        attempt(() => NodeFSP.rm(root, { recursive: true, force: true })).pipe(Effect.ignore),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const writeFile = (target: string, content: string | Uint8Array) =>
  attempt(async () => {
    await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
    await NodeFSP.writeFile(target, content);
  });

const seedBackup = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const stateDir = path.join(root, "state");
    const blobDir = path.join(root, "home-blobs");
    const backupDir = path.join(root, "backup");
    const blobText = "You are calm.";
    const blobBytes = new TextEncoder().encode(blobText);
    const blobSha = sha256Bytes(blobBytes);
    yield* writeFile(path.join(blobDir, "blobs", blobSha), blobBytes);
    return yield* Effect.gen(function* () {
      const db = yield* BotPersistence.BotDatabase;
      const repo = yield* BotRepository.BotRepository;
      const bot = yield* repo.createBot({ botId: "bot-1", name: "Backup Bot" });
      yield* repo.writeHomeFile({ botId: bot.botId, path: "SOUL.md", content: "You are calm." });
      yield* repo.upsertAutomation({
        botId: bot.botId,
        name: "Morning",
        schedule: "0 9 * * *",
        timeZone: "UTC",
        enabled: false,
        status: "paused",
      });
      yield* db.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
              CREATE TABLE IF NOT EXISTS bot_home_snapshot_files (
                bot_id TEXT NOT NULL,
                path TEXT NOT NULL,
                revision INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                bytes INTEGER NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (bot_id, path)
              )
            `;
            yield* sql`
              INSERT INTO bot_home_snapshot_files (bot_id, path, revision, sha256, bytes, updated_at)
              VALUES (${bot.botId}, 'SOUL.md', 1, ${blobSha}, ${blobBytes.byteLength}, '2026-01-01T00:00:00.000Z')
            `;
          }),
        ),
      );
      const manifest = yield* BotBackup.createBackup({
        sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
        blobDir,
        backupDir,
      });
      return { manifest, botId: bot.botId };
    }).pipe(
      Effect.provide(botLayerFor(stateDir)),
      Effect.map((seeded) => ({
        ...seeded,
        stateDir,
        blobDir,
        backupDir,
        blobSha,
        blobText,
      })),
    );
  });

const readFileOrNull = (target: string): Effect.Effect<string | null, never> =>
  attempt(() => NodeFSP.readFile(target)).pipe(
    Effect.map((bytes) => bytes.toString("utf8")),
    Effect.orElseSucceed(() => null),
  );

const exists = (target: string): Effect.Effect<boolean, never> =>
  attempt(() => NodeFSP.stat(target)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

interface TreeEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly size: number;
  readonly mtimeMs: number;
  readonly content: string | null;
}

const snapshotTree = (root: string) =>
  attempt(async () => {
    const entries: Array<TreeEntry> = [];
    const walk = async (directory: string, relative: string): Promise<void> => {
      const children = await NodeFSP.readdir(directory, { withFileTypes: true });
      for (const child of children.toSorted((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      )) {
        const absolute = NodePath.join(directory, child.name);
        const rel = relative.length === 0 ? child.name : `${relative}/${child.name}`;
        const stat = await NodeFSP.stat(absolute);
        if (child.isDirectory()) {
          entries.push({
            path: rel,
            kind: "directory",
            size: 0,
            mtimeMs: stat.mtimeMs,
            content: null,
          });
          await walk(absolute, rel);
        } else if (child.isFile()) {
          entries.push({
            path: rel,
            kind: "file",
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            content: await NodeFSP.readFile(absolute, "utf8"),
          });
        }
      }
    };
    await walk(root, "");
    return entries;
  });

const writeImportFixture = (sourceDir: string) =>
  Effect.gen(function* () {
    yield* writeFile(
      NodePath.join(sourceDir, "schedules.json"),
      JSON.stringify(
        [
          {
            name: "Morning",
            schedule: "0 9 * * *",
            timeZone: "America/New_York",
            enabled: true,
            description: "Daily check-in",
          },
          {
            name: "Broken TZ",
            schedule: "*/15 * * * *",
            timeZone: "Mars/Olympus",
            enabled: true,
          },
          {
            name: "Broken Schedule",
            schedule: "every other blue moon",
            timeZone: "UTC",
            enabled: true,
          },
        ],
        null,
        2,
      ),
    );
    yield* writeFile(NodePath.join(sourceDir, "SOUL.md"), "# Soul\nYou are steady.\n");
    yield* writeFile(NodePath.join(sourceDir, "MEMORY.md"), "# Memory\nOwner likes tea.\n");
    yield* writeFile(NodePath.join(sourceDir, "memory", "profile.md"), "Lives by the sea.\n");
    yield* writeFile(NodePath.join(sourceDir, "skills", "review", "SKILL.md"), "# Review skill\n");
    yield* writeFile(NodePath.join(sourceDir, "skills", "review", "notes.txt"), "auxiliary\n");
    yield* writeFile(NodePath.join(sourceDir, "chats", "home.json"), '{"message":"chat history"}');
    yield* writeFile(NodePath.join(sourceDir, "history", "2026-01.md"), "old history\n");
    yield* writeFile(NodePath.join(sourceDir, "models.json"), '{"model":"old-model"}');
    yield* writeFile(NodePath.join(sourceDir, "settings.json"), '{"temperature":0.2}');
    yield* writeFile(NodePath.join(sourceDir, ".env"), "API_KEY=sk-live-secret-value\n");
    yield* writeFile(
      NodePath.join(sourceDir, "memory", "my-token.md"),
      "token=secret-token-value\n",
    );
    yield* writeFile(NodePath.join(sourceDir, "credentials.json"), '{"password":"nope"}');
    yield* writeFile(NodePath.join(sourceDir, "auth.json"), '{"session":"cookie"}');
    yield* writeFile(NodePath.join(sourceDir, "random-notes.txt"), "unsupported\n");
  });

it.effect(
  "creates a consistent backup, verifies it, and cleanly restores rows and blobs to a new path",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const seeded = yield* seedBackup(root);
        const verification = yield* BotBackup.verifyBackup(seeded.backupDir);
        assert.equal(verification.manifest.manifestVersion, 1);
        assert.equal(verification.manifest.db.schemaVersion, 13);
        assert.equal(verification.manifest.blobs.length, 1);
        assert.equal(verification.manifest.blobs[0]?.sha256, seeded.blobSha);

        const restoredStateDir = path.join(root, "restore-state");
        const restoredDb = path.join(restoredStateDir, "bots.sqlite");
        const restoredBlobs = path.join(restoredStateDir, "home-blobs");
        const restored = yield* BotBackup.restoreBackup({
          backupDir: seeded.backupDir,
          targetDbPath: restoredDb,
          targetBlobDir: restoredBlobs,
        });
        assert.isNull(restored.prevDbPath);
        assert.isNull(restored.prevBlobDir);
        assert.equal(restored.restoredBlobs, 1);
        assert.equal(
          yield* readFileOrNull(path.join(restoredBlobs, "blobs", seeded.blobSha)),
          seeded.blobText,
        );

        const rows = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const bot = yield* repo.getBot("bot-1");
          const soul = yield* repo.readHomeFile("bot-1", "SOUL.md");
          const automations = yield* repo.listAutomations("bot-1");
          return { bot, soul, automations };
        }).pipe(Effect.provide(botLayerFor(restoredStateDir)));
        assert.equal(rows.bot.name, "Backup Bot");
        assert.equal(rows.soul.content, "You are calm.");
        assert.equal(rows.automations.length, 1);
        assert.equal(rows.automations[0]?.name, "Morning");
        assert.equal(rows.automations[0]?.timeZone, "UTC");
        assert.isFalse(rows.automations[0]?.enabled ?? true);
      }),
    ),
);

it.effect(
  "failed second backup leaves staged cleanup and the previous published backup verifiable and restorable",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const seeded = yield* seedBackup(root);
        const before = yield* BotBackup.verifyBackup(seeded.backupDir);
        assert.isTrue(yield* exists(path.join(seeded.backupDir, "current.json")));

        const sourceDbPath = path.join(seeded.stateDir, "bots.sqlite");
        yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.writeHomeFile({
            botId: seeded.botId,
            path: "SOUL.md",
            content: "mutated after backup 1",
          });
        }).pipe(Effect.provide(botLayerFor(seeded.stateDir)));
        yield* attempt(() => NodeFSP.rm(path.join(seeded.blobDir, "blobs", seeded.blobSha)));

        const failed = yield* Effect.flip(
          BotBackup.createBackup({
            sourceDbPath,
            blobDir: seeded.blobDir,
            backupDir: seeded.backupDir,
          }),
        );
        assert.equal(failed._tag, "BotBackupError");

        const after = yield* BotBackup.verifyBackup(seeded.backupDir);
        assert.equal(after.manifest.manifestDigest, before.manifest.manifestDigest);
        assert.equal(after.manifest.createdAt, seeded.manifest.createdAt);
        assert.equal(after.manifest.db.sha256, seeded.manifest.db.sha256);
        const backupEntries = yield* attempt(() => NodeFSP.readdir(seeded.backupDir));
        assert.isFalse(backupEntries.some((entry) => entry.startsWith(".backup-staging-")));

        const restoredStateDir = path.join(root, "restore-after-failed-backup");
        const restoredDb = path.join(restoredStateDir, "bots.sqlite");
        const restoredBlobs = path.join(restoredStateDir, "home-blobs");
        const restored = yield* BotBackup.restoreBackup({
          backupDir: seeded.backupDir,
          targetDbPath: restoredDb,
          targetBlobDir: restoredBlobs,
        });
        assert.equal(restored.manifest.manifestDigest, before.manifest.manifestDigest);
        assert.equal(restored.restoredBlobs, 1);
        assert.equal(
          yield* readFileOrNull(path.join(restoredBlobs, "blobs", seeded.blobSha)),
          seeded.blobText,
        );
        const soul = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          return yield* repo.readHomeFile(seeded.botId, "SOUL.md");
        }).pipe(Effect.provide(botLayerFor(restoredStateDir)));
        assert.equal(soul.content, "You are calm.");
        assert.equal(soul.revision, 1);
      }),
    ),
);

it.effect("verified legacy flat backup directories remain readable and restorable", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const seeded = yield* seedBackup(root);
      const verification = yield* BotBackup.verifyBackup(seeded.backupDir);
      const contentDir = NodePath.dirname(verification.dbPath);
      const flatBackup = path.join(root, "flat-backup");
      yield* attempt(() => NodeFSP.cp(contentDir, flatBackup, { recursive: true }));
      assert.isFalse(yield* exists(path.join(flatBackup, "current.json")));
      const flatVerification = yield* BotBackup.verifyBackup(flatBackup);
      assert.equal(flatVerification.manifest.manifestDigest, seeded.manifest.manifestDigest);
      const restoredDb = path.join(root, "flat-restore", "bots.sqlite");
      const restoredBlobs = path.join(root, "flat-restore", "home-blobs");
      const restored = yield* BotBackup.restoreBackup({
        backupDir: flatBackup,
        targetDbPath: restoredDb,
        targetBlobDir: restoredBlobs,
      });
      assert.equal(restored.manifest.manifestDigest, seeded.manifest.manifestDigest);
      assert.equal(
        yield* readFileOrNull(path.join(restoredBlobs, "blobs", seeded.blobSha)),
        seeded.blobText,
      );
    }),
  ),
);

it.effect(
  "refuses restore when a blob is missing or the DB digest is tampered and leaves existing target intact",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const seeded = yield* seedBackup(root);
        const liveDir = path.join(root, "live");
        const targetDbPath = path.join(liveDir, "bots.sqlite");
        const targetBlobDir = path.join(liveDir, "home-blobs");
        const existingDbText = "existing-target-db-sentinel";
        const existingBlobBytes = new TextEncoder().encode("existing-old-blob");
        const existingBlobSha = sha256Bytes(existingBlobBytes);
        yield* writeFile(targetDbPath, existingDbText);
        yield* writeFile(path.join(targetBlobDir, "blobs", existingBlobSha), existingBlobBytes);

        const missingBlobBackup = path.join(root, "backup-missing-blob");
        yield* attempt(() => NodeFSP.cp(seeded.backupDir, missingBlobBackup, { recursive: true }));
        const missingVerification = yield* BotBackup.verifyBackup(missingBlobBackup);
        yield* attempt(() =>
          NodeFSP.rm(
            path.join(NodePath.dirname(missingVerification.dbPath), "blobs", seeded.blobSha),
          ),
        );
        const missingErr = yield* Effect.flip(
          BotBackup.restoreBackup({
            backupDir: missingBlobBackup,
            targetDbPath,
            targetBlobDir,
          }),
        );
        assert.equal(missingErr._tag, "BotBackupError");
        assert.include(missingErr.message.toLowerCase(), "blob");
        assert.equal(yield* readFileOrNull(targetDbPath), existingDbText);
        assert.equal(
          yield* readFileOrNull(path.join(targetBlobDir, "blobs", existingBlobSha)),
          "existing-old-blob",
        );
        assert.isFalse(yield* exists(`${targetDbPath}.prev`));
        assert.isFalse(yield* exists(`${targetBlobDir}.prev`));

        const tamperedDbBackup = path.join(root, "backup-tampered-db");
        yield* attempt(() => NodeFSP.cp(seeded.backupDir, tamperedDbBackup, { recursive: true }));
        const tamperedVerification = yield* BotBackup.verifyBackup(tamperedDbBackup);
        const tamperedDbPath = tamperedVerification.dbPath;
        const originalDbBytes = yield* attempt(() => NodeFSP.readFile(tamperedDbPath));
        const tampered = new Uint8Array(originalDbBytes);
        tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
        yield* attempt(() => NodeFSP.writeFile(tamperedDbPath, tampered));
        const verifyTampered = yield* Effect.flip(BotBackup.verifyBackup(tamperedDbBackup));
        assert.equal(verifyTampered._tag, "BotBackupError");
        const tamperedErr = yield* Effect.flip(
          BotBackup.restoreBackup({
            backupDir: tamperedDbBackup,
            targetDbPath,
            targetBlobDir,
          }),
        );
        assert.equal(tamperedErr._tag, "BotBackupError");
        assert.equal(yield* readFileOrNull(targetDbPath), existingDbText);
        assert.equal(
          yield* readFileOrNull(path.join(targetBlobDir, "blobs", existingBlobSha)),
          "existing-old-blob",
        );
        assert.isFalse(yield* exists(`${targetDbPath}.prev`));
      }),
    ),
);

it.effect("rolls back to the .prev snapshot when the post-swap integrity check fails", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const seeded = yield* seedBackup(root);
      const liveDir = path.join(root, "live");
      const targetDbPath = path.join(liveDir, "bots.sqlite");
      const targetBlobDir = path.join(liveDir, "home-blobs");
      const oldDbText = "previous-target-db";
      const oldBlobBytes = new TextEncoder().encode("previous-target-blob");
      const oldBlobSha = sha256Bytes(oldBlobBytes);
      yield* writeFile(targetDbPath, oldDbText);
      yield* writeFile(path.join(targetBlobDir, "blobs", oldBlobSha), oldBlobBytes);

      const restoreErr = yield* Effect.flip(
        BotBackup.restoreBackup({
          backupDir: seeded.backupDir,
          targetDbPath,
          targetBlobDir,
          afterSwap: ({ targetDbPath: swappedDbPath }) => {
            NodeFS.writeFileSync(swappedDbPath, "corrupted-after-swap");
          },
        }),
      );
      assert.equal(restoreErr._tag, "BotBackupError");
      assert.include(restoreErr.message, "Post-swap integrity check failed");
      assert.include(restoreErr.message, "rolled back");
      assert.equal(yield* readFileOrNull(targetDbPath), oldDbText);
      assert.equal(
        yield* readFileOrNull(path.join(targetBlobDir, "blobs", oldBlobSha)),
        "previous-target-blob",
      );
      assert.isFalse(yield* exists(`${targetDbPath}.prev`));
      assert.isFalse(yield* exists(`${targetBlobDir}.prev`));
      const liveEntries = yield* attempt(() => NodeFSP.readdir(liveDir));
      assert.isFalse(liveEntries.some((entry) => entry.includes(".restore-")));
    }),
  ),
);

it.effect(
  "planImport is read-only, excludes chat history/model configs/secrets, and converts schedules to paused",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "source-bot");
        yield* writeImportFixture(sourceDir);
        const before = yield* snapshotTree(sourceDir);
        const plan = yield* BotImport.planImport(sourceDir);
        const after = yield* snapshotTree(sourceDir);
        assert.deepStrictEqual(after, before);

        const fileItems = plan.items.filter(
          (item): item is BotImport.BotImportFileItem => item.kind !== "schedule",
        );
        assert.deepStrictEqual(fileItems.map((item) => item.sourcePath).toSorted(), [
          "MEMORY.md",
          "SOUL.md",
          "memory/profile.md",
          "skills/review/SKILL.md",
        ]);
        const byPath = new Map(fileItems.map((item) => [item.sourcePath, item]));
        assert.equal(byPath.get("SOUL.md")?.kind, "soul");
        assert.equal(byPath.get("MEMORY.md")?.kind, "memory");
        assert.equal(byPath.get("memory/profile.md")?.kind, "memory_topic");
        assert.equal(byPath.get("skills/review/SKILL.md")?.kind, "skill");
        assert.equal(byPath.get("SOUL.md")?.targetPath, "SOUL.md");
        assert.equal(byPath.get("skills/review/SKILL.md")?.targetPath, "skills/review/SKILL.md");

        const scheduleItems = plan.items.filter(
          (item): item is BotImport.BotImportScheduleItem => item.kind === "schedule",
        );
        assert.equal(scheduleItems.length, 3);
        for (const item of scheduleItems) {
          assert.isFalse(item.enabled);
          assert.isTrue(item.timeZone.length > 0);
        }
        const schedulesByName = new Map(scheduleItems.map((item) => [item.name, item]));
        assert.equal(schedulesByName.get("Morning")?.schedule, "0 9 * * *");
        assert.equal(schedulesByName.get("Morning")?.timeZone, "America/New_York");
        assert.equal(schedulesByName.get("Morning")?.description, "Daily check-in");
        assert.isFalse(schedulesByName.get("Morning")?.enabled ?? true);
        assert.equal(schedulesByName.get("Broken TZ")?.timeZone, "UTC");
        assert.isTrue(plan.warnings.some((warning) => warning.includes("Mars/Olympus")));

        const excludedPaths = plan.excluded.map((entry) => entry.path);
        for (const secretPath of [".env", "memory/my-token.md", "credentials.json", "auth.json"]) {
          assert.isTrue(
            plan.excluded.some((entry) => entry.path === secretPath && entry.category === "secret"),
            `expected ${secretPath} to be excluded as a secret`,
          );
        }
        for (const configPath of ["models.json", "settings.json"]) {
          assert.isTrue(
            plan.excluded.some(
              (entry) => entry.path === configPath && entry.category === "model_config",
            ),
            `expected ${configPath} to be excluded as model config`,
          );
        }
        assert.isTrue(
          plan.excluded.some(
            (entry) => entry.path.startsWith("chats/") && entry.category === "chat_history",
          ),
        );
        assert.isTrue(
          plan.excluded.some(
            (entry) => entry.path.startsWith("history/") && entry.category === "chat_history",
          ),
        );
        assert.isTrue(
          plan.excluded.some(
            (entry) => entry.path === "random-notes.txt" && entry.category === "unsupported",
          ),
        );
        assert.isFalse(excludedPaths.includes("SOUL.md"));
        assert.isFalse(excludedPaths.includes("skills/review/SKILL.md"));
        const serializedItems = JSON.stringify(plan.items);
        assert.notInclude(serializedItems, "sk-live-secret-value");
        assert.notInclude(serializedItems, "secret-token-value");
        assert.notInclude(serializedItems, "chat history");
      }),
    ),
);

it.effect(
  "applyImportPlan imports only selected items, preserves user edits on re-import, and sanitizes invalid schedule timezones",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "source-bot");
        yield* writeImportFixture(sourceDir);
        const basePlan = yield* BotImport.planImport(sourceDir);
        const planWithInvalidTimeZone: BotImport.BotImportPlan = {
          ...basePlan,
          items: basePlan.items.map((item) =>
            item.kind === "schedule" && item.name === "Broken TZ"
              ? { ...item, timeZone: "Mars/Olympus" }
              : item,
          ),
        };
        const soulItem = basePlan.items.find((item) => item.id === "file:SOUL.md");
        const memoryItem = basePlan.items.find((item) => item.id === "file:MEMORY.md");
        const topicItem = basePlan.items.find((item) => item.id === "file:memory/profile.md");
        const skillItem = basePlan.items.find((item) => item.id === "file:skills/review/SKILL.md");
        assert.isDefined(soulItem);
        assert.isDefined(memoryItem);
        assert.isDefined(topicItem);
        assert.isDefined(skillItem);
        const scheduleItems = basePlan.items.filter(
          (item): item is BotImport.BotImportScheduleItem => item.kind === "schedule",
        );
        const morning = scheduleItems.find((item) => item.name === "Morning");
        const brokenTz = scheduleItems.find((item) => item.name === "Broken TZ");
        const brokenSchedule = scheduleItems.find((item) => item.name === "Broken Schedule");
        assert.isDefined(morning);
        assert.isDefined(brokenTz);
        assert.isDefined(brokenSchedule);
        const selectedIds = [
          soulItem?.id,
          memoryItem?.id,
          topicItem?.id,
          morning?.id,
          brokenTz?.id,
          brokenSchedule?.id,
        ].filter((id): id is string => id !== undefined);

        const stateDir = path.join(root, "import-state");
        const outcome = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-import", name: "Imported" });
          const first = yield* BotImport.applyImportPlan(planWithInvalidTimeZone, {
            botId: "bot-import",
            selectedIds,
            botRepo: repo,
            timeZone: "Europe/London",
          });
          const soulAfterFirst = yield* repo.readHomeFile("bot-import", "SOUL.md");
          const memoryAfterFirst = yield* repo.readHomeFile("bot-import", "MEMORY.md");
          const skillAfterFirst = yield* repo.readHomeFile("bot-import", "skills/review/SKILL.md");
          const automationsAfterFirst = yield* repo.listAutomations("bot-import");

          yield* repo.writeHomeFile({
            botId: "bot-import",
            path: "SOUL.md",
            content: "# Soul\nUser edited this soul.\n",
          });

          const second = yield* BotImport.applyImportPlan(planWithInvalidTimeZone, {
            botId: "bot-import",
            selectedIds,
            botRepo: repo,
            timeZone: "Europe/London",
          });
          const soulAfterSecond = yield* repo.readHomeFile("bot-import", "SOUL.md");
          const soulRevisions = yield* repo.listMemoryRevisions("bot-import", {
            path: "SOUL.md",
          });
          const memoryRevisions = yield* repo.listMemoryRevisions("bot-import", {
            path: "MEMORY.md",
          });
          const automationsAfterSecond = yield* repo.listAutomations("bot-import");
          return {
            first,
            second,
            soulAfterFirst,
            memoryAfterFirst,
            skillAfterFirst,
            soulAfterSecond,
            automationsAfterFirst,
            automationsAfterSecond,
            soulRevisions,
            memoryRevisions,
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(outcome.soulAfterFirst.content, "# Soul\nYou are steady.\n");
        assert.equal(outcome.memoryAfterFirst.content, "# Memory\nOwner likes tea.\n");
        assert.isNull(outcome.skillAfterFirst.content);
        assert.isTrue(
          outcome.first.skipped.some(
            (entry) =>
              entry.id === "file:skills/review/SKILL.md" && entry.reason === "not_selected",
          ),
        );
        assert.isTrue(
          outcome.first.applied.some(
            (entry) => entry.id === "file:SOUL.md" && entry.status === "imported",
          ),
        );
        assert.equal(outcome.automationsAfterFirst.length, 2);
        const morningAutomation = outcome.automationsAfterFirst.find(
          (automation) => automation.name === "Morning",
        );
        const brokenTzAutomation = outcome.automationsAfterFirst.find(
          (automation) => automation.name === "Broken TZ",
        );
        assert.isDefined(morningAutomation);
        assert.isDefined(brokenTzAutomation);
        assert.equal(morningAutomation?.timeZone, "America/New_York");
        assert.isFalse(morningAutomation?.enabled ?? true);
        assert.equal(morningAutomation?.status, "paused");
        assert.equal(brokenTzAutomation?.timeZone, "Europe/London");
        assert.isFalse(brokenTzAutomation?.enabled ?? true);
        assert.equal(brokenTzAutomation?.status, "paused");
        assert.isTrue(outcome.first.warnings.some((warning) => warning.includes("Mars/Olympus")));
        assert.isTrue(
          outcome.first.skipped.some(
            (entry) =>
              entry.kind === "schedule" &&
              entry.id === brokenSchedule?.id &&
              entry.reason === "invalid_schedule",
          ),
        );

        assert.equal(outcome.soulAfterSecond.content, "# Soul\nUser edited this soul.\n");
        assert.equal(outcome.soulRevisions.length, 2);
        assert.equal(outcome.memoryRevisions.length, 1);
        assert.isTrue(
          outcome.second.skipped.some(
            (entry) => entry.id === "file:SOUL.md" && entry.reason === "user_edited",
          ),
        );
        assert.isTrue(
          outcome.second.skipped.some(
            (entry) => entry.id === "file:MEMORY.md" && entry.reason === "already_imported",
          ),
        );
        assert.equal(outcome.automationsAfterSecond.length, 2);
        assert.isFalse(outcome.automationsAfterSecond.some((automation) => automation.enabled));
      }),
    ),
);

it.effect("applyImportPlan refuses Home file writes on a machine that only executes the bot", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const sourceDir = path.join(root, "import-executor-source");
      yield* writeImportFixture(sourceDir);
      const plan = yield* BotImport.planImport(sourceDir);
      const fileItem = plan.items.find(
        (item): item is BotImport.BotImportFileItem => item.kind !== "schedule",
      );
      assert.isDefined(fileItem);
      const stateDir = path.join(root, "import-executor-state");
      const environment = ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("machine-B")),
        getDescriptor: Effect.succeed({ environmentId: EnvironmentId.make("machine-B") } as never),
      });
      const refused = yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        yield* repo.createBot({ botId: "bot-import-executor", name: "Imported On Executor" });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                  updated_at, active_switch_id, home_machine_id
                ) VALUES (
                  'bot-import-executor', 'machine-B', 2, 'active', NULL,
                  '2026-01-01T00:00:00.000Z', 'switch-import', 'machine-H'
                )
              `,
          ),
        );
        return yield* Effect.flip(
          BotImport.applyImportPlan(plan, {
            botId: "bot-import-executor",
            selectedIds: plan.items.map((item) => item.id),
            botRepo: repo,
          }),
        );
      }).pipe(
        Effect.provide(botLayerFor(stateDir)),
        Effect.provideService(ServerEnvironment.ServerEnvironment, environment),
      );
      assert.equal(refused._tag, "BotHomeWriteNotHomeError");
      if (refused._tag === "BotHomeWriteNotHomeError") {
        assert.equal(refused.homeMachineId, "machine-H");
        assert.include(refused.message, "machine-H");
      }
      // Nothing was imported: every file stays absent and no revision was minted.
      const after = yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const imported = yield* repo.readHomeFile("bot-import-executor", "SOUL.md");
        const revisions = yield* repo.listMemoryRevisions("bot-import-executor");
        return { imported, revisions };
      }).pipe(
        Effect.provide(botLayerFor(stateDir)),
        Effect.provideService(ServerEnvironment.ServerEnvironment, environment),
      );
      assert.isNull(after.imported.content);
      assert.lengthOf(after.revisions, 0);
    }),
  ),
);

it.effect(
  "an import mirrored into the home snapshot backs up, verifies, and restores with the exact imported bytes",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "import-source");
        const stateDir = path.join(root, "import-state");
        const blobDir = path.join(root, "import-blobs");
        const backupDir = path.join(root, "import-backup");
        yield* attempt(() => NodeFSP.mkdir(stateDir, { recursive: true }));
        yield* writeImportFixture(sourceDir);
        const plan = yield* BotImport.planImport(sourceDir);
        const fileItems = plan.items.filter(
          (item): item is BotImport.BotImportFileItem => item.kind !== "schedule",
        );

        const applied = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-import-backup", name: "Imported Backup" });
          const result = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-import-backup",
            selectedIds: fileItems.map((item) => item.id),
            botRepo: repo,
          });
          // Straight after the import, with no extra repair pass, the backup must already have
          // every blob it needs.
          const manifest = yield* BotBackup.createBackup({
            sourceDbPath: path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
          return { result, manifest };
        }).pipe(Effect.provide(botLayerWithHomeSnapshotFor(stateDir, blobDir)));

        assert.equal(
          applied.result.applied.filter((item) => item.status === "imported").length,
          fileItems.length,
        );
        const verified = yield* BotBackup.verifyBackup(backupDir);
        assert.equal(verified.manifest.manifestDigest, applied.manifest.manifestDigest);
        assert.equal(verified.manifest.blobs.length, fileItems.length);

        const restored = yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(root, "import-restore", "bots.sqlite"),
          targetBlobDir: path.join(root, "import-restore", "home-blobs"),
        });
        assert.equal(restored.restoredBlobs, fileItems.length);
        for (const item of fileItems) {
          const sha = sha256Bytes(new TextEncoder().encode(item.content));
          assert.equal(
            yield* readFileOrNull(path.join(restored.targetBlobDir, "blobs", sha)),
            item.content,
          );
        }
        const restoredFiles = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const files: Array<string | null> = [];
          for (const item of fileItems) {
            const file = yield* repo.readHomeFile("bot-import-backup", item.targetPath);
            files.push(file.content);
          }
          return files;
        }).pipe(Effect.provide(botLayerFor(path.join(root, "import-restore"))));
        assert.deepStrictEqual(
          restoredFiles,
          fileItems.map((item) => item.content),
        );
      }),
    ),
);

it.effect(
  "backup materializes blobs from authoritative bot_home_files content and fails closed when a snapshot blob is missing",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "fallback-state");
        const blobDir = path.join(root, "fallback-blobs");
        const backupDir = path.join(root, "fallback-backup");
        const dbPath = path.join(stateDir, "bots.sqlite");
        const soul = "# Soul\nAuthoritative only.\n";
        const memory = "# Memory\nNever mirrored.\n";
        yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-fallback", name: "Fallback Bot" });
          yield* repo.writeHomeFile({ botId: "bot-fallback", path: "SOUL.md", content: soul });
          yield* repo.writeHomeFile({ botId: "bot-fallback", path: "MEMORY.md", content: memory });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const soulSha = sha256Bytes(new TextEncoder().encode(soul));
        const memorySha = sha256Bytes(new TextEncoder().encode(memory));
        const created = yield* BotBackup.createBackup({
          sourceDbPath: dbPath,
          blobDir,
          backupDir,
        });
        assert.deepStrictEqual(
          created.blobs.map((blob) => blob.sha256).toSorted(),
          [soulSha, memorySha].toSorted(),
        );
        const verified = yield* BotBackup.verifyBackup(backupDir);
        assert.equal(verified.manifest.blobs.length, 2);
        const restored = yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(root, "fallback-restore", "bots.sqlite"),
          targetBlobDir: path.join(root, "fallback-restore", "home-blobs"),
        });
        assert.equal(
          yield* readFileOrNull(path.join(restored.targetBlobDir, "blobs", soulSha)),
          soul,
        );
        assert.equal(
          yield* readFileOrNull(path.join(restored.targetBlobDir, "blobs", memorySha)),
          memory,
        );

        const missingSha = sha256Bytes(new TextEncoder().encode("never written anywhere"));
        yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const db = yield* BotPersistence.BotDatabase;
          yield* repo.createBot({ botId: "bot-stale-snapshot", name: "Stale Snapshot Bot" });
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_home_snapshot_files (
                  bot_id, path, revision, sha256, bytes, updated_at
                ) VALUES (
                  'bot-stale-snapshot', 'SOUL.md', 1, ${missingSha}, 4,
                  '2026-01-01T00:00:00.000Z'
                )
              `,
            ),
          );
        }).pipe(Effect.provide(botLayerFor(stateDir)));
        const failed = yield* Effect.flip(
          BotBackup.createBackup({
            sourceDbPath: dbPath,
            blobDir,
            backupDir: path.join(root, "fallback-backup-failed"),
          }),
        );
        assert.equal(failed._tag, "BotBackupError");
        assert.include(failed.message.toLowerCase(), "blob");
      }),
    ),
);

it.effect(
  "an import service built with the home snapshot layer mirrors files from a fiber without the snapshot service",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "layer-source");
        const stateDir = path.join(root, "layer-state");
        const blobDir = path.join(root, "layer-blobs");
        yield* attempt(() => NodeFSP.mkdir(stateDir, { recursive: true }));
        yield* writeImportFixture(sourceDir);
        const plan = yield* BotImport.planImport(sourceDir);
        const fileItems = plan.items.filter(
          (item): item is BotImport.BotImportFileItem => item.kind !== "schedule",
        );
        assert.isTrue(fileItems.length > 0);

        return yield* Effect.scoped(
          Effect.gen(function* () {
            const built = yield* Layer.build(botLayerWithImportSnapshotFor(stateDir, blobDir));
            const importService = Context.get(built, BotImport.BotImportService);
            const repo = Context.get(built, BotRepository.BotRepository);
            yield* repo.createBot({ botId: "bot-layer-import", name: "Layer Import" });

            // This fiber never sees a BotHomeSnapshot, so only the store captured while the
            // layer was built can mirror the imported files.
            assert.isTrue(
              Option.isNone(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot)),
            );
            const result = yield* importService.applyImportPlan(plan, {
              botId: "bot-layer-import",
              selectedIds: fileItems.map((item) => item.id),
              botRepo: repo,
            });
            assert.deepEqual(
              result.applied.map((item) => item.status),
              fileItems.map(() => "imported"),
            );

            const snapshot = Context.get(built, BotHomeSnapshot.BotHomeSnapshot);
            for (const item of fileItems) {
              const stored = Option.getOrThrow(
                yield* snapshot.readFile("bot-layer-import", item.targetPath),
              );
              assert.equal(stored.content, item.content);
              assert.equal(stored.sha256, sha256Bytes(new TextEncoder().encode(item.content)));
            }
          }),
        );
      }),
    ),
);

it.effect(
  "importing the same external source into two bots yields distinct bot-scoped automation ids",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "shared-source");
        yield* writeFile(NodePath.join(sourceDir, "SOUL.md"), "# Soul\nShared soul.\n");
        yield* writeFile(NodePath.join(sourceDir, "skills", "ops", "SKILL.md"), "# Ops\n");
        yield* writeFile(
          NodePath.join(sourceDir, "schedules.json"),
          JSON.stringify([{ name: "Morning", schedule: "0 9 * * *", timeZone: "UTC" }]),
        );
        const plan = yield* BotImport.planImport(sourceDir);
        const selectedIds = plan.items.map((item) => item.id);
        const stateDir = path.join(root, "two-bot-state");
        const outcome = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-import-a", name: "Import A" });
          yield* repo.createBot({ botId: "bot-import-b", name: "Import B" });
          const first = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-import-a",
            selectedIds,
            botRepo: repo,
          });
          const second = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-import-b",
            selectedIds,
            botRepo: repo,
          });
          return {
            first,
            second,
            automationsA: yield* repo.listAutomations("bot-import-a"),
            automationsB: yield* repo.listAutomations("bot-import-b"),
            soulA: yield* repo.readHomeFile("bot-import-a", "SOUL.md"),
            soulB: yield* repo.readHomeFile("bot-import-b", "SOUL.md"),
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(outcome.first.applied.length, plan.items.length);
        assert.equal(outcome.second.applied.length, plan.items.length);
        assert.equal(outcome.first.skipped.length, 0);
        assert.equal(outcome.second.skipped.length, 0);

        const automationA = outcome.first.applied.find((item) => item.kind === "schedule");
        const automationB = outcome.second.applied.find((item) => item.kind === "schedule");
        assert.isDefined(automationA);
        assert.isDefined(automationB);
        assert.equal(outcome.automationsA.length, 1);
        assert.equal(outcome.automationsB.length, 1);
        assert.equal(outcome.automationsA[0]?.automationId, automationA?.automationId);
        assert.equal(outcome.automationsB[0]?.automationId, automationB?.automationId);
        assert.notEqual(automationA?.automationId, automationB?.automationId);
        assert.include(automationA?.automationId ?? "", "bot-import-a");
        assert.include(automationB?.automationId ?? "", "bot-import-b");
        assert.equal(outcome.soulA.content, "# Soul\nShared soul.\n");
        assert.equal(outcome.soulB.content, "# Soul\nShared soul.\n");
      }),
    ),
);

it.effect("re-importing after a user edit preserves the edit and reports it as user_edited", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const sourceDir = path.join(root, "edit-source");
      yield* writeFile(NodePath.join(sourceDir, "SOUL.md"), "# Soul\nImported soul.\n");
      yield* writeFile(NodePath.join(sourceDir, "MEMORY.md"), "# Memory\nImported memory.\n");
      const plan = yield* BotImport.planImport(sourceDir);
      const selectedIds = plan.items.map((item) => item.id);
      const stateDir = path.join(root, "edit-state");
      const outcome = yield* Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        yield* repo.createBot({ botId: "bot-import-edit", name: "Edited Import" });
        const first = yield* BotImport.applyImportPlan(plan, {
          botId: "bot-import-edit",
          selectedIds,
          botRepo: repo,
        });
        yield* repo.writeHomeFile({
          botId: "bot-import-edit",
          path: "SOUL.md",
          content: "# Soul\nOwner rewrote this.\n",
        });
        const second = yield* BotImport.applyImportPlan(plan, {
          botId: "bot-import-edit",
          selectedIds,
          botRepo: repo,
        });
        return {
          first,
          second,
          soul: yield* repo.readHomeFile("bot-import-edit", "SOUL.md"),
          soulRevisions: yield* repo.listMemoryRevisions("bot-import-edit", { path: "SOUL.md" }),
        };
      }).pipe(Effect.provide(botLayerFor(stateDir)));

      assert.equal(outcome.first.applied.length, 2);
      assert.equal(outcome.soul.content, "# Soul\nOwner rewrote this.\n");
      assert.equal(outcome.soulRevisions.length, 2);
      assert.isTrue(outcome.second.applied.every((item) => item.targetPath !== "SOUL.md"));
      assert.isTrue(
        outcome.second.skipped.some(
          (entry) => entry.id === "file:SOUL.md" && entry.reason === "user_edited",
        ),
      );
      assert.isTrue(
        outcome.second.skipped.some(
          (entry) => entry.id === "file:MEMORY.md" && entry.reason === "already_imported",
        ),
      );
    }),
  ),
);

it.effect(
  "a failing item rolls back every earlier file, automation and snapshot write in applyImportPlan",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "rollback-source");
        yield* writeImportFixture(sourceDir);
        const stateDir = path.join(root, "rollback-state");
        const blobDir = path.join(root, "rollback-blobs");
        yield* attempt(() => NodeFSP.mkdir(stateDir, { recursive: true }));
        const plan = yield* BotImport.planImport(sourceDir);
        const selectedIds = plan.items.map((item) => item.id);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const built = yield* Layer.build(botLayerWithHomeSnapshotFor(stateDir, blobDir));
            const repo = Context.get(built, BotRepository.BotRepository);
            const snapshot = Context.get(built, BotHomeSnapshot.BotHomeSnapshot);
            yield* repo.createBot({ botId: "bot-import-rollback", name: "Rollback Bot" });

            let appliedCount = 0;
            const failed = yield* Effect.exit(
              BotImport.applyImportPlan(plan, {
                botId: "bot-import-rollback",
                selectedIds,
                botRepo: repo,
                homeSnapshot: snapshot,
                onApplyItem: () =>
                  Effect.suspend(() => {
                    appliedCount += 1;
                    return appliedCount >= 4
                      ? Effect.fail(
                          new BotRepository.BotValidationError({
                            field: "item",
                            reason: "injected failure at item N",
                          }),
                        )
                      : Effect.void;
                  }),
              }),
            );
            assert.isTrue(Exit.isFailure(failed));
            assert.isAtLeast(appliedCount, 4);

            // Items #1..#(N-1) wrote rows inside the transaction; all of them must be gone.
            assert.isNull((yield* repo.readHomeFile("bot-import-rollback", "SOUL.md")).content);
            assert.isNull((yield* repo.readHomeFile("bot-import-rollback", "MEMORY.md")).content);
            assert.equal((yield* repo.listMemoryRevisions("bot-import-rollback")).length, 0);
            assert.equal((yield* repo.listAutomations("bot-import-rollback")).length, 0);
            const manifestAfterFailure =
              yield* snapshot.exportSnapshotManifest("bot-import-rollback");
            assert.equal(manifestAfterFailure.files.length, 0);
            assert.isTrue(
              Option.isNone(yield* snapshot.readFile("bot-import-rollback", "SOUL.md")),
            );

            // Retrying without the injected failure commits the whole plan cleanly.
            const retried = yield* BotImport.applyImportPlan(plan, {
              botId: "bot-import-rollback",
              selectedIds,
              botRepo: repo,
              homeSnapshot: snapshot,
            });
            assert.isTrue(retried.applied.length > 0);
            assert.equal(retried.applied.length + retried.skipped.length, plan.items.length);
            assert.isDefined((yield* repo.readHomeFile("bot-import-rollback", "SOUL.md")).content);
            assert.equal((yield* repo.listAutomations("bot-import-rollback")).length, 2);
            const manifestAfterRetry =
              yield* snapshot.exportSnapshotManifest("bot-import-rollback");
            assert.equal(manifestAfterRetry.files.length, 4);
          }),
        );
      }),
    ),
);

const automationLayerFor = (stateDir: string, dispatches: Array<string>) =>
  BotAutomationService.layerWithOptions({
    dispatch: (input) =>
      Effect.sync(() => {
        dispatches.push(input.run.runId);
      }),
  }).pipe(
    Layer.provideMerge(
      Layer.merge(
        botLayerFor(stateDir),
        Layer.succeed(Scheduler.Scheduler, Scheduler.Scheduler.of({ register: () => Effect.void })),
      ),
    ),
  );

const execOnDatabase = (dbPath: string, statement: string) =>
  attempt(async () => {
    const handle = new NodeSqlite.DatabaseSync(dbPath);
    try {
      handle.exec(statement);
    } finally {
      handle.close();
    }
  });

/** Rewrites a flat backup's database and manifest so a tampered-but-consistent release verifies. */
const rewriteFlatBackupManifest = (contentDir: string) =>
  attempt(async () => {
    const dbPath = NodePath.join(contentDir, "bots.sqlite");
    const dbBytes = await NodeFSP.readFile(dbPath);
    const manifestPath = NodePath.join(contentDir, "manifest.json");
    const manifest = JSON.parse(
      await NodeFSP.readFile(manifestPath, "utf8"),
    ) as BotBackup.BotBackupManifest;
    const payload = {
      format: manifest.format,
      manifestVersion: manifest.manifestVersion,
      createdAt: manifest.createdAt,
      db: {
        path: manifest.db.path,
        sha256: sha256Bytes(dbBytes),
        bytes: dbBytes.byteLength,
        schemaVersion: manifest.db.schemaVersion,
      },
      blobs: manifest.blobs,
    };
    await NodeFSP.writeFile(
      manifestPath,
      JSON.stringify({
        ...payload,
        manifestDigest: BotBackup.computeBackupManifestDigest(payload),
      }),
    );
  });

/** Rewrites a flat backup's manifest with a stated schema version, keeping it internally consistent. */
const rewriteFlatBackupManifestAt = (contentDir: string, schemaVersion: number) =>
  attempt(async () => {
    const dbPath = NodePath.join(contentDir, "bots.sqlite");
    const dbBytes = await NodeFSP.readFile(dbPath);
    const manifestPath = NodePath.join(contentDir, "manifest.json");
    const manifest = JSON.parse(
      await NodeFSP.readFile(manifestPath, "utf8"),
    ) as BotBackup.BotBackupManifest;
    const payload = {
      format: manifest.format,
      manifestVersion: manifest.manifestVersion,
      createdAt: manifest.createdAt,
      db: {
        path: manifest.db.path,
        sha256: sha256Bytes(dbBytes),
        bytes: dbBytes.byteLength,
        schemaVersion,
      },
      blobs: manifest.blobs,
    };
    await NodeFSP.writeFile(
      manifestPath,
      JSON.stringify({
        ...payload,
        manifestDigest: BotBackup.computeBackupManifestDigest(payload),
      }),
    );
  });

it.effect(
  "P0-1: a live restore reconfirms every bot and freezes outbox, automation runs and connector intents",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "reconfirm-state");
        const blobDir = path.join(root, "reconfirm-blobs");
        const backupDir = path.join(root, "reconfirm-backup");
        const nowMillis = 1780308000000;
        const nowIso = "2026-06-01T10:00:00.000Z";

        const seeded = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-reconfirm-a", name: "Reconfirm A" });
          yield* repo.createBot({ botId: "bot-reconfirm-b", name: "Reconfirm B" });
          const automation = yield* repo.upsertAutomation({
            botId: "bot-reconfirm-a",
            name: "Hourly",
            schedule: "0 * * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
          });
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  UPDATE bots SET status = 'active'
                  WHERE bot_id IN ('bot-reconfirm-a', 'bot-reconfirm-b')
                `;
                yield* sql`
                  INSERT INTO bot_coordinator_state (
                    bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
                  ) VALUES (
                    'bot-reconfirm-a', 'env-reconfirm', 3, 'active', NULL, ${nowIso}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_outbox_actions (
                    action_id, idempotency_key, target_environment_id, target_thread_id,
                    command_type, payload_json, payload_digest, bot_id, bot_epoch, status,
                    created_at, updated_at
                  ) VALUES (
                    'action-reconfirm-pending', 'idem-reconfirm-pending', 'env-reconfirm',
                    'thread:reconfirm', 'thread.send', '{"text":"pending"}', 'digest',
                    'bot-reconfirm-a', 3, 'pending', ${nowIso}, ${nowIso}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_automation_runs (
                    run_id, automation_id, bot_id, trigger, dedupe_key, status,
                    scheduled_for, created_at, updated_at
                  ) VALUES (
                    'run-reconfirm-inflight', ${automation.automationId}, 'bot-reconfirm-a',
                    'scheduled', 'reconfirm-inflight', 'dispatching', ${nowIso},
                    ${nowIso}, ${nowIso}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_connector_outbound_intents (
                    intent_id, platform, account_id, inbound_event_id, origin_json, body,
                    status, created_at, updated_at
                  ) VALUES (
                    'intent-reconfirm-pending', 'discord', 'account-reconfirm',
                    'event-reconfirm', '{}', 'hello', 'pending', ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const manifest = yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
          return { automationId: automation.automationId, manifest };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const restored = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const result = yield* BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir,
            stateDir,
            blobDir,
            freezePendingOutbound: true,
          });
          const coordinators = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly bot_id: string;
                  readonly status: string;
                  readonly active_machine_id: string;
                  readonly active_epoch: number;
                }>`
                  SELECT bot_id, status, active_machine_id, active_epoch
                  FROM bot_coordinator_state
                  ORDER BY bot_id ASC
                `,
            ),
          );
          const outbox = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly status: string; readonly last_error: string | null }>`
                  SELECT status, last_error FROM bot_outbox_actions
                  WHERE action_id = 'action-reconfirm-pending'
                `,
            ),
          );
          const runs = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly status: string;
                  readonly error_code: string | null;
                  readonly error_message: string | null;
                  readonly finished_at: string | null;
                }>`
                  SELECT status, error_code, error_message, finished_at
                  FROM bot_automation_runs
                  WHERE run_id = 'run-reconfirm-inflight'
                `,
            ),
          );
          const intents = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly status: string; readonly frozen_at: string | null }>`
                  SELECT status, frozen_at FROM bot_connector_outbound_intents
                  WHERE intent_id = 'intent-reconfirm-pending'
                `,
            ),
          );
          return { result, coordinators, outbox, runs, intents };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.isTrue(restored.result.requiresCoordinatorReconfirm);
        assert.equal(restored.result.frozenOutboxCount, 1);
        assert.deepStrictEqual(
          restored.coordinators.map((row) => row.bot_id),
          ["bot-reconfirm-a", "bot-reconfirm-b"],
        );
        assert.isTrue(restored.coordinators.every((row) => row.status === "recovering"));
        const botA = restored.coordinators.find((row) => row.bot_id === "bot-reconfirm-a");
        assert.equal(botA?.active_machine_id, "env-reconfirm");
        assert.equal(Number(botA?.active_epoch), 3);
        const botB = restored.coordinators.find((row) => row.bot_id === "bot-reconfirm-b");
        assert.equal(botB?.active_machine_id, "restore-pending");
        assert.equal(Number(botB?.active_epoch), 0);

        assert.equal(restored.outbox[0]?.status, "frozen_unknown");
        assert.include(restored.outbox[0]?.last_error ?? "", "Frozen after backup restore");
        assert.equal(restored.runs[0]?.status, "frozen_unknown");
        assert.equal(restored.runs[0]?.error_code, "frozen_after_restore");
        assert.include(
          restored.runs[0]?.error_message ?? "",
          "requires coordinator reconfirmation",
        );
        assert.isNotNull(restored.runs[0]?.finished_at ?? null);
        assert.equal(restored.intents[0]?.status, "frozen_unknown");
        assert.isNotNull(restored.intents[0]?.frozen_at ?? null);

        // A run that becomes due right after the restore must not dispatch: the coordinator row
        // is `recovering` until the owner reconfirms it.
        const dispatches: Array<string> = [];
        const ticked = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const automation = yield* BotAutomationService.BotAutomationService;
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  INSERT INTO bot_automation_runs (
                    run_id, automation_id, bot_id, trigger, dedupe_key, status,
                    scheduled_for, epoch, created_at, updated_at
                  ) VALUES (
                    'run-reconfirm-due', ${seeded.automationId}, 'bot-reconfirm-a',
                    'scheduled', 'reconfirm-due', 'pending', ${nowIso}, 3, ${nowIso}, ${nowIso}
                  )
                `,
            ),
          );
          const touched = yield* automation.tick(nowMillis);
          const rows = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly status: string;
                  readonly error_code: string | null;
                }>`
                  SELECT status, error_code FROM bot_automation_runs
                  WHERE run_id = 'run-reconfirm-due'
                `,
            ),
          );
          return { touched, row: rows[0] };
        }).pipe(Effect.provide(automationLayerFor(stateDir, dispatches)));

        // A recovering coordinator leaves pending work queued instead of dispatching or dropping
        // it, so the run waits for the owner reconfirmation.
        assert.deepStrictEqual(dispatches, []);
        assert.lengthOf(ticked.touched, 0);
        assert.equal(ticked.row?.status, "pending");
        assert.isNull(ticked.row?.error_code ?? null);
        assert.isFalse(
          yield* Effect.gen(function* () {
            const db = yield* BotPersistence.BotDatabase;
            const rows = yield* db.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_automation_runs
                    WHERE status IN ('dispatching', 'dispatched')
                  `,
              ),
            );
            return Number(rows[0]?.count ?? 0) > 0;
          }).pipe(Effect.provide(botLayerFor(stateDir))),
        );
      }),
    ),
);

it.effect(
  "P1-3: a backup carrying proactive settings and pause watermarks restores into a migrated database",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "v4-state");
        const blobDir = path.join(root, "v4-blobs");
        const backupDir = path.join(root, "v4-backup");
        const botId = "bot-v4-tables";
        const savedAt = "2026-02-01T00:00:00.000Z";
        const watermark = 1893456000000;

        const manifest = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId, name: "V4 Tables" });
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO bot_proactive_settings (
                    bot_id, look_around_json, tidy_up_json, updated_at
                  ) VALUES (${botId}, '{"enabled":true}', NULL, ${savedAt})
                `;
                yield* sql`
                  INSERT INTO bot_automation_bot_pause_watermarks (
                    bot_id, paused_watermark_ms, updated_at
                  ) VALUES (${botId}, ${watermark}, ${savedAt})
                `;
              }),
            ),
          );
          return yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const restoredStateDir = path.join(root, "v4-restored");
        const restored = yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(restoredStateDir, "bots.sqlite"),
          targetBlobDir: path.join(restoredStateDir, "home-blobs"),
        });
        assert.equal(restored.manifest.manifestDigest, manifest.manifestDigest);

        const rows = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const proactive = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly look_around_json: string | null }>`
                  SELECT look_around_json FROM bot_proactive_settings WHERE bot_id = ${botId}
                `,
            ),
          );
          const watermarks = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly paused_watermark_ms: number }>`
                  SELECT paused_watermark_ms FROM bot_automation_bot_pause_watermarks
                  WHERE bot_id = ${botId}
                `,
            ),
          );
          const bots = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly bot_id: string }>`SELECT bot_id FROM bots`,
            ),
          );
          return { proactive, watermarks, bots };
        }).pipe(Effect.provide(botLayerFor(restoredStateDir)));

        assert.equal(rows.proactive[0]?.look_around_json, '{"enabled":true}');
        assert.equal(Number(rows.watermarks[0]?.paused_watermark_ms), watermark);
        assert.deepStrictEqual(
          rows.bots.map((bot) => bot.bot_id),
          [botId],
        );
      }),
    ),
);

it.effect(
  "P1-3: a live restore clears stale rows from live tables the backup does not contain",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "stale-table-state");
        const blobDir = path.join(root, "stale-table-blobs");
        const backupDir = path.join(root, "stale-table-backup");
        const savedAt = "2026-02-01T00:00:00.000Z";
        const staleBotId = "bot-stale-watermark";

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-older-backup", name: "Older Backup" });
          yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        // Re-stage the release as a legacy flat backup that predates the v4 table, keeping the
        // manifest internally consistent so only the missing table distinguishes it.
        const verification = yield* BotBackup.verifyBackup(backupDir);
        const olderDir = path.join(root, "older-flat-backup");
        yield* attempt(() =>
          NodeFSP.cp(NodePath.dirname(verification.dbPath), olderDir, { recursive: true }),
        );
        yield* execOnDatabase(
          NodePath.join(olderDir, "bots.sqlite"),
          "DROP TABLE bot_automation_bot_pause_watermarks",
        );
        yield* rewriteFlatBackupManifest(olderDir);

        const outcome = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  INSERT INTO bot_automation_bot_pause_watermarks (
                    bot_id, paused_watermark_ms, updated_at
                  ) VALUES (${staleBotId}, ${1893456000000}, ${savedAt})
                `,
            ),
          );
          const before = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM bot_automation_bot_pause_watermarks
                `,
            ),
          );
          const restored = yield* BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir: olderDir,
            stateDir,
            blobDir,
            freezePendingOutbound: true,
          });
          const after = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly bot_id: string }>`
                  SELECT bot_id FROM bot_automation_bot_pause_watermarks
                `,
            ),
          );
          const bots = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly bot_id: string }>`SELECT bot_id FROM bots`,
            ),
          );
          return { before: Number(before[0]?.count ?? 0), restored, after, bots };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(outcome.before, 1);
        assert.equal(outcome.restored.schemaVersion, 13);
        assert.deepStrictEqual(outcome.after, []);
        assert.deepStrictEqual(
          outcome.bots.map((bot) => bot.bot_id),
          ["bot-older-backup"],
        );
      }),
    ),
);

it.effect("P2-1: a failed post-commit rollback keeps the pre-restore snapshot on disk", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const stateDir = path.join(root, "rollback-preserve-state");
      const blobDir = path.join(root, "rollback-preserve-blobs");
      const backupDir = path.join(root, "rollback-preserve-backup");

      yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        const repo = yield* BotRepository.BotRepository;
        yield* repo.createBot({ botId: "bot-rollback-preserve", name: "Rollback Preserve" });
        yield* BotBackup.createBackup({
          sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
          blobDir,
          backupDir,
        });
      }).pipe(Effect.provide(botLayerFor(stateDir)));

      const failure = yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        return yield* Effect.flip(
          BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir,
            stateDir,
            blobDir,
            freezePendingOutbound: true,
            afterApply: () => {
              const rollbackDir = NodeFS.readdirSync(stateDir).find((entry) =>
                entry.startsWith(".pre-restore-"),
              );
              assert.isDefined(rollbackDir);
              NodeFS.writeFileSync(
                NodePath.join(stateDir, rollbackDir ?? "", "bots.sqlite"),
                "not a database",
              );
              throw new Error("simulated post-commit failure");
            },
          }),
        );
      }).pipe(Effect.provide(botLayerFor(stateDir)));

      assert.equal(failure._tag, "BotBackupError");
      assert.include(failure.message, "rollback to");
      assert.include(failure.message, "failed");
      const entries = yield* attempt(() => NodeFSP.readdir(stateDir));
      const rollbackDir = entries.find((entry) => entry.startsWith(".pre-restore-"));
      assert.isDefined(rollbackDir);
      assert.isTrue(yield* exists(path.join(stateDir, rollbackDir ?? "", "bots.sqlite")));
      assert.isFalse(entries.some((entry) => entry.startsWith(".restore-staging-")));
    }),
  ),
);

it.effect(
  "P2-2: an imported draft automation drops scheduler-owned config and records pausedAt",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "scheduler-owned-source");
        yield* writeFile(
          NodePath.join(sourceDir, "schedules.json"),
          JSON.stringify([
            {
              name: "Draft",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              enabled: true,
              config: {
                prompt: "Review the queue.",
                pausedAt: 1,
                resumedAt: 2,
                ownerEpoch: 3,
                nextRunAt: "2030-01-01T00:00:00.000Z",
                lastRunAt: "2029-01-01T00:00:00.000Z",
                executableAfterMs: 4,
                resumeFloorMs: 5,
              },
            },
          ]),
        );
        const plan = yield* BotImport.planImport(sourceDir);
        const stateDir = path.join(root, "scheduler-owned-state");
        const automations = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-scheduler-owned", name: "Scheduler Owned" });
          yield* BotImport.applyImportPlan(plan, {
            botId: "bot-scheduler-owned",
            selectedIds: plan.items.map((item) => item.id),
            botRepo: repo,
          });
          return yield* repo.listAutomations("bot-scheduler-owned");
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(automations.length, 1);
        const imported = automations[0];
        assert.equal(imported?.status, "paused");
        assert.isFalse(imported?.enabled ?? true);
        const config = imported?.config ?? {};
        assert.equal(config.prompt, "Review the queue.");
        assert.isNumber(config.pausedAt);
        for (const key of [
          "resumedAt",
          "ownerEpoch",
          "nextRunAt",
          "lastRunAt",
          "executableAfterMs",
          "resumeFloorMs",
        ]) {
          assert.isFalse(key in config, `expected imported config to drop ${key}`);
        }
      }),
    ),
);

it.effect(
  "P2-1/P2-2: re-importing a schedule with config is already_imported and foreign chat refs are stripped",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "schedules-config-source");
        yield* writeFile(
          NodePath.join(sourceDir, "schedules.json"),
          JSON.stringify([
            {
              name: "Queue review",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: {
                prompt: "Review the queue.",
                botId: "bot-source",
                chatId: "chat-source",
                executionChatId: "chat-source-exec",
                deliveryChatId: "chat-source-delivery",
                itemId: "item-source",
                waitId: "wait-source",
              },
            },
          ]),
        );
        const plan = yield* BotImport.planImport(sourceDir);
        const scheduleItems = plan.items.filter((item) => item.kind === "schedule");
        assert.equal(scheduleItems.length, 1);
        const legacyId = `schedule:${sha256Bytes(
          new TextEncoder().encode(
            JSON.stringify({
              name: "Queue review",
              schedule: "0 9 * * *",
              description: null,
              timeZone: "UTC",
            }),
          ),
        )}`;
        assert.equal(
          scheduleItems[0]?.id,
          legacyId,
          "config must not change the schedule identity imported before config passthrough",
        );
        const selectedIds = plan.items.map((item) => item.id);
        const stateDir = path.join(root, "schedules-config-state");
        const outcome = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-import-schedules", name: "Schedules Import" });
          const first = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-import-schedules",
            selectedIds,
            botRepo: repo,
          });
          // The same source folder re-planned after config passthrough must keep the identity the
          // pre-config importer derived, so the second pass is a no-op.
          const replanned = yield* BotImport.planImport(sourceDir);
          const second = yield* BotImport.applyImportPlan(replanned, {
            botId: "bot-import-schedules",
            selectedIds: replanned.items.map((item) => item.id),
            botRepo: repo,
          });
          return {
            first,
            second,
            automations: yield* repo.listAutomations("bot-import-schedules"),
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(outcome.first.applied.length, 1);
        assert.equal(outcome.second.applied.length, 0);
        assert.isTrue(
          outcome.second.skipped.some(
            (entry) => entry.kind === "schedule" && entry.reason === "already_imported",
          ),
          "expected the re-imported schedule to be already_imported",
        );
        assert.equal(outcome.automations.length, 1);

        const config = outcome.automations[0]?.config ?? {};
        assert.equal(config.prompt, "Review the queue.");
        assert.equal(config.needsRebind, true);
        for (const key of [
          "botId",
          "chatId",
          "executionChatId",
          "deliveryChatId",
          "itemId",
          "waitId",
        ]) {
          assert.isFalse(key in config, `expected imported config to strip ${key}`);
        }
      }),
    ),
);

it.effect(
  "P0-1 offline restore freezes pending and settled run outcomes before the restored epoch can run",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "outcome-freeze-state");
        const blobDir = path.join(root, "outcome-freeze-blobs");
        const backupDir = path.join(root, "outcome-freeze-backup");
        const restoredStateDir = path.join(root, "outcome-freeze-restored");
        const nowIso = "2026-01-01T00:00:00.000Z";

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-outcome-freeze", name: "Outcome Freeze" });
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const rows = [
                  ["outcome-freeze-pending", "pending", null],
                  ["outcome-freeze-settled", "success", null],
                  ["outcome-freeze-failed-undelivered", "failed", null],
                  ["outcome-freeze-failed-delivered", "failed", nowIso],
                  ["outcome-freeze-unknown", "unknown", null],
                  ["outcome-freeze-owed", "success", null],
                ] as const;
                for (const [outcomeId, resultState, deliveredAt] of rows) {
                  yield* sql`
                    INSERT INTO bot_run_outcomes (
                      outcome_id, bot_id, environment_id, thread_id, command_id,
                      consumer_kind, consumer_ref_json, result_state, run_wait_started_at,
                      final_text, created_at, updated_at, delivered_at
                    ) VALUES (
                      ${outcomeId}, 'bot-outcome-freeze', 'env-old', 'thread-old',
                      ${`cmd-${outcomeId}`}, 'group', '{"groupId":"group-old"}', ${resultState},
                      ${nowIso}, NULL, ${nowIso}, ${nowIso}, ${deliveredAt}
                    )
                  `;
                }
                // A terminal result that owed a delivery is the row a restore used to re-send.
                yield* sql`
                  UPDATE bot_run_outcomes
                  SET evidence_json = '{"deliveryOwed":true}'
                  WHERE outcome_id = 'outcome-freeze-owed'
                `;
              }),
            ),
          );
          yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(restoredStateDir, "bots.sqlite"),
          targetBlobDir: path.join(restoredStateDir, "home-blobs"),
        });

        const outcomes = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly outcome_id: string;
                  readonly result_state: string;
                  readonly error_code: string | null;
                  readonly error_message: string | null;
                  readonly delivered_at: string | null;
                  readonly evidence_json: string | null;
                }>`
                SELECT outcome_id, result_state, error_code, error_message, delivered_at,
                  evidence_json
                FROM bot_run_outcomes
                ORDER BY outcome_id ASC
              `,
            ),
          );
        }).pipe(Effect.provide(botLayerFor(restoredStateDir)));

        // Everything that could still resume becomes interrupted; a finished result keeps its
        // verdict and its delivery evidence.
        for (const id of ["outcome-freeze-pending", "outcome-freeze-unknown"]) {
          const row = outcomes.find((candidate) => candidate.outcome_id === id);
          assert.equal(row?.result_state, "interrupted");
          assert.equal(row?.error_code, "frozen_after_restore");
          assert.equal(row?.error_message, "Frozen after backup restore");
        }
        assert.equal(
          outcomes.find((candidate) => candidate.outcome_id === "outcome-freeze-settled")
            ?.result_state,
          "success",
        );
        assert.equal(
          outcomes.find((candidate) => candidate.outcome_id === "outcome-freeze-failed-undelivered")
            ?.result_state,
          "failed",
        );
        const delivered = outcomes.find(
          (candidate) => candidate.outcome_id === "outcome-freeze-failed-delivered",
        );
        assert.equal(delivered?.result_state, "failed");
        assert.equal(delivered?.delivered_at, nowIso);

        // A result that still owed a delivery keeps that fact but stops auto-delivery: the restore
        // added the permanent marker without removing the debt.
        const owed = outcomes.find((candidate) => candidate.outcome_id === "outcome-freeze-owed");
        assert.equal(owed?.result_state, "success");
        assert.isNull(owed?.delivered_at);
        const owedEvidence = JSON.parse(owed?.evidence_json ?? "{}") as Record<string, unknown>;
        assert.equal(owedEvidence.deliveryOwed, true);
        assert.equal(owedEvidence.deliveryPermanent, "frozen_after_restore");

        // The first reconciliation after the restore must find nothing to deliver on its own.
        const baseLayer = botLayerFor(restoredStateDir);
        const reconciled = yield* Effect.gen(function* () {
          const service = yield* BotRunOutcomeService.BotRunOutcomeService;
          return yield* service.reconcileOutcomes({
            environmentId: "env-old",
            readProjection: () => Effect.succeed({ runs: [], messages: [] }),
            deliverers: {
              group: () =>
                Effect.fail(
                  new TestFixtureError({
                    detail: "a restored owed row must never be auto-delivered",
                  }),
                ),
            },
          });
        }).pipe(
          Effect.provide(
            Layer.merge(BotRunOutcomeService.layer.pipe(Layer.provide(baseLayer)), baseLayer),
          ),
        );
        assert.equal(reconciled.scanned, 0);
        assert.equal(reconciled.delivered, 0);
      }),
    ),
);

/**
 * A backup taken before V9 must never be dropped into a V9 live store row-by-shared-column: the
 * old `status`/`quiet` columns would not survive. It is refused with instructions, while an
 * offline restore into an empty directory still migrates the backup on open and keeps its rows.
 */
it.effect("refuses a pre-V9 backup into a live V9 store but still migrates it offline", () =>
  withTempRoot((root) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const stateDir = path.join(root, "pre-v9-state");
      const blobDir = path.join(root, "pre-v9-blobs");
      const backupDir = path.join(root, "pre-v9-backup");
      const nowIso = "2026-01-01T00:00:00.000Z";

      yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        const repo = yield* BotRepository.BotRepository;
        yield* repo.createBot({ botId: "bot-pre-v9", name: "Pre V9" });
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_run_outcomes (
                outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
                consumer_ref_json, result_state, run_wait_started_at, final_text, created_at,
                updated_at
              ) VALUES (
                'outcome-pre-v9', 'bot-pre-v9', 'env-old', 'thread-old', 'cmd-pre-v9',
                'group', '{"groupId":"group-pre-v9"}', 'success', ${nowIso},
                'Recorded before V9', ${nowIso}, ${nowIso}
              )
            `,
          ),
        );
        yield* BotBackup.createBackup({
          sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
          blobDir,
          backupDir,
        });
      }).pipe(Effect.provide(botLayerFor(stateDir)));

      // Rewrite the release as a V8-era database: the old outcome table and a v8 migration row.
      const verification = yield* BotBackup.verifyBackup(backupDir);
      const v8Dir = path.join(root, "pre-v9-flat");
      yield* attempt(() =>
        NodeFSP.cp(NodePath.dirname(verification.dbPath), v8Dir, {
          recursive: true,
        }),
      );
      yield* execOnDatabase(
        NodePath.join(v8Dir, "bots.sqlite"),
        `
        CREATE TABLE bot_run_outcomes_v8 (
          outcome_id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          environment_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          command_id TEXT NOT NULL,
          user_message_id TEXT,
          run_id TEXT,
          consumer_kind TEXT NOT NULL CHECK (
            consumer_kind IN (
              'group', 'automation', 'connector', 'sidechat_close', 'first_run', 'look_around',
              'tidy_up'
            )
          ),
          consumer_ref_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (
            status IN ('pending', 'settled', 'delivered', 'failed', 'cancelled')
          ),
          final_text TEXT,
          quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1)),
          error_code TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          settled_at TEXT,
          delivered_at TEXT,
          execution_environment_id TEXT,
          execution_generation INTEGER,
          binding_version INTEGER,
          binding_id TEXT,
          root_run_id TEXT,
          answering_run_id TEXT,
          continuations_json TEXT
        );
        INSERT INTO bot_run_outcomes_v8 (
          outcome_id, bot_id, environment_id, thread_id, command_id, run_id, consumer_kind,
          consumer_ref_json, status, final_text, quiet, created_at, updated_at,
          execution_environment_id
        )
        SELECT
          outcome_id, bot_id, environment_id, thread_id, command_id, root_run_id, 'group',
          consumer_ref_json, 'settled', final_text, 0, created_at, updated_at, environment_id
        FROM bot_run_outcomes;
        DROP TABLE bot_run_outcomes;
        ALTER TABLE bot_run_outcomes_v8 RENAME TO bot_run_outcomes;
        DELETE FROM bot_schema_migrations WHERE version >= 9;
        `,
      );
      yield* rewriteFlatBackupManifestAt(v8Dir, 8);

      // A live V9 store refuses it instead of silently losing the recorded result.
      const refused = yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        return yield* Effect.flip(
          BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir: v8Dir,
            stateDir,
            blobDir,
          }),
        );
      }).pipe(Effect.provide(botLayerFor(stateDir)));
      assert.equal(refused._tag, "BotBackupError");
      if (refused._tag !== "BotBackupError") return;
      assert.include(refused.detail, "predates the run-outcome settlement schema");
      assert.include(refused.detail, "offline");

      // The same backup restores offline into an empty directory and migrates on open.
      const offlineStateDir = path.join(root, "pre-v9-offline");
      const restored = yield* BotBackup.restoreBackup({
        backupDir: v8Dir,
        targetDbPath: path.join(offlineStateDir, "bots.sqlite"),
        targetBlobDir: path.join(offlineStateDir, "home-blobs"),
      });
      assert.equal(restored.manifest.db.schemaVersion, 8);
      const rows = yield* Effect.gen(function* () {
        const db = yield* BotPersistence.BotDatabase;
        return {
          health: yield* db.health,
          outcomes: yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly outcome_id: string; readonly result_state: string }>`
                  SELECT outcome_id, result_state FROM bot_run_outcomes
                `,
            ),
          ),
        };
      }).pipe(Effect.provide(botLayerFor(offlineStateDir)));
      assert.equal(rows.health.schemaVersion, 13);
      assert.deepEqual(rows.outcomes, [{ outcome_id: "outcome-pre-v9", result_state: "success" }]);
    }),
  ),
);

it.effect(
  "full backup round-trips model preferences through VACUUM INTO and both restore paths",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "prefs-backup-state");
        const blobDir = path.join(root, "prefs-backup-blobs");
        const backupDir = path.join(root, "prefs-backup");
        const botId = "bot-model-prefs-backup";
        const modelPreferences = {
          botDefaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
          workerDefaultModelSelection: null,
        } as const;

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          const bot = yield* repo.createBot({
            botId,
            name: "Prefs Backup Bot",
            modelPreferences,
          });
          assert.deepStrictEqual(bot.modelPreferences, modelPreferences);
          const manifest = yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
          assert.equal(manifest.db.schemaVersion, 13);
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const verification = yield* BotBackup.verifyBackup(backupDir);
        const backedUpRow = yield* attempt(async () => {
          const db = new NodeSqlite.DatabaseSync(verification.dbPath, { readOnly: true });
          try {
            const columns = db.prepare("SELECT name FROM pragma_table_info('bots')").all();
            const row = db
              .prepare("SELECT model_preferences_json FROM bots WHERE bot_id = ?")
              .get(botId);
            return {
              columns: columns.map((column) => String((column as { readonly name: unknown }).name)),
              modelPreferencesJson: (
                row as { readonly model_preferences_json: unknown } | undefined
              )?.model_preferences_json,
            };
          } finally {
            db.close();
          }
        });
        assert.include(backedUpRow.columns, "model_preferences_json");
        assert.equal(typeof backedUpRow.modelPreferencesJson, "string");
        assert.deepStrictEqual(
          JSON.parse(backedUpRow.modelPreferencesJson as string),
          modelPreferences,
        );

        const offlineStateDir = path.join(root, "prefs-offline");
        yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(offlineStateDir, "bots.sqlite"),
          targetBlobDir: path.join(offlineStateDir, "home-blobs"),
        });
        const offlineBot = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          return yield* repo.getBot(botId);
        }).pipe(Effect.provide(botLayerFor(offlineStateDir)));
        assert.deepStrictEqual(offlineBot.modelPreferences, modelPreferences);
        assert.equal(offlineBot.name, "Prefs Backup Bot");

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.updateBot({
            botId,
            modelPreferences: {
              botDefaultModelSelection: null,
              workerDefaultModelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-opus-4-6",
              },
            },
          });
          yield* BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir,
            stateDir,
            blobDir,
          });
          assert.deepStrictEqual((yield* repo.getBot(botId)).modelPreferences, modelPreferences);
        }).pipe(Effect.provide(botLayerFor(stateDir)));
      }),
    ),
);

it.effect(
  "restores a V10 backup offline, migrates it to V13 and keeps legacy model preferences absent",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "v10-backup-state");
        const blobDir = path.join(root, "v10-backup-blobs");
        const backupDir = path.join(root, "v10-backup");
        const botId = "bot-v10-backup";

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({
            botId,
            name: "Old V10 Bot",
            modelPreferences: {
              botDefaultModelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5-codex",
              },
            },
          });
          yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const verification = yield* BotBackup.verifyBackup(backupDir);
        const v10Dir = path.join(root, "v10-flat");
        yield* attempt(() =>
          NodeFSP.cp(NodePath.dirname(verification.dbPath), v10Dir, { recursive: true }),
        );
        yield* execOnDatabase(
          NodePath.join(v10Dir, "bots.sqlite"),
          `
          ALTER TABLE bots DROP COLUMN model_preferences_json;
          DELETE FROM bot_schema_migrations WHERE version >= 11;
          `,
        );
        yield* rewriteFlatBackupManifestAt(v10Dir, 10);
        const oldVerification = yield* BotBackup.verifyBackup(v10Dir);
        assert.equal(oldVerification.manifest.db.schemaVersion, 10);

        const stillLiveRefused = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return yield* Effect.flip(
            BotBackup.restoreBackupIntoLiveDatabase(db, {
              backupDir: v10Dir,
              stateDir,
              blobDir,
            }),
          );
        }).pipe(Effect.provide(botLayerFor(stateDir)));
        assert.equal(stillLiveRefused._tag, "BotBackupError");
        if (stillLiveRefused._tag === "BotBackupError") {
          assert.include(stillLiveRefused.detail, "schema version");
          assert.include(stillLiveRefused.detail, "13");
        }

        const offlineStateDir = path.join(root, "v10-offline");
        const restored = yield* BotBackup.restoreBackup({
          backupDir: v10Dir,
          targetDbPath: path.join(offlineStateDir, "bots.sqlite"),
          targetBlobDir: path.join(offlineStateDir, "home-blobs"),
        });
        assert.equal(restored.manifest.db.schemaVersion, 10);
        const outcome = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          const health = yield* db.health;
          const row = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly name: string;
                  readonly model_preferences_json: string | null;
                }>`
                  SELECT name, model_preferences_json FROM bots WHERE bot_id = ${botId}
                `,
            ),
          );
          const column = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly name: string;
                  readonly notnull: number;
                  readonly dflt_value: string | null;
                }>`
                  SELECT name, "notnull", dflt_value FROM pragma_table_info('bots')
                  WHERE name = 'model_preferences_json'
                `,
            ),
          );
          return {
            health,
            row,
            column,
            bot: yield* repo.getBot(botId),
          };
        }).pipe(Effect.provide(botLayerFor(offlineStateDir)));
        assert.equal(outcome.health.schemaVersion, 13);
        assert.equal(outcome.row[0]?.name, "Old V10 Bot");
        assert.isNull(outcome.row[0]?.model_preferences_json ?? null);
        assert.deepStrictEqual(outcome.column, [
          { name: "model_preferences_json", notnull: 0, dflt_value: null },
        ]);
        assert.deepStrictEqual(outcome.bot.modelPreferences, {});
      }),
    ),
);

it.effect(
  "V13 backups restore the schema and other data but strip webhook rows and deliveries",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "webhook-backup-state");
        const blobDir = path.join(root, "webhook-backup-blobs");
        const backupDir = path.join(root, "webhook-backup");
        yield* attempt(() => NodeFSP.mkdir(blobDir, { recursive: true }));
        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          const bot = yield* repo.createBot({
            botId: "bot-webhook-backup",
            name: "Webhook Backup Bot",
          });
          const automation = yield* repo.upsertAutomation({
            automationId: "auto-webhook-backup",
            botId: bot.botId,
            kind: "event",
            name: "Webhook rule",
            eventSource: "webhook",
            timeZone: "UTC",
            enabled: false,
            status: "paused",
            config: { prompt: "Handle the webhook." },
          });
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                  INSERT INTO bot_webhooks (
                    hook_id, bot_id, automation_id, chat_id, token_hash, token_ref,
                    hmac_enabled, hmac_secret_ref, enabled, created_at, updated_at,
                    rotated_at, revoked_at
                  ) VALUES (
                    'bwh_backup', ${bot.botId}, ${automation.automationId}, NULL,
                    'hash', 'ref', 0, NULL, 1, '2026-01-01T00:00:00.000Z',
                    '2026-01-01T00:00:00.000Z', NULL, NULL
                  )
                `;
                yield* sql`
                  INSERT INTO bot_webhook_deliveries (
                    delivery_row_id, hook_id, delivery_id, source, method, outcome,
                    run_id, received_at, created_at
                  ) VALUES (
                    'bwd_backup', 'bwh_backup', 'd1', 'direct', 'POST', 'accepted',
                    NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
                  )
                `;
              }),
            ),
          );
          const manifest = yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
          assert.equal(manifest.db.schemaVersion, 13);
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const restoredStateDir = path.join(root, "webhook-restored");
        const restored = yield* BotBackup.restoreBackup({
          backupDir,
          targetDbPath: path.join(restoredStateDir, "bots.sqlite"),
          targetBlobDir: path.join(restoredStateDir, "home-blobs"),
        });
        assert.equal(restored.manifest.db.schemaVersion, 13);
        const rows = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const webhooks = yield* sql<{ readonly hook_id: string }>`
                  SELECT hook_id FROM bot_webhooks
                `;
                const deliveries = yield* sql<{ readonly delivery_row_id: string }>`
                  SELECT delivery_row_id FROM bot_webhook_deliveries
                `;
                const automations = yield* sql<{
                  readonly automation_id: string;
                  readonly event_source: string | null;
                }>`
                  SELECT automation_id, event_source FROM automations
                  WHERE automation_id = 'auto-webhook-backup'
                `;
                const bots = yield* sql<{ readonly bot_id: string }>`
                  SELECT bot_id FROM bots WHERE bot_id = 'bot-webhook-backup'
                `;
                return {
                  health: yield* db.health,
                  webhooks,
                  deliveries,
                  automations,
                  bots,
                };
              }),
            ),
          );
        }).pipe(Effect.provide(botLayerFor(restoredStateDir)));
        assert.equal(rows.health.schemaVersion, 13);
        assert.deepEqual(rows.webhooks, []);
        assert.deepEqual(rows.deliveries, []);
        assert.deepEqual(rows.automations, [
          { automation_id: "auto-webhook-backup", event_source: "webhook" },
        ]);
        assert.deepEqual(rows.bots, [{ bot_id: "bot-webhook-backup" }]);
      }),
    ),
);

it.effect(
  "live backup restore removes orphaned webhook secret files from the target secrets directory",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const stateDir = path.join(root, "webhook-live-state");
        const blobDir = path.join(root, "webhook-live-blobs");
        const backupDir = path.join(root, "webhook-live-backup");
        const secretsDir = path.join(root, "webhook-live-secrets");
        const tokenRef = "bot-webhook-token-hook-live-token";
        const hmacRef = "bot-webhook-hmac-hook-live-hmac";
        yield* attempt(() => NodeFSP.mkdir(blobDir, { recursive: true }));
        yield* writeFile(path.join(secretsDir, `${tokenRef}.bin`), "token-secret");
        yield* writeFile(path.join(secretsDir, `${hmacRef}.bin`), "hmac-secret");

        yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repo = yield* BotRepository.BotRepository;
          const bot = yield* repo.createBot({
            botId: "bot-webhook-live",
            name: "Webhook Live Bot",
          });
          const automation = yield* repo.upsertAutomation({
            automationId: "auto-webhook-live",
            botId: bot.botId,
            kind: "event",
            name: "Webhook rule",
            eventSource: "webhook",
            timeZone: "UTC",
            enabled: false,
            status: "paused",
            config: { prompt: "Handle the webhook." },
          });
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                INSERT INTO bot_webhooks (
                  hook_id, bot_id, automation_id, chat_id, token_hash, token_ref,
                  hmac_enabled, hmac_secret_ref, enabled, created_at, updated_at,
                  rotated_at, revoked_at
                ) VALUES (
                  'bwh_live', ${bot.botId}, ${automation.automationId}, NULL, 'hash',
                  ${tokenRef}, 1, ${hmacRef}, 1, '2026-01-01T00:00:00.000Z',
                  '2026-01-01T00:00:00.000Z', NULL, NULL
                )
              `,
            ),
          );
          yield* BotBackup.createBackup({
            sourceDbPath: db.dbPath ?? path.join(stateDir, "bots.sqlite"),
            blobDir,
            backupDir,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        const restored = yield* Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          return yield* BotBackup.restoreBackupIntoLiveDatabase(db, {
            backupDir,
            stateDir,
            blobDir,
            secretsDir,
            freezePendingOutbound: true,
          });
        }).pipe(Effect.provide(botLayerFor(stateDir)));
        assert.equal(restored.schemaVersion, 13);

        const files = yield* attempt(() => NodeFSP.readdir(secretsDir));
        assert.notInclude(files, `${tokenRef}.bin`);
        assert.notInclude(files, `${hmacRef}.bin`);
      }),
    ),
);
