import * as NodeServices from "@effect/platform-node/NodeServices";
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
      assert.equal(first.health.schemaVersion, 4);
      assert.equal(first.health.latestMigrationVersion, 4);
      assert.deepStrictEqual(first.reapplied, []);
      assert.deepStrictEqual(first.migrations, [
        { version: 1, name: "CoreBotTables" },
        { version: 2, name: "UnifiedBotTables" },
        { version: 3, name: "CoreV2AuthoritativeSchema" },
        { version: 4, name: "PerBotPrWatchEventsAndAutomationState" },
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
        "waits",
        "automations",
        "bot_automation_runs",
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
        "items_client_request_idx",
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
