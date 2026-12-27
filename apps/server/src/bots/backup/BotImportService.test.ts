import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotImport from "./BotImportService.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";

const botLayerFor = (stateDir: string) =>
  BotRepository.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const withTempRoot = <A, E>(
  use: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-import-" });
    return yield* use(root).pipe(
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const writeFile = (target: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, content);
  });

const readMemoryState = (botId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) => BotMemoryState.readBotMemoryState(sql, botId)),
    );
  });

it.effect(
  "applyImportPlan previews and applies protected memory skips without dropping valid files or blocking new Bots",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "source-protected");
        const forgotten = "deploy password is swordfish";
        yield* writeFile(path.join(sourceDir, "SOUL.md"), "# Soul\nSteady owner.\n");
        yield* writeFile(
          path.join(sourceDir, "MEMORY.md"),
          `# Memory\n- owner likes tea\n- ${forgotten}\n`,
        );
        yield* writeFile(path.join(sourceDir, "memory/profile.md"), "# Profile\n- concise\n");
        const plan = yield* BotImport.planImport(sourceDir);
        const allIds = plan.items.map((item) => item.id);
        const stateDir = path.join(root, "state");
        const outcome = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          yield* repo.createBot({ botId: "bot-existing", name: "Existing" });
          yield* repo.createBot({ botId: "bot-new", name: "New" });
          const memoryState = BotMemoryState.addMemoryTombstone(
            BotMemoryState.emptyBotMemoryState(),
            forgotten,
            DateTime.toEpochMillis(yield* DateTime.now),
            "forget-import",
          ).state;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                "bot-existing",
                memoryState,
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );

          const preview = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-existing",
            selectedIds: allIds,
            botRepo: repo,
            dryRun: true,
          });
          const afterPreview = {
            soul: yield* repo.readHomeFile("bot-existing", "SOUL.md"),
            memory: yield* repo.readHomeFile("bot-existing", "MEMORY.md"),
            profile: yield* repo.readHomeFile("bot-existing", "memory/profile.md"),
            revisions: yield* repo.listMemoryRevisions("bot-existing"),
          };

          const applied = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-existing",
            selectedIds: allIds,
            botRepo: repo,
          });
          const afterApply = {
            soul: yield* repo.readHomeFile("bot-existing", "SOUL.md"),
            memory: yield* repo.readHomeFile("bot-existing", "MEMORY.md"),
            profile: yield* repo.readHomeFile("bot-existing", "memory/profile.md"),
            revisions: yield* repo.listMemoryRevisions("bot-existing"),
            state: yield* readMemoryState("bot-existing"),
          };

          const fresh = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-new",
            selectedIds: allIds,
            botRepo: repo,
          });
          const freshMemory = yield* repo.readHomeFile("bot-new", "MEMORY.md");
          return { preview, afterPreview, applied, afterApply, fresh, freshMemory };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.isNull(outcome.afterPreview.soul.content);
        assert.isNull(outcome.afterPreview.memory.content);
        assert.isNull(outcome.afterPreview.profile.content);
        assert.lengthOf(outcome.afterPreview.revisions, 0);
        assert.isTrue(outcome.preview.applied.some((entry) => entry.id === "file:SOUL.md"));
        assert.isFalse(outcome.preview.applied.some((entry) => entry.id === "file:MEMORY.md"));
        assert.isTrue(
          outcome.preview.skipped.some(
            (entry) =>
              entry.id === "file:MEMORY.md" &&
              entry.reason === "user_edited" &&
              (entry.detail ?? "").includes("forgotten_fact"),
          ),
        );
        assert.isTrue(outcome.preview.warnings.some((warning) => warning.includes("MEMORY.md")));

        assert.equal(outcome.afterApply.soul.content, "# Soul\nSteady owner.\n");
        assert.equal(outcome.afterApply.profile.content, "# Profile\n- concise\n");
        assert.isNull(outcome.afterApply.memory.content);
        assert.isFalse(
          outcome.afterApply.revisions.some((revision) => revision.path === "MEMORY.md"),
        );
        assert.lengthOf(outcome.afterApply.state.forgotten, 1);
        assert.isTrue(
          outcome.applied.skipped.some(
            (entry) =>
              entry.id === "file:MEMORY.md" &&
              entry.reason === "user_edited" &&
              (entry.detail ?? "").includes("forgotten"),
          ),
        );
        assert.isTrue(outcome.applied.applied.some((entry) => entry.id === "file:SOUL.md"));
        assert.isTrue(
          outcome.applied.applied.some((entry) => entry.id === "file:memory/profile.md"),
        );

        assert.isTrue(outcome.fresh.applied.some((entry) => entry.id === "file:MEMORY.md"));
        assert.equal(outcome.freshMemory.content, `# Memory\n- owner likes tea\n- ${forgotten}\n`);
      }),
    ),
);

it.effect(
  "applyImportPlan blocks updating an imported file with another source that resurrects a forgotten fact",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const firstSource = path.join(root, "source-first");
        const secondSource = path.join(root, "source-second");
        const forgotten = "secret fact";
        yield* writeFile(path.join(firstSource, "MEMORY.md"), "# Memory\n- keep\n");
        yield* writeFile(
          path.join(secondSource, "MEMORY.md"),
          `# Memory\n- keep\n- ${forgotten}\n`,
        );
        const firstPlan = yield* BotImport.planImport(firstSource);
        const secondPlan = yield* BotImport.planImport(secondSource);
        const stateDir = path.join(root, "state");
        const outcome = yield* Effect.gen(function* () {
          const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
          const repo = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          yield* repo.createBot({ botId: "bot-merge", name: "Merge" });
          yield* BotImport.applyImportPlan(firstPlan, {
            botId: "bot-merge",
            selectedIds: firstPlan.items.map((item) => item.id),
            botRepo: repo,
          });
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                "bot-merge",
                BotMemoryState.addMemoryTombstone(
                  BotMemoryState.emptyBotMemoryState(),
                  forgotten,
                  nowMillis,
                  "forget-merge",
                ).state,
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );
          const applied = yield* BotImport.applyImportPlan(secondPlan, {
            botId: "bot-merge",
            selectedIds: secondPlan.items.map((item) => item.id),
            botRepo: repo,
          });
          return {
            applied,
            memory: yield* repo.readHomeFile("bot-merge", "MEMORY.md"),
            revisions: yield* repo.listMemoryRevisions("bot-merge", { path: "MEMORY.md" }),
            state: yield* readMemoryState("bot-merge"),
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.equal(outcome.memory.content, "# Memory\n- keep\n");
        assert.lengthOf(outcome.revisions, 1);
        assert.lengthOf(outcome.state.forgotten, 1);
        assert.isTrue(
          outcome.applied.skipped.some(
            (entry) =>
              entry.id === "file:MEMORY.md" && (entry.detail ?? "").includes("forgotten_fact"),
          ),
        );
      }),
    ),
);

it.effect(
  "applyImportPlan blocks stale MEMORY.md re-adding a tidy-removed line inside the 14-day window",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "source-tidy");
        const removedLine = "- 2026-12-02 deploy on Friday at noon";
        yield* writeFile(path.join(sourceDir, "MEMORY.md"), `# Memory\n- keep\n${removedLine}\n`);
        const plan = yield* BotImport.planImport(sourceDir);
        const stateDir = path.join(root, "state");
        const outcome = yield* Effect.gen(function* () {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const expiredAt = now - BotMemoryGuard.READD_GUARD_MS - 60_000;
          const repo = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          yield* repo.createBot({ botId: "bot-tidy-active", name: "Active Guard" });
          yield* repo.createBot({ botId: "bot-tidy-expired", name: "Expired Guard" });
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                "bot-tidy-active",
                BotMemoryState.recordTidyUpRemovedLines(
                  BotMemoryState.emptyBotMemoryState(),
                  [removedLine],
                  now,
                  now,
                ),
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.writeBotMemoryState(
                sql,
                "bot-tidy-expired",
                BotMemoryState.recordTidyUpRemovedLines(
                  BotMemoryState.emptyBotMemoryState(),
                  [removedLine],
                  expiredAt,
                  expiredAt,
                ),
                "2027-01-01T00:00:00.000Z",
              ),
            ),
          );
          const blocked = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-tidy-active",
            selectedIds: plan.items.map((item) => item.id),
            botRepo: repo,
          });
          const allowed = yield* BotImport.applyImportPlan(plan, {
            botId: "bot-tidy-expired",
            selectedIds: plan.items.map((item) => item.id),
            botRepo: repo,
          });
          return {
            blocked,
            activeMemory: yield* repo.readHomeFile("bot-tidy-active", "MEMORY.md"),
            activeState: yield* readMemoryState("bot-tidy-active"),
            allowed,
            expiredMemory: yield* repo.readHomeFile("bot-tidy-expired", "MEMORY.md"),
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.isNull(outcome.activeMemory.content);
        assert.lengthOf(outcome.activeState.tidyUpRemoved, 1);
        assert.isTrue(
          outcome.blocked.skipped.some(
            (entry) =>
              entry.id === "file:MEMORY.md" && (entry.detail ?? "").includes("tidy_up_guard"),
          ),
        );
        assert.isTrue(
          outcome.blocked.warnings.some((warning) => warning.includes("tidy_up_guard")),
        );
        assert.equal(outcome.expiredMemory.content, `# Memory\n- keep\n${removedLine}\n`);
        assert.isTrue(outcome.allowed.applied.some((entry) => entry.id === "file:MEMORY.md"));
      }),
    ),
);

it.effect(
  "planImport excludes hidden portability names and applyImportPlan refuses hidden or reserved targets",
  () =>
    withTempRoot((root) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const sourceDir = path.join(root, "source-hidden");
        yield* writeFile(path.join(sourceDir, "MEMORY.md"), "# Memory\n- keep\n");
        yield* writeFile(path.join(sourceDir, "memory/.hidden.md"), "hidden memory");
        yield* writeFile(path.join(sourceDir, "skills/.hidden/SKILL.md"), "hidden skill");
        yield* writeFile(
          path.join(sourceDir, ".chaos-memory-state.json"),
          '{"version":1,"forgotten":[],"tidyUpRemoved":[]}',
        );
        const plan = yield* BotImport.planImport(sourceDir);
        const stateDir = path.join(root, "state");
        const memoryItem = plan.items.find(
          (item): item is BotImport.BotImportFileItem => item.id === "file:MEMORY.md",
        );
        assert.isDefined(memoryItem);
        const outcome = yield* Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          yield* repo.createBot({ botId: "bot-hidden", name: "Hidden" });
          const reservedPlan: BotImport.BotImportPlan = {
            ...plan,
            items: [
              {
                ...memoryItem,
                id: "file:.chaos-memory-state.json",
                targetPath: BotMemoryState.BOT_MEMORY_STATE_PATH,
              },
            ],
          };
          const reservedError = yield* Effect.flip(
            BotImport.applyImportPlan(reservedPlan, {
              botId: "bot-hidden",
              selectedIds: ["file:.chaos-memory-state.json"],
              botRepo: repo,
            }),
          );
          const hiddenPlan: BotImport.BotImportPlan = {
            ...plan,
            items: [
              {
                ...memoryItem,
                id: "file:memory/.hidden.md",
                targetPath: "memory/.hidden.md",
              },
            ],
          };
          const hiddenError = yield* Effect.flip(
            BotImport.applyImportPlan(hiddenPlan, {
              botId: "bot-hidden",
              selectedIds: ["file:memory/.hidden.md"],
              botRepo: repo,
            }),
          );
          return {
            reservedError,
            hiddenError,
            state: yield* readMemoryState("bot-hidden"),
            stateFile: yield* repo.readHomeFile("bot-hidden", BotMemoryState.BOT_MEMORY_STATE_PATH),
          };
        }).pipe(Effect.provide(botLayerFor(stateDir)));

        assert.deepStrictEqual(
          plan.items.map((item) => item.id),
          ["file:MEMORY.md"],
        );
        for (const hiddenPath of [
          "memory/.hidden.md",
          "skills/.hidden/",
          ".chaos-memory-state.json",
        ]) {
          assert.isTrue(
            plan.excluded.some(
              (entry) => entry.path === hiddenPath && entry.category === "unsupported",
            ),
            `expected ${hiddenPath} to be excluded`,
          );
        }
        assert.equal(outcome.reservedError._tag, "BotImportError");
        if (outcome.reservedError._tag === "BotImportError") {
          assert.include(outcome.reservedError.detail, "reserved");
        }
        assert.equal(outcome.hiddenError._tag, "BotImportError");
        if (outcome.hiddenError._tag === "BotImportError") {
          assert.include(outcome.hiddenError.detail, "hidden");
        }
        assert.isNull(outcome.stateFile.content);
        assert.lengthOf(outcome.state.forgotten, 0);
      }),
    ),
);
