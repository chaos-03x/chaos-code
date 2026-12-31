import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotSchema from "./BotSchema.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "./BotRepository.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-store-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const botLayer = (stateDir: string) =>
  BotRepository.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const withBotStore = <A, E>(
  stateDir: string,
  use: Effect.Effect<A, E, BotPersistence.BotDatabase | BotRepository.BotRepository>,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(botLayer(stateDir)));

interface BotChangeRow {
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly bot_id: string | null;
  readonly version: number;
  readonly deleted: number;
}

const listBotChanges = (resourceKind: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<BotChangeRow>`
            SELECT resource_kind, resource_id, bot_id, version, deleted
            FROM bot_changes
            WHERE resource_kind = ${resourceKind}
            ORDER BY seq ASC
          `,
      ),
    );
  });

it.effect("applies BOT_FULL_MIGRATIONS on a fresh database and is idempotent on reopen", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const first = yield* withBotStore(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const health = yield* db.health;
          const migrations = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly version: number; readonly name: string }>`
                  SELECT version, name FROM bot_schema_migrations ORDER BY version
                `,
            ),
          );
          const tables = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly name: string }>`
                  SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
                `,
            ),
          );
          const indexes = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly name: string }>`
                  SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name
                `,
            ),
          );
          const automationColumns = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly name: string;
                  readonly notnull: number;
                  readonly dflt_value: string | null;
                }>`SELECT name, "notnull", dflt_value FROM pragma_table_info('automations')`,
            ),
          );
          const reapplied = yield* db.migrate;
          const bot = yield* repository.createBot({
            clientRequestId: "schema-bot",
            name: "Persistent Bot",
          });
          return { health, migrations, tables, indexes, automationColumns, reapplied, bot };
        }),
      );

      assert.isTrue(first.health.ok);
      assert.equal(first.health.schemaVersion, 13);
      assert.equal(first.health.latestMigrationVersion, 13);
      assert.deepStrictEqual(first.reapplied, []);
      assert.deepStrictEqual(first.migrations, [
        { version: 1, name: "CoreBotTables" },
        { version: 2, name: "UnifiedBotTables" },
        { version: 3, name: "CoreV2AuthoritativeSchema" },
        { version: 4, name: "PerBotPrWatchEventsAndAutomationState" },
        { version: 5, name: "BotRunOutcomesAndGroupMemberChats" },
        { version: 6, name: "BotFoldersAndOrder" },
        { version: 7, name: "BotCoordinatorActiveSwitch" },
        { version: 8, name: "BotSingleWriterHistoryOrder" },
        { version: 9, name: "BotRunOutcomeSettlement" },
        { version: 10, name: "BotFirstGreetingAndTidyCursor" },
        { version: 11, name: "BotModelPreferences" },
        { version: 12, name: "BotItemReassignment" },
        { version: 13, name: "BotWebhooks" },
      ]);
      const tableNames = first.tables.map((row) => row.name);
      for (const table of [
        "bots",
        "bot_session_bindings",
        "bot_home_files",
        "bot_memory_revisions",
        "chats",
        "chat_runs",
        "items",
        "item_comments",
        "item_links",
        "item_assignment_events",
        "waits",
        "automations",
        "bot_automation_runs",
        "bot_run_outcomes",
        "custom_templates",
        "connector_accounts",
      ]) {
        assert.include(tableNames, table);
      }
      assert.notInclude(tableNames, "automation_runs");
      const indexNames = first.indexes.map((row) => row.name);
      for (const index of [
        "bots_client_request_idx",
        "bot_memory_revisions_client_request_idx",
        "bot_session_bindings_identity_idx",
        "chats_active_home_idx",
        "items_creator_client_request_idx",
        "item_assignment_events_item_idx",
      ]) {
        assert.include(indexNames, index);
      }
      const timeZoneColumn = first.automationColumns.find((row) => row.name === "time_zone");
      assert.isDefined(timeZoneColumn);
      assert.equal(Number(timeZoneColumn?.notnull), 1);
      assert.isNull(timeZoneColumn?.dflt_value);

      const second = yield* withBotStore(
        stateDir,
        Effect.gen(function* () {
          const db = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const reapplied = yield* db.migrate;
          const health = yield* db.health;
          const bots = yield* repository.listBots();
          return { reapplied, health, bots };
        }),
      );
      assert.deepStrictEqual(second.reapplied, []);
      assert.isTrue(second.health.ok);
      assert.deepStrictEqual(
        second.bots.map((bot) => ({ botId: bot.botId, name: bot.name })),
        [{ botId: first.bot.botId, name: "Persistent Bot" }],
      );
    }),
  ),
);

it.effect("createBot is idempotent by clientRequestId and rejects a changed payload", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const input = {
          clientRequestId: "create-bot-1",
          name: "Review Bot",
        } as const;
        const first = yield* repository.createBot(input);
        const replay = yield* repository.createBot(input);
        assert.equal(replay.botId, first.botId);
        assert.equal(replay.clientRequestId, "create-bot-1");
        assert.equal((yield* repository.listBots()).length, 1);

        const conflict = yield* Effect.flip(
          repository.createBot({ clientRequestId: "create-bot-1", name: "Other Bot" }),
        );
        assert.equal(conflict._tag, "BotIdempotencyConflictError");

        const homeChats = yield* repository.listChats(first.botId, { kind: "home" });
        assert.lengthOf(homeChats, 1);
        assert.equal(homeChats[0]?.status, "open");

        const templated = yield* repository.createBot({
          clientRequestId: "create-bot-2",
          name: "Template Bot",
          templateId: "pr-review",
          projectBindings: [
            { projectId: "project-1", workspaceRoot: "/tmp/project-1", isPrimary: true },
          ],
          defaultMachine: "machine-a",
          activeEpoch: 3,
        });
        assert.equal(templated.templateId, "pr-review");
        assert.equal(templated.defaultMachine, "machine-a");
        assert.equal(templated.activeEpoch, 3);
        assert.deepStrictEqual(templated.projectBindings, [
          { projectId: "project-1", workspaceRoot: "/tmp/project-1", isPrimary: true },
        ]);

        const blank = yield* repository.createBot({
          clientRequestId: "create-bot-3",
          name: "Blank Bot",
        });
        assert.isNull(blank.templateId);
        assert.isNull(blank.defaultMachine);
        assert.equal(blank.activeEpoch, 1);
        assert.deepStrictEqual(blank.projectBindings, []);

        const paused = yield* repository.pauseBot(blank.botId);
        assert.equal(paused.status, "paused");
        assert.isNotNull(paused.pausedAt);
        const updated = yield* repository.updateBot({
          botId: blank.botId,
          name: "Renamed Blank Bot",
          status: "active",
        });
        assert.equal(updated.name, "Renamed Blank Bot");
        assert.equal(updated.status, "active");
        assert.isNull(updated.pausedAt);
      }),
    ),
  ),
);

it.effect(
  "persists independent model preferences, merges partial updates and preserves legacy absence",
  () =>
    withTempDir((stateDir) =>
      withBotStore(
        stateDir,
        Effect.gen(function* () {
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const readRaw = (botId: string) =>
            database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly model_preferences_json: string | null }>`
                    SELECT model_preferences_json FROM bots WHERE bot_id = ${botId} LIMIT 1
                  `,
              ),
            );

          const legacy = yield* repository.createBot({
            clientRequestId: "prefs-legacy",
            name: "Legacy Bot",
          });
          assert.deepStrictEqual(legacy.modelPreferences, {});
          assert.isNull((yield* readRaw(legacy.botId))[0]?.model_preferences_json ?? null);

          const botSelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
            options: [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          } as const;
          const workerSelection = {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          } as const;
          const configured = yield* repository.createBot({
            clientRequestId: "prefs-configured",
            name: "Configured Bot",
            modelPreferences: {
              botDefaultModelSelection: botSelection,
              workerDefaultModelSelection: workerSelection,
            },
          });
          assert.deepStrictEqual(configured.modelPreferences, {
            botDefaultModelSelection: botSelection,
            workerDefaultModelSelection: workerSelection,
          });
          const configuredRaw = JSON.parse(
            (yield* readRaw(configured.botId))[0]?.model_preferences_json ?? "null",
          ) as Record<string, unknown>;
          assert.deepStrictEqual(configuredRaw, {
            botDefaultModelSelection: botSelection,
            workerDefaultModelSelection: workerSelection,
          });
          assert.deepStrictEqual(
            (yield* repository.getBot(configured.botId)).modelPreferences,
            configured.modelPreferences,
          );

          const explicitDefault = yield* repository.createBot({
            name: "Default Bot",
            modelPreferences: { botDefaultModelSelection: null },
          });
          assert.deepStrictEqual(explicitDefault.modelPreferences, {
            botDefaultModelSelection: null,
          });
          assert.isFalse(
            Object.hasOwn(explicitDefault.modelPreferences, "workerDefaultModelSelection"),
          );
          const defaultRaw = JSON.parse(
            (yield* readRaw(explicitDefault.botId))[0]?.model_preferences_json ?? "null",
          ) as Record<string, unknown>;
          assert.deepStrictEqual(defaultRaw, { botDefaultModelSelection: null });
          assert.isFalse(Object.hasOwn(defaultRaw, "workerDefaultModelSelection"));

          const emptyPreferences = yield* repository.createBot({
            name: "Empty Preferences Bot",
            modelPreferences: {},
          });
          assert.deepStrictEqual(emptyPreferences.modelPreferences, {});
          assert.isNull(
            (yield* readRaw(emptyPreferences.botId))[0]?.model_preferences_json ?? null,
          );

          const invalid = yield* Effect.flip(
            repository.createBot({
              name: "Invalid Preferences Bot",
              modelPreferences: {
                botDefaultModelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "   ",
                },
              } as never,
            }),
          );
          assert.equal(invalid._tag, "BotValidationError");
          if (invalid._tag === "BotValidationError") {
            assert.equal(invalid.field, "modelPreferences");
          }

          const workerUpdate = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.1-codex",
            options: [{ id: "reasoningEffort", value: "low" }],
          } as const;
          const workerOnly = yield* repository.updateBot({
            botId: configured.botId,
            modelPreferences: { workerDefaultModelSelection: workerUpdate },
          });
          assert.deepStrictEqual(workerOnly.modelPreferences, {
            botDefaultModelSelection: botSelection,
            workerDefaultModelSelection: workerUpdate,
          });

          const resetBot = yield* repository.updateBot({
            botId: configured.botId,
            modelPreferences: { botDefaultModelSelection: null },
          });
          assert.deepStrictEqual(resetBot.modelPreferences, {
            botDefaultModelSelection: null,
            workerDefaultModelSelection: workerUpdate,
          });
          assert.deepStrictEqual(
            JSON.parse((yield* readRaw(configured.botId))[0]?.model_preferences_json ?? "null"),
            {
              botDefaultModelSelection: null,
              workerDefaultModelSelection: workerUpdate,
            },
          );

          const resetWorker = yield* repository.updateBot({
            botId: configured.botId,
            modelPreferences: { workerDefaultModelSelection: null },
          });
          assert.deepStrictEqual(resetWorker.modelPreferences, {
            botDefaultModelSelection: null,
            workerDefaultModelSelection: null,
          });

          const rawBeforeRename = (yield* readRaw(configured.botId))[0]?.model_preferences_json;
          yield* repository.updateBot({ botId: configured.botId, name: "Renamed Configured Bot" });
          assert.equal(
            (yield* readRaw(configured.botId))[0]?.model_preferences_json,
            rawBeforeRename,
          );

          yield* repository.updateBot({
            botId: legacy.botId,
            name: "Renamed Legacy Bot",
          });
          assert.isNull((yield* readRaw(legacy.botId))[0]?.model_preferences_json ?? null);

          const legacyWorker = yield* repository.updateBot({
            botId: legacy.botId,
            modelPreferences: { workerDefaultModelSelection: workerSelection },
          });
          assert.deepStrictEqual(legacyWorker.modelPreferences, {
            workerDefaultModelSelection: workerSelection,
          });
          assert.isFalse(Object.hasOwn(legacyWorker.modelPreferences, "botDefaultModelSelection"));
          const legacyRaw = JSON.parse(
            (yield* readRaw(legacy.botId))[0]?.model_preferences_json ?? "null",
          ) as Record<string, unknown>;
          assert.deepStrictEqual(legacyRaw, { workerDefaultModelSelection: workerSelection });
          assert.isFalse(Object.hasOwn(legacyRaw, "botDefaultModelSelection"));

          const invalidUpdate = yield* Effect.flip(
            repository.updateBot({
              botId: legacy.botId,
              modelPreferences: {
                workerDefaultModelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "",
                },
              } as never,
            }),
          );
          assert.equal(invalidUpdate._tag, "BotValidationError");
          assert.deepStrictEqual(
            (yield* repository.getBot(legacy.botId)).modelPreferences,
            legacyWorker.modelPreferences,
          );
        }),
      ),
    ),
);

it.effect(
  "keeps model preferences in real config through creation replay and changed-request conflicts",
  () =>
    withTempDir((stateDir) =>
      withBotStore(
        stateDir,
        Effect.gen(function* () {
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const initial = {
            clientRequestId: "prefs-create-replay",
            name: "Replay Bot",
            modelPreferences: {
              botDefaultModelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5-codex",
              },
              workerDefaultModelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-sonnet-4-5",
              },
            },
          } as const;
          const created = yield* repository.createBot(initial);
          const replay = yield* repository.createBot(initial);
          assert.equal(replay.botId, created.botId);
          assert.deepStrictEqual(replay.modelPreferences, created.modelPreferences);
          assert.equal((yield* repository.listBots()).length, 1);

          const updatedPreferences = {
            botDefaultModelSelection: null,
            workerDefaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.1-codex",
            },
          } as const;
          yield* repository.updateBot({
            botId: created.botId,
            modelPreferences: updatedPreferences,
          });

          const replayAfterUpdate = yield* repository.createBot(initial);
          assert.equal(replayAfterUpdate.botId, created.botId);
          assert.deepStrictEqual(replayAfterUpdate.modelPreferences, updatedPreferences);

          const storedRequest = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly create_request_json: string | null }>`
                  SELECT create_request_json FROM bots WHERE bot_id = ${created.botId}
                `,
            ),
          );
          assert.include(storedRequest[0]?.create_request_json ?? "", "gpt-5-codex");

          const conflict = yield* Effect.flip(
            repository.createBot({
              ...initial,
              modelPreferences: {
                botDefaultModelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "different-model",
                },
              },
            }),
          );
          assert.equal(conflict._tag, "BotIdempotencyConflictError");
        }),
      ),
    ),
);

it.effect("resetHomeChat archives the old home chat while preserving bot state", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const bot = yield* repository.createBot({
          clientRequestId: "reset-bot",
          name: "Steady Bot",
          activeEpoch: 2,
          defaultMachine: "machine-b",
        });
        const oldHome = yield* repository.getHomeChat(bot.botId);
        const written = yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "remembered",
          baseVersion: 0,
          clientRequestId: "reset-memory",
        });
        const item = yield* repository.createItem({
          botId: bot.botId,
          chatId: oldHome.chatId,
          clientRequestId: "reset-item",
          title: "Keep working",
        });
        const wait = yield* repository.upsertWait({
          botId: bot.botId,
          chatId: oldHome.chatId,
          itemId: item.itemId,
          waitId: "reset-wait",
          reason: "Waiting on CI",
        });
        const automation = yield* repository.upsertAutomation({
          botId: bot.botId,
          automationId: "reset-automation",
          name: "Monday review",
          schedule: "0 9 * * 1",
          timeZone: "America/New_York",
        });

        const reset = yield* repository.resetHomeChat({ botId: bot.botId });
        assert.equal(reset.archivedChat?.chatId, oldHome.chatId);
        assert.equal(reset.archivedChat?.status, "archived");
        assert.isNotNull(reset.archivedChat?.archivedAt);
        assert.notEqual(reset.homeChat.chatId, oldHome.chatId);
        assert.equal(reset.homeChat.status, "open");
        assert.equal(reset.homeChat.kind, "home");

        const currentHome = yield* repository.getHomeChat(bot.botId);
        assert.equal(currentHome.chatId, reset.homeChat.chatId);
        assert.deepStrictEqual(yield* repository.getBot(bot.botId), bot);
        const chats = yield* repository.listChats(bot.botId);
        assert.lengthOf(chats, 2);
        assert.include(
          chats.map((chat) => chat.chatId),
          oldHome.chatId,
        );
        assert.include(
          chats.map((chat) => chat.chatId),
          reset.homeChat.chatId,
        );
        assert.deepStrictEqual(chats.map((chat) => chat.status).toSorted(), ["archived", "open"]);

        const file = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
        assert.equal(file.content, "remembered");
        assert.equal(file.revision, written.revision);
        assert.lengthOf(yield* repository.listMemoryRevisions(bot.botId), 1);

        const items = yield* repository.listItems(bot.botId);
        assert.deepStrictEqual(
          items.map((entry) => ({ itemId: entry.itemId, status: entry.status })),
          [{ itemId: item.itemId, status: "planned" }],
        );
        const waits = yield* repository.listActiveWaits({ botId: bot.botId });
        assert.deepStrictEqual(
          waits.map((entry) => ({ waitId: entry.waitId, status: entry.status })),
          [{ waitId: wait.waitId, status: "active" }],
        );
        const automations = yield* repository.listAutomations(bot.botId);
        assert.deepStrictEqual(
          automations.map((entry) => ({
            automationId: entry.automationId,
            timeZone: entry.timeZone,
            enabled: entry.enabled,
          })),
          [{ automationId: automation.automationId, timeZone: "America/New_York", enabled: true }],
        );
      }),
    ),
  ),
);

it.effect("writeHomeFile rejects stale baseVersion and undoMemoryRevision keeps full history", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const bot = yield* repository.createBot({ name: "Memory Bot" });

        const empty = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
        assert.equal(empty.revision, 0);
        assert.isNull(empty.content);

        const firstWrite = yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "v1",
          baseVersion: 0,
          clientRequestId: "memory-write-1",
        });
        assert.isFalse(firstWrite.replayed);
        assert.equal(firstWrite.revision, 1);
        const replay = yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "v1",
          baseVersion: 0,
          clientRequestId: "memory-write-1",
        });
        assert.isTrue(replay.replayed);
        assert.equal(replay.revision, firstWrite.revision);

        const stale = yield* Effect.flip(
          repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: "conflict",
            baseVersion: 0,
          }),
        );
        assert.equal(stale._tag, "BotMemoryVersionConflictError");
        if (stale._tag === "BotMemoryVersionConflictError") {
          assert.equal(stale.currentVersion, 1);
          assert.equal(stale.expectedVersion, 0);
        }

        const secondWrite = yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "v2",
          baseVersion: 1,
        });
        assert.equal(secondWrite.revision, 2);
        const notesWrite = yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "memory/notes.md",
          content: "notes",
          baseVersion: 0,
        });
        assert.equal(notesWrite.revision, 3);

        const undone = yield* repository.undoMemoryRevision({
          botId: bot.botId,
          revision: 1,
          clientRequestId: "undo-1",
        });
        assert.equal(undone.revision, 4);
        assert.equal(undone.revertedFromRevision, 1);
        assert.equal(undone.content, "v1");
        assert.equal(undone.path, "MEMORY.md");

        const file = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
        assert.equal(file.content, "v1");
        assert.equal(file.revision, 4);

        const revisions = yield* repository.listMemoryRevisions(bot.botId);
        assert.deepStrictEqual(
          revisions.map((entry) => ({
            revision: entry.revision,
            path: entry.path,
            content: entry.content,
            kind: entry.kind,
            revertedFromRevision: entry.revertedFromRevision,
          })),
          [
            {
              revision: 1,
              path: "MEMORY.md",
              content: "v1",
              kind: "write",
              revertedFromRevision: null,
            },
            {
              revision: 2,
              path: "MEMORY.md",
              content: "v2",
              kind: "write",
              revertedFromRevision: null,
            },
            {
              revision: 3,
              path: "memory/notes.md",
              content: "notes",
              kind: "write",
              revertedFromRevision: null,
            },
            {
              revision: 4,
              path: "MEMORY.md",
              content: "v1",
              kind: "undo",
              revertedFromRevision: 1,
            },
          ],
        );
        assert.lengthOf(
          yield* repository.listMemoryRevisions(bot.botId, { path: "memory/notes.md" }),
          1,
        );
      }),
    ),
  ),
);

it.effect("writeHomeFilesAtomic commits every file or rolls them all back", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const bot = yield* repository.createBot({ name: "Atomic Memory Bot" });
        yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: "v1",
          baseVersion: 0,
        });

        const batch = [
          {
            path: "MEMORY.md",
            content: "v2",
            baseVersion: 1,
            clientRequestId: "atomic-memory-1",
          },
          {
            path: "memory/notes.md",
            content: "notes",
            baseVersion: 0,
            clientRequestId: "atomic-notes-1",
          },
        ] as const;
        const written = yield* repository.writeHomeFilesAtomic({
          botId: bot.botId,
          writes: batch,
        });
        assert.deepStrictEqual(
          written.map((entry) => ({
            path: entry.path,
            content: entry.content,
            revision: entry.revision,
            replayed: entry.replayed,
          })),
          [
            { path: "MEMORY.md", content: "v2", revision: 2, replayed: false },
            { path: "memory/notes.md", content: "notes", revision: 3, replayed: false },
          ],
        );
        assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, "v2");
        assert.equal((yield* repository.readHomeFile(bot.botId, "memory/notes.md")).revision, 3);

        const replay = yield* repository.writeHomeFilesAtomic({
          botId: bot.botId,
          writes: batch,
        });
        assert.deepStrictEqual(
          replay.map((entry) => ({ revision: entry.revision, replayed: entry.replayed })),
          [
            { revision: 2, replayed: true },
            { revision: 3, replayed: true },
          ],
        );
        assert.lengthOf(yield* repository.listMemoryRevisions(bot.botId), 3);

        const idempotencyConflict = yield* Effect.flip(
          repository.writeHomeFilesAtomic({
            botId: bot.botId,
            writes: [
              {
                path: "MEMORY.md",
                content: "other content",
                baseVersion: 2,
                clientRequestId: "atomic-memory-1",
              },
            ],
          }),
        );
        assert.equal(idempotencyConflict._tag, "BotIdempotencyConflictError");

        // The first write is valid on its own; the drifted second one must roll the whole batch
        // back, leaving both files exactly where they were.
        const conflict = yield* Effect.flip(
          repository.writeHomeFilesAtomic({
            botId: bot.botId,
            writes: [
              { path: "MEMORY.md", content: "should not land", baseVersion: 2 },
              { path: "memory/notes.md", content: "should not land", baseVersion: 0 },
            ],
          }),
        );
        assert.equal(conflict._tag, "BotMemoryVersionConflictError");
        if (conflict._tag === "BotMemoryVersionConflictError") {
          assert.equal(conflict.path, "memory/notes.md");
          assert.equal(conflict.expectedVersion, 0);
          assert.equal(conflict.currentVersion, 3);
        }
        const memoryAfter = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
        assert.equal(memoryAfter.content, "v2");
        assert.equal(memoryAfter.revision, 2);
        const notesAfter = yield* repository.readHomeFile(bot.botId, "memory/notes.md");
        assert.equal(notesAfter.content, "notes");
        assert.equal(notesAfter.revision, 3);
        assert.lengthOf(yield* repository.listMemoryRevisions(bot.botId), 3);

        const emptyPath = yield* Effect.flip(
          repository.writeHomeFilesAtomic({
            botId: bot.botId,
            writes: [{ path: "   ", content: "x", baseVersion: 2 }],
          }),
        );
        assert.equal(emptyPath._tag, "BotValidationError");
        const negativeVersion = yield* Effect.flip(
          repository.writeHomeFilesAtomic({
            botId: bot.botId,
            writes: [{ path: "MEMORY.md", content: "x", baseVersion: -1 }],
          }),
        );
        assert.equal(negativeVersion._tag, "BotValidationError");
        const missingBot = yield* Effect.flip(
          repository.writeHomeFilesAtomic({
            botId: "bot-missing",
            writes: [{ path: "MEMORY.md", content: "x", baseVersion: 0 }],
          }),
        );
        assert.equal(missingBot._tag, "BotNotFoundError");

        const single = yield* repository.writeHomeFilesAtomic({
          botId: bot.botId,
          writes: [{ path: "memory/standalone.md", content: "one", baseVersion: 0 }],
        });
        assert.deepStrictEqual(
          single.map((entry) => ({ path: entry.path, revision: entry.revision })),
          [{ path: "memory/standalone.md", revision: 4 }],
        );
      }),
    ),
  ),
);

it.effect("persists items, comments, links, and waits across database reopen", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const seeded = yield* withBotStore(
        stateDir,
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const bot = yield* repository.createBot({ name: "Work Bot" });
          const home = yield* repository.getHomeChat(bot.botId);
          const input = {
            botId: bot.botId,
            chatId: home.chatId,
            clientRequestId: "item-create-1",
            title: "Fix login regression",
            description: "Login fails on expired token",
            doneMeans: "Regression test passes",
          } as const;
          const item = yield* repository.createItem(input);
          const replay = yield* repository.createItem(input);
          assert.equal(replay.itemId, item.itemId);
          const conflict = yield* Effect.flip(
            repository.createItem({ ...input, title: "Different work" }),
          );
          assert.equal(conflict._tag, "BotIdempotencyConflictError");
          const working = yield* repository.updateItem({
            itemId: item.itemId,
            expectedVersion: item.version,
            status: "working",
          });
          assert.equal(working.version, 2);
          const stale = yield* Effect.flip(
            repository.updateItem({
              itemId: item.itemId,
              expectedVersion: 1,
              title: "Stale edit",
            }),
          );
          assert.equal(stale._tag, "BotItemVersionConflictError");
          const comment = yield* repository.addItemComment({
            itemId: item.itemId,
            clientRequestId: "comment-create-1",
            authorKind: "bot",
            authorId: bot.botId,
            body: "Found the cause in the token refresh path.",
          });
          const link = yield* repository.linkItemResource({
            itemId: item.itemId,
            kind: "pr",
            ref: "#4121",
            label: "Fix PR",
          });
          const wait = yield* repository.upsertWait({
            waitId: "wait-ci-1",
            botId: bot.botId,
            chatId: home.chatId,
            itemId: item.itemId,
            reason: "Waiting for CI",
            metadata: { check: "tests" },
          });
          return {
            botId: bot.botId,
            itemId: item.itemId,
            commentId: comment.commentId,
            linkRef: link.ref,
            waitId: wait.waitId,
            chatId: home.chatId,
          };
        }),
      );

      yield* withBotStore(
        stateDir,
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const item = yield* repository.getItem(seeded.itemId);
          assert.equal(item.title, "Fix login regression");
          assert.equal(item.status, "working");
          assert.equal(item.version, 2);
          assert.equal(item.doneMeans, "Regression test passes");

          const replay = yield* repository.createItem({
            botId: seeded.botId,
            chatId: seeded.chatId,
            clientRequestId: "item-create-1",
            title: "Fix login regression",
            description: "Login fails on expired token",
            doneMeans: "Regression test passes",
          });
          assert.equal(replay.itemId, seeded.itemId);

          const comments = yield* repository.listItemComments(seeded.itemId);
          assert.deepStrictEqual(
            comments.map((entry) => ({
              commentId: entry.commentId,
              authorKind: entry.authorKind,
              body: entry.body,
            })),
            [
              {
                commentId: seeded.commentId,
                authorKind: "bot",
                body: "Found the cause in the token refresh path.",
              },
            ],
          );

          const links = yield* repository.listItemLinks(seeded.itemId);
          assert.deepStrictEqual(
            links.map((entry) => ({ kind: entry.kind, ref: entry.ref, label: entry.label })),
            [{ kind: "pr", ref: seeded.linkRef, label: "Fix PR" }],
          );

          const active = yield* repository.listActiveWaits({
            botId: seeded.botId,
            itemId: seeded.itemId,
          });
          assert.deepStrictEqual(
            active.map((entry) => ({
              waitId: entry.waitId,
              status: entry.status,
              reason: entry.reason,
              metadata: entry.metadata,
            })),
            [
              {
                waitId: seeded.waitId,
                status: "active",
                reason: "Waiting for CI",
                metadata: { check: "tests" },
              },
            ],
          );

          const resolved = yield* repository.resolveWait({
            waitId: seeded.waitId,
            resolution: "CI green",
          });
          assert.equal(resolved.status, "resolved");
          assert.equal(resolved.resolution, "CI green");
          assert.isNotNull(resolved.resolvedAt);
          const persisted = yield* repository.getWait(seeded.waitId);
          assert.equal(persisted.status, "resolved");
          assert.lengthOf(yield* repository.listActiveWaits({ botId: seeded.botId }), 0);
        }),
      );
    }),
  ),
);

const deleteNow = "2026-01-01T00:00:00.000Z";

it.effect("deleteBot retires work that could still run but keeps its audit history", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const bot = yield* repository.createBot({ name: "Retiring Bot" });
        const botId = bot.botId;

        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            sql.unsafe(
              `INSERT INTO bot_groups (group_id, name, reply_mode_json, created_at, updated_at)
                 VALUES ('group-1', 'Room', '{}', ?, ?)`,
              [deleteNow, deleteNow],
            ),
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_group_members (group_id, machine_id, bot_id, handle, active, joined_at)
              VALUES ('group-1', 'local', ${botId}, 'retiring', 1, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_outbox_actions (
                action_id, idempotency_key, target_environment_id, target_thread_id, command_type,
                payload_json, payload_digest, bot_id, bot_epoch, status, lease_id,
                lease_expires_at, attempt_number, created_at, updated_at
              ) VALUES
                ('outbox-pending', 'outbox-pending', 'environment:delete', 'thread-1', 'thread.send',
                 '{}', 'digest', ${botId}, 1, 'pending', 'lease-1', ${deleteNow}, 1,
                 ${deleteNow}, ${deleteNow}),
                ('outbox-completed', 'outbox-completed', 'environment:delete', 'thread-1', 'thread.send',
                 '{}', 'digest', ${botId}, 1, 'completed', NULL, NULL, 1, ${deleteNow}, ${deleteNow}),
                ('outbox-unknown', 'outbox-unknown', 'environment:delete', 'thread-1', 'thread.send',
                 '{}', 'digest', ${botId}, 1, 'dispatched_unknown', 'lease-2', ${deleteNow}, 1,
                 ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_handoffs (
                handoff_id, client_request_id, request_json, source_environment_id,
                source_thread_id, message_position, target_kind, bot_id, binding_id, status,
                created_at, updated_at
              ) VALUES
                ('handoff-pending', 'handoff-pending', '{}', 'environment:source', 'thread-source',
                 1, 'existing', ${botId}, 'binding-1', 'pending', ${deleteNow}, ${deleteNow}),
                ('handoff-completed', 'handoff-completed', '{}', 'environment:source', 'thread-source',
                 1, 'existing', ${botId}, 'binding-1', 'completed', ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_automation_runs (
                run_id, automation_id, bot_id, trigger, dedupe_key, status, created_at, updated_at
              ) VALUES
                ('automation-run-pending', 'automation-1', ${botId}, 'schedule', 'dedupe-pending',
                 'dispatched', ${deleteNow}, ${deleteNow}),
                ('automation-run-completed', 'automation-1', ${botId}, 'schedule', 'dedupe-completed',
                 'completed', ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_run_outcomes (
                outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
                consumer_ref_json, result_state, run_wait_started_at, created_at, updated_at,
                delivered_at
              ) VALUES
                ('outcome-pending', ${botId}, 'environment:delete', 'thread-1', 'command-1', 'group',
                 '{}', 'pending', ${deleteNow}, ${deleteNow}, ${deleteNow}, NULL),
                ('outcome-delivered', ${botId}, 'environment:delete', 'thread-1', 'command-2',
                 'group', '{}', 'success', ${deleteNow}, ${deleteNow}, ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO connector_accounts (
                account_id, bot_id, platform, external_account_id, status, created_at, updated_at
              ) VALUES ('account-1', ${botId}, 'slack', 'ext-1', 'paired', ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_connector_outbound_intents (
                intent_id, platform, account_id, inbound_event_id, origin_json, body, status,
                attempt_count, created_at, updated_at
              ) VALUES
                ('intent-pending', 'slack', 'account-1', 'event-1', '{}', 'hello', 'pending', 0,
                 ${deleteNow}, ${deleteNow}),
                ('intent-sent', 'slack', 'account-1', 'event-1', '{}', 'hello', 'sent', 1,
                 ${deleteNow}, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_thread_control (
                environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
              ) VALUES ('environment:delete', 'thread-controlled', 'bot_managed', ${botId},
                'binding-1', 1, ${deleteNow})
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_workers (
                worker_id, idempotency_key, bot_id, item_id, chat_id, worker_environment_id,
                worker_thread_id, command_id, command_type, binding_id, outbox_action_id,
                bot_epoch, control_version, payload_json, created_at, updated_at
              ) VALUES ('worker-audit', 'worker-audit', ${botId}, 'item-1', 'chat-1',
                'environment:delete', 'thread-worker', 'command-worker', 'bot.worker.dispatch',
                'binding-1', 'outbox-worker', 1, 1, '{}', ${deleteNow}, ${deleteNow})
            `,
          ),
        );

        assert.isTrue(yield* repository.deleteBot(botId));

        const select = <A extends object>(query: string, params: ReadonlyArray<unknown>) =>
          database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe<A>(query, params)),
          );

        const members = yield* select<{
          active: number;
          left_at: string | null;
        }>("SELECT active, left_at FROM bot_group_members WHERE bot_id = ?", [botId]);
        assert.equal(members[0]?.active, 0);
        assert.isNotNull(members[0]?.left_at);

        const outbox = yield* select<{
          action_id: string;
          status: string;
          lease_id: string | null;
          last_error: string | null;
        }>(
          "SELECT action_id, status, lease_id, last_error FROM bot_outbox_actions WHERE bot_id = ?",
          [botId],
        );
        const byActionId = new Map(outbox.map((row) => [row.action_id, row]));
        assert.equal(byActionId.get("outbox-pending")?.status, "cancelled");
        assert.isNull(byActionId.get("outbox-pending")?.lease_id);
        assert.equal(byActionId.get("outbox-pending")?.last_error, "bot_deleted");
        assert.equal(byActionId.get("outbox-completed")?.status, "completed");
        assert.equal(byActionId.get("outbox-unknown")?.status, "dispatched_unknown");
        assert.equal(byActionId.get("outbox-unknown")?.lease_id, "lease-2");

        const handoffs = yield* select<{
          handoff_id: string;
          status: string;
          failure_reason: string | null;
        }>("SELECT handoff_id, status, failure_reason FROM bot_handoffs WHERE bot_id = ?", [botId]);
        const byHandoffId = new Map(handoffs.map((row) => [row.handoff_id, row]));
        assert.equal(byHandoffId.get("handoff-pending")?.status, "failed");
        assert.equal(byHandoffId.get("handoff-pending")?.failure_reason, "bot_deleted");
        assert.equal(byHandoffId.get("handoff-completed")?.status, "completed");
        assert.isNull(byHandoffId.get("handoff-completed")?.failure_reason);

        const automationRuns = yield* select<{
          run_id: string;
          status: string;
          error_code: string | null;
        }>("SELECT run_id, status, error_code FROM bot_automation_runs WHERE bot_id = ?", [botId]);
        const byRunId = new Map(automationRuns.map((row) => [row.run_id, row]));
        assert.equal(byRunId.get("automation-run-pending")?.status, "cancelled");
        assert.equal(byRunId.get("automation-run-pending")?.error_code, "bot_deleted");
        assert.equal(byRunId.get("automation-run-completed")?.status, "completed");
        assert.isNull(byRunId.get("automation-run-completed")?.error_code);

        const outcomes = yield* select<{
          outcome_id: string;
          result_state: string;
          error_code: string | null;
        }>("SELECT outcome_id, result_state, error_code FROM bot_run_outcomes WHERE bot_id = ?", [
          botId,
        ]);
        const byOutcomeId = new Map(outcomes.map((row) => [row.outcome_id, row]));
        // Only the open result is retired; the delivered one keeps its audit history.
        assert.equal(byOutcomeId.get("outcome-pending")?.result_state, "interrupted");
        assert.equal(byOutcomeId.get("outcome-pending")?.error_code, "bot_deleted");
        assert.equal(byOutcomeId.get("outcome-delivered")?.result_state, "success");

        const intents = yield* select<{ intent_id: string; status: string }>(
          "SELECT intent_id, status FROM bot_connector_outbound_intents WHERE account_id = 'account-1'",
          [],
        );
        const byIntentId = new Map(intents.map((row) => [row.intent_id, row]));
        assert.equal(byIntentId.get("intent-pending")?.status, "failed");
        assert.equal(byIntentId.get("intent-sent")?.status, "sent");

        const control = yield* select<{
          state: string;
          bot_id: string | null;
        }>(
          "SELECT state, bot_id FROM bot_thread_control WHERE thread_id = 'thread-controlled'",
          [],
        );
        assert.equal(control[0]?.state, "user_owned");
        assert.isNull(control[0]?.bot_id);

        const workers = yield* select<{ worker_id: string }>(
          "SELECT worker_id FROM bot_workers WHERE bot_id = ?",
          [botId],
        );
        assert.deepStrictEqual(
          workers.map((row) => row.worker_id),
          ["worker-audit"],
        );
        assert.isFalse(yield* repository.deleteBot(botId));
      }),
    ),
  ),
);

it.effect("saves, lists, updates, and deletes custom templates", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const created = yield* repository.saveCustomTemplate({
          name: "Release deputy",
          description: "Watches release readiness",
          category: "releases",
          mascot: "D1",
          template: { soul: "Track release blockers", schedules: [] },
        });
        assert.isTrue(created.templateId.startsWith("template-"));
        assert.deepStrictEqual(created.template, {
          soul: "Track release blockers",
          schedules: [],
        });
        assert.lengthOf(yield* repository.listCustomTemplates(), 1);

        const updated = yield* repository.saveCustomTemplate({
          templateId: created.templateId,
          name: "Release deputy v2",
          description: "Watches readiness and CI",
          category: "releases",
          mascot: "D1",
          template: { soul: "Track blockers and flaky checks", skills: ["release-readiness"] },
        });
        assert.equal(updated.templateId, created.templateId);
        assert.equal(updated.name, "Release deputy v2");
        assert.equal(updated.createdAt, created.createdAt);
        const listed = yield* repository.listCustomTemplates();
        assert.lengthOf(listed, 1);
        assert.deepStrictEqual(listed[0]?.template, {
          soul: "Track blockers and flaky checks",
          skills: ["release-readiness"],
        });

        assert.isTrue(yield* repository.deleteCustomTemplate(created.templateId));
        assert.lengthOf(yield* repository.listCustomTemplates(), 0);
        assert.isFalse(yield* repository.deleteCustomTemplate(created.templateId));
      }),
    ),
  ),
);

it.effect(
  "upsertHomeSnapshotFile keeps higher-revision metadata when a stale manifest arrives",
  () =>
    withTempDir((stateDir) =>
      withBotStore(
        stateDir,
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const readRow = () =>
            database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly revision: number;
                    readonly sha256: string;
                    readonly bytes: number;
                    readonly updated_at: string;
                  }>`SELECT revision, sha256, bytes, updated_at FROM bot_home_snapshot_files WHERE bot_id = 'snapshot-bot' AND path = 'MEMORY.md'`,
              ),
            );
          yield* repository.upsertHomeSnapshotFile({
            botId: "snapshot-bot",
            path: "MEMORY.md",
            revision: 3,
            sha256: "b".repeat(64),
            bytes: 30,
            updatedAt: "2026-12-03T00:00:00.000Z",
          });
          yield* repository.upsertHomeSnapshotFile({
            botId: "snapshot-bot",
            path: "MEMORY.md",
            revision: 1,
            sha256: "a".repeat(64),
            bytes: 10,
            updatedAt: "2026-12-01T00:00:00.000Z",
          });
          assert.deepStrictEqual(yield* readRow(), [
            {
              revision: 3,
              sha256: "b".repeat(64),
              bytes: 30,
              updated_at: "2026-12-03T00:00:00.000Z",
            },
          ]);
          yield* repository.upsertHomeSnapshotFile({
            botId: "snapshot-bot",
            path: "MEMORY.md",
            revision: 3,
            sha256: "c".repeat(64),
            bytes: 31,
            updatedAt: "2026-12-04T00:00:00.000Z",
          });
          assert.deepStrictEqual(yield* readRow(), [
            {
              revision: 3,
              sha256: "c".repeat(64),
              bytes: 31,
              updated_at: "2026-12-04T00:00:00.000Z",
            },
          ]);
        }),
      ),
    ),
);

it.effect("persists Bot folders and folder/position/pinned placement", () =>
  withTempDir((stateDir) =>
    withBotStore(
      stateDir,
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        assert.deepStrictEqual(yield* repository.listFolders(), []);

        const createdFolder = yield* repository.upsertFolder({
          name: "Work",
          position: 2,
          collapsed: true,
        });
        assert.isTrue(createdFolder.folderId.startsWith("folder-"));
        assert.equal(createdFolder.name, "Work");
        assert.equal(createdFolder.position, 2);
        assert.isTrue(createdFolder.collapsed);

        const renamed = yield* repository.upsertFolder({
          folderId: createdFolder.folderId,
          name: "Work in progress",
          position: 1,
          collapsed: false,
        });
        assert.equal(renamed.folderId, createdFolder.folderId);
        assert.equal(renamed.name, "Work in progress");
        assert.equal(renamed.position, 1);
        assert.isFalse(renamed.collapsed);
        assert.equal(renamed.createdAt, createdFolder.createdAt);

        const other = yield* repository.upsertFolder({ name: "Personal", position: 3 });
        const bot = yield* repository.createBot({ name: "Placed Bot" });
        const placed = yield* repository.updateBot({
          botId: bot.botId,
          folderId: createdFolder.folderId,
          position: 7,
          pinned: true,
        });
        assert.equal(placed.folderId, createdFolder.folderId);
        assert.equal(placed.position, 7);
        assert.isTrue(placed.pinned);

        const fetched = yield* repository.getBot(bot.botId);
        assert.equal(fetched.folderId, createdFolder.folderId);
        assert.equal(fetched.position, 7);
        assert.isTrue(fetched.pinned);
        assert.deepStrictEqual(
          (yield* repository.listFolders()).map((folder) => [folder.folderId, folder.position]),
          [
            [createdFolder.folderId, 1],
            [other.folderId, 3],
          ],
        );

        const missingFolder = yield* Effect.flip(
          repository.updateBot({ botId: bot.botId, folderId: "folder-missing" }),
        );
        assert.equal(missingFolder._tag, "BotValidationError");
        if (missingFolder._tag === "BotValidationError") {
          assert.equal(missingFolder.field, "folderId");
          assert.equal(missingFolder.reason, "folder does not exist");
        }
        assert.equal((yield* repository.getBot(bot.botId)).folderId, createdFolder.folderId);

        const changesBeforeDelete = yield* listBotChanges("bot");
        assert.isTrue(yield* repository.deleteFolder(createdFolder.folderId));
        const afterDelete = yield* repository.getBot(bot.botId);
        assert.isNull(afterDelete.folderId);
        assert.equal(afterDelete.position, 7);
        assert.isTrue(afterDelete.pinned);
        assert.deepStrictEqual(
          (yield* repository.listFolders()).map((folder) => folder.folderId),
          [other.folderId],
        );
        // Both the cleared bot and the folder itself must reach connected clients, or a client
        // that only polls changes keeps showing the deleted folder.
        const newChanges = (yield* listBotChanges("bot")).slice(changesBeforeDelete.length);
        assert.deepStrictEqual(
          newChanges.map((change) => ({
            resourceId: change.resource_id,
            botId: change.bot_id,
            deleted: Number(change.deleted) === 1,
          })),
          [
            { resourceId: bot.botId, botId: bot.botId, deleted: false },
            { resourceId: createdFolder.folderId, botId: null, deleted: true },
          ],
        );
        assert.isFalse(yield* repository.deleteFolder(createdFolder.folderId));
      }),
    ),
  ),
);
