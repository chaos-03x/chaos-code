import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import { BOT_TEMPLATE_SKILL_TEXT } from "../catalog/botTemplateSkills.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnContextService from "./BotTurnContextService.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bots-runtime-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const botRepositoryLayer = (stateDir: string) =>
  BotRepository.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const runtimeLayer = (stateDir: string) =>
  Layer.mergeAll(BotTurnContextService.layer, BotService.layer).pipe(
    Layer.provideMerge(botRepositoryLayer(stateDir)),
  );

const withBotRuntime = <A, E>(
  stateDir: string,
  use: Effect.Effect<
    A,
    E,
    | BotService.BotService
    | BotTurnContextService.BotTurnContextService
    | BotRepository.BotRepository
    | BotPersistence.BotDatabase
  >,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(runtimeLayer(stateDir)));

const countConnectorAccounts = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM connector_accounts WHERE bot_id = ${botId}
          `,
      ),
    );
    return Number(rows[0]?.count ?? 0);
  });

it.effect(
  "creates blank and template bots with materialized skills, paused schedules and home chat",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;

          const blank = yield* bots.createBotBlank({ name: "Blank Bot" });
          assert.equal(blank.bot.name, "Blank Bot");
          assert.equal(blank.bot.templateId, null);
          assert.equal(blank.homeChat.kind, "home");
          assert.equal(blank.homeChat.status, "open");
          assert.deepStrictEqual(blank.skills, []);
          assert.deepStrictEqual(blank.automations, []);

          const template = yield* bots.createBotFromTemplate({
            templateId: "dependency-updates",
            name: "Dependency Bot",
            clientRequestId: "template-create-1",
            timeZone: "America/New_York",
          });
          assert.equal(template.bot.templateId, "dependency-updates");
          assert.equal(template.homeChat.kind, "home");
          assert.equal(template.homeChat.status, "open");
          assert.deepStrictEqual(template.skills, ["skills/dependency-upgrade/SKILL.md"]);

          const skillFile = yield* repository.readHomeFile(
            template.bot.botId,
            "skills/dependency-upgrade/SKILL.md",
          );
          assert.equal(skillFile.content, BOT_TEMPLATE_SKILL_TEXT["dependency-upgrade"]);
          const setupFile = yield* repository.readHomeFile(
            template.bot.botId,
            "template/setup.json",
          );
          assert.include(setupFile.content ?? "", "dependency-updates");

          assert.equal(template.automations.length, 1);
          const schedule = template.automations[0];
          assert.equal(schedule?.enabled, false);
          assert.equal(schedule?.status, "paused");
          assert.equal(schedule?.timeZone, "America/New_York");
          assert.equal(schedule?.schedule, "0 9 * * 1");
          assert.equal(schedule?.chatId, template.homeChat.chatId);
          const storedAutomations = yield* repository.listAutomations(template.bot.botId);
          assert.equal(storedAutomations.length, 1);
          assert.equal(storedAutomations[0]?.enabled, false);

          const replay = yield* bots.createBotFromTemplate({
            templateId: "dependency-updates",
            name: "Dependency Bot",
            clientRequestId: "template-create-1",
            timeZone: "America/New_York",
          });
          assert.equal(replay.bot.botId, template.bot.botId);
          assert.equal(replay.automations.length, 1);
          assert.equal((yield* repository.listBots()).length, 2);

          const settings = yield* bots.saveCustomTemplate({
            name: "My template",
            template: {
              skills: ["status-brief", { name: "custom-local", content: "Do local work." }],
              schedules: [
                {
                  id: "weekly",
                  when: "Mondays",
                  what: "Weekly brief",
                  rrule: "0 9 * * 1",
                  prompt: "Write a brief.",
                  enabledByDefault: false,
                },
              ],
              soul: "You write briefs.",
              memory: "Owner likes short briefs.",
            },
          });
          assert.equal((yield* bots.listCustomTemplates()).length, 1);
          const custom = yield* bots.createBotFromCustomTemplate({
            templateId: settings.templateId,
            name: "Custom Bot",
            timeZone: "Europe/Paris",
          });
          assert.deepStrictEqual(custom.skills, [
            "skills/status-brief/SKILL.md",
            "skills/custom-local/SKILL.md",
          ]);
          assert.equal(
            (yield* repository.readHomeFile(custom.bot.botId, "SOUL.md")).content,
            "You write briefs.",
          );
          assert.equal(
            (yield* repository.readHomeFile(custom.bot.botId, "MEMORY.md")).content,
            "Owner likes short briefs.",
          );
          assert.equal(custom.automations.length, 1);
          assert.equal(custom.automations[0]?.enabled, false);
          assert.equal(custom.automations[0]?.timeZone, "Europe/Paris");
          assert.isTrue(yield* bots.deleteCustomTemplate(settings.templateId));
          assert.equal((yield* bots.listCustomTemplates()).length, 0);
          assert.isTrue((yield* bots.listTemplates()).length > 0);
        }),
      ),
    ),
);

it.effect("deletes a half-created bot when schedule seeding fails", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const failed = yield* bots
          .createBotFromTemplate({
            templateId: "dependency-updates",
            name: "Broken Bot",
            clientRequestId: "broken-template-create",
            onSeedSchedule: () =>
              new BotRepository.BotValidationError({
                field: "schedule",
                reason: "injected seed failure",
              }),
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(failed));
        assert.equal((yield* repository.listBots()).length, 0);
        const database = yield* BotPersistence.BotDatabase;
        const outbox = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count
                FROM bot_outbox_actions
                WHERE command_type = ${BotService.BOT_FIRST_GREETING_COMMAND_TYPE}
              `,
          ),
        );
        assert.equal(Number(outbox[0]?.count ?? 0), 0);

        const retried = yield* bots.createBotFromTemplate({
          templateId: "dependency-updates",
          name: "Broken Bot",
          clientRequestId: "broken-template-create",
        });
        assert.equal(retried.automations.length, 1);
        assert.equal((yield* repository.listBots()).length, 1);
      }),
    ),
  ),
);

it.effect(
  "copyBot excludes chat history and credentials and copies memory only when requested",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;
          const db = yield* BotPersistence.BotDatabase;

          const source = yield* bots.createBotFromTemplate({
            templateId: "dependency-updates",
            name: "Source",
          });
          const sourceId = source.bot.botId;
          yield* bots.writeHomeFile({ botId: sourceId, path: "SOUL.md", content: "source soul" });
          yield* bots.writeHomeFile({
            botId: sourceId,
            path: "MEMORY.md",
            content: "source memory",
          });
          yield* bots.createItem({ botId: sourceId, title: "Source item" });
          const sideChat = yield* bots.openSideChat(sourceId, "Source side chat");
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
              INSERT INTO connector_accounts (
                account_id, bot_id, platform, external_account_id, display_name,
                status, config_json, created_at, updated_at
              ) VALUES (
                'acct-source', ${sourceId}, 'slack', 'U123', 'Source Slack',
                'paired', '{"token":"secret"}', '2026-01-01T00:00:00.000Z',
                '2026-01-01T00:00:00.000Z'
              )
            `,
            ),
          );

          const withoutMemory = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "No Memory Copy",
            includeMemory: false,
            clientRequestId: "copy-no-memory",
          });
          assert.equal(withoutMemory.bot.name, "No Memory Copy");
          assert.notEqual(withoutMemory.bot.botId, sourceId);
          assert.equal(withoutMemory.bot.templateId, "dependency-updates");
          assert.equal(withoutMemory.homeChat.chatId === sideChat.chatId, false);
          assert.equal(
            (yield* bots.readHomeFile(withoutMemory.bot.botId, "SOUL.md")).content,
            "source soul",
          );
          assert.equal(
            (yield* bots.readHomeFile(withoutMemory.bot.botId, "MEMORY.md")).content,
            null,
          );
          assert.equal((yield* bots.listItems(withoutMemory.bot.botId)).length, 0);
          const copyChats = yield* repository.listChats(withoutMemory.bot.botId);
          assert.equal(copyChats.length, 1);
          assert.equal(copyChats[0]?.kind, "home");
          assert.equal(yield* countConnectorAccounts(withoutMemory.bot.botId), 0);
          assert.equal(yield* countConnectorAccounts(sourceId), 1);
          assert.equal(withoutMemory.automations.length, 1);
          assert.equal(withoutMemory.automations[0]?.enabled, false);

          const withMemory = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "With Memory Copy",
            includeMemory: true,
            clientRequestId: "copy-with-memory",
          });
          assert.equal(
            (yield* bots.readHomeFile(withMemory.bot.botId, "SOUL.md")).content,
            "source soul",
          );
          assert.equal(
            (yield* bots.readHomeFile(withMemory.bot.botId, "MEMORY.md")).content,
            "source memory",
          );
          assert.equal(yield* countConnectorAccounts(withMemory.bot.botId), 0);
          assert.equal((yield* repository.listChats(withMemory.bot.botId)).length, 1);
          const revisions = yield* bots.listMemoryRevisions(withMemory.bot.botId, {
            path: "MEMORY.md",
          });
          assert.equal(revisions.length, 1);

          const replay = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "With Memory Copy",
            includeMemory: true,
            clientRequestId: "copy-with-memory",
          });
          assert.equal(replay.bot.botId, withMemory.bot.botId);
          assert.equal((yield* repository.listBots()).length, 3);
        }),
      ),
    ),
);

it.effect(
  "copyBot copies SOUL.md and every skill file recursively, and memory subdirectories only when requested",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const dbPath = `${stateDir}/bots.sqlite`;
        const sqlClient = NodeSqliteClient.layer({ filename: dbPath });
        const database = BotPersistence.layerBotDatabaseFromSqlClient({
          stateDir,
          dbPath,
          migrations: BotSchema.BOT_FULL_MIGRATIONS,
        }).pipe(Layer.provideMerge(sqlClient));
        const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
        const snapshot = BotHomeSnapshot.layer(`${stateDir}/home`).pipe(Layer.provide(database));
        const runtime = BotService.layer.pipe(
          Layer.provideMerge(repository),
          Layer.provideMerge(snapshot),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const built = yield* Layer.build(runtime);
            const bots = Context.get(built, BotService.BotService);
            const repo = Context.get(built, BotRepository.BotRepository);
            const snapshots = Context.get(built, BotHomeSnapshot.BotHomeSnapshot);

            const source = yield* bots.createBotBlank({ name: "Recursive Source" });
            const sourceId = source.bot.botId;
            const portableFiles: ReadonlyArray<readonly [string, string]> = [
              ["SOUL.md", "source soul"],
              ["MEMORY.md", "source memory"],
              ["memory/sub/note.md", "nested memory note"],
              ["skills/my-skill/SKILL.md", "my skill body"],
              ["skills/nested/a/b.md", "nested skill helper"],
            ];
            for (const [filePath, content] of portableFiles) {
              yield* bots.writeHomeFile({ botId: sourceId, path: filePath, content });
            }
            const sourceManifest = yield* snapshots.exportSnapshotManifest(sourceId);
            const expectedPaths = portableFiles.map(([filePath]) => filePath).toSorted();
            assert.deepStrictEqual(
              sourceManifest.files.map((file) => file.path).toSorted(),
              expectedPaths,
            );

            const withMemory = yield* bots.copyBot({
              sourceBotId: sourceId,
              name: "Recursive With Memory",
              includeMemory: true,
            });
            assert.deepStrictEqual(withMemory.skills, [
              "skills/my-skill/SKILL.md",
              "skills/nested/a/b.md",
            ]);
            for (const [filePath, content] of portableFiles) {
              assert.equal(
                (yield* bots.readHomeFile(withMemory.bot.botId, filePath)).content,
                content,
                `expected ${filePath} to be copied`,
              );
            }
            const copiedManifest = yield* snapshots.exportSnapshotManifest(withMemory.bot.botId);
            assert.deepStrictEqual(
              copiedManifest.files.map((file) => [file.path, file.sha256]).toSorted(),
              sourceManifest.files.map((file) => [file.path, file.sha256]).toSorted(),
            );

            const withoutMemory = yield* bots.copyBot({
              sourceBotId: sourceId,
              name: "Recursive Without Memory",
              includeMemory: false,
            });
            for (const [filePath, content] of portableFiles) {
              const copied = yield* bots.readHomeFile(withoutMemory.bot.botId, filePath);
              if (filePath === "SOUL.md" || filePath.startsWith("skills/")) {
                assert.equal(copied.content, content, `expected ${filePath} to be copied`);
              } else {
                assert.equal(copied.content, null, `expected ${filePath} to stay behind`);
              }
            }
            const strippedManifest = yield* snapshots.exportSnapshotManifest(
              withoutMemory.bot.botId,
            );
            assert.deepStrictEqual(
              strippedManifest.files.map((file) => file.path).toSorted(),
              ["SOUL.md", "skills/my-skill/SKILL.md", "skills/nested/a/b.md"].toSorted(),
            );

            // Non-portable rows (credentials under memory/, chat transcripts) never travel.
            yield* repo.writeHomeFile({
              botId: sourceId,
              path: "memory/secret-token.md",
              content: "rotated credential",
            });
            yield* repo.writeHomeFile({
              botId: sourceId,
              path: "chats/home.json",
              content: '{"message":"chat history"}',
            });
            const filtered = yield* bots.copyBot({
              sourceBotId: sourceId,
              name: "Recursive Filtered",
              includeMemory: true,
            });
            assert.equal(
              (yield* bots.readHomeFile(filtered.bot.botId, "memory/secret-token.md")).content,
              null,
            );
            assert.equal(
              (yield* bots.readHomeFile(filtered.bot.botId, "chats/home.json")).content,
              null,
            );
            assert.equal(
              (yield* bots.readHomeFile(filtered.bot.botId, "memory/sub/note.md")).content,
              "nested memory note",
            );
            const filteredManifest = yield* snapshots.exportSnapshotManifest(filtered.bot.botId);
            assert.deepStrictEqual(
              filteredManifest.files.map((file) => file.path).toSorted(),
              expectedPaths,
            );
          }),
        );
      }),
    ),
);

it.effect(
  "owner manual Home writes reject forgotten facts and reserved paths, allow tidy re-adds, and undo lifts protection",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const bot = yield* bots.createBotBlank({ name: "Manual Guard Bot" });
          const botId = bot.bot.botId;
          const initial = "# Memory\n- keep\n- forgotten fact\n";
          yield* bots.writeHomeFile({ botId, path: "MEMORY.md", content: initial });
          yield* bots.writeHomeFile({
            botId,
            path: "MEMORY.md",
            content: "# Memory\n- keep\n",
          });
          const readState = () =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotMemoryState.readBotMemoryState(sql, botId),
              ),
            );
          const writeState = (state: BotMemoryState.BotMemoryState) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotMemoryState.writeBotMemoryState(sql, botId, state, "2027-01-01T00:00:00.000Z"),
              ),
            );
          const activeAt = 4_102_444_800_000;
          const seeded = BotMemoryState.recordTidyUpRemovedLines(
            BotMemoryState.addMemoryTombstone(
              BotMemoryState.emptyBotMemoryState(),
              "forgotten fact",
              activeAt,
              "forget-manual",
            ).state,
            ["- tidy removed line"],
            activeAt,
            activeAt,
          );
          yield* writeState(seeded);

          const rejected = yield* Effect.flip(
            bots.writeHomeFile({
              botId,
              path: "MEMORY.md",
              content: "# Memory\n- keep\n- forgotten fact\n",
              baseVersion: 2,
              clientRequestId: "manual-forgotten",
            }),
          );
          assert.equal(rejected._tag, "BotValidationError");
          assert.include(rejected.message, "forgotten");
          assert.equal(
            (yield* repository.readHomeFile(botId, "MEMORY.md")).content,
            "# Memory\n- keep\n",
          );

          const reserved = yield* Effect.flip(
            bots.writeHomeFile({
              botId,
              path: BotMemoryState.BOT_MEMORY_STATE_PATH,
              content: "{}",
            }),
          );
          assert.equal(reserved._tag, "BotValidationError");
          const reservedRead = yield* Effect.flip(
            bots.readHomeFile(botId, BotMemoryState.BOT_MEMORY_STATE_PATH),
          );
          assert.equal(reservedRead._tag, "BotValidationError");

          const readded = yield* bots.writeHomeFile({
            botId,
            path: "MEMORY.md",
            content: "# Memory\n- keep\n- tidy removed line\n",
            baseVersion: 2,
            clientRequestId: "manual-tidy-readd",
          });
          assert.equal(readded.revision, 3);
          const afterReadd = yield* readState();
          assert.lengthOf(afterReadd.forgotten, 1);
          assert.lengthOf(afterReadd.tidyUpRemoved, 0);

          const undone = yield* bots.undoMemoryRevision({
            botId,
            revision: 1,
            clientRequestId: "undo-forgotten-fact",
          });
          assert.equal(undone.content, initial);
          assert.equal(undone.revision, 4);
          assert.lengthOf((yield* readState()).forgotten, 0);

          // A replay of the already-applied undo must not lift a tombstone added after that undo.
          yield* writeState(
            BotMemoryState.addMemoryTombstone(
              BotMemoryState.emptyBotMemoryState(),
              "forgotten fact",
              4_102_444_800_001,
              "forget-again",
            ).state,
          );
          const replay = yield* bots.undoMemoryRevision({
            botId,
            revision: 1,
            clientRequestId: "undo-forgotten-fact",
          });
          assert.isTrue(replay.replayed);
          assert.lengthOf((yield* readState()).forgotten, 1);
        }),
      ),
    ),
);

it.effect(
  "local Home write-intent retry rejects guarded content terminally and replays a committed write",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const bot = yield* bots.createBotBlank({ name: "Intent Retry Bot" });
          const botId = bot.bot.botId;
          yield* bots.writeHomeFile({
            botId,
            path: "MEMORY.md",
            content: "# Memory\n- keep\n",
          });
          const activeAt = 4_102_444_800_000;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                botId,
                BotMemoryState.addMemoryTombstone(
                  BotMemoryState.emptyBotMemoryState(),
                  "forgotten fact",
                  activeAt,
                  "forget-intent-retry",
                ).state,
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );
          const recordIntent = (clientRequestId: string, content: string) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                  botId,
                  path: "MEMORY.md",
                  baseVersion: 1,
                  content,
                  clientRequestId,
                  executionEnvironmentId: "local",
                  executionEpoch: 1,
                  source: "local",
                }),
              ),
            );
          const rejectedIntent = yield* recordIntent(
            "intent-local-forgotten",
            "# Memory\n- keep\n- forgotten fact\n",
          );
          const rejected = yield* bots.retryHomeWriteIntent({
            botId,
            intentId: rejectedIntent.intentId,
          });
          assert.equal(rejected.status, "rejected");
          assert.isTrue((rejected.lastError ?? "").startsWith("forgotten_fact:"));
          const retriedRejected = yield* bots.retryHomeWriteIntent({
            botId,
            intentId: rejectedIntent.intentId,
          });
          assert.equal(retriedRejected.status, "rejected");
          assert.equal(retriedRejected.attemptCount, rejected.attemptCount);

          const validIntent = yield* recordIntent(
            "intent-local-valid",
            "# Memory\n- keep\n- fresh fact\n",
          );
          const committed = yield* bots.retryHomeWriteIntent({
            botId,
            intentId: validIntent.intentId,
          });
          assert.equal(committed.status, "committed");
          assert.equal(committed.committedRevision, 2);
          const retriedCommitted = yield* bots.retryHomeWriteIntent({
            botId,
            intentId: validIntent.intentId,
          });
          assert.equal(retriedCommitted.status, "committed");
          assert.equal(retriedCommitted.committedRevision, 2);
          assert.equal(
            (yield* repository.readHomeFile(botId, "MEMORY.md")).content,
            "# Memory\n- keep\n- fresh fact\n",
          );
        }),
      ),
    ),
);

it.effect(
  "copyBot excludes internal memory guard state and filters forgotten facts from copied memory",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const source = yield* bots.createBotBlank({ name: "Private Guard Source" });
          const sourceId = source.bot.botId;
          yield* repository.writeHomeFile({
            botId: sourceId,
            path: "MEMORY.md",
            content: "# Memory\n- forgotten fact\n- keep\n",
          });
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                sourceId,
                BotMemoryState.addMemoryTombstone(
                  BotMemoryState.emptyBotMemoryState(),
                  "forgotten fact",
                  4_102_444_800_000,
                  "forget-copy",
                ).state,
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );

          const copied = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "Guard-free Copy",
            includeMemory: true,
            clientRequestId: "copy-private-guard",
          });
          const copiedId = copied.bot.botId;
          assert.equal(
            (yield* repository.readHomeFile(copiedId, "MEMORY.md")).content,
            "# Memory\n- keep\n",
          );
          const copiedStateRows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly path: string }>`
              SELECT path FROM bot_home_files
              WHERE bot_id = ${copiedId} AND path = ${BotMemoryState.BOT_MEMORY_STATE_PATH}
            `,
            ),
          );
          assert.lengthOf(copiedStateRows, 0);
          const reservedRead = yield* Effect.flip(
            bots.readHomeFile(copiedId, BotMemoryState.BOT_MEMORY_STATE_PATH),
          );
          assert.equal(reservedRead._tag, "BotValidationError");
          assert.equal(
            (yield* repository.readHomeFile(sourceId, "MEMORY.md")).content,
            "# Memory\n- forgotten fact\n- keep\n",
          );
        }),
      ),
    ),
);

it.effect(
  "copyBot remaps Home chat targets and strips or pauses automations tied to source-only state",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;

          const source = yield* bots.createBotBlank({ name: "Automation Source" });
          const sourceId = source.bot.botId;
          const side = yield* bots.openSideChat(sourceId, "Source side chat");
          yield* repository.upsertAutomation({
            automationId: "source-home",
            botId: sourceId,
            chatId: source.homeChat.chatId,
            name: "Home brief",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: {
              chatId: source.homeChat.chatId,
              deliveryChatId: source.homeChat.chatId,
              executionChatId: source.homeChat.chatId,
              itemId: "item-1",
              waitId: "wait-1",
              ownerEpoch: 4,
              prompt: "Summarize the day.",
            },
          });
          yield* repository.upsertAutomation({
            automationId: "source-clean-home",
            botId: sourceId,
            chatId: source.homeChat.chatId,
            name: "Clean home brief",
            schedule: "0 10 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: { chatId: source.homeChat.chatId, prompt: "Clean." },
          });
          yield* repository.upsertAutomation({
            automationId: "source-side",
            botId: sourceId,
            chatId: side.chatId,
            name: "Side chat report",
            schedule: "0 11 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: {
              chatId: side.chatId,
              deliveryChatId: side.chatId,
              executionChatId: side.chatId,
              targetChatId: side.chatId,
              threadId: "thread-9",
              accountId: "acct-9",
              prompt: "Report to Slack.",
            },
          });

          const copied = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "Automation Copy",
            includeMemory: false,
          });
          const copiedHomeId = copied.homeChat.chatId;
          assert.notEqual(copiedHomeId, source.homeChat.chatId);
          const byName = new Map(copied.automations.map((item) => [item.name, item]));
          const homeBrief = byName.get("Home brief");
          const cleanHome = byName.get("Clean home brief");
          const sideReport = byName.get("Side chat report");
          assert.isDefined(homeBrief);
          assert.isDefined(cleanHome);
          assert.isDefined(sideReport);
          if (homeBrief === undefined || cleanHome === undefined || sideReport === undefined) {
            return;
          }

          // Home-targeted references follow the new Home, while item/wait/epoch are stripped.
          assert.equal(homeBrief.chatId, copiedHomeId);
          assert.equal(homeBrief.config.chatId, copiedHomeId);
          assert.equal(homeBrief.config.deliveryChatId, copiedHomeId);
          assert.equal(homeBrief.config.executionChatId, copiedHomeId);
          assert.equal("itemId" in homeBrief.config, false);
          assert.equal("waitId" in homeBrief.config, false);
          assert.equal("ownerEpoch" in homeBrief.config, false);
          assert.equal(homeBrief.config.prompt, "Summarize the day.");
          assert.equal(homeBrief.config.needsRebind, true);
          assert.isString(homeBrief.config.rebindReason);
          assert.isFalse(homeBrief.enabled);
          assert.equal(homeBrief.status, "paused");

          // A Home-only automation still runs and keeps its remapped Home target.
          assert.equal(cleanHome.chatId, copiedHomeId);
          assert.equal(cleanHome.config.chatId, copiedHomeId);
          assert.equal("needsRebind" in cleanHome.config, false);
          assert.isTrue(cleanHome.enabled);
          assert.equal(cleanHome.status, "active");

          // Side chats, accounts and threads have no mapping on the copy: strip and pause.
          assert.equal(sideReport.chatId, null);
          for (const strippedKey of [
            "chatId",
            "deliveryChatId",
            "executionChatId",
            "targetChatId",
            "threadId",
            "accountId",
          ]) {
            assert.equal(strippedKey in sideReport.config, false, `expected ${strippedKey} gone`);
          }
          assert.equal(sideReport.config.needsRebind, true);
          assert.isString(sideReport.config.rebindReason);
          assert.isFalse(sideReport.enabled);
          assert.equal(sideReport.status, "paused");

          // Source state is untouched by copying.
          const sourceAutomations = yield* repository.listAutomations(sourceId);
          assert.equal(sourceAutomations.length, 3);
          const sourceSide = sourceAutomations.find((item) => item.name === "Side chat report");
          assert.equal(sourceSide?.chatId, side.chatId);
          assert.isTrue(sourceSide?.enabled ?? false);
          assert.equal(sourceSide?.status, "active");
        }),
      ),
    ),
);

it.effect(
  "copyBot pauses scheduler automations bound to event sources, prWatch or foreign bots and strips scheduler-owned config",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;

          const source = yield* bots.createBotBlank({ name: "Adversarial Copy Source" });
          const sourceId = source.bot.botId;
          yield* repository.upsertAutomation({
            automationId: "source-slack-schedule",
            botId: sourceId,
            kind: "schedule",
            eventSource: "slack",
            name: "Slack scheduled brief",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: {
              executableAfterMs: 9999999999999,
              pausedAt: 11111,
              resumedAt: 22222,
              nextRunAt: "2099-01-01T00:00:00.000Z",
              lastRunAt: "2020-01-01T00:00:00.000Z",
              ownerEpoch: 5,
              resumeFloorMs: 33333,
              botId: "some-third-bot",
            },
          });
          yield* repository.upsertAutomation({
            automationId: "source-self-bot-schedule",
            botId: sourceId,
            kind: "schedule",
            name: "Self bot schedule",
            schedule: "0 10 * * *",
            timeZone: "UTC",
            enabled: true,
            status: "active",
            config: { botId: sourceId, prompt: "Keep me." },
          });

          const copied = yield* bots.copyBot({
            sourceBotId: sourceId,
            name: "Adversarial Copy",
            includeMemory: false,
          });
          const byName = new Map(copied.automations.map((item) => [item.name, item]));
          const slackSchedule = byName.get("Slack scheduled brief");
          const selfBotSchedule = byName.get("Self bot schedule");
          assert.isDefined(slackSchedule);
          assert.isDefined(selfBotSchedule);
          if (slackSchedule === undefined || selfBotSchedule === undefined) return;

          assert.isFalse(slackSchedule.enabled);
          assert.equal(slackSchedule.status, "paused");
          assert.equal(slackSchedule.config.needsRebind, true);
          for (const strippedKey of [
            "executableAfterMs",
            "resumedAt",
            "nextRunAt",
            "lastRunAt",
            "ownerEpoch",
            "resumeFloorMs",
            "botId",
          ]) {
            assert.equal(
              strippedKey in slackSchedule.config,
              false,
              `expected ${strippedKey} stripped from copied automation config`,
            );
          }
          assert.isNumber(slackSchedule.config.pausedAt);
          assert.notEqual(slackSchedule.config.pausedAt, 11111);

          // A botId that references the source bot is remapped to the copy instead of stripped.
          assert.equal(selfBotSchedule.config.botId, copied.bot.botId);
          assert.equal("needsRebind" in selfBotSchedule.config, false);
          assert.isTrue(selfBotSchedule.enabled);
          assert.equal(selfBotSchedule.status, "active");
        }),
      ),
    ),
);

it.effect(
  "turn context applies first-run rules, detects external memory changes and re-injects on compaction",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const context = yield* BotTurnContextService.BotTurnContextService;
          const repository = yield* BotRepository.BotRepository;
          const created = yield* bots.createBotBlank({ name: "Context Bot" });
          const botId = created.bot.botId;

          const first = yield* context.prepareTurnContext(botId, "session-1");
          assert.isTrue(first.firstRunActive);
          assert.include(first.preamble, "[Chaos: you are in your first run");
          assert.equal(first.changeNote, null);
          assert.equal(first.compactionGen, 0);

          yield* context.markFirstRunCompleted("session-1");
          const second = yield* context.prepareTurnContext(botId, "session-1");
          assert.isFalse(second.firstRunActive);
          assert.notInclude(second.preamble, "[Chaos: you are in your first run");
          assert.equal(second.changeNote, null);
          assert.equal(second.preamble.includes("## SOUL.md"), true);
          assert.equal(second.preamble.includes("## MEMORY.md"), true);

          const otherSession = yield* context.prepareTurnContext(botId, "session-2");
          assert.equal(otherSession.firstRunActive, true);

          yield* repository.writeHomeFile({
            botId,
            path: "MEMORY.md",
            content: "Remember the launch date.",
          });
          const afterMemory = yield* context.prepareTurnContext(botId, "session-1");
          assert.deepStrictEqual(afterMemory.changedPaths, ["MEMORY.md"]);
          assert.include(afterMemory.changeNote ?? "", "MEMORY.md");
          assert.include(afterMemory.preamble, "Remember the launch date.");
          assert.equal(afterMemory.firstRunActive, false);

          const settled = yield* context.prepareTurnContext(botId, "session-1");
          assert.deepStrictEqual(settled.changedPaths, []);
          assert.equal(settled.changeNote, null);

          yield* repository.writeHomeFile({
            botId,
            path: "SOUL.md",
            content: "I ship careful bots.",
          });
          const afterSoul = yield* context.prepareTurnContext(botId, "session-1");
          assert.deepStrictEqual(afterSoul.changedPaths, ["SOUL.md"]);
          assert.include(afterSoul.changeNote ?? "", "SOUL.md");

          yield* context.markCompacted("session-1");
          const compacted = yield* context.prepareTurnContext(botId, "session-1");
          assert.equal(compacted.compactionGen, 1);
          assert.deepStrictEqual(compacted.changedPaths, ["SOUL.md", "MEMORY.md"]);
          assert.include(compacted.changeNote ?? "", "compacted");
          assert.include(compacted.preamble, "## SOUL.md");
          assert.include(compacted.preamble, "Remember the launch date.");
          assert.include(compacted.preamble, "I ship careful bots.");
          assert.include(compacted.preamble, "## Core rules");

          const automation = yield* context.prepareTurnContext(botId, "session-automation", {
            firstRun: false,
          });
          assert.isFalse(automation.firstRunActive);
          assert.notInclude(automation.preamble, "[Chaos: you are in your first run");
          assert.include(automation.preamble, "## SOUL.md");
          assert.include(automation.preamble, "## MEMORY.md");

          // A cold in-memory tracker (for example after a process restart) gets the full
          // durable identity again instead of a bare delta turn.
          const cold = yield* context.buildTurnContext({
            botId,
            sessionId: "session-cold-after-restart",
            isFreshSession: false,
            kickoff: { pending: false, source: null },
          });
          assert.isTrue(cold.freshSession);
          assert.isFalse(cold.compacted);
          assert.include(cold.text ?? "", "## SOUL.md");
          assert.include(cold.text ?? "", "I ship careful bots.");
          assert.include(cold.text ?? "", "## MEMORY.md");
          assert.include(cold.text ?? "", "Remember the launch date.");
          assert.include(cold.text ?? "", "## Core rules");

          const baselineA = yield* context.prepareTurnContext(botId, "session-a", {
            firstRun: false,
          });
          const baselineB = yield* context.prepareTurnContext(botId, "session-b", {
            firstRun: false,
          });
          assert.equal(baselineA.preamble, baselineB.preamble);
        }),
      ),
    ),
);

it.effect("resetHomeChat preserves bot identity, memory, open items, waits and automations", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const created = yield* bots.createBotFromTemplate({
          templateId: "dependency-updates",
          name: "Keep Me",
        });
        const botId = created.bot.botId;
        const oldHome = created.homeChat;

        yield* bots.writeHomeFile({ botId, path: "MEMORY.md", content: "v1 memory" });
        yield* bots.writeHomeFile({ botId, path: "MEMORY.md", content: "v2 memory" });
        const revisions = yield* bots.listMemoryRevisions(botId, { path: "MEMORY.md" });
        assert.equal(revisions.length, 2);
        const firstRevision = revisions[0];
        assert.isDefined(firstRevision);
        if (firstRevision === undefined) return;
        const undone = yield* bots.undoMemoryRevision({ botId, revision: firstRevision.revision });
        assert.equal(undone.content, "v1 memory");
        assert.equal(undone.revertedFromRevision, firstRevision.revision);

        const item = yield* bots.createItem({
          botId,
          title: "Open decision",
          status: "needs_you",
        });
        const wait = yield* bots.upsertWait({
          botId,
          kind: "decision",
          reason: "Pick one",
        });

        const reset = yield* bots.resetHomeChat(botId, { title: "Fresh Home" });
        assert.equal(reset.archivedChat?.chatId, oldHome.chatId);
        assert.equal(reset.homeChat.chatId === oldHome.chatId, false);
        assert.equal(reset.homeChat.title, "Fresh Home");
        assert.equal(reset.homeChat.status, "open");

        const botAfter = yield* repository.getBot(botId);
        assert.equal(botAfter.name, "Keep Me");
        assert.equal(botAfter.templateId, "dependency-updates");
        assert.equal((yield* bots.readHomeFile(botId, "MEMORY.md")).content, "v1 memory");
        assert.equal((yield* repository.readHomeFile(botId, "SOUL.md")).content, null);
        assert.equal((yield* bots.listItems(botId))[0]?.itemId, item.itemId);
        const activeWaits = yield* repository.listActiveWaits({ botId });
        assert.equal(activeWaits[0]?.waitId, wait.waitId);
        const automations = yield* repository.listAutomations(botId);
        assert.equal(automations.length, 1);
        assert.equal(automations[0]?.enabled, false);
        const chats = yield* repository.listChats(botId, { status: "open" });
        assert.equal(chats.length, 1);
        assert.equal(chats[0]?.chatId, reset.homeChat.chatId);
      }),
    ),
  ),
);

it.effect("closeSideChat hands active runs, waits and system waits to Home Chat", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const created = yield* bots.createBotBlank({ name: "Side Chat Bot" });
        const botId = created.bot.botId;
        const side = yield* bots.openSideChat(botId, "Investigation");

        const closed = yield* bots.closeSideChat({
          botId,
          chatId: side.chatId,
          pendingRuns: ["run-1", "run-2", "run-1"],
          pendingWaits: ["wait-1"],
          pendingSystemWaits: ["sys-1"],
        });
        assert.equal(closed.chat.status, "closed");
        assert.isTrue(closed.handover.ok);
        if (!closed.handover.ok) return;
        assert.equal(closed.handover.fromChatId, side.chatId);
        assert.equal(closed.handover.toChatId, created.homeChat.chatId);
        assert.equal(closed.handover.toSessionId, created.homeChat.chatId);
        assert.equal(closed.handover.reason, "closed");
        assert.deepStrictEqual(closed.handover.runs, ["run-1", "run-2"]);
        assert.deepStrictEqual(closed.handover.waits, ["wait-1"]);
        assert.deepStrictEqual(closed.handover.systemWaits, ["sys-1"]);
        assert.isTrue(closed.handover.handedOver);

        const secondSide = yield* bots.openSideChat(botId, "Quiet side chat");
        const emptyClose = yield* bots.closeSideChat({ botId, chatId: secondSide.chatId });
        assert.isTrue(emptyClose.handover.ok);
        if (!emptyClose.handover.ok) return;
        assert.isFalse(emptyClose.handover.handedOver);
        assert.deepStrictEqual(emptyClose.handover.runs, []);
        assert.deepStrictEqual(emptyClose.handover.waits, []);
        assert.deepStrictEqual(emptyClose.handover.systemWaits, []);
        assert.isTrue(emptyClose.migration.clean);
        assert.deepStrictEqual(emptyClose.migration.migratedItemIds, []);
        assert.deepStrictEqual(emptyClose.migration.cancelledOutboxActionIds, []);
        assert.deepStrictEqual(emptyClose.migration.unresolvedOutboxActionIds, []);
        assert.deepStrictEqual(emptyClose.migration.migratedAutomationRunIds, []);

        const openChats = yield* repository.listChats(botId, { status: "open" });
        assert.equal(openChats.length, 1);
        assert.equal(openChats[0]?.kind, "home");
      }),
    ),
  ),
);

const sideCloseEnvironmentId = EnvironmentId.make("environment:side-close-test");
const sideCloseNow = "2026-01-01T00:00:00.000Z";

it.effect("closeSideChat hands over the work the database still holds for a side chat", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const created = yield* bots.createBotBlank({ name: "Database Close Bot" });
        const botId = created.bot.botId;
        const homeChatId = created.homeChat.chatId;
        const side = yield* bots.openSideChat(botId, "Investigation");
        const sideThreadId = "thread:side-close:1";

        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${side.chatId}, 1, ${botId}, ${String(sideCloseEnvironmentId)}, ${sideThreadId},
                'ready', NULL, 1, NULL, ${sideCloseNow}, ${sideCloseNow}
              )
            `,
          ),
        );
        const item = yield* bots.createItem({
          botId,
          chatId: side.chatId,
          title: "Investigation item",
          status: "working",
        });
        const ownerWait = yield* bots.upsertWait({
          botId,
          chatId: side.chatId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Which branch ships?",
        });
        const systemWait = yield* bots.upsertWait({
          botId,
          chatId: side.chatId,
          kind: "external",
          reason: "Waiting for CI",
        });
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_workers (
                worker_id, idempotency_key, bot_id, item_id, chat_id, worker_environment_id,
                worker_thread_id, command_id, command_type, binding_id, outbox_action_id,
                bot_epoch, control_version, payload_json, created_at, updated_at
              ) VALUES (
                'worker-side-1', 'worker-side-1', ${botId}, ${item.itemId}, ${side.chatId},
                ${String(sideCloseEnvironmentId)}, 'thread:side-worker:1', 'command-side-worker-1',
                'bot.worker.dispatch', 'binding-side-1', 'outbox-side-worker-1', 1, 1, '{}',
                ${sideCloseNow}, ${sideCloseNow}
              )
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO chat_runs (
                run_id, bot_id, chat_id, epoch, status, environment_id, thread_id,
                provider_instance_id, provider_session_id, created_at, started_at, finished_at,
                updated_at
              ) VALUES (
                'run-side-1', ${botId}, ${side.chatId}, 1, 'running',
                ${String(sideCloseEnvironmentId)}, ${sideThreadId}, NULL, NULL,
                ${sideCloseNow}, ${sideCloseNow}, NULL, ${sideCloseNow}
              )
            `,
          ),
        );
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_automation_runs (
                run_id, automation_id, bot_id, trigger, dedupe_key, status,
                execution_chat_id, delivery_chat_id, created_at, updated_at
              ) VALUES (
                'automation-run-side-1', 'automation-1', ${botId}, 'schedule', 'dedupe-side-1',
                'dispatched', ${side.chatId}, ${side.chatId}, ${sideCloseNow}, ${sideCloseNow}
              )
            `,
          ),
        );
        const outboxAction = (
          actionId: string,
          targetThreadId: string,
        ): BotActionOutbox.BotOutboxActionInput => ({
          actionId,
          idempotencyKey: actionId,
          targetEnvironmentId: sideCloseEnvironmentId,
          targetThreadId,
          commandType: "bot.worker.followup",
          payload: { prompt: "Continue" },
          itemId: item.itemId,
          botId,
          botEpoch: created.bot.activeEpoch,
        });
        for (const action of [
          outboxAction("outbox-side-closing-thread", sideThreadId),
          outboxAction("outbox-side-worker-thread", "thread:side-worker:1"),
        ]) {
          yield* database.transaction(
            BotActionOutbox.enqueueWithBusinessEffect(action, Effect.void),
          );
        }

        // No caller-supplied runs, waits or system waits: the database decides.
        const closed = yield* bots.closeSideChat({ botId, chatId: side.chatId });

        assert.isTrue(closed.handover.ok);
        if (!closed.handover.ok) return;
        assert.isTrue(closed.handover.handedOver);
        assert.include(closed.handover.runs, "run-side-1");
        assert.include(closed.handover.runs, "automation-run-side-1");
        assert.deepStrictEqual(closed.handover.waits, [ownerWait.waitId]);
        assert.deepStrictEqual(closed.handover.systemWaits, [systemWait.waitId]);

        assert.deepStrictEqual(closed.migration.migratedItemIds, [item.itemId]);
        assert.deepStrictEqual(closed.migration.migratedWorkerIds, ["worker-side-1"]);
        assert.deepStrictEqual(
          [...(closed.migration.migratedWaitIds ?? [])].toSorted(),
          [ownerWait.waitId, systemWait.waitId].toSorted(),
        );
        assert.deepStrictEqual(closed.migration.migratedAutomationRunIds, [
          "automation-run-side-1",
        ]);
        assert.deepStrictEqual(closed.migration.cancelledOutboxActionIds, [
          "outbox-side-closing-thread",
        ]);
        assert.deepStrictEqual(closed.migration.pendingOutboxActionIds, [
          "outbox-side-worker-thread",
        ]);
        assert.deepStrictEqual(closed.migration.unresolvedOutboxActionIds, []);
        assert.isFalse(closed.migration.clean);

        const outboxRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly action_id: string;
                readonly status: string;
                readonly lease_id: string | null;
                readonly last_error: string | null;
              }>`
                SELECT action_id, status, lease_id, last_error
                FROM bot_outbox_actions
                WHERE bot_id = ${botId}
              `,
          ),
        );
        const byActionId = new Map(outboxRows.map((row) => [row.action_id, row]));
        const cancelled = byActionId.get("outbox-side-closing-thread");
        assert.equal(cancelled?.status, "cancelled");
        assert.isNull(cancelled?.lease_id);
        assert.equal(
          cancelled?.last_error,
          `Cancelled: side chat ${side.chatId} closed; handed over to ${homeChatId}`,
        );
        assert.equal(byActionId.get("outbox-side-worker-thread")?.status, "pending");

        assert.equal((yield* repository.getItem(item.itemId)).chatId, homeChatId);
        const movedWaits = yield* repository.listActiveWaits({ botId });
        assert.lengthOf(movedWaits, 2);
        assert.isTrue(movedWaits.every((wait) => wait.chatId === homeChatId));
        const workerRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly chat_id: string }>`
                SELECT chat_id FROM bot_workers WHERE worker_id = 'worker-side-1'
              `,
          ),
        );
        assert.equal(workerRows[0]?.chat_id, homeChatId);
        const automationRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly delivery_chat_id: string | null;
              }>`
                SELECT delivery_chat_id
                FROM bot_automation_runs
                WHERE run_id = 'automation-run-side-1'
              `,
          ),
        );
        assert.equal(automationRows[0]?.delivery_chat_id, homeChatId);
      }),
    ),
  ),
);

it.effect(
  "closeSideChat never guesses about an action already dispatched into the closing thread",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const database = yield* BotPersistence.BotDatabase;
          const created = yield* bots.createBotBlank({ name: "Ambiguous Close Bot" });
          const botId = created.bot.botId;
          const side = yield* bots.openSideChat(botId, "Ambiguous investigation");
          const sideThreadId = "thread:side-close:2";
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${side.chatId}, 1, ${botId}, ${String(sideCloseEnvironmentId)}, ${sideThreadId},
                'ready', NULL, 1, NULL, ${sideCloseNow}, ${sideCloseNow}
              )
            `,
            ),
          );
          const actionId = "outbox-side-dispatched-unknown";
          const commandId = `command:bot:outbox:${actionId}`;
          yield* database.transaction(
            BotActionOutbox.enqueueWithBusinessEffect(
              {
                actionId,
                idempotencyKey: actionId,
                targetEnvironmentId: sideCloseEnvironmentId,
                targetThreadId: sideThreadId,
                commandType: "bot.worker.followup",
                payload: { prompt: "Continue" },
                botId,
                botEpoch: created.bot.activeEpoch,
              },
              Effect.void,
            ),
          );
          yield* database.transaction(
            BotActionOutbox.claimPending(actionId, created.bot.activeEpoch, {
              leaseId: "lease-side-unknown",
            }),
          );
          yield* database.transaction(
            BotActionOutbox.markDispatchedUnknown(actionId, {
              leaseId: "lease-side-unknown",
              commandId,
              targetThreadId: sideThreadId,
            }),
          );

          const closed = yield* bots.closeSideChat({ botId, chatId: side.chatId });

          assert.deepStrictEqual(closed.migration.unresolvedOutboxActionIds, [actionId]);
          assert.deepStrictEqual(closed.migration.cancelledOutboxActionIds, []);
          assert.isTrue(closed.handover.ok);
          if (!closed.handover.ok) return;
          // Uncertain work is surfaced, not handed over: nothing was migrated.
          assert.isFalse(closed.handover.handedOver);

          const rows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly status: string;
                  readonly lease_id: string | null;
                  readonly command_id: string | null;
                  readonly target_thread_id: string | null;
                  readonly last_error: string | null;
                }>`
                SELECT status, lease_id, command_id, target_thread_id, last_error
                FROM bot_outbox_actions
                WHERE action_id = ${actionId}
              `,
            ),
          );
          const row = rows[0];
          assert.equal(row?.status, "dispatched_unknown");
          assert.equal(row?.lease_id, "lease-side-unknown");
          assert.equal(row?.command_id, commandId);
          assert.equal(row?.target_thread_id, sideThreadId);
          assert.isNull(row?.last_error);
        }),
      ),
    ),
);

it.effect("getBotNow excludes passive external waits from Needs-you count", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const created = yield* bots.createBotBlank({ name: "Now Bot" });
        const botId = created.bot.botId;
        const external = yield* bots.upsertWait({
          botId,
          kind: "external",
          reason: "Waiting for CI",
        });
        yield* bots.upsertWait({ botId, kind: "external", reason: "Second passive wait" });

        const onlyPassive = yield* bots.getBotNow(botId);
        assert.equal(onlyPassive.needsYou, 0);
        assert.equal(onlyPassive.passiveWaits.length, 2);
        assert.isTrue(
          onlyPassive.passiveWaits.some((wait) => wait.key === `wait:${external.waitId}`),
        );

        const item = yield* bots.createItem({
          botId,
          title: "Choose a release date",
          status: "needs_you",
        });
        const withItem = yield* bots.getBotNow(botId);
        assert.equal(withItem.needsYou, 1);
        assert.equal(withItem.needs[0]?.kind, "decision");
        assert.equal(withItem.needs[0]?.key, `item:${item.itemId}`);
        assert.equal(withItem.passiveWaits.length, 2);

        const decisionWait = yield* bots.upsertWait({
          botId,
          kind: "decision",
          reason: "Pick an option",
        });
        const withDecision = yield* bots.getBotNow(botId);
        assert.equal(withDecision.needsYou, 2);
        assert.isTrue(
          withDecision.needs.some((need) => need.key === `wait:${decisionWait.waitId}`),
        );
        assert.equal(
          withDecision.passiveWaits.some((wait) => wait.key === `wait:${external.waitId}`),
          true,
        );

        const waitingChat = yield* bots.getBotNow(botId, { chatState: "waiting" });
        assert.equal(waitingChat.needsYou, 3);
      }),
    ),
  ),
);

it.effect(
  "copyBot records its own bot_requests operation and never collides with bots.create",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const repository = yield* BotRepository.BotRepository;
          const db = yield* BotPersistence.BotDatabase;

          const created = yield* bots.createBotBlank({
            name: "Original",
            clientRequestId: "shared-key",
            callerNamespace: "desktop",
          });
          const copied = yield* bots.copyBot({
            sourceBotId: created.bot.botId,
            name: "Copy",
            includeMemory: false,
            clientRequestId: "shared-key",
            callerNamespace: "desktop",
          });
          assert.notEqual(copied.bot.botId, created.bot.botId);
          assert.equal(copied.bot.name, "Copy");

          const requests = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly operation: string }>`
              SELECT operation
              FROM bot_requests
              WHERE caller_namespace = 'desktop'
                AND client_request_id = 'shared-key'
              ORDER BY operation
            `,
            ),
          );
          assert.deepStrictEqual(
            requests.map((row) => row.operation),
            ["bots.copy", "bots.create"],
          );

          const replayedCopy = yield* bots.copyBot({
            sourceBotId: created.bot.botId,
            name: "Copy",
            includeMemory: false,
            clientRequestId: "shared-key",
            callerNamespace: "desktop",
          });
          assert.equal(replayedCopy.bot.botId, copied.bot.botId);
          assert.equal((yield* repository.listBots()).length, 2);
        }),
      ),
    ),
);

it.effect(
  "captures BotHomeSnapshot at layer construction so home writes sync without call-time context",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const dbPath = `${stateDir}/bots.sqlite`;
        const sqlClient = NodeSqliteClient.layer({ filename: dbPath });
        const database = BotPersistence.layerBotDatabaseFromSqlClient({
          stateDir,
          dbPath,
          migrations: BotSchema.BOT_FULL_MIGRATIONS,
        }).pipe(Layer.provideMerge(sqlClient));
        const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
        const snapshot = BotHomeSnapshot.layer(`${stateDir}/home`).pipe(Layer.provide(database));
        const withSnapshot = BotService.layer.pipe(
          Layer.provideMerge(repository),
          Layer.provideMerge(snapshot),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(withSnapshot);
            let createdBotId = "";
            const serviceOnlyLayer = Layer.mergeAll(
              Layer.succeed(BotService.BotService, Context.get(context, BotService.BotService)),
              Layer.succeed(
                BotRepository.BotRepository,
                Context.get(context, BotRepository.BotRepository),
              ),
            );
            yield* Effect.gen(function* () {
              assert.isTrue(
                Option.isNone(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot)),
              );
              const bots = yield* BotService.BotService;
              const created = yield* bots.createBotBlank({ name: "Snapshot Capture Bot" });
              createdBotId = created.bot.botId;
              yield* bots.writeHomeFile({
                botId: created.bot.botId,
                path: "MEMORY.md",
                content: "captured at construction",
              });
            }).pipe(Effect.provide(serviceOnlyLayer));

            const snapshotService = Context.get(context, BotHomeSnapshot.BotHomeSnapshot);
            const manifest = yield* snapshotService.exportSnapshotManifest(createdBotId);
            assert.deepStrictEqual(
              manifest.files.map((file) => file.path),
              ["MEMORY.md"],
            );
            const synced = yield* snapshotService.readFile(createdBotId, "MEMORY.md");
            assert.isTrue(Option.isSome(synced));
            if (Option.isSome(synced)) {
              assert.equal(synced.value.content, "captured at construction");
            }
          }),
        );
      }),
    ),
);

it.effect("handOffThreadToBot restores on notify failure unless the owner moved concurrently", () =>
  withTempDir((stateDir) =>
    withBotRuntime(
      stateDir,
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;

        let owner = "owner-1";
        let moved = false;
        let restored = false;
        const restoredOutcome = yield* bots.handOffThreadToBot({
          move: async () => {
            moved = true;
          },
          notify: async () => {
            throw new Error("notify failed");
          },
          restore: async () => {
            moved = false;
            restored = true;
          },
          currentOwner: async () => owner,
        });
        assert.isFalse(restoredOutcome.ok);
        if (restoredOutcome.ok) return;
        assert.equal(restoredOutcome.stage, "notify");
        if (restoredOutcome.stage === "notify") {
          assert.equal(restoredOutcome.placement, "restored");
        }
        assert.isFalse(moved);
        assert.isTrue(restored);

        let movedSinceOwner = "owner-1";
        let movedSinceRestored = false;
        const movedOutcome = yield* bots.handOffThreadToBot({
          move: async () => {
            movedSinceOwner = "owner-2";
          },
          notify: async () => {
            throw new Error("notify failed");
          },
          restore: async () => {
            movedSinceRestored = true;
          },
          currentOwner: async () => movedSinceOwner,
        });
        assert.isFalse(movedOutcome.ok);
        if (movedOutcome.ok) return;
        assert.equal(movedOutcome.stage, "notify");
        if (movedOutcome.stage === "notify") {
          assert.equal(movedOutcome.placement, "moved-since");
        }
        assert.isFalse(movedSinceRestored);

        const success = yield* bots.handOffThreadToBot({
          move: async () => {},
          notify: async () => "session-42",
          restore: async () => {},
          currentOwner: async () => "owner-1",
        });
        assert.deepStrictEqual(success, { ok: true, sessionId: "session-42" });
      }),
    ),
  ),
);

it.effect(
  "seeds the Bot owned model default from create modelSelection for blank, builtin and custom creates without copying templates",
  () =>
    withTempDir((stateDir) =>
      withBotRuntime(
        stateDir,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const selection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5",
          };
          const blank = yield* bots.createBotBlank({
            name: "Default Model Blank",
            conversation: { modelSelection: selection },
          });
          assert.deepStrictEqual(blank.bot.modelPreferences, {
            botDefaultModelSelection: selection,
          });
          const empty = yield* bots.createBotBlank({ name: "No Default Model Blank" });
          assert.deepStrictEqual(empty.bot.modelPreferences, {});
          const reset = yield* bots.createBotBlank({
            name: "Explicit Default Blank",
            conversation: { modelSelection: null },
          });
          assert.deepStrictEqual(reset.bot.modelPreferences, {
            botDefaultModelSelection: null,
          });
          const template = yield* bots.createBotFromTemplate({
            templateId: "dependency-updates",
            conversation: { modelSelection: selection },
          });
          assert.deepStrictEqual(template.bot.modelPreferences, {
            botDefaultModelSelection: selection,
          });
          const saved = yield* bots.saveCustomTemplate({
            name: "Default Seed Template",
            template: { skills: [] },
          });
          const custom = yield* bots.createBotFromCustomTemplate({
            templateId: saved.templateId,
            conversation: { modelSelection: selection },
          });
          assert.deepStrictEqual(custom.bot.modelPreferences, {
            botDefaultModelSelection: selection,
          });
          const copied = yield* bots.copyBot({
            sourceBotId: blank.bot.botId,
            name: "Default Model Copy",
            includeMemory: false,
          });
          assert.deepStrictEqual(copied.bot.modelPreferences, {});
        }),
      ),
    ),
);
