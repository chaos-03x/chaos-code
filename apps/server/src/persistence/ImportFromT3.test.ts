// oxlint-disable effecttsgo/node-builtin-import -- The test creates live WAL fixtures with node:sqlite and checks source file hashes and timestamps directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";

import {
  defaultChaosCodeUserDataDir,
  defaultT3UserDataDir,
  formatT3UserDataSize,
  importT3UserDataSnapshot,
  scanT3UserData,
  T3ImportSourceMissingError,
  T3ImportTargetExistsError,
} from "./ImportFromT3.ts";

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
});
