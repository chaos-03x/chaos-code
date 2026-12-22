// oxlint-disable effecttsgo/node-builtin-import -- Tests create backup fixtures and inspect restored SQLite files directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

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
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";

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
        assert.equal(verification.manifest.db.schemaVersion, 3);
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
