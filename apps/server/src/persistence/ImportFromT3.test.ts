// oxlint-disable effecttsgo/node-builtin-import -- The test creates live WAL fixtures with node:sqlite and checks source file hashes and timestamps directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeWorkerThreads from "node:worker_threads";

import { assert, describe, it } from "@effect/vitest";

import {
  defaultChaosCodeUserDataDir,
  defaultT3UserDataDir,
  formatT3UserDataSize,
  importT3UserDataConfigOnly,
  importT3UserDataSnapshot,
  inspectT3UserDataFast,
  scanT3UserData,
  stageT3UserDataFullSnapshot,
  T3ImportSourceMissingError,
  T3ImportTargetExistsError,
  T3ImportUnsupportedMigrationError,
} from "./ImportFromT3.ts";
import { migrationManifest } from "./Migrations.ts";

const LIVE_WAL_WRITER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(workerData.databasePath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA busy_timeout = 5000;");
const insert = db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?)");
let index = 0;
try {
  while (Atomics.load(workerData.stop, 0) === 0) {
    insert.run("live-" + index, "project-1", "Live " + index);
    index += 1;
    Atomics.store(workerData.writes, 0, index);
  }
} catch (error) {
  Atomics.store(workerData.writes, 0, -1);
  throw error;
} finally {
  db.close();
}
`;

interface FileFingerprint {
  readonly mtimeNs: string;
  readonly sha256: string;
}

const fingerprint = async (path: string): Promise<FileFingerprint> => {
  const stat = await NodeFSP.stat(path, { bigint: true });
  const bytes = await NodeFSP.readFile(path);
  return {
    mtimeNs: stat.mtimeNs.toString(),
    sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
  };
};

const exists = async (path: string): Promise<boolean> =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

const migrationHistoryThrough = (head: number): ReadonlyArray<readonly [number, string]> =>
  migrationManifest.filter(([id]) => id <= head).map(([id, name]) => [id, name] as const);

const writeMigrationDatabase = async (
  databasePath: string,
  migrations: ReadonlyArray<readonly [number, string]>,
): Promise<void> => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec(
      "CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT NOT NULL);",
    );
    const insert = database.prepare(
      "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (?, ?)",
    );
    for (const [id, name] of migrations) insert.run(id, name);
  } finally {
    database.close();
  }
};

const expectRejection = async <E extends Error>(
  effect: Promise<unknown>,
  errorType: new (...args: any[]) => E,
): Promise<E> => {
  try {
    await effect;
  } catch (error) {
    assert.instanceOf(error, errorType);
    return error as E;
  }
  throw new Error(`Expected promise to reject with ${errorType.name}`);
};

const makeLiveWalsource = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-t3-import-test-"));
  const sourceDir = NodePath.join(root, "t3-userdata");
  const targetDir = NodePath.join(root, "chaos-code-userdata");
  await NodeFSP.mkdir(NodePath.join(sourceDir, "attachments", "nested"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sourceDir, "themes"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sourceDir, "secrets"), { recursive: true });

  const writer = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
  writer.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT);
    CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT);
    CREATE TABLE auth_pairing_links (id TEXT PRIMARY KEY, credential TEXT);
    CREATE TABLE auth_sessions (session_id TEXT PRIMARY KEY, subject TEXT);
    CREATE TABLE auth_connect_devices (proof_key_thumbprint TEXT PRIMARY KEY);
  `);
  writer.prepare("INSERT INTO projection_projects VALUES (?, ?)").run("project-1", "One");
  writer.prepare("INSERT INTO projection_projects VALUES (?, ?)").run("project-2", "Two");
  writer
    .prepare("INSERT INTO projection_threads VALUES (?, ?, ?)")
    .run("thread-1", "project-1", "First");
  writer
    .prepare("INSERT INTO projection_threads VALUES (?, ?, ?)")
    .run("thread-2", "project-1", "Second");
  writer
    .prepare("INSERT INTO projection_threads VALUES (?, ?, ?)")
    .run("thread-3", "project-2", "Third");
  writer.prepare("INSERT INTO auth_pairing_links VALUES (?, ?)").run("pair-1", "secret-token");
  writer.prepare("INSERT INTO auth_sessions VALUES (?, ?)").run("session-1", "subject-1");
  writer.prepare("INSERT INTO auth_connect_devices VALUES (?)").run("thumbprint-1");

  await NodeFSP.writeFile(
    NodePath.join(sourceDir, "attachments", "nested", "image.bin"),
    Buffer.from("attachment-bytes-123"),
  );
  await NodeFSP.writeFile(
    NodePath.join(sourceDir, "settings.json"),
    JSON.stringify({ theme: "dark" }),
  );
  await NodeFSP.writeFile(NodePath.join(sourceDir, "keybindings.json"), JSON.stringify({}));
  await NodeFSP.writeFile(NodePath.join(sourceDir, "themes", "nightfall.json"), JSON.stringify({}));
  await NodeFSP.writeFile(NodePath.join(sourceDir, "environment-id"), "official-environment-id\n");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "server-runtime.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "secrets", "pairing.bin"), "secret");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "server-owner.sqlite"), "lock");
  await NodeFSP.writeFile(NodePath.join(sourceDir, "server-owner.sqlite.lock"), "lock");

  const sourceNames = async () => (await NodeFSP.readdir(sourceDir)).sort();

  return { root, sourceDir, targetDir, writer, sourceNames };
};

describe("ImportFromT3", () => {
  it("uses isolated default data directories", () => {
    assert.equal(defaultChaosCodeUserDataDir("/home/alice"), "/home/alice/.chaos-code/userdata");
    assert.equal(defaultT3UserDataDir("/home/alice"), "/home/alice/.t3/userdata");
    assert.equal(formatT3UserDataSize(0), "0 B");
    assert.equal(formatT3UserDataSize(1536), "1.50 KiB");
  });

  it("captures live WAL frames without modifying the source and filters unsafe state", async () => {
    const fixture = await makeLiveWalsource();
    try {
      const sourceDbPath = NodePath.join(fixture.sourceDir, "statev2.sqlite");
      const sourceWalPath = `${sourceDbPath}-wal`;
      const sourceShmPath = `${sourceDbPath}-shm`;
      const dbBefore = await fingerprint(sourceDbPath);
      const walBefore = await fingerprint(sourceWalPath);
      const shmBefore = await fingerprint(sourceShmPath);
      const namesBefore = await fixture.sourceNames();
      assert.isAbove((await NodeFSP.stat(sourceWalPath)).size, 0);

      const summary = await scanT3UserData(fixture.sourceDir);
      assert.isTrue(summary.exists);
      assert.equal(summary.projectsCount, 2);
      assert.equal(summary.threadsCount, 3);
      assert.equal(summary.attachmentBytes, "attachment-bytes-123".length);
      assert.isTrue(summary.hasSettings);
      assert.isTrue(summary.hasKeybindings);
      assert.isTrue(summary.hasThemes);
      for (const skipped of [
        "environment-id",
        "server-runtime.json",
        "secrets",
        "server-owner.sqlite",
        "server-owner.sqlite.lock",
      ]) {
        assert.include(summary.skippedFiles, skipped);
      }

      const result = await importT3UserDataSnapshot({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
      });

      assert.equal(result.databasePath, NodePath.join(fixture.targetDir, "statev2.sqlite"));
      assert.deepEqual(result.strippedTokenTables, [
        "auth_connect_devices",
        "auth_pairing_links",
        "auth_sessions",
      ]);
      assert.isFalse(await exists(NodePath.join(fixture.targetDir, "statev2.sqlite-wal")));
      assert.isFalse(await exists(NodePath.join(fixture.targetDir, "statev2.sqlite-shm")));
      assert.isTrue(await exists(NodePath.join(fixture.targetDir, "statev2.sqlite")));

      for (const copied of ["attachments", "settings.json", "keybindings.json", "themes"]) {
        assert.isTrue(await exists(NodePath.join(fixture.targetDir, copied)));
      }
      assert.equal(
        await NodeFSP.readFile(
          NodePath.join(fixture.targetDir, "attachments", "nested", "image.bin"),
          "utf8",
        ),
        "attachment-bytes-123",
      );
      for (const excluded of [
        "environment-id",
        "server-runtime.json",
        "secrets",
        "server-owner.sqlite",
        "server-owner.sqlite.lock",
      ]) {
        assert.isFalse(await exists(NodePath.join(fixture.targetDir, excluded)));
      }

      const imported = new NodeSqlite.DatabaseSync(
        NodePath.join(fixture.targetDir, "statev2.sqlite"),
        {
          readOnly: true,
        },
      );
      try {
        const projects = imported
          .prepare("SELECT project_id FROM projection_projects ORDER BY 1")
          .all();
        const threads = imported
          .prepare("SELECT thread_id FROM projection_threads ORDER BY 1")
          .all();
        assert.deepEqual(
          projects.map((row) => (row as { project_id: string }).project_id),
          ["project-1", "project-2"],
        );
        assert.deepEqual(
          threads.map((row) => (row as { thread_id: string }).thread_id),
          ["thread-1", "thread-2", "thread-3"],
        );
        for (const table of [
          "auth_pairing_links",
          "auth_sessions",
          "auth_connect_devices",
        ] as const) {
          const row = imported.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
            readonly count: number;
          };
          assert.equal(row.count, 0);
        }
      } finally {
        imported.close();
      }

      assert.deepEqual(await fixture.sourceNames(), namesBefore);
      assert.deepEqual(await fingerprint(sourceDbPath), dbBefore);
      assert.deepEqual(await fingerprint(sourceWalPath), walBefore);
      assert.deepEqual(await fingerprint(sourceShmPath), shmBefore);
    } finally {
      fixture.writer.close();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("inspects live T3 data with metadata only and copies nothing", async () => {
    const fixture = await makeLiveWalsource();
    try {
      const sourceDbPath = NodePath.join(fixture.sourceDir, "statev2.sqlite");
      const dbBefore = await fingerprint(sourceDbPath);
      const walBefore = await fingerprint(`${sourceDbPath}-wal`);
      const shmBefore = await fingerprint(`${sourceDbPath}-shm`);
      const namesBefore = await fixture.sourceNames();

      const inspection = await inspectT3UserDataFast(fixture.sourceDir, fixture.targetDir);

      assert.isTrue(inspection.sourceExists);
      assert.equal(inspection.sourceDir, fixture.sourceDir);
      assert.equal(inspection.targetDir, fixture.targetDir);
      assert.isAbove(inspection.databaseBytes, 0);
      assert.isNumber(inspection.databaseModifiedAt);
      assert.equal(inspection.attachmentBytes, "attachment-bytes-123".length);
      assert.isTrue(inspection.hasSettings);
      assert.isTrue(inspection.hasKeybindings);
      assert.isTrue(inspection.hasThemes);
      assert.isFalse(inspection.targetDatabaseExists);
      assert.equal(inspection.targetDatabaseBytes, 0);
      assert.isFalse(inspection.pendingImportReady);
      for (const skipped of [
        "auth_*",
        "peer_environment_links",
        "environment-id",
        "secrets",
        "server-runtime.json",
      ]) {
        assert.include(inspection.skippedFiles, skipped);
      }

      assert.deepEqual(await fixture.sourceNames(), namesBefore);
      assert.deepEqual(await fingerprint(sourceDbPath), dbBefore);
      assert.deepEqual(await fingerprint(`${sourceDbPath}-wal`), walBefore);
      assert.deepEqual(await fingerprint(`${sourceDbPath}-shm`), shmBefore);
      assert.isFalse(await exists(fixture.targetDir));
    } finally {
      fixture.writer.close();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("imports only settings, keybindings, and themes in config_only mode", async () => {
    const fixture = await makeLiveWalsource();
    try {
      const sourceDbPath = NodePath.join(fixture.sourceDir, "statev2.sqlite");
      const dbBefore = await fingerprint(sourceDbPath);
      const walBefore = await fingerprint(`${sourceDbPath}-wal`);
      const shmBefore = await fingerprint(`${sourceDbPath}-shm`);
      const attachmentBefore = await fingerprint(
        NodePath.join(fixture.sourceDir, "attachments", "nested", "image.bin"),
      );
      await NodeFSP.mkdir(NodePath.join(fixture.targetDir, "attachments"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(fixture.targetDir, "settings.json"),
        JSON.stringify({ theme: "old" }),
      );
      await NodeFSP.writeFile(
        NodePath.join(fixture.targetDir, "attachments", "keep.bin"),
        "keep-me",
      );

      const result = await importT3UserDataConfigOnly({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
      });

      assert.sameMembers([...result.copiedFiles], ["settings.json", "keybindings.json", "themes"]);
      assert.equal(result.copiedFiles.includes("statev2.sqlite"), false);
      assert.equal(result.copiedFiles.includes("attachments"), false);
      assert.equal(result.backupPaths.length, 1);
      assert.match(result.backupPaths[0] ?? "", /settings\.json\.pre-import-.+\.bak$/);
      assert.deepEqual(JSON.parse(await NodeFSP.readFile(result.backupPaths[0] ?? "", "utf8")), {
        theme: "old",
      });
      assert.deepEqual(
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(fixture.targetDir, "settings.json"), "utf8"),
        ),
        { theme: "dark" },
      );
      assert.isTrue(await exists(NodePath.join(fixture.targetDir, "keybindings.json")));
      assert.isTrue(await exists(NodePath.join(fixture.targetDir, "themes", "nightfall.json")));
      assert.isFalse(await exists(NodePath.join(fixture.targetDir, "statev2.sqlite")));
      assert.isFalse(await exists(NodePath.join(fixture.targetDir, "statev2.sqlite-wal")));
      assert.equal(
        await NodeFSP.readFile(NodePath.join(fixture.targetDir, "attachments", "keep.bin"), "utf8"),
        "keep-me",
      );
      assert.deepEqual(await fingerprint(sourceDbPath), dbBefore);
      assert.deepEqual(await fingerprint(`${sourceDbPath}-wal`), walBefore);
      assert.deepEqual(await fingerprint(`${sourceDbPath}-shm`), shmBefore);
      assert.deepEqual(
        await fingerprint(NodePath.join(fixture.sourceDir, "attachments", "nested", "image.bin")),
        attachmentBefore,
      );
    } finally {
      fixture.writer.close();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("stages a full snapshot while another SQLite handle actively writes the live WAL", async () => {
    const fixture = await makeLiveWalsource();
    const progressPhases: Array<string> = [];
    const stop = new Int32Array(new SharedArrayBuffer(4));
    const writes = new Int32Array(new SharedArrayBuffer(4));
    const liveWriter = new NodeWorkerThreads.Worker(LIVE_WAL_WRITER_SOURCE, {
      eval: true,
      workerData: {
        databasePath: NodePath.join(fixture.sourceDir, "statev2.sqlite"),
        stop,
        writes,
      },
    });
    let writerStopped = false;
    const stopWriter = async () => {
      if (writerStopped) return;
      writerStopped = true;
      Atomics.store(stop, 0, 1);
      await new Promise<void>((resolve) => {
        liveWriter.once("exit", () => resolve());
      });
    };
    try {
      let observedWrites = 0;
      while ((observedWrites = Atomics.load(writes, 0)) === 0) {
        Atomics.wait(writes, 0, 0, 5);
      }
      assert.isAbove(observedWrites, 0);
      const writesBefore = Atomics.load(writes, 0);
      const result = await stageT3UserDataFullSnapshot({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
        onProgress: (phase) => progressPhases.push(phase),
      });
      const writesAfter = Atomics.load(writes, 0);
      await stopWriter();

      assert.isAbove(writesAfter, writesBefore);
      assert.include(progressPhases, "inspecting");
      assert.include(progressPhases, "copying_database");
      assert.include(progressPhases, "sanitizing_database");
      assert.include(progressPhases, "copying_attachments");
      assert.include(progressPhases, "copying_config");
      assert.equal(progressPhases.at(-1), "ready_to_relaunch");
      assert.isFalse(progressPhases.includes("failed"));
      assert.isTrue(await exists(result.readyPath));
      assert.isTrue(await exists(NodePath.join(result.pendingDir, "ready.json")));
      assert.isTrue(await exists(result.databasePath));
      assert.isFalse(await exists(`${result.databasePath}-wal`));
      assert.isFalse(await exists(`${result.databasePath}-shm`));
      assert.deepEqual(result.strippedTokenTables, [
        "auth_connect_devices",
        "auth_pairing_links",
        "auth_sessions",
      ]);

      const imported = new NodeSqlite.DatabaseSync(result.databasePath, { readOnly: true });
      try {
        const integrity = imported.prepare("PRAGMA integrity_check").get() as {
          readonly integrity_check?: string;
        };
        assert.equal(integrity.integrity_check, "ok");
        const threadCount = imported
          .prepare("SELECT COUNT(*) AS count FROM projection_threads")
          .get() as { readonly count: number };
        assert.isTrue(Number(threadCount.count) >= 3);
        for (const table of [
          "auth_pairing_links",
          "auth_sessions",
          "auth_connect_devices",
        ] as const) {
          const row = imported.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
            readonly count: number;
          };
          assert.equal(row.count, 0);
        }
      } finally {
        imported.close();
      }
      assert.isFalse(await exists(`${result.pendingDir}-wal`));
    } finally {
      if (!writerStopped) await liveWriter.terminate();
      fixture.writer.close();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite an existing target database unless overwrite is explicit", async () => {
    const fixture = await makeLiveWalsource();
    try {
      await importT3UserDataSnapshot({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
      });
      const targetDbPath = NodePath.join(fixture.targetDir, "statev2.sqlite");
      const targetBefore = await fingerprint(targetDbPath);

      await expectRejection(
        importT3UserDataSnapshot({
          sourceDir: fixture.sourceDir,
          targetDir: fixture.targetDir,
        }),
        T3ImportTargetExistsError,
      );
      assert.deepEqual(await fingerprint(targetDbPath), targetBefore);

      const overwritten = await importT3UserDataSnapshot({
        sourceDir: fixture.sourceDir,
        targetDir: fixture.targetDir,
        overwrite: true,
      });
      assert.equal(overwritten.databasePath, targetDbPath);
      const imported = new NodeSqlite.DatabaseSync(targetDbPath, { readOnly: true });
      try {
        const count = imported
          .prepare("SELECT COUNT(*) AS count FROM projection_threads")
          .get() as {
          readonly count: number;
        };
        assert.equal(count.count, 3);
      } finally {
        imported.close();
      }
    } finally {
      fixture.writer.close();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("handles missing source directories and fails cleanly when the source database is gone", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-t3-import-missing-"));
    try {
      const missingDir = NodePath.join(root, "missing");
      const targetDir = NodePath.join(root, "target");
      const summary = await scanT3UserData(missingDir);
      assert.isFalse(summary.exists);
      assert.equal(summary.projectsCount, 0);
      assert.equal(summary.threadsCount, 0);
      assert.isFalse(summary.hasSettings);
      assert.isFalse(summary.hasKeybindings);
      assert.isFalse(summary.hasThemes);

      await expectRejection(
        importT3UserDataSnapshot({ sourceDir: missingDir, targetDir }),
        T3ImportSourceMissingError,
      );
      assert.isFalse(await exists(NodePath.join(targetDir, "statev2.sqlite")));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("reports whether the target folder contains a bots.sqlite database", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-t3-import-bots-"));
    try {
      const sourceDir = NodePath.join(root, "source");
      const targetDir = NodePath.join(root, "target");
      await NodeFSP.mkdir(sourceDir);
      await NodeFSP.mkdir(targetDir);
      assert.isFalse(
        (await inspectT3UserDataFast(sourceDir, targetDir)).targetHasBotsDatabase === true,
      );
      await NodeFSP.writeFile(NodePath.join(targetDir, "bots.sqlite"), "bot-db");
      assert.isTrue(
        (await inspectT3UserDataFast(sourceDir, targetDir)).targetHasBotsDatabase === true,
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("preflights migration compatibility, accepting 173/185/188/192 and rejecting 193, skipped, and corrupt databases", async () => {
    const root = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "chaos-t3-import-migrations-"),
    );
    try {
      for (const head of [173, 185, 188, 192] as const) {
        const sourceDir = NodePath.join(root, `source-${head}`);
        const targetDir = NodePath.join(root, `target-${head}`);
        await NodeFSP.mkdir(sourceDir);
        await writeMigrationDatabase(
          NodePath.join(sourceDir, "statev2.sqlite"),
          migrationHistoryThrough(head),
        );
        const staged = await stageT3UserDataFullSnapshot({ sourceDir, targetDir });
        assert.isTrue(await exists(NodePath.join(staged.pendingDir, "statev2.sqlite")));
      }

      const newerSource = NodePath.join(root, "source-193");
      const newerTarget = NodePath.join(root, "target-193");
      await NodeFSP.mkdir(NodePath.join(newerSource, "attachments"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(newerSource, "attachments", "a.bin"), "attachment");
      await writeMigrationDatabase(NodePath.join(newerSource, "statev2.sqlite"), [
        ...migrationHistoryThrough(192),
        [193, "FutureMigration"],
      ]);
      const newerPhases: Array<string> = [];
      const newerError = await expectRejection(
        stageT3UserDataFullSnapshot({
          sourceDir: newerSource,
          targetDir: newerTarget,
          onProgress: (phase) => newerPhases.push(phase),
        }),
        T3ImportUnsupportedMigrationError,
      );
      assert.include(newerError.message, "193_FutureMigration");
      assert.notInclude(newerPhases, "copying_attachments");
      assert.isFalse(await exists(NodePath.join(newerTarget, ".pending-t3-import")));

      const skippedSource = NodePath.join(root, "source-skipped");
      const skippedTarget = NodePath.join(root, "target-skipped");
      await NodeFSP.mkdir(skippedSource);
      await writeMigrationDatabase(
        NodePath.join(skippedSource, "statev2.sqlite"),
        migrationHistoryThrough(192).filter(([id]) => id !== 173),
      );
      const skippedError = await expectRejection(
        stageT3UserDataFullSnapshot({ sourceDir: skippedSource, targetDir: skippedTarget }),
        T3ImportUnsupportedMigrationError,
      );
      assert.include(skippedError.message, "would skip 173_");

      const corruptSource = NodePath.join(root, "source-corrupt");
      const corruptTarget = NodePath.join(root, "target-corrupt");
      await NodeFSP.mkdir(corruptSource);
      await NodeFSP.writeFile(
        NodePath.join(corruptSource, "statev2.sqlite"),
        Buffer.from("not a sqlite database"),
      );
      await expectRejection(
        stageT3UserDataFullSnapshot({ sourceDir: corruptSource, targetDir: corruptTarget }),
        T3ImportUnsupportedMigrationError,
      );
      assert.isFalse(await exists(NodePath.join(corruptTarget, ".pending-t3-import")));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("disarms imported execution authority while preserving history and paused task definitions", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-t3-import-disarm-"));
    try {
      const sourceDir = NodePath.join(root, "source");
      const targetDir = NodePath.join(root, "target");
      await NodeFSP.mkdir(NodePath.join(sourceDir, "attachments"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(sourceDir, "attachments", "keep.bin"), "keep-me");
      const database = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
      database.exec(`
        CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY);
        CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY);
        CREATE TABLE scheduled_tasks (
          task_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL,
          next_run_at TEXT,
          last_run_status TEXT NOT NULL,
          webhook_token TEXT,
          webhook_secret TEXT,
          pending_outcome_message_id TEXT
        );
        CREATE TABLE scheduled_task_webhook_pending (delivery_id TEXT PRIMARY KEY);
        CREATE TABLE workflow_triggers (trigger_id TEXT PRIMARY KEY, next_at TEXT);
        CREATE TABLE workflow_hooks (hook_id TEXT PRIMARY KEY, token TEXT);
        CREATE TABLE pending_settle_scripts (thread_id TEXT PRIMARY KEY);
        CREATE TABLE orchestration_v2_effect_outbox (effect_id TEXT PRIMARY KEY);
        CREATE TABLE orchestration_v2_effect_outbox_next (effect_id TEXT PRIMARY KEY);
        CREATE TABLE workflow_runs (run_id TEXT PRIMARY KEY);
        CREATE TABLE peer_environment_links (link_id TEXT PRIMARY KEY, token TEXT);
        INSERT INTO projection_projects VALUES ('project-1');
        INSERT INTO projection_threads VALUES ('thread-1');
        INSERT INTO scheduled_tasks VALUES
          ('due-completed', 1, '2026-12-22T12:00:00Z', 'completed', 'tok-1', 'sec-1', 'msg-1'),
          ('due-running', 1, '2026-12-22T12:00:00Z', 'running', 'tok-2', 'sec-2', 'msg-2');
        INSERT INTO scheduled_task_webhook_pending VALUES ('delivery-1');
        INSERT INTO workflow_triggers VALUES ('trigger-1', '2026-12-22T12:00:00Z');
        INSERT INTO workflow_hooks VALUES ('hook-1', 'hook-secret');
        INSERT INTO pending_settle_scripts VALUES ('thread-1');
        INSERT INTO orchestration_v2_effect_outbox VALUES ('effect-1');
        INSERT INTO orchestration_v2_effect_outbox_next VALUES ('effect-2');
        INSERT INTO workflow_runs VALUES ('run-1');
        INSERT INTO peer_environment_links VALUES ('link-1', 'peer-token');
      `);
      database.close();

      const staged = await stageT3UserDataFullSnapshot({ sourceDir, targetDir });
      const imported = new NodeSqlite.DatabaseSync(staged.databasePath, { readOnly: true });
      try {
        const due = imported
          .prepare(
            "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND last_run_status <> 'running'",
          )
          .get("2026-12-27T00:00:00Z") as { readonly count: number | bigint };
        assert.equal(Number(due.count), 0);
        const tasks = imported
          .prepare(
            "SELECT task_id, enabled, next_run_at, last_run_status, webhook_token, webhook_secret, pending_outcome_message_id FROM scheduled_tasks ORDER BY task_id",
          )
          .all() as ReadonlyArray<Record<string, unknown>>;
        assert.equal(tasks.length, 2);
        assert.equal(tasks[0]?.task_id, "due-completed");
        assert.equal(Number(tasks[0]?.enabled), 0);
        assert.isNull(tasks[0]?.next_run_at);
        assert.equal(tasks[0]?.last_run_status, "completed");
        assert.isNull(tasks[0]?.webhook_token);
        assert.isNull(tasks[0]?.webhook_secret);
        assert.isNull(tasks[0]?.pending_outcome_message_id);
        assert.equal(tasks[1]?.task_id, "due-running");
        assert.equal(Number(tasks[1]?.enabled), 0);
        assert.isNull(tasks[1]?.next_run_at);
        assert.equal(tasks[1]?.last_run_status, "interrupted");
        for (const table of [
          "scheduled_task_webhook_pending",
          "workflow_triggers",
          "workflow_hooks",
          "pending_settle_scripts",
          "orchestration_v2_effect_outbox",
          "orchestration_v2_effect_outbox_next",
          "peer_environment_links",
        ] as const) {
          const row = imported.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
            readonly count: number | bigint;
          };
          assert.equal(Number(row.count), 0);
        }
        for (const table of [
          "projection_projects",
          "projection_threads",
          "workflow_runs",
        ] as const) {
          const row = imported.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
            readonly count: number | bigint;
          };
          assert.equal(Number(row.count), 1);
        }
      } finally {
        imported.close();
      }
      assert.equal(
        await NodeFSP.readFile(NodePath.join(staged.pendingDir, "attachments", "keep.bin"), "utf8"),
        "keep-me",
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});
