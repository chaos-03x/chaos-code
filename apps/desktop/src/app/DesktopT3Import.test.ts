// oxlint-disable effecttsgo/node-builtin-import -- The tests build throwaway staged imports and inspect backup files directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { stageT3UserDataIncrementalInProcess } from "../../../server/src/persistence/ImportFromT3Incremental.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { applyPendingT3ImportIfPresent, startT3Import } from "./DesktopT3Import.ts";

const layerForStateDir = (root: string, stateDir: string) =>
  Layer.succeed(
    DesktopEnvironment.DesktopEnvironment,
    DesktopEnvironment.DesktopEnvironment.of({
      homeDirectory: root,
      stateDir,
      isDevelopment: false,
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
  );

const makeTempDir = (prefix: string) => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));

const listFiles = async (directory: string): Promise<ReadonlyArray<string>> => {
  try {
    return (await NodeFSP.readdir(directory)).sort();
  } catch {
    return [];
  }
};

const createDatabase = (databasePath: string, sql: string) => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
};

const createWalDatabaseWithUncheckpointedRow = async (databasePath: string) => {
  const sourcePath = `${databasePath}.fixture`;
  const database = new NodeSqlite.DatabaseSync(sourcePath);
  try {
    database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE msgs(n INTEGER); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO msgs VALUES(42);",
    );
    for (const suffix of ["", "-wal", "-shm"]) {
      await NodeFSP.copyFile(`${sourcePath}${suffix}`, `${databasePath}${suffix}`);
    }
  } finally {
    database.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      await NodeFSP.rm(`${sourcePath}${suffix}`, { force: true });
    }
  }
};

const writeStagedPending = async (input: {
  readonly pendingDir: string;
  readonly stagedDatabaseSql?: string;
  readonly copiedFiles?: ReadonlyArray<string>;
  readonly ready?: unknown;
}) => {
  await NodeFSP.mkdir(input.pendingDir, { recursive: true });
  if (input.stagedDatabaseSql !== undefined) {
    createDatabase(NodePath.join(input.pendingDir, "statev2.sqlite"), input.stagedDatabaseSql);
  }
  await NodeFSP.writeFile(
    NodePath.join(input.pendingDir, "ready.json"),
    JSON.stringify(
      input.ready ?? {
        version: 1,
        copiedFiles: input.copiedFiles ?? ["statev2.sqlite"],
      },
    ),
  );
};

const readScalar = (databasePath: string, sql: string): number => {
  const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare(sql).get() as { readonly n?: number | bigint } | undefined;
    return Number(row?.n);
  } finally {
    database.close();
  }
};

const INCREMENTAL_SCHEMA_SQL = `
CREATE TABLE projection_projects (
  project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
  scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  aggregate_kind TEXT NOT NULL, stream_id TEXT NOT NULL, stream_version INTEGER NOT NULL,
  event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, command_id TEXT,
  causation_event_id TEXT, correlation_id TEXT, actor_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
  application_event_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE orchestration_v2_projection_messages (
  message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL,
  streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_metadata (
  projection_name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL,
  last_sequence INTEGER NOT NULL, updated_at TEXT NOT NULL
);
`;

const makeIncrementalFixture = async () => {
  const root = await makeTempDir("chaos-desktop-t3-incremental-");
  const sourceDir = NodePath.join(root, ".t3", "userdata");
  const stateDir = NodePath.join(root, ".chaos-code", "userdata");
  await NodeFSP.mkdir(NodePath.join(sourceDir, "attachments"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
  const source = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, "statev2.sqlite"));
  try {
    source.exec(INCREMENTAL_SCHEMA_SQL);
    source.exec(`
      INSERT INTO projection_projects VALUES
        ('proj-existing', 'Source existing', '/source/existing', '[]', '${iso}', '${iso}'),
        ('proj-new', 'New project', '/source/new', '[]', '${iso}', '${iso}');
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('thread-existing', 'proj-existing', 'Source existing thread', 'codex', 'full-access', 'default', '${iso}', '${iso}', '{"id":"thread-existing","projectId":"proj-existing"}'),
        ('thread-new', 'proj-new', 'New thread', 'codex', 'full-access', 'default', '${iso}', '${iso}', '{"id":"thread-new","projectId":"proj-new"}');
      INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES
        ('ev-existing', 'thread', 'thread-existing', 0, 'thread.created', '${iso}', 'server', '{"id":"thread-existing"}', '{}', 2),
        ('ev-new', 'thread', 'thread-new', 0, 'thread.created', '${iso}', 'server', '{"id":"thread-new"}', '{}', 2);
      INSERT INTO orchestration_v2_projection_messages VALUES
        ('msg-new', 'thread-new', 'user', 0, '${iso}', '${iso}', '{"id":"msg-new","attachments":[{"id":"att-desktop","type":"image","name":"a.png","mimeType":"image/png","sizeBytes":4}]}');
      INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2, 1, '${iso}');
    `);
  } finally {
    source.close();
  }
  await NodeFSP.writeFile(NodePath.join(sourceDir, "attachments", "att-desktop.png"), "data");
  const target = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, "statev2.sqlite"));
  try {
    target.exec(INCREMENTAL_SCHEMA_SQL);
    target.exec(`
      INSERT INTO projection_projects VALUES
        ('proj-existing', 'Target existing', '/target/existing', '[]', '${iso}', '${iso}');
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('thread-existing', 'proj-existing', 'Target existing thread', 'codex', 'full-access', 'default', '${iso}', '${iso}', '{"id":"thread-existing","projectId":"proj-existing"}');
      INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES
        ('ev-target-existing', 'thread', 'thread-existing', 0, 'thread.created', '${iso}', 'server', '{"id":"thread-existing"}', '{}', 2);
      INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2, 1, '${iso}');
    `);
  } finally {
    target.close();
  }
  await NodeFSP.writeFile(NodePath.join(stateDir, "attachments", "keep.bin"), "keep");
  return { root, sourceDir, stateDir };
};

const iso = "2026-12-27T00:00:00.000Z";

describe("DesktopT3Import", () => {
  it.effect("returns immediately without touching disk when no pending import exists", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-noop-"));
      try {
        const stateDir = NodePath.join(root, ".chaos-code", "userdata");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(stateDir, "statev2.sqlite"), "existing-db");
          await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "{}");
        });
        const filesBefore = yield* Effect.promise(() => listFiles(stateDir));
        const applied = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );

        assert.isFalse(applied);
        assert.deepEqual(yield* Effect.promise(() => listFiles(stateDir)), filesBefore);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "statev2.sqlite"), "utf8"),
          ),
          "existing-db",
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "applies a staged import atomically, archives the old generation, and keeps consistent backups",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-apply-"));
        try {
          const stateDir = NodePath.join(root, ".chaos-code", "userdata");
          const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(stateDir, "themes"), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(pendingDir, "attachments"), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(pendingDir, "themes"), { recursive: true });
            createDatabase(
              NodePath.join(stateDir, "statev2.sqlite"),
              "CREATE TABLE old_state(n INTEGER); INSERT INTO old_state VALUES (7);",
            );
            createDatabase(
              NodePath.join(stateDir, "bots.sqlite"),
              "CREATE TABLE bot_state(n INTEGER); INSERT INTO bot_state VALUES (5);",
            );
            await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "old-settings");
            await NodeFSP.writeFile(NodePath.join(stateDir, "keybindings.json"), "old-keybindings");
            await NodeFSP.writeFile(
              NodePath.join(stateDir, "attachments", "old.bin"),
              "old-attachment",
            );
            await NodeFSP.writeFile(
              NodePath.join(stateDir, "themes", "old-theme.json"),
              "old-theme",
            );
            createDatabase(
              NodePath.join(pendingDir, "statev2.sqlite"),
              "CREATE TABLE new_state(n INTEGER); INSERT INTO new_state VALUES (1);",
            );
            await NodeFSP.writeFile(NodePath.join(pendingDir, "settings.json"), "new-settings");
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "keybindings.json"),
              "new-keybindings",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "attachments", "a.bin"),
              "new-attachment",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "themes", "nightfall.json"),
              "new-theme",
            );
            await NodeFSP.writeFile(
              NodePath.join(pendingDir, "ready.json"),
              JSON.stringify({
                version: 1,
                copiedFiles: [
                  "statev2.sqlite",
                  "attachments",
                  "themes",
                  "settings.json",
                  "keybindings.json",
                ],
              }),
            );
          });

          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isTrue(applied);

          const files = yield* Effect.promise(() => listFiles(stateDir));
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(NodePath.join(stateDir, "statev2.sqlite"), "SELECT n FROM new_state"),
              ),
            ),
            1,
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "settings.json"), "utf8"),
            ),
            "new-settings",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "keybindings.json"), "utf8"),
            ),
            "new-keybindings",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "attachments", "a.bin"), "utf8"),
            ),
            "new-attachment",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "themes", "nightfall.json"), "utf8"),
            ),
            "new-theme",
          );
          assert.isFalse(files.includes("statev2.sqlite-wal"));
          assert.isFalse(files.includes("statev2.sqlite-shm"));
          assert.isFalse(files.includes("statev2.sqlite-journal"));
          assert.isFalse(files.includes(".pending-t3-import"));
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(NodePath.join(stateDir, "bots.sqlite"), "SELECT n FROM bot_state"),
              ),
            ),
            5,
          );

          const dbBackups = files.filter((name) =>
            /^statev2\.sqlite\.pre-import-.+\.bak$/.test(name),
          );
          const settingsBackups = files.filter((name) =>
            /^settings\.json\.pre-import-.+\.bak$/.test(name),
          );
          const generations = files.filter(
            (name) => name.startsWith(".pre-import-") && !name.endsWith(".bak"),
          );
          assert.equal(dbBackups.length, 1);
          assert.equal(settingsBackups.length, 1);
          assert.equal(generations.length, 1);
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(NodePath.join(stateDir, dbBackups[0]!), "SELECT n FROM old_state"),
              ),
            ),
            7,
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, settingsBackups[0]!), "utf8"),
            ),
            "old-settings",
          );

          const generationDir = NodePath.join(stateDir, generations[0]!);
          const generationEntries = yield* Effect.promise(() => listFiles(generationDir));
          for (const entry of [
            "attachments",
            "themes",
            "settings.json",
            "keybindings.json",
            "statev2.sqlite",
            "bots.sqlite",
          ]) {
            assert.include(generationEntries, entry);
          }
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(generationDir, "attachments", "old.bin"), "utf8"),
            ),
            "old-attachment",
          );
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(NodePath.join(generationDir, "bots.sqlite"), "SELECT n FROM bot_state"),
              ),
            ),
            5,
          );

          const second = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isFalse(second);
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
  );

  it.effect("missing staged database preserves old attachments untouched", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-missing-db-"));
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(stateDir, "attachments", "old.txt"), "old");
          await NodeFSP.mkdir(NodePath.join(pendingDir, "attachments"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(pendingDir, "attachments", "new.txt"), "new");
          await NodeFSP.writeFile(
            NodePath.join(pendingDir, "ready.json"),
            JSON.stringify({ version: 1, copiedFiles: ["attachments"] }),
          );
        });

        const applied = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isFalse(applied);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old",
        );
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(pendingDir, "ready.json")).then(
              () => true,
              () => false,
            ),
          ),
        );
        const files = yield* Effect.promise(() => listFiles(stateDir));
        assert.isFalse(files.some((name) => name.startsWith(".pre-import-")));
        assert.isFalse(files.some((name) => name.includes(".pre-import-")));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("validates ready.json version and copiedFiles before mutating the target", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-ready-"));
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(stateDir, "attachments", "old.txt"), "old");
          createDatabase(
            NodePath.join(stateDir, "statev2.sqlite"),
            "CREATE TABLE old_state(n INTEGER); INSERT INTO old_state VALUES (3);",
          );
          await writeStagedPending({
            pendingDir,
            stagedDatabaseSql: "CREATE TABLE new_state(n INTEGER);",
            ready: { version: 2, copiedFiles: ["statev2.sqlite"] },
          });
        });

        const wrongVersion = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isFalse(wrongVersion);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old",
        );
        assert.equal(
          yield* Effect.promise(() =>
            Promise.resolve(
              readScalar(NodePath.join(stateDir, "statev2.sqlite"), "SELECT n FROM old_state"),
            ),
          ),
          3,
        );

        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(pendingDir, "ready.json"),
            JSON.stringify({ version: 1, copiedFiles: ["statev2.sqlite", "attachments"] }),
          ),
        );
        const missingListedEntry = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isFalse(missingListedEntry);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old",
        );
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(pendingDir, "ready.json")).then(
              () => true,
              () => false,
            ),
          ),
        );
        const files = yield* Effect.promise(() => listFiles(stateDir));
        assert.isFalse(files.some((name) => name.includes(".pre-import-")));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("preserves committed uncheckpointed WAL rows in the pre-import backup", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-wal-"));
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await createWalDatabaseWithUncheckpointedRow(NodePath.join(stateDir, "statev2.sqlite"));
          await writeStagedPending({
            pendingDir,
            stagedDatabaseSql: "CREATE TABLE newer(n INTEGER);",
            copiedFiles: ["statev2.sqlite"],
          });
        });

        const applied = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isTrue(applied);
        const files = yield* Effect.promise(() => listFiles(stateDir));
        const backupName = files.find((name) => /^statev2\.sqlite\.pre-import-.+\.bak$/.test(name));
        assert.isString(backupName);
        const backupPath = NodePath.join(stateDir, backupName!);
        assert.equal(
          yield* Effect.promise(() =>
            Promise.resolve(readScalar(backupPath, "SELECT COUNT(*) AS n FROM msgs WHERE n = 42")),
          ),
          1,
        );
        const backup = new NodeSqlite.DatabaseSync(backupPath, { readOnly: true });
        try {
          const quickCheck = backup.prepare("PRAGMA quick_check").get() as {
            readonly quick_check?: string;
          };
          assert.equal(quickCheck.quick_check, "ok");
        } finally {
          backup.close();
        }
        const generations = files.filter(
          (name) => name.startsWith(".pre-import-") && !name.endsWith(".bak"),
        );
        assert.equal(generations.length, 1);
        const generationEntries = yield* Effect.promise(() =>
          listFiles(NodePath.join(stateDir, generations[0]!)),
        );
        assert.include(generationEntries, "statev2.sqlite");
        assert.include(generationEntries, "statev2.sqlite-wal");
        assert.include(generationEntries, "statev2.sqlite-shm");
        assert.isFalse(files.includes("statev2.sqlite-wal"));
        assert.isFalse(files.includes("statev2.sqlite-shm"));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("locked server-owner.sqlite refuses import without mutating files", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-lock-"));
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
          createDatabase(
            NodePath.join(stateDir, "statev2.sqlite"),
            "CREATE TABLE old_state(n INTEGER); INSERT INTO old_state VALUES (9);",
          );
          await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "old-settings");
          await NodeFSP.writeFile(
            NodePath.join(stateDir, "attachments", "old.txt"),
            "old-attachment",
          );
          await writeStagedPending({
            pendingDir,
            stagedDatabaseSql: "CREATE TABLE new_state(n INTEGER);",
            copiedFiles: ["statev2.sqlite"],
          });
          await NodeFSP.mkdir(NodePath.join(pendingDir, "attachments"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(pendingDir, "attachments", "new.txt"), "new");
        });

        const lock = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, "server-owner.sqlite"));
        try {
          lock.exec("BEGIN EXCLUSIVE;");
          const filesBefore = yield* Effect.promise(() => listFiles(stateDir));
          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isFalse(applied);
          assert.deepEqual(yield* Effect.promise(() => listFiles(stateDir)), filesBefore);
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(NodePath.join(stateDir, "statev2.sqlite"), "SELECT n FROM old_state"),
              ),
            ),
            9,
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "settings.json"), "utf8"),
            ),
            "old-settings",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
            ),
            "old-attachment",
          );
          assert.isTrue(
            yield* Effect.promise(() =>
              NodeFSP.stat(NodePath.join(pendingDir, "ready.json")).then(
                () => true,
                () => false,
              ),
            ),
          );
        } finally {
          lock.close();
        }
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("rolls back mid-swap failure to the complete old generation", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-rollback-"));
      const pendingDirs: Array<string> = [];
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        pendingDirs.push(pendingDir);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
          await NodeFSP.mkdir(NodePath.join(stateDir, "themes"), { recursive: true });
          await createWalDatabaseWithUncheckpointedRow(NodePath.join(stateDir, "statev2.sqlite"));
          await NodeFSP.writeFile(NodePath.join(stateDir, "settings.json"), "old-settings");
          await NodeFSP.writeFile(NodePath.join(stateDir, "keybindings.json"), "old-keybindings");
          await NodeFSP.writeFile(
            NodePath.join(stateDir, "attachments", "old.txt"),
            "old-attachment",
          );
          await NodeFSP.writeFile(NodePath.join(stateDir, "themes", "old.json"), "old-theme");
          await writeStagedPending({
            pendingDir,
            stagedDatabaseSql: "CREATE TABLE new_state(n INTEGER);",
            copiedFiles: [
              "statev2.sqlite",
              "attachments",
              "themes",
              "settings.json",
              "keybindings.json",
            ],
          });
          await NodeFSP.mkdir(NodePath.join(pendingDir, "attachments"), { recursive: true });
          await NodeFSP.mkdir(NodePath.join(pendingDir, "themes"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(pendingDir, "settings.json"), "new-settings");
          await NodeFSP.writeFile(NodePath.join(pendingDir, "keybindings.json"), "new-keybindings");
          await NodeFSP.writeFile(
            NodePath.join(pendingDir, "attachments", "new.txt"),
            "new-attachment",
          );
          await NodeFSP.writeFile(NodePath.join(pendingDir, "themes", "new.json"), "new-theme");
          await NodeFSP.chmod(pendingDir, 0o555);
        });

        try {
          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(root, stateDir)),
          );
          assert.isFalse(applied);
        } finally {
          yield* Effect.promise(() => NodeFSP.chmod(pendingDir, 0o755));
        }

        assert.equal(
          yield* Effect.promise(() =>
            Promise.resolve(
              readScalar(
                NodePath.join(stateDir, "statev2.sqlite"),
                "SELECT COUNT(*) AS n FROM msgs WHERE n = 42",
              ),
            ),
          ),
          1,
        );
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "settings.json"), "utf8"),
          ),
          "old-settings",
        );
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "keybindings.json"), "utf8"),
          ),
          "old-keybindings",
        );
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old-attachment",
        );
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "themes", "old.json"), "utf8"),
          ),
          "old-theme",
        );
        const files = yield* Effect.promise(() => listFiles(stateDir));
        assert.isFalse(files.some((name) => name.includes(".pre-import-")));
        assert.isFalse(files.some((name) => name.includes("pre-import-")));
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(pendingDir, "ready.json")).then(
              () => true,
              () => false,
            ),
          ),
        );
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(pendingDir, "attachments", "new.txt")).then(
              () => true,
              () => false,
            ),
          ),
        );
      } finally {
        for (const pendingDir of pendingDirs) {
          yield* Effect.promise(() => NodeFSP.chmod(pendingDir, 0o755).catch(() => undefined));
        }
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect("rejects corrupt or unsupported staged databases before mutating the target", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => makeTempDir("chaos-code-t3-pending-preflight-"));
      try {
        const stateDir = NodePath.join(root, "userdata");
        const pendingDir = NodePath.join(stateDir, ".pending-t3-import");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(stateDir, "attachments"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(stateDir, "attachments", "old.txt"), "old");
          createDatabase(
            NodePath.join(stateDir, "statev2.sqlite"),
            "CREATE TABLE old_state(n INTEGER); INSERT INTO old_state VALUES (11);",
          );
          await NodeFSP.mkdir(pendingDir, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(pendingDir, "statev2.sqlite"),
            "not a sqlite database",
          );
          await NodeFSP.writeFile(
            NodePath.join(pendingDir, "ready.json"),
            JSON.stringify({ version: 1, copiedFiles: ["statev2.sqlite"] }),
          );
        });

        const corrupt = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isFalse(corrupt);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old",
        );
        assert.equal(
          yield* Effect.promise(() =>
            Promise.resolve(
              readScalar(NodePath.join(stateDir, "statev2.sqlite"), "SELECT n FROM old_state"),
            ),
          ),
          11,
        );

        yield* Effect.promise(async () => {
          await NodeFSP.rm(NodePath.join(pendingDir, "statev2.sqlite"), { force: true });
          createDatabase(
            NodePath.join(pendingDir, "statev2.sqlite"),
            "CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO effect_sql_migrations VALUES (189, 'FutureMigration');",
          );
        });
        const unsupported = yield* applyPendingT3ImportIfPresent().pipe(
          Effect.provide(layerForStateDir(root, stateDir)),
        );
        assert.isFalse(unsupported);
        assert.equal(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(stateDir, "attachments", "old.txt"), "utf8"),
          ),
          "old",
        );
        const files = yield* Effect.promise(() => listFiles(stateDir));
        assert.isFalse(files.some((name) => name.includes(".pre-import-")));
        assert.isTrue(
          yield* Effect.promise(() =>
            NodeFSP.stat(NodePath.join(pendingDir, "ready.json")).then(
              () => true,
              () => false,
            ),
          ),
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "starts an incremental import through the desktop path and applies it on relaunch",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(() => makeIncrementalFixture());
        try {
          const layer = Layer.mergeAll(
            layerForStateDir(fixture.root, fixture.stateDir),
            Layer.succeed(HostProcess.Environment, {
              CHAOS_CODE_T3_DATA_DIR: fixture.sourceDir,
            }),
          );
          const status = yield* startT3Import({ mode: "incremental" }).pipe(Effect.provide(layer));
          assert.equal(status.progress.phase, "ready_to_relaunch");
          assert.equal(status.progress.mode, "incremental");
          assert.equal(status.progress.incrementalSummary?.threadsImported, 1);
          assert.equal(status.progress.incrementalSummary?.threadsSkipped, 1);
          assert.equal(status.progress.incrementalSummary?.projectsImported, 1);
          assert.equal(status.progress.incrementalSummary?.attachmentsCopied, 1);
          assert.isTrue(status.pendingImportReady);

          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(fixture.root, fixture.stateDir)),
          );
          assert.isTrue(applied);
          assert.isFalse(
            yield* Effect.promise(() =>
              NodeFSP.stat(NodePath.join(fixture.stateDir, ".pending-t3-import")).then(
                () => true,
                () => false,
              ),
            ),
          );
          const targetDbPath = NodePath.join(fixture.stateDir, "statev2.sqlite");
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(
                  targetDbPath,
                  "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-new'",
                ),
              ),
            ),
            1,
          );
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(
                  targetDbPath,
                  "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-existing' AND title = 'Target existing thread'",
                ),
              ),
            ),
            1,
          );
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(
                  targetDbPath,
                  "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads",
                ),
              ),
            ),
            2,
          );
          assert.equal(
            yield* Effect.promise(() =>
              Promise.resolve(
                readScalar(
                  targetDbPath,
                  "SELECT COUNT(*) AS n FROM projection_projects WHERE project_id = 'proj-existing' AND title = 'Target existing'",
                ),
              ),
            ),
            1,
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(fixture.stateDir, "attachments", "att-desktop.png"),
                "utf8",
              ),
            ),
            "data",
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(fixture.stateDir, "attachments", "keep.bin"), "utf8"),
            ),
            "keep",
          );
          const secondApply = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(fixture.root, fixture.stateDir)),
          );
          assert.isFalse(secondApply);
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "rolls back an incremental relaunch collision without losing files or target rows",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(() => makeIncrementalFixture());
        try {
          yield* Effect.promise(() =>
            stageT3UserDataIncrementalInProcess({
              sourceDir: fixture.sourceDir,
              targetDir: fixture.stateDir,
            }),
          );
          const targetDbPath = NodePath.join(fixture.stateDir, "statev2.sqlite");
          const beforeRows = readScalar(
            targetDbPath,
            "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads",
          );
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              NodePath.join(fixture.stateDir, "attachments", "att-desktop.png"),
              "conflict",
            ),
          );
          const failed = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(fixture.root, fixture.stateDir)),
          );
          assert.isFalse(failed);
          assert.equal(
            readScalar(
              targetDbPath,
              "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads",
            ),
            beforeRows,
          );
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(fixture.stateDir, "attachments", "att-desktop.png"),
                "utf8",
              ),
            ),
            "conflict",
          );
          assert.isTrue(
            yield* Effect.promise(() =>
              NodeFSP.stat(
                NodePath.join(fixture.stateDir, ".pending-t3-import", "ready.json"),
              ).then(
                () => true,
                () => false,
              ),
            ),
          );

          yield* Effect.promise(() =>
            NodeFSP.rm(NodePath.join(fixture.stateDir, "attachments", "att-desktop.png")),
          );
          const applied = yield* applyPendingT3ImportIfPresent().pipe(
            Effect.provide(layerForStateDir(fixture.root, fixture.stateDir)),
          );
          assert.isTrue(applied);
          assert.equal(
            yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(fixture.stateDir, "attachments", "att-desktop.png"),
                "utf8",
              ),
            ),
            "data",
          );
          assert.equal(
            readScalar(
              targetDbPath,
              "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-new'",
            ),
            1,
          );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(fixture.root, { recursive: true, force: true }));
        }
      }),
  );
});
