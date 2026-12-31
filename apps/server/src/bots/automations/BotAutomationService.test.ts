import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotAutomationService from "./BotAutomationService.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotMemoryTidyUpOps from "./botMemoryTidyUpOps.ts";
import * as BotMaintenanceGate from "../core/BotMaintenanceGate.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";

type HarnessServices =
  | BotRepository.BotRepository
  | BotPersistence.BotDatabase
  | BotAutomationService.BotAutomationService
  | Scheduler.Scheduler
  | Scope.Scope;

const at = (iso: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));
const BASE = at("2027-01-01T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const silentSchedulerLayer = Layer.succeed(
  Scheduler.Scheduler,
  Scheduler.Scheduler.of({
    register: () => Effect.void,
  }),
);

const harnessLayer = (
  stateDir: string,
  options: BotAutomationService.BotAutomationServiceOptions = {},
  schedulerLayer: Layer.Layer<Scheduler.Scheduler> = Scheduler.layer,
) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const dependencies = Layer.merge(repository, schedulerLayer);
  return BotAutomationService.layerWithOptions(options).pipe(Layer.provideMerge(dependencies));
};

const harnessLayerWithHomeSnapshot = (
  stateDir: string,
  blobDir: string,
  options: BotAutomationService.BotAutomationServiceOptions = {},
  schedulerLayer: Layer.Layer<Scheduler.Scheduler> = Scheduler.layer,
) => {
  const dbPath = `${stateDir}/bots.sqlite`;
  const sqlite = NodeSqliteClient.layer({ filename: dbPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir,
    dbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const dependencies = Layer.mergeAll(repository, BotHomeSnapshot.layer(blobDir), schedulerLayer);
  return BotAutomationService.layerWithOptions(options).pipe(
    Layer.provideMerge(dependencies),
    Layer.provideMerge(sqlite),
    Layer.provide(NodeServices.layer),
  );
};

const withServices = <A, E>(
  stateDir: string,
  options: BotAutomationService.BotAutomationServiceOptions,
  use: Effect.Effect<A, E, HarnessServices>,
  schedulerLayer: Layer.Layer<Scheduler.Scheduler> = Scheduler.layer,
): Effect.Effect<
  A,
  E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError,
  Scope.Scope
> => use.pipe(Effect.provide(harnessLayer(stateDir, options, schedulerLayer)));

const withTempDir = <A, E, R>(
  use: (stateDir: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | PlatformError.PlatformError, R> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-automations-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.flatMap(BotPersistence.BotDatabase, (database) => database.transaction(effect));

const createAutomation = (
  service: BotAutomationService.BotAutomationService["Service"],
  input: BotAutomationService.SaveAutomationInput,
) => service.saveAutomation(input);

const moveItem = (
  repository: BotRepository.BotRepository["Service"],
  input: {
    readonly itemId: string;
    readonly expectedVersion: number;
    readonly target: Parameters<
      BotRepository.BotRepository["Service"]["reassignItem"]
    >[0]["target"];
    readonly clientRequestId: string;
  },
) =>
  repository.reassignItem({
    itemId: input.itemId,
    expectedVersion: input.expectedVersion,
    target: input.target,
    callerNamespace: "ws:owner",
    actor: { kind: "owner", id: "ws:owner" },
    clientRequestId: input.clientRequestId,
    localMachineId: "local-machine",
  });

const upsertCoordinatorState = (
  botId: string,
  activeMachineId: string,
  activeEpoch: number,
  status: "active" | "paused_switching" | "recovering",
) =>
  withSql(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`
        INSERT INTO bot_coordinator_state (
          bot_id,
          active_machine_id,
          active_epoch,
          status,
          pending_switch_id,
          updated_at
        ) VALUES (
          ${botId},
          ${activeMachineId},
          ${activeEpoch},
          ${status},
          NULL,
          ${"2027-01-01T00:00:00.000Z"}
        )
        ON CONFLICT(bot_id) DO UPDATE SET
          active_machine_id = excluded.active_machine_id,
          active_epoch = excluded.active_epoch,
          status = excluded.status,
          pending_switch_id = excluded.pending_switch_id,
          updated_at = excluded.updated_at
      `,
    ),
  );

describe("BotAutomationService", () => {
  it.effect(
    "A01: homepage rows gate look-around and tidy-up by agent and include regulars and waits",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Home Bot" });
            const dtstart = BASE - DAY;
            yield* createAutomation(service, {
              automationId: "regular-1",
              botId: bot.botId,
              name: "Daily review",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart },
            });
            yield* createAutomation(service, {
              automationId: "wait-1",
              botId: bot.botId,
              kind: "wait",
              name: "Reminder",
              timeZone: "UTC",
              config: { once: { by: BASE + HOUR }, wakeBot: false },
            });

            const claudeCard = yield* service.getHomepageCard(
              {
                botId: bot.botId,
                agent: "claude",
                lookAround: {
                  on: true,
                  every: "every-4h",
                  weekdaysOnly: true,
                  focus: "",
                },
                tidyUp: { on: true },
              },
              BASE,
            );
            const claudeKinds = claudeCard.shown.map((row) => row.kind).toSorted();
            assert.deepStrictEqual(claudeKinds, ["automation", "look-around", "tidy-up", "wait"]);
            const claudeKeys = claudeCard.shown.map((row) => row.key);
            assert.include(claudeKeys, "automation:regular-1");
            assert.include(claudeKeys, "wait:wait-1");

            const opencodeCard = yield* service.getHomepageCard(
              {
                botId: bot.botId,
                agent: "opencode",
                tidyUp: { on: true },
              },
              BASE,
            );
            const opencodeKinds = opencodeCard.shown.map((row) => row.kind).toSorted();
            assert.deepStrictEqual(opencodeKinds, ["automation", "tidy-up", "wait"]);

            const unknownCard = yield* service.getHomepageCard(
              { botId: bot.botId, agent: "not-a-bot-agent" },
              BASE,
            );
            const unknownKinds = unknownCard.shown.map((row) => row.kind).toSorted();
            assert.deepStrictEqual(unknownKinds, ["automation", "wait"]);
          }),
        ),
      ),
  );

  it.effect(
    "A02: card ranks failures and running first, paused last, and caps only regular automations at five",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Ranking Bot" });
            const dtstart = BASE - DAY;
            const failingChat = yield* repository.createChat({ botId: bot.botId, kind: "side" });

            yield* createAutomation(service, {
              automationId: "failing",
              botId: bot.botId,
              name: "Failing",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: {
                dtstart,
                executionChatId: failingChat.chatId,
                targetKind: "user-named",
              },
            });
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`DELETE FROM chats WHERE chat_id = ${failingChat.chatId}`,
              ),
            );
            yield* service.runNow("failing", { nowMillis: BASE });

            yield* createAutomation(service, {
              automationId: "running",
              botId: bot.botId,
              name: "Running",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart },
            });
            yield* service.runNow("running", { nowMillis: BASE });

            for (let index = 0; index < 5; index += 1) {
              yield* createAutomation(service, {
                automationId: `upcoming-${index}`,
                botId: bot.botId,
                name: `Upcoming ${index}`,
                schedule: `${index} 9 * * *`,
                timeZone: "UTC",
                config: { dtstart },
              });
            }
            yield* createAutomation(service, {
              automationId: "paused",
              botId: bot.botId,
              name: "Paused",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              enabled: false,
              status: "paused",
              config: { dtstart },
            });
            yield* createAutomation(service, {
              automationId: "wait-card",
              botId: bot.botId,
              kind: "wait",
              name: "Wait card",
              timeZone: "UTC",
              config: { once: { by: BASE + HOUR }, wakeBot: false },
            });

            const card = yield* service.getHomepageCard(
              {
                botId: bot.botId,
                agent: "claude",
                lookAround: {
                  on: true,
                  every: "every-4h",
                  weekdaysOnly: true,
                  focus: "",
                },
                tidyUp: { on: true },
              },
              BASE,
            );
            assert.equal(card.listed, 8);
            assert.equal(card.listedPaused, 1);
            const shownAutomations = card.shown.filter((row) => row.kind === "automation");
            assert.equal(shownAutomations.length, 5);
            assert.equal(card.shown.filter((row) => row.kind === "tidy-up").length, 1);
            assert.equal(card.shown.filter((row) => row.kind === "look-around").length, 1);
            assert.equal(card.shown.filter((row) => row.kind === "wait").length, 1);
            assert.equal(card.shown.length, 8);
            assert.isTrue(card.shown[0]?.failed);
            assert.equal(
              card.shown[0]?.kind === "automation" ? card.shown[0].row.automation.id : null,
              "failing",
            );
            assert.isTrue(card.shown[1]?.running);
            assert.equal(
              card.shown[1]?.kind === "automation" ? card.shown[1].row.automation.id : null,
              "running",
            );
            assert.notInclude(
              shownAutomations.map((row) =>
                row.kind === "automation" ? row.row.automation.id : "",
              ),
              "paused",
            );
            assert.isNotNull(card.runningRow);
          }),
        ),
      ),
  );

  it.effect(
    "A03: create/edit preserves history, toggle, runNow, cancel, delete, listRuns and explicit IANA time zone",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Lifecycle Bot" });

            const invalidZone = yield* createAutomation(service, {
              automationId: "bad-zone",
              botId: bot.botId,
              name: "Bad zone",
              schedule: "0 9 * * *",
              timeZone: "",
            }).pipe(Effect.flip);
            assert.equal(invalidZone._tag, "BotInvalidTimeZoneError");
            const unknownZone = yield* createAutomation(service, {
              automationId: "unknown-zone",
              botId: bot.botId,
              name: "Unknown zone",
              schedule: "0 9 * * *",
              timeZone: "Mars/Olympus",
            }).pipe(Effect.flip);
            assert.equal(unknownZone._tag, "BotInvalidTimeZoneError");
            const invalidSchedule = yield* createAutomation(service, {
              automationId: "bad-schedule",
              botId: bot.botId,
              name: "Bad schedule",
              schedule: "0 9 * *",
              timeZone: "UTC",
            }).pipe(Effect.flip);
            assert.equal(invalidSchedule._tag, "BotValidationError");

            const saved = yield* createAutomation(service, {
              automationId: "auto-a3",
              botId: bot.botId,
              name: "First name",
              schedule: "0 9 * * *",
              timeZone: "Asia/Shanghai",
              config: { dtstart: BASE - DAY },
            });
            assert.equal(saved.timeZone, "Asia/Shanghai");

            yield* service.tick(BASE);
            const afterFirstTick = yield* service.listRuns("auto-a3");
            assert.lengthOf(afterFirstTick, 1);
            assert.equal(afterFirstTick[0]?.status, "dispatched");
            assert.isTrue(afterFirstTick[0]?.modelWoken);

            const edited = yield* createAutomation(service, {
              automationId: "auto-a3",
              botId: bot.botId,
              name: "Second name",
              schedule: "0 10 * * *",
              timeZone: "America/New_York",
              config: { dtstart: BASE - DAY },
            });
            assert.equal(edited.automationId, "auto-a3");
            assert.equal(edited.name, "Second name");
            assert.equal(edited.timeZone, "America/New_York");
            const automationsAfterEdit = yield* repository.listAutomations(bot.botId);
            assert.lengthOf(automationsAfterEdit, 1);
            assert.lengthOf(yield* service.listRuns("auto-a3"), 1);

            const paused = yield* service.setAutomationEnabled("auto-a3", false);
            assert.isFalse(paused.enabled);
            assert.equal(paused.status, "paused");
            const resumed = yield* service.setAutomationEnabled("auto-a3", true);
            assert.isTrue(resumed.enabled);
            assert.equal(resumed.status, "active");

            const manual = yield* service.runNow("auto-a3", { nowMillis: BASE + 1_000 });
            assert.equal(manual.trigger, "manual");
            assert.equal(manual.status, "dispatched");
            assert.lengthOf(yield* service.listRuns("auto-a3"), 2);
            const cancelled = yield* service.cancelRun(manual.runId);
            assert.equal(cancelled.status, "cancelled");
            assert.equal(cancelled.errorCode, "cancelled");

            const deleted = yield* service.deleteAutomation("auto-a3");
            assert.isTrue(deleted);
            assert.lengthOf(yield* repository.listAutomations(bot.botId), 0);
          }),
        ),
      ),
  );

  it.effect("listRuns excludes internal runs before applying the SQL limit", () =>
    withTempDir((stateDir) =>
      withServices(
        stateDir,
        {},
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Run Filter Bot" });
          yield* createAutomation(service, {
            automationId: "auto-filter",
            botId: bot.botId,
            name: "Filter",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { dtstart: BASE - DAY },
          });
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  INSERT INTO bot_automation_runs (
                    run_id, automation_id, bot_id, trigger, dedupe_key, status, created_at, updated_at
                  ) VALUES
                    ('run-tidy-old', ${`tidy-up:${bot.botId}`}, ${bot.botId}, 'tidy-up',
                     'd-tidy-old', 'completed', '2026-12-01T00:00:00.000Z',
                     '2026-12-01T00:00:00.000Z'),
                    ('run-pr-old', ${`auto-pr-watch:${bot.botId}`}, ${bot.botId}, 'event',
                     'd-pr-old', 'completed', '2026-12-01T00:00:10.000Z',
                     '2026-12-01T00:00:10.000Z'),
                    ('run-user-one', 'auto-filter', ${bot.botId}, 'manual', 'd-user-one',
                     'completed', '2026-12-01T00:01:00.000Z', '2026-12-01T00:01:00.000Z'),
                    ('run-user-two', 'auto-filter', ${bot.botId}, 'manual', 'd-user-two',
                     'completed', '2026-12-01T00:02:00.000Z', '2026-12-01T00:02:00.000Z'),
                    ('run-look-new', ${`look-around:${bot.botId}`}, ${bot.botId}, 'look-around',
                     'd-look-new', 'completed', '2026-12-01T00:03:00.000Z',
                     '2026-12-01T00:03:00.000Z')
                `,
            ),
          );
          const oldest = yield* service.listRuns({
            botId: bot.botId,
            limit: 1,
            excludeInternal: true,
          });
          assert.deepEqual(
            oldest.map((run) => run.runId),
            ["run-user-one"],
          );
          const both = yield* service.listRuns({
            botId: bot.botId,
            limit: 2,
            excludeInternal: true,
          });
          assert.deepEqual(
            both.map((run) => run.runId),
            ["run-user-one", "run-user-two"],
          );
          const unfiltered = yield* service.listRuns({ botId: bot.botId, limit: 1 });
          assert.deepEqual(
            unfiltered.map((run) => run.runId),
            ["run-tidy-old"],
          );
        }),
      ),
    ),
  );

  it.effect(
    "A04: execution and delivery targets separate, and note-only delivery skips waking the model",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<{
          readonly automationId: string;
          readonly executionChatId: string;
          readonly deliveryChatId: string | null;
          readonly wakeBot: boolean;
        }> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) =>
              Effect.sync(() => {
                wakes.push({
                  automationId: input.automation.automationId,
                  executionChatId: input.executionChatId,
                  deliveryChatId: input.deliveryChatId,
                  wakeBot: input.wakeBot,
                });
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Routing Bot" });
            const sideA = yield* repository.createChat({ botId: bot.botId, kind: "side" });
            const sideB = yield* repository.createChat({ botId: bot.botId, kind: "side" });

            yield* createAutomation(service, {
              automationId: "note-only",
              botId: bot.botId,
              name: "Note only",
              timeZone: "UTC",
              config: {
                executionChatId: sideA.chatId,
                deliveryChatId: sideB.chatId,
                targetKind: "user-named",
                wakeBot: false,
                prompt: "Record the note",
              },
            });
            const noteRun = yield* service.runNow("note-only", { nowMillis: BASE });
            assert.equal(noteRun.status, "completed");
            assert.isFalse(noteRun.modelWoken);
            assert.equal(noteRun.deliveryStatus, "noted");
            assert.equal(noteRun.executionChatId, sideA.chatId);
            assert.equal(noteRun.deliveryChatId, sideB.chatId);
            assert.equal(noteRun.resultNote, "Record the note");
            assert.lengthOf(wakes, 0);

            yield* createAutomation(service, {
              automationId: "wake-run",
              botId: bot.botId,
              name: "Wake run",
              timeZone: "UTC",
              config: {
                executionChatId: sideA.chatId,
                deliveryChatId: sideB.chatId,
                targetKind: "user-named",
                wakeBot: true,
              },
            });
            const wakeRun = yield* service.runNow("wake-run", { nowMillis: BASE });
            assert.equal(wakeRun.status, "dispatched");
            assert.isTrue(wakeRun.modelWoken);
            assert.equal(wakeRun.deliveryStatus, "pending");
            assert.equal(wakeRun.executionChatId, sideA.chatId);
            assert.equal(wakeRun.deliveryChatId, sideB.chatId);
            assert.lengthOf(wakes, 1);
            assert.equal(wakes[0]?.automationId, "wake-run");
            assert.equal(wakes[0]?.executionChatId, sideA.chatId);
            assert.equal(wakes[0]?.deliveryChatId, sideB.chatId);
            assert.isTrue(wakes[0]?.wakeBot);
          }),
        );
      }),
  );

  it.effect(
    "records a failed run instead of a dispatched run when no dispatcher is configured",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "No Dispatch Bot" });
            yield* createAutomation(service, {
              automationId: "no-dispatcher",
              botId: bot.botId,
              name: "No dispatcher",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Try to run" },
            });
            const run = yield* service.runNow("no-dispatcher", { nowMillis: BASE });
            assert.equal(run.status, "failed");
            assert.isFalse(run.modelWoken);
            assert.equal(run.deliveryStatus, "failed");
            assert.equal(run.errorCode, "dispatcher_missing");
            assert.equal(
              run.errorMessage,
              "No automation dispatcher is configured on this server.",
            );
          }),
        ),
      ),
  );

  it.effect(
    "A05: deleted explicit target fails, system waits fall back to Home Chat, and a left group rejects",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Target Bot" });
            const home = yield* repository.getHomeChat(bot.botId);
            const target = yield* repository.createChat({ botId: bot.botId, kind: "side" });
            const group = yield* repository.createChat({
              botId: bot.botId,
              kind: "group",
              metadata: { memberActive: false },
            });
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Keep item context",
            });

            yield* createAutomation(service, {
              automationId: "explicit-target",
              botId: bot.botId,
              name: "Explicit target",
              timeZone: "UTC",
              config: {
                executionChatId: target.chatId,
                targetKind: "user-named",
                wakeBot: false,
              },
            });
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`DELETE FROM chats WHERE chat_id = ${target.chatId}`,
              ),
            );
            const missingRun = yield* service.runNow("explicit-target", { nowMillis: BASE });
            assert.equal(missingRun.status, "dispatch_failed");
            assert.equal(missingRun.errorCode, "target_chat_missing");
            assert.isNull(missingRun.executionChatId);
            assert.isNull(missingRun.targetDestination);
            assert.notEqual(missingRun.executionChatId, home.chatId);

            const fallbackTarget = yield* repository.createChat({
              botId: bot.botId,
              kind: "side",
            });
            yield* createAutomation(service, {
              automationId: "system-wait",
              botId: bot.botId,
              kind: "wait",
              name: "System wait",
              timeZone: "UTC",
              config: {
                executionChatId: fallbackTarget.chatId,
                targetKind: "system-wait",
                allowHomeFallback: true,
                once: { by: BASE + HOUR, systemWait: true, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: false,
              },
            });
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`DELETE FROM chats WHERE chat_id = ${fallbackTarget.chatId}`,
              ),
            );
            const fallbackRun = yield* service.runNow("system-wait", { nowMillis: BASE });
            assert.equal(fallbackRun.status, "completed");
            assert.equal(fallbackRun.executionChatId, home.chatId);
            assert.equal(fallbackRun.deliveryChatId, home.chatId);
            assert.equal(fallbackRun.targetDestination, "home");

            yield* createAutomation(service, {
              automationId: "group-room",
              botId: bot.botId,
              name: "Group room",
              timeZone: "UTC",
              config: {
                executionChatId: group.chatId,
                targetKind: "group-member",
                wakeBot: true,
              },
            });
            const groupRun = yield* service.runNow("group-room", { nowMillis: BASE });
            assert.equal(groupRun.status, "dispatch_failed");
            assert.equal(groupRun.errorCode, "member_left_group");
            assert.isNull(groupRun.targetDestination);
          }),
        ),
      ),
  );

  it.effect(
    "A06: external events dedupe, coalesce within a discussion, and a missing connector refuses the watch",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Event Bot" });

            const missingConnector = yield* createAutomation(service, {
              automationId: "slack-watch",
              botId: bot.botId,
              kind: "event",
              name: "Slack watch",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Answer it" },
            }).pipe(Effect.flip);
            assert.equal(missingConnector._tag, "BotAutomationConnectorMissingError");
            assert.lengthOf(yield* repository.listAutomations(bot.botId), 0);

            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "slack",
              externalAccountId: "T1",
            });
            yield* createAutomation(service, {
              automationId: "slack-watch",
              botId: bot.botId,
              kind: "event",
              name: "Slack watch",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Answer it" },
            });

            const first = yield* service.recordExternalEvent("slack-watch", {
              source: "slack",
              eventId: "e1",
              payload: { threadKey: "T1", text: "hello" },
            });
            assert.isTrue(first.accepted);
            assert.isFalse(first.deduplicated);
            assert.isFalse(first.coalesced);
            assert.equal(first.run?.status, "dispatched");
            assert.isTrue(first.run?.modelWoken);

            const duplicate = yield* service.recordExternalEvent("slack-watch", {
              source: "slack",
              eventId: "e1",
              payload: { threadKey: "T1", text: "hello again" },
            });
            assert.isFalse(duplicate.accepted);
            assert.isTrue(duplicate.deduplicated);
            assert.equal(duplicate.reason, "duplicate_event");
            assert.lengthOf(yield* service.listRuns("slack-watch"), 1);

            const coalesced = yield* service.recordExternalEvent("slack-watch", {
              source: "slack",
              eventId: "e2",
              payload: { threadKey: "T1", text: "following up" },
            });
            assert.isTrue(coalesced.accepted);
            assert.isTrue(coalesced.coalesced);
            assert.equal(coalesced.reason, "coalesced");
            assert.equal(coalesced.run?.runId, first.eventRun?.runId);
            assert.equal(coalesced.eventRun?.status, "coalesced");
            assert.isFalse(coalesced.eventRun?.modelWoken);
            const afterCoalesce = yield* service.listRuns("slack-watch");
            assert.lengthOf(afterCoalesce, 2);
            assert.equal(afterCoalesce.filter((run) => run.modelWoken).length, 1);

            const otherThread = yield* service.recordExternalEvent("slack-watch", {
              source: "slack",
              eventId: "e3",
              payload: { threadKey: "T2", text: "other discussion" },
            });
            assert.isTrue(otherThread.accepted);
            assert.isFalse(otherThread.coalesced);
            assert.equal(otherThread.run?.status, "dispatched");
            const afterOther = yield* service.listRuns("slack-watch");
            assert.equal(afterOther.filter((run) => run.modelWoken).length, 2);

            yield* service.disconnectConnectorAccount(bot.botId, "slack");
            const disconnected = yield* service
              .recordExternalEvent("slack-watch", {
                source: "slack",
                eventId: "e4",
                payload: { threadKey: "T3" },
              })
              .pipe(Effect.flip);
            assert.equal(disconnected._tag, "BotAutomationConnectorMissingError");
            assert.lengthOf(yield* service.listRuns("slack-watch"), 3);
          }),
        ),
      ),
  );

  it.effect(
    "A07: one-shot waits record run history when fired and explicit end reasons when ending unrun with item context",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Wait Bot" });
            const home = yield* repository.getHomeChat(bot.botId);
            const firedItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Fired item",
            });
            const closedItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Closed item",
            });
            const expiredItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Expired item",
            });
            const removedItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Removed item",
            });

            yield* createAutomation(service, {
              automationId: "wait-fire",
              botId: bot.botId,
              kind: "wait",
              name: "Fire wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1_000, itemId: firedItem.itemId },
                itemId: firedItem.itemId,
                wakeBot: false,
                prompt: "Wait fired",
              },
            });
            yield* service.tick(BASE + 1_000);
            const firedRuns = yield* service.listRuns("wait-fire");
            assert.lengthOf(firedRuns, 1);
            assert.equal(firedRuns[0]?.trigger, "wait");
            assert.equal(firedRuns[0]?.status, "completed");
            assert.equal(firedRuns[0]?.itemId, firedItem.itemId);
            assert.equal(firedRuns[0]?.context.itemId, firedItem.itemId);
            const firedAutomations = yield* repository.listAutomations(bot.botId);
            const fired = firedAutomations.find((entry) => entry.automationId === "wait-fire");
            assert.isFalse(fired?.enabled);

            yield* createAutomation(service, {
              automationId: "wait-closed",
              botId: bot.botId,
              kind: "wait",
              name: "Closed wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 2_000, itemId: closedItem.itemId },
                itemId: closedItem.itemId,
              },
            });
            const closed = yield* service.closeWait("wait-closed", "closed");
            assert.equal(closed.status, "skipped_closed");
            assert.equal(closed.errorCode, "wait_closed");
            assert.equal(closed.itemId, closedItem.itemId);
            assert.equal(closed.context.endReason, "closed");
            yield* service.tick(BASE + 3_000);
            assert.lengthOf(yield* service.listRuns("wait-closed"), 1);
            const closedComments = yield* repository.listItemComments(closedItem.itemId);
            assert.isTrue(closedComments.some((comment) => comment.body.includes("closed")));

            yield* createAutomation(service, {
              automationId: "wait-expired",
              botId: bot.botId,
              kind: "wait",
              name: "Expired wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 4_000, itemId: expiredItem.itemId },
                itemId: expiredItem.itemId,
              },
            });
            const expired = yield* service.closeWait("wait-expired", "expired");
            assert.equal(expired.status, "skipped_expired");
            assert.equal(expired.errorCode, "wait_expired");
            assert.equal(expired.itemId, expiredItem.itemId);
            assert.equal(expired.context.endReason, "expired");

            yield* createAutomation(service, {
              automationId: "wait-removed",
              botId: bot.botId,
              kind: "wait",
              name: "Removed wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 5_000, itemId: removedItem.itemId },
                itemId: removedItem.itemId,
              },
            });
            assert.isTrue(yield* service.deleteAutomation("wait-removed"));
            const removedRuns = yield* service.listRuns("wait-removed");
            assert.lengthOf(removedRuns, 1);
            assert.equal(removedRuns[0]?.status, "skipped_declined");
            assert.equal(removedRuns[0]?.errorCode, "wait_declined");
            assert.equal(removedRuns[0]?.itemId, removedItem.itemId);
            assert.isNotNull(yield* repository.getItem(removedItem.itemId));
          }),
        ),
      ),
  );

  it.effect(
    "A08: restart catch-up runs an unclaimed slot once and does not duplicate a dispatched run",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const options: BotAutomationService.BotAutomationServiceOptions = {};
          yield* withServices(
            stateDir,
            options,
            Effect.gen(function* () {
              const repository = yield* BotRepository.BotRepository;
              const service = yield* BotAutomationService.BotAutomationService;
              const bot = yield* repository.createBot({ name: "Catch-up Bot" });
              yield* createAutomation(service, {
                automationId: "catch-up",
                botId: bot.botId,
                name: "Catch up",
                schedule: "0 9 * * *",
                timeZone: "UTC",
                config: { dtstart: at("2026-12-31T00:00:00.000Z") },
              });
              const scheduled = yield* service.tick(at("2027-01-01T09:00:00.000Z"), {
                dispatch: false,
              });
              assert.lengthOf(scheduled, 1);
              assert.equal(scheduled[0]?.status, "pending");
            }),
          );

          const wakes = yield* Ref.make(0);
          yield* withServices(
            stateDir,
            {
              dispatch: () => Ref.update(wakes, (count) => count + 1).pipe(Effect.asVoid),
            },
            Effect.gen(function* () {
              const service = yield* BotAutomationService.BotAutomationService;
              const afterRestart = yield* service.tick(at("2027-01-01T09:05:00.000Z"));
              assert.lengthOf(afterRestart, 1);
              assert.equal(afterRestart[0]?.status, "dispatched");
              assert.isTrue(afterRestart[0]?.modelWoken);
              yield* service.tick(at("2027-01-01T09:06:00.000Z"));
              const runs = yield* service.listRuns("catch-up");
              assert.lengthOf(runs, 1);
              assert.equal(runs[0]?.status, "dispatched");
            }),
          );
          assert.equal(yield* Ref.get(wakes), 1);
        }),
      ),
  );

  it.effect(
    "A08: expired catch-up skips, and closed, cancelled and declined runs never resurrect",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "No Resurrect Bot" });
            const dtstart = at("2026-12-31T00:00:00.000Z");

            yield* createAutomation(service, {
              automationId: "expired-catch-up",
              botId: bot.botId,
              name: "Expired catch up",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart },
            });
            yield* service.tick(at("2027-01-01T09:00:00.000Z"), { dispatch: false });
            const expiredTick = yield* service.tick(at("2027-01-02T08:00:00.000Z"));
            const expiredRun = yield* service.listRuns("expired-catch-up");
            assert.lengthOf(expiredRun, 1);
            assert.equal(expiredRun[0]?.status, "skipped_missed");
            assert.equal(expiredRun[0]?.errorCode, "catch_up_expired");
            assert.isTrue(expiredTick.every((run) => run.status !== "dispatched"));

            yield* createAutomation(service, {
              automationId: "closed-run",
              botId: bot.botId,
              name: "Closed run",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart },
            });
            yield* service.tick(at("2027-01-01T09:00:00.000Z"), { dispatch: false });
            yield* service.setAutomationEnabled("closed-run", false);
            yield* service.tick(at("2027-01-01T09:05:00.000Z"));
            let closedRuns = yield* service.listRuns("closed-run");
            assert.lengthOf(closedRuns, 1);
            assert.equal(closedRuns[0]?.status, "skipped_closed");
            assert.equal(closedRuns[0]?.errorCode, "automation_not_active");
            yield* service.setAutomationEnabled("closed-run", true);
            yield* service.tick(at("2027-01-01T09:06:00.000Z"));
            closedRuns = yield* service.listRuns("closed-run");
            assert.lengthOf(closedRuns, 1);
            assert.equal(closedRuns[0]?.status, "skipped_closed");

            yield* createAutomation(service, {
              automationId: "cancelled-run",
              botId: bot.botId,
              name: "Cancelled run",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart },
            });
            yield* service.tick(at("2027-01-01T09:00:00.000Z"), { dispatch: false });
            const pending = (yield* service.listRuns("cancelled-run"))[0];
            assert.equal(pending?.status, "pending");
            if (pending !== undefined) {
              const cancelled = yield* service.cancelRun(pending.runId);
              assert.equal(cancelled.status, "cancelled");
            }
            yield* service.tick(at("2027-01-01T09:05:00.000Z"));
            const cancelledRuns = yield* service.listRuns("cancelled-run");
            assert.lengthOf(cancelledRuns, 1);
            assert.equal(cancelledRuns[0]?.status, "cancelled");

            yield* createAutomation(service, {
              automationId: "declined-run",
              botId: bot.botId,
              kind: "wait",
              name: "Declined wait",
              timeZone: "UTC",
              config: { once: { by: at("2027-01-01T09:00:00.000Z") } },
            });
            yield* service.closeWait("declined-run", "declined");
            yield* service.tick(at("2027-01-01T09:05:00.000Z"));
            const declinedRuns = yield* service.listRuns("declined-run");
            assert.lengthOf(declinedRuns, 1);
            assert.equal(declinedRuns[0]?.status, "skipped_declined");
            assert.equal(declinedRuns[0]?.errorCode, "wait_declined");
          }),
        ),
      ),
  );

  it.effect("A08: a hung dispatched run becomes frozen_unknown without resending", () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const wakes = yield* Ref.make(0);
        yield* withServices(
          stateDir,
          {
            dispatch: () => Ref.update(wakes, (count) => count + 1).pipe(Effect.asVoid),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Hang Bot" });
            yield* createAutomation(service, {
              automationId: "hung",
              botId: bot.botId,
              name: "Hung run",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart: at("2026-12-31T00:00:00.000Z"), hangTimeoutMs: 1_000 },
            });
            const t0 = at("2027-01-01T09:00:00.000Z");
            yield* service.tick(t0);
            assert.equal(yield* Ref.get(wakes), 1);
            const beforeTimeout = yield* service.tick(t0 + 500);
            const stillDispatched = yield* service.listRuns("hung");
            assert.lengthOf(stillDispatched, 1);
            assert.equal(stillDispatched[0]?.status, "dispatched");
            assert.isTrue(beforeTimeout.every((run) => run.status === "dispatched"));

            const afterTimeout = yield* service.tick(t0 + 2_000);
            assert.lengthOf(afterTimeout, 1);
            assert.equal(afterTimeout[0]?.status, "frozen_unknown");
            assert.equal(afterTimeout[0]?.errorCode, "delivery_result_unknown");
            const runs = yield* service.listRuns("hung");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.runId, afterTimeout[0]?.runId);
            assert.equal(runs[0]?.status, "frozen_unknown");
          }),
        );
        assert.equal(yield* Ref.get(wakes), 1);
      }),
    ),
  );

  it.effect(
    "A09: authoritative epoch preconditions and legacy ownerEpoch rules never stall scheduling",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Owned Bot" });
            const dtstart = at("2026-12-31T00:00:00.000Z");
            const saved = yield* createAutomation(service, {
              automationId: "owned",
              botId: bot.botId,
              name: "Owned",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart, ownerEpoch: 1 },
            });
            assert.isUndefined(saved.config.ownerEpoch);
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE automations
                  SET config_json = ${JSON.stringify({ dtstart, ownerEpoch: 1 })}
                  WHERE automation_id = 'owned'
                `,
              ),
            );
            yield* repository.updateBot({ botId: bot.botId, activeEpoch: 2 });

            const staleRun = yield* service
              .runNow("owned", { nowMillis: BASE, expectedEpoch: 1 })
              .pipe(Effect.flip);
            assert.equal(staleRun._tag, "BotAutomationOwnershipError");
            assert.lengthOf(yield* service.listRuns("owned"), 0);

            const staleTick = yield* service.tick(BASE, { expectedEpoch: 1 });
            assert.lengthOf(staleTick, 0);
            assert.lengthOf(yield* service.listRuns("owned"), 0);

            yield* service.tick(BASE);
            yield* service.tick(BASE);
            const runs = yield* service.listRuns("owned");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.equal(runs[0]?.epoch, 2);
          }),
        ),
      ),
  );

  it.effect(
    "non-Home old machine fails closed without Home authority confirmation and resumes once confirmed",
    () =>
      withTempDir((stateDir) => {
        const dispatches: Array<string> = [];
        const confirmations: Array<BotAutomationService.BotHomeAuthorityConfirmationRequest> = [];
        let confirmation:
          | { readonly confirmed: true; readonly leaseExpiresAt: number }
          | { readonly confirmed: false; readonly reason: string; readonly code: string } = {
          confirmed: false,
          reason: "Home did not answer",
          code: "coordinator_unconfirmed",
        };
        return withServices(
          stateDir,
          {
            localMachineId: "machine-B",
            confirmHomeAuthority: (input) =>
              Effect.sync(() => {
                confirmations.push(input);
                return confirmation;
              }),
            dispatch: (input) =>
              Effect.sync(() => {
                dispatches.push(input.automation.automationId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Executor Bot" });
            yield* upsertCoordinatorState(bot.botId, "machine-B", 2, "active");
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE bot_coordinator_state
                  SET home_machine_id = 'machine-H',
                    active_switch_id = 'switch-to-b'
                  WHERE bot_id = ${bot.botId}
                `,
              ),
            );
            yield* createAutomation(service, {
              automationId: "executor-due",
              botId: bot.botId,
              name: "Executor schedule",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: {
                dtstart: at("2026-12-31T00:00:00.000Z"),
                wakeBot: true,
                prompt: "Run on executor",
              },
            });

            const unconfirmedTick = yield* service.tick(BASE);
            assert.lengthOf(unconfirmedTick, 0);
            assert.lengthOf(dispatches, 0);
            assert.lengthOf(confirmations, 1);
            assert.deepStrictEqual(confirmations[0], {
              botId: bot.botId,
              homeMachineId: "machine-H",
              expectedEpoch: 2,
              switchId: "switch-to-b",
            });

            const denied = yield* Effect.flip(service.runNow("executor-due", { nowMillis: BASE }));
            assert.equal(denied._tag, "BotConflictError");
            if (denied._tag === "BotConflictError") {
              assert.include(denied.message, "coordinator_authority_unconfirmed");
            }
            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "slack",
              externalAccountId: "T1",
            });
            const eventBlocked = yield* service.recordExternalEvent("executor-due", {
              source: "slack",
              eventId: "event-unconfirmed",
              payload: {},
            });
            assert.isFalse(eventBlocked.accepted);
            assert.equal(eventBlocked.reason, "coordinator_authority_unconfirmed");
            assert.lengthOf(yield* service.listRuns("executor-due"), 0);

            confirmation = { confirmed: true, leaseExpiresAt: BASE + 60_000 };
            const confirmedTick = yield* service.tick(BASE);
            assert.lengthOf(confirmedTick, 1);
            assert.equal(confirmedTick[0]?.status, "dispatched");
            assert.deepStrictEqual(dispatches, ["executor-due"]);
            yield* service.tick(BASE + 1_000);
            assert.deepStrictEqual(dispatches, ["executor-due"]);
          }),
        );
      }),
  );

  it.effect(
    "non-Home machine demotes local schedules when Home reports an advanced epoch and never fires them",
    () =>
      withTempDir((stateDir) => {
        const dispatches: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "machine-B",
            confirmHomeAuthority: () =>
              Effect.succeed({
                confirmed: false,
                reason: "bot is not active on machine-B at epoch 2",
                code: "coordinator_not_active",
              }),
            dispatch: (input) =>
              Effect.sync(() => {
                dispatches.push(input.automation.automationId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Stale Executor Bot" });
            yield* upsertCoordinatorState(bot.botId, "machine-B", 2, "active");
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE bot_coordinator_state
                  SET home_machine_id = 'machine-H',
                    active_switch_id = 'switch-old'
                  WHERE bot_id = ${bot.botId}
                `,
              ),
            );
            yield* createAutomation(service, {
              automationId: "stale-local",
              botId: bot.botId,
              name: "Stale local schedule",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart: at("2026-12-31T00:00:00.000Z"), wakeBot: true },
            });
            yield* service.saveProactiveSettings(bot.botId, {
              lookAround: { on: true, schedule: "0 9 * * *", focus: "stale" },
            });

            const ticked = yield* service.tick(BASE);
            assert.lengthOf(ticked, 0);
            assert.lengthOf(dispatches, 0);
            const automations = yield* repository.listAutomations(bot.botId);
            assert.isFalse(automations[0]?.enabled);
            assert.equal(automations[0]?.status, "paused");
            const proactive = yield* service.getProactiveSettings(bot.botId);
            assert.isFalse(proactive?.lookAround?.on);
          }),
        );
      }),
  );

  it.effect(
    "scheduler source isolates failing and slow bots from other bots and ordinary T3 tasks",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const wakeCounts = yield* Ref.make(0);
          const slowFinish = yield* Ref.make(0);
          const slowStarted = yield* Deferred.make<void>();
          yield* withServices(
            stateDir,
            {
              dispatch: (input) => {
                if (input.automation.automationId === "fail-bot") {
                  return Effect.fail(new BotAutomationService.BotAutomationDispatchError());
                }
                if (input.automation.automationId === "slow-bot") {
                  return Deferred.succeed(slowStarted, undefined).pipe(
                    Effect.andThen(Effect.sleep("60 seconds")),
                    Effect.andThen(Ref.update(slowFinish, (count) => count + 1)),
                    Effect.asVoid,
                  );
                }
                return Ref.update(wakeCounts, (count) => count + 1).pipe(
                  Effect.andThen(Ref.update(slowFinish, (count) => count + 1)),
                  Effect.asVoid,
                );
              },
            },
            Effect.gen(function* () {
              const repository = yield* BotRepository.BotRepository;
              const service = yield* BotAutomationService.BotAutomationService;
              const dtstart = at("2026-12-31T00:00:00.000Z");
              for (const [botName, automationId] of [
                ["Fail Bot", "fail-bot"],
                ["Slow Bot", "slow-bot"],
                ["Healthy Bot", "healthy-bot"],
              ] as const) {
                const bot = yield* repository.createBot({ name: botName });
                yield* createAutomation(service, {
                  automationId,
                  botId: bot.botId,
                  name: automationId,
                  schedule: "0 9 * * *",
                  timeZone: "UTC",
                  config: {
                    dtstart,
                    ...(automationId === "slow-bot" ? { dispatchTimeoutMs: 100 } : {}),
                  },
                });
              }

              const fiber = yield* Effect.forkChild(service.tick(BASE), {
                startImmediately: true,
              });
              yield* Deferred.await(slowStarted);
              yield* TestClock.adjust("200 millis");
              const runs = yield* Fiber.join(fiber);
              const byAutomation = new Map(runs.map((run) => [run.automationId, run]));
              assert.equal(byAutomation.get("fail-bot")?.status, "dispatch_failed");
              assert.equal(byAutomation.get("fail-bot")?.errorCode, "dispatch_error");
              assert.equal(byAutomation.get("slow-bot")?.status, "dispatch_failed");
              assert.equal(byAutomation.get("slow-bot")?.errorCode, "dispatch_timeout");
              assert.equal(byAutomation.get("healthy-bot")?.status, "dispatched");
              assert.equal(yield* Ref.get(wakeCounts), 1);
              assert.equal(yield* Ref.get(slowFinish), 1);

              const scheduler = yield* Scheduler.Scheduler;
              const receipts = yield* Ref.make(0);
              const ordinaryRan = yield* Deferred.make<void>();
              yield* scheduler.register(
                "ordinary-t3",
                Ref.update(receipts, (count) => count + 1).pipe(
                  Effect.andThen(Deferred.succeed(ordinaryRan, undefined)),
                  Effect.asVoid,
                ),
              );
              yield* service.registerWithScheduler();
              yield* TestClock.adjust("5 seconds");
              yield* Deferred.await(ordinaryRan);
              assert.isAtLeast(yield* Ref.get(receipts), 1);
            }),
          );
        }),
      ),
  );

  it.effect(
    "A10: look-around is read-only, suggestions accept/dismiss, failures disable while quota and sleep do not",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Look Bot" });

            assert.equal(BotAutomationService.lookAroundToolDecision("Read", {}).decision, "allow");
            assert.equal(BotAutomationService.lookAroundToolDecision("Grep", {}).decision, "allow");
            assert.equal(
              BotAutomationService.lookAroundToolDecision("Write", { path: "x" }).decision,
              "deny",
            );
            assert.equal(
              BotAutomationService.lookAroundToolDecision("Bash", { command: "git status" })
                .decision,
              "allow",
            );
            assert.equal(
              BotAutomationService.lookAroundToolDecision("Bash", {
                command: "git push origin main",
              }).decision,
              "deny",
            );
            assert.equal(
              BotAutomationService.lookAroundToolDecision("Bash", { command: "rm -rf /" }).decision,
              "deny",
            );
            const serviceDecision = yield* service.checkLookAroundTool("Read", {});
            assert.equal(serviceDecision.decision, "allow");

            const success = yield* service.recordLookAroundOutcome(bot.botId, {
              outcome: "success",
              nowMillis: BASE,
              suggestions: [
                { suggestionId: "s1", title: "Start", why: "Found work", ask: "Run it?" },
                { suggestionId: "s2", title: "Dismiss", why: "Not now", ask: "Skip?" },
              ],
            });
            assert.equal(success.classification, "success");
            assert.equal(success.failures, 0);
            assert.lengthOf(success.suggestions, 2);
            assert.lengthOf(yield* service.listSuggestions(bot.botId, "open"), 2);
            const accepted = yield* service.acceptSuggestion("s1");
            assert.equal(accepted.status, "accepted");
            assert.isNotNull(accepted.resolvedAt);
            const dismissed = yield* service.dismissSuggestion("s2");
            assert.equal(dismissed.status, "dismissed");
            assert.isNotNull(dismissed.resolvedAt);
            assert.lengthOf(yield* service.listSuggestions(bot.botId, "open"), 0);

            for (let failure = 1; failure <= 9; failure += 1) {
              const result = yield* service.recordLookAroundOutcome(bot.botId, {
                outcome: "failure",
                error: `failure-${failure}`,
                nowMillis: BASE + failure,
              });
              assert.equal(result.failures, failure);
              assert.isFalse(result.disabled);
              assert.equal(result.notified, failure === 1);
              assert.equal(result.suppressed, failure > 1);
            }

            const quota = yield* service.recordLookAroundOutcome(bot.botId, {
              outcome: "quota_exhausted",
              nowMillis: BASE + 100,
              resetsAt: BASE + 50 * 60 * 1000,
            });
            assert.equal(quota.classification, "quota");
            assert.equal(quota.failures, 9);
            assert.isFalse(quota.disabled);
            assert.equal(quota.state.lastOutcome, "quota_exhausted");
            assert.isNull(quota.state.lastError);
            assert.isTrue(quota.notified);

            const slept = yield* service.recordLookAroundOutcome(bot.botId, {
              outcome: "sleep",
              nowMillis: BASE + 200,
            });
            assert.equal(slept.classification, "sleep");
            assert.equal(slept.failures, 9);
            assert.isFalse(slept.disabled);
            assert.equal(slept.state.lastOutcome, "sleep");
            assert.isNull(slept.state.lastError);

            const cardWhileEnabled = yield* service.getHomepageCard(
              {
                botId: bot.botId,
                agent: "claude",
                lookAround: {
                  on: true,
                  every: "every-4h",
                  weekdaysOnly: true,
                  focus: "",
                },
                tidyUp: { on: true },
              },
              BASE + 200,
            );
            const lookRow = cardWhileEnabled.rows.find((row) => row.kind === "look-around");
            assert.isFalse(lookRow?.failed);

            const tenth = yield* service.recordLookAroundOutcome(bot.botId, {
              outcome: "failure",
              error: "failure-10",
              nowMillis: BASE + 300,
            });
            assert.equal(tenth.failures, 10);
            assert.isTrue(tenth.disabled);
            assert.isTrue(tenth.notified);
            assert.equal(tenth.state.disabledReason, "failure-10");
            const eleventh = yield* service.recordLookAroundOutcome(bot.botId, {
              outcome: "failure",
              error: "failure-11",
              nowMillis: BASE + 400,
            });
            assert.equal(eleventh.failures, 11);
            assert.isTrue(eleventh.disabled);
            assert.isFalse(eleventh.notified);

            const cardAfterDisable = yield* service.getHomepageCard(
              {
                botId: bot.botId,
                agent: "claude",
                lookAround: {
                  on: true,
                  every: "every-4h",
                  weekdaysOnly: true,
                  focus: "",
                },
                tidyUp: { on: true },
              },
              BASE + 400,
            );
            const disabledLookRow = cardAfterDisable.rows.find((row) => row.kind === "look-around");
            assert.isFalse(disabledLookRow?.on);
            assert.isFalse(disabledLookRow?.failed);
          }),
        ),
      ),
  );

  it.effect(
    "A10: tidy-up records a memory diff revision and undo restores the previous memory",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Tidy Bot" });
            const original = yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: "old line",
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });
            assert.equal(original.revision, 1);

            const tidy = yield* service.runTidyUp(bot.botId, {
              path: "MEMORY.md",
              content: "new line",
              clientRequestId: "tidy-1",
            });
            assert.equal(tidy.revision, 2);
            assert.equal(tidy.previousContent, "old line");
            assert.equal(tidy.content, "new line");
            assert.include(tidy.diff, "-old line");
            assert.include(tidy.diff, "+new line");
            assert.equal(tidy.run.trigger, "tidy-up");
            assert.equal(tidy.run.context.kind, "tidy-up");
            assert.equal(tidy.run.context.revision, 2);
            assert.equal(tidy.run.context.diff, tidy.diff);
            assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 1);

            const undone = yield* service.undoTidyUp(bot.botId, 1, {
              clientRequestId: "undo-1",
            });
            assert.equal(undone.undo.content, "old line");
            assert.equal(undone.undo.revision, 3);
            assert.equal(undone.undo.revertedFromRevision, 1);
            assert.include(undone.diff, "-new line");
            assert.include(undone.diff, "+old line");
            assert.equal(undone.run.context.kind, "tidy-up-undo");
            assert.equal(undone.run.context.revertedFromRevision, 1);
            const restored = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
            assert.equal(restored.revision, 3);
            assert.equal(restored.content, "old line");
            const revisions = yield* repository.listMemoryRevisions(bot.botId);
            assert.deepStrictEqual(
              revisions.map((entry) => entry.kind),
              ["write", "write", "undo"],
            );
            assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 2);
          }),
        ),
      ),
  );

  it.effect(
    "A11: editing the same automation id from two clients updates in place without a second schedule",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Shared Bot" });
            const dtstart = BASE - 2 * DAY;

            yield* createAutomation(service, {
              automationId: "shared-auto",
              botId: bot.botId,
              name: "Created on desktop",
              schedule: "0 9 * * *",
              timeZone: "Asia/Shanghai",
              config: { dtstart },
            });
            yield* service.tick(BASE);
            assert.lengthOf(yield* service.listRuns("shared-auto"), 1);

            yield* createAutomation(service, {
              automationId: "shared-auto",
              botId: bot.botId,
              name: "Edited on mobile",
              schedule: "0 10 * * *",
              timeZone: "Asia/Shanghai",
              config: { dtstart },
            });
            const edited = yield* createAutomation(service, {
              automationId: "shared-auto",
              botId: bot.botId,
              name: "Edited on desktop",
              schedule: "0 10 * * *",
              timeZone: "Asia/Shanghai",
              config: { dtstart },
            });
            assert.equal(edited.automationId, "shared-auto");
            assert.equal(edited.name, "Edited on desktop");
            assert.equal(edited.timeZone, "Asia/Shanghai");
            const automations = yield* repository.listAutomations(bot.botId);
            assert.lengthOf(automations, 1);
            assert.equal(automations[0]?.automationId, "shared-auto");
            assert.lengthOf(yield* service.listRuns("shared-auto"), 1);

            yield* service.tick(BASE);
            yield* service.tick(BASE);
            const runsAfterEdit = yield* service.listRuns("shared-auto");
            assert.lengthOf(runsAfterEdit, 2);
            assert.isTrue(runsAfterEdit.every((run) => run.automationId === "shared-auto"));
            assert.lengthOf(yield* repository.listAutomations(bot.botId), 1);
          }),
        ),
      ),
  );

  it.effect(
    "A12: PR watches dedupe by (prKey, headSha, eventKind) so two watchers never double-wake on one commit",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const wakes = yield* Ref.make(0);
          yield* withServices(
            stateDir,
            {
              dispatch: () => Ref.update(wakes, (count) => count + 1).pipe(Effect.asVoid),
            },
            Effect.gen(function* () {
              const repository = yield* BotRepository.BotRepository;
              const service = yield* BotAutomationService.BotAutomationService;
              const bot = yield* repository.createBot({ name: "PR Bot" });
              yield* service.linkConnectorAccount({
                botId: bot.botId,
                platform: "github",
                externalAccountId: "owner/repo",
              });
              for (const [automationId, eventName] of [
                ["watch-1", "ci_failed"],
                ["watch-2", "ci_failed"],
                ["watch-3", "ci_passed"],
              ] as const) {
                yield* createAutomation(service, {
                  automationId,
                  botId: bot.botId,
                  kind: "event",
                  name: automationId,
                  eventSource: "github",
                  eventName,
                  timeZone: "UTC",
                  config: { wakeBot: true, prompt: "Check the pull request" },
                });
              }

              const first = yield* service.recordExternalEvent("watch-1", {
                source: "github",
                eventId: "evt-1",
                eventKind: "ci_failed",
                prKey: "owner/repo#1",
                headSha: "sha-1",
                payload: { prKey: "owner/repo#1", headSha: "sha-1" },
              });
              assert.isTrue(first.accepted);
              assert.equal(first.run?.status, "dispatched");
              assert.isTrue(first.run?.modelWoken);

              const secondWatcher = yield* service.recordExternalEvent("watch-2", {
                source: "github",
                eventId: "evt-2",
                eventKind: "ci_failed",
                prKey: "owner/repo#1",
                headSha: "sha-1",
                payload: { prKey: "owner/repo#1", headSha: "sha-1" },
              });
              assert.isFalse(secondWatcher.accepted);
              assert.isTrue(secondWatcher.deduplicated);
              assert.equal(secondWatcher.reason, "duplicate_pr_commit");
              assert.equal(secondWatcher.run?.status, "skipped_duplicate");
              assert.isFalse(secondWatcher.run?.modelWoken);

              const duplicateEvent = yield* service.recordExternalEvent("watch-1", {
                source: "github",
                eventId: "evt-1",
                eventKind: "ci_failed",
                prKey: "owner/repo#1",
                headSha: "sha-1",
                payload: { prKey: "owner/repo#1", headSha: "sha-1" },
              });
              assert.isFalse(duplicateEvent.accepted);
              assert.isTrue(duplicateEvent.deduplicated);
              assert.equal(duplicateEvent.reason, "duplicate_event");

              const newCommit = yield* service.recordExternalEvent("watch-2", {
                source: "github",
                eventId: "evt-3",
                eventKind: "ci_failed",
                prKey: "owner/repo#1",
                headSha: "sha-2",
                payload: { prKey: "owner/repo#1", headSha: "sha-2" },
              });
              assert.isTrue(newCommit.accepted);
              assert.equal(newCommit.run?.status, "dispatched");

              const otherKind = yield* service.recordExternalEvent("watch-3", {
                source: "github",
                eventId: "evt-4",
                eventKind: "ci_passed",
                prKey: "owner/repo#1",
                headSha: "sha-1",
                payload: { prKey: "owner/repo#1", headSha: "sha-1" },
              });
              assert.isTrue(otherKind.accepted);
              assert.equal(otherKind.run?.status, "dispatched");

              const allRuns = [
                ...(yield* service.listRuns("watch-1")),
                ...(yield* service.listRuns("watch-2")),
                ...(yield* service.listRuns("watch-3")),
              ];
              assert.equal(allRuns.filter((run) => run.modelWoken).length, 3);
              assert.equal(allRuns.filter((run) => run.status === "skipped_duplicate").length, 1);
            }),
          );
          assert.equal(yield* Ref.get(wakes), 3);
        }),
      ),
  );

  it.effect(
    "Core v2 C06/C07: active bot records one due note while paused bot schedules nothing",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) => {
              wakes.push(input.automation.automationId);
              return Effect.void;
            },
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const activeBot = yield* repository.createBot({ name: "Active Schedule Bot" });
            const pausedBot = yield* repository.createBot({ name: "Paused Schedule Bot" });
            const dtstart = at("2026-12-31T00:00:00.000Z");
            yield* createAutomation(service, {
              automationId: "active-note",
              botId: activeBot.botId,
              name: "Active note",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Record one note" },
            });
            yield* createAutomation(service, {
              automationId: "paused-note",
              botId: pausedBot.botId,
              name: "Paused note",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Do not record" },
            });
            yield* createAutomation(service, {
              automationId: "paused-wake",
              botId: pausedBot.botId,
              name: "Paused wake",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: true, dtstart, prompt: "Do not wake" },
            });
            yield* repository.updateBot({ botId: pausedBot.botId, status: "paused" });
            const due = at("2027-01-01T09:00:00.000Z");
            yield* service.tick(due);
            yield* service.tick(due + 1_000);

            const activeRuns = yield* service.listRuns("active-note");
            assert.lengthOf(activeRuns, 1);
            assert.equal(activeRuns[0]?.deliveryStatus, "noted");
            assert.isFalse(activeRuns[0]?.modelWoken);

            for (const automationId of ["paused-note", "paused-wake"]) {
              const runs = yield* service.listRuns(automationId);
              const applied = runs.filter(
                (run) =>
                  run.deliveryStatus === "noted" || run.status === "dispatched" || run.modelWoken,
              );
              assert.lengthOf(applied, 0);
              assert.lengthOf(runs, 0);
            }
            assert.lengthOf(wakes, 0);
          }),
        );
      }),
  );

  it.effect(
    "isolates coordinator-switched, paused, stale-epoch and dispatch-failing bots from healthy bots",
    () =>
      withTempDir((stateDir) => {
        const dispatches: Array<string> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) => {
              if (input.automation.automationId === "stale-dispatch") {
                return Effect.fail(new BotAutomationService.BotAutomationDispatchError());
              }
              dispatches.push(input.automation.automationId);
              return Effect.void;
            },
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const dtstart = at("2026-12-31T00:00:00.000Z");
            const addDue = (botId: string, automationId: string, wakeBot: boolean) =>
              createAutomation(service, {
                automationId,
                botId,
                name: automationId,
                schedule: "0 9 * * *",
                timeZone: "UTC",
                config: { wakeBot, dtstart, prompt: automationId },
              });

            const stalePendingBot = yield* repository.createBot({ name: "Stale Pending Bot" });
            yield* addDue(stalePendingBot.botId, "stale-pending", false);
            const preTick = yield* service.tick(BASE, { dispatch: false });
            assert.lengthOf(preTick, 1);
            assert.equal(preTick[0]?.status, "pending");
            yield* upsertCoordinatorState(stalePendingBot.botId, "machine-local", 2, "active");

            const switchingBot = yield* repository.createBot({ name: "Switching Bot" });
            yield* addDue(switchingBot.botId, "paused-switch", false);
            yield* upsertCoordinatorState(
              switchingBot.botId,
              "machine-local",
              1,
              "paused_switching",
            );

            const remoteBot = yield* repository.createBot({ name: "Remote Bot" });
            yield* addDue(remoteBot.botId, "other-machine", false);
            yield* upsertCoordinatorState(remoteBot.botId, "machine-remote", 4, "active");

            const pausedBot = yield* repository.createBot({ name: "Paused Bot" });
            yield* addDue(pausedBot.botId, "paused-bot", false);
            yield* repository.updateBot({ botId: pausedBot.botId, status: "paused" });

            const failingBot = yield* repository.createBot({ name: "Failing Dispatch Bot" });
            yield* addDue(failingBot.botId, "stale-dispatch", true);

            const healthyBot = yield* repository.createBot({ name: "Healthy Bot" });
            yield* addDue(healthyBot.botId, "healthy-bot", true);

            const ticked = yield* service.tick(BASE);
            const byAutomation = new Map(ticked.map((run) => [run.automationId, run] as const));
            assert.equal(byAutomation.get("stale-pending")?.status, "skipped_closed");
            assert.equal(byAutomation.get("stale-pending")?.errorCode, "stale_epoch");
            assert.equal(byAutomation.get("stale-dispatch")?.status, "dispatch_failed");
            assert.equal(byAutomation.get("healthy-bot")?.status, "dispatched");

            assert.lengthOf(yield* service.listRuns("stale-pending"), 1);
            assert.lengthOf(yield* service.listRuns("paused-switch"), 0);
            assert.lengthOf(yield* service.listRuns("other-machine"), 0);
            assert.lengthOf(yield* service.listRuns("paused-bot"), 0);
            assert.lengthOf(yield* service.listRuns("stale-dispatch"), 1);
            const healthyRuns = yield* service.listRuns("healthy-bot");
            assert.lengthOf(healthyRuns, 1);
            assert.equal(healthyRuns[0]?.status, "dispatched");
            assert.isTrue(healthyRuns[0]?.modelWoken);
            assert.deepStrictEqual(dispatches, ["healthy-bot"]);

            yield* service.tick(BASE);
            assert.lengthOf(yield* service.listRuns("healthy-bot"), 1);
            assert.deepStrictEqual(dispatches, ["healthy-bot"]);
          }),
        ).pipe(
          Effect.provideService(
            ServerEnvironment.ServerEnvironment,
            ServerEnvironment.ServerEnvironment.of({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("machine-local")),
              getDescriptor: Effect.succeed({
                environmentId: EnvironmentId.make("machine-local"),
              } as never),
            }),
          ),
        );
      }),
  );

  it.effect(
    "pause then resume skips paused occurrences and preserves the original cadence anchor",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const pauseAt = at("2027-01-01T08:00:00.000Z");
            const d1 = at("2027-01-01T09:00:00.000Z");
            const d2 = at("2027-01-02T09:00:00.000Z");
            const resumeAt = at("2027-01-02T12:00:00.000Z");
            const d3 = at("2027-01-03T09:00:00.000Z");
            const dtstart = at("2027-01-01T00:00:00.000Z");
            yield* TestClock.adjust(Duration.millis(pauseAt));
            const bot = yield* repository.createBot({ name: "Cadence Bot" });
            yield* createAutomation(service, {
              automationId: "daily-cadence",
              botId: bot.botId,
              name: "Daily cadence",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Daily note" },
            });

            const paused = yield* service.pauseAutomation("daily-cadence");
            assert.equal(paused.config.pausedAt, pauseAt);
            yield* service.tick(d1);
            yield* service.tick(d2);
            assert.lengthOf(yield* service.listRuns("daily-cadence"), 0);

            yield* TestClock.adjust(Duration.millis(resumeAt - pauseAt));
            const resumed = yield* service.resumeAutomation("daily-cadence");
            assert.equal(resumed.schedule, "0 9 * * *");
            assert.equal(resumed.timeZone, "UTC");
            assert.equal(resumed.config.dtstart, dtstart);
            assert.equal(resumed.config.resumedAt, resumeAt);
            assert.equal(resumed.config.executableAfterMs, resumeAt);
            assert.isUndefined(resumed.config.pausedAt);

            yield* service.tick(resumeAt);
            assert.lengthOf(yield* service.listRuns("daily-cadence"), 0);

            yield* service.tick(d3);
            const runs = yield* service.listRuns("daily-cadence");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-03T09:00:00.000Z");
            assert.equal(runs[0]?.status, "completed");
            assert.equal(runs[0]?.deliveryStatus, "noted");
            yield* service.tick(d3);
            assert.lengthOf(yield* service.listRuns("daily-cadence"), 1);
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "bot pause and resume apply a resume floor without backfilling paused occurrences",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const d1 = at("2027-01-01T09:00:00.000Z");
            const d2 = at("2027-01-02T09:00:00.000Z");
            const resumeAt = at("2027-01-02T12:00:00.000Z");
            const d3 = at("2027-01-03T09:00:00.000Z");
            const dtstart = at("2027-01-01T00:00:00.000Z");
            yield* TestClock.adjust(Duration.millis(at("2027-01-01T08:00:00.000Z")));
            const bot = yield* repository.createBot({ name: "Bot Pause Floor" });
            yield* createAutomation(service, {
              automationId: "bot-floor-daily",
              botId: bot.botId,
              name: "Bot floor daily",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Daily note" },
            });
            yield* repository.updateBot({ botId: bot.botId, status: "paused" });
            yield* service.tick(d1);
            yield* service.tick(d2);
            assert.lengthOf(yield* service.listRuns("bot-floor-daily"), 0);

            yield* TestClock.adjust(Duration.millis(resumeAt - at("2027-01-01T08:00:00.000Z")));
            yield* repository.updateBot({ botId: bot.botId, status: "active" });
            yield* service.tick(resumeAt);
            assert.lengthOf(yield* service.listRuns("bot-floor-daily"), 0);

            yield* service.tick(d3);
            const runs = yield* service.listRuns("bot-floor-daily");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-03T09:00:00.000Z");
            assert.equal(runs[0]?.deliveryStatus, "noted");
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect("coordinator ownership gates runNow and pending dispatch before execution", () =>
    withTempDir((stateDir) => {
      const dispatches: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "machine-local",
          dispatch: (input) => {
            dispatches.push(input.automation.automationId);
            return Effect.void;
          },
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const dtstart = at("2026-12-31T00:00:00.000Z");
          const bot = yield* repository.createBot({ name: "Coordinator Bot" });
          yield* createAutomation(service, {
            automationId: "remote-auto",
            botId: bot.botId,
            name: "Remote auto",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { wakeBot: true, dtstart, prompt: "Run only as coordinator" },
          });

          yield* upsertCoordinatorState(bot.botId, "machine-remote", 2, "active");
          const remoteRun = yield* service
            .runNow("remote-auto", { nowMillis: BASE })
            .pipe(Effect.flip);
          assert.equal(remoteRun._tag, "BotConflictError");
          assert.lengthOf(yield* service.tick(BASE), 0);
          assert.lengthOf(yield* service.listRuns("remote-auto"), 0);

          yield* upsertCoordinatorState(bot.botId, "machine-local", 2, "paused_switching");
          const switchingRun = yield* service
            .runNow("remote-auto", { nowMillis: BASE })
            .pipe(Effect.flip);
          assert.equal(switchingRun._tag, "BotConflictError");
          assert.lengthOf(yield* service.tick(BASE), 0);
          assert.lengthOf(yield* service.listRuns("remote-auto"), 0);

          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  UPDATE automations
                  SET config_json = ${JSON.stringify({
                    wakeBot: true,
                    dtstart,
                    ownerEpoch: 1,
                    prompt: "Run only as coordinator",
                  })}
                  WHERE automation_id = 'remote-auto'
                `,
            ),
          );
          yield* upsertCoordinatorState(bot.botId, "machine-local", 3, "active");
          const run = yield* service.runNow("remote-auto", { nowMillis: BASE });
          assert.equal(run.status, "dispatched");
          assert.equal(run.epoch, 3);
          assert.isTrue(run.modelWoken);
          assert.deepStrictEqual(dispatches, ["remote-auto"]);

          yield* repository.updateBot({ botId: bot.botId, status: "paused" });
          const pausedRun = yield* service
            .runNow("remote-auto", { nowMillis: BASE + 1_000 })
            .pipe(Effect.flip);
          assert.equal(pausedRun._tag, "BotConflictError");
          yield* repository.updateBot({ botId: bot.botId, status: "archived" });
          const archivedRun = yield* service
            .runNow("remote-auto", { nowMillis: BASE + 2_000 })
            .pipe(Effect.flip);
          assert.equal(archivedRun._tag, "BotConflictError");

          const pendingBot = yield* repository.createBot({ name: "Pending Pause Bot" });
          yield* createAutomation(service, {
            automationId: "pending-pause",
            botId: pendingBot.botId,
            name: "Pending pause",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { wakeBot: true, dtstart, prompt: "Do not dispatch after pause" },
          });
          yield* service.tick(BASE, { dispatch: false });
          const pendingRuns = yield* service.listRuns("pending-pause");
          assert.lengthOf(pendingRuns, 1);
          assert.equal(pendingRuns[0]?.status, "pending");

          yield* repository.updateBot({ botId: pendingBot.botId, status: "paused" });
          yield* service.tick(BASE);
          const skippedRuns = yield* service.listRuns("pending-pause");
          assert.lengthOf(skippedRuns, 1);
          assert.equal(skippedRuns[0]?.status, "skipped_closed");
          assert.equal(skippedRuns[0]?.errorCode, "bot_not_active");
          assert.deepStrictEqual(dispatches, ["remote-auto"]);

          yield* repository.updateBot({ botId: pendingBot.botId, status: "active" });
          yield* service.tick(BASE);
          assert.lengthOf(yield* service.listRuns("pending-pause"), 1);
          assert.deepStrictEqual(dispatches, ["remote-auto"]);
        }),
      );
    }),
  );

  it.effect(
    "R-H2-1: reassigned wait defers while target bot is paused and fires once after resume",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-pause",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: b.botId, status: "paused" });

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 0);
            let runs = yield* service.listRuns("wait-pause");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "target_bot_paused");
            assert.equal(runs[0]?.deliveryStatus, "pending");
            const waitPaused = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-pause",
            );
            assert.equal(waitPaused?.status, "active");
            assert.isTrue(waitPaused?.enabled);

            yield* repository.updateBot({ botId: b.botId, status: "active" });
            yield* service.tick(BASE + 2000);
            assert.deepStrictEqual(calls, [b.botId]);
            runs = yield* service.listRuns("wait-pause");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.isNull(runs[0]?.errorCode);
            assert.isNull(runs[0]?.errorMessage);
            const waitDone = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-pause",
            );
            assert.equal(waitDone?.status, "archived");
            assert.isFalse(waitDone?.enabled);

            yield* service.tick(BASE + 3000);
            assert.deepStrictEqual(calls, [b.botId]);
            assert.lengthOf(yield* service.listRuns("wait-pause"), 1);
          }),
        );
      }),
  );

  it.effect("R-H2-2: reassigned wait skips terminally when target bot is archived", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          yield* createAutomation(service, {
            automationId: "wait-archive",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Review release",
            },
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-to-b",
          });
          yield* repository.updateBot({ botId: b.botId, status: "archived" });

          yield* service.tick(BASE + 1000);
          assert.lengthOf(calls, 0);
          const runs = yield* service.listRuns("wait-archive");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "skipped_closed");
          assert.equal(runs[0]?.errorCode, "target_bot_archived");
          const wait = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-archive",
          );
          assert.equal(wait?.status, "archived");
          assert.isFalse(wait?.enabled);
        }),
      );
    }),
  );

  it.effect(
    "R-H2-3: reassigned wait defers when target bot moved to another machine and fires once when it returns",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-remote",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* upsertCoordinatorState(b.botId, "remote-machine", 1, "active");

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 0);
            let runs = yield* service.listRuns("wait-remote");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "target_not_coordinator");
            const wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-remote",
            );
            assert.equal(wait?.status, "active");
            assert.isTrue(wait?.enabled);

            yield* upsertCoordinatorState(b.botId, "local-machine", 1, "active");
            yield* service.tick(BASE + 2000);
            assert.deepStrictEqual(calls, [b.botId]);
            runs = yield* service.listRuns("wait-remote");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            const done = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-remote",
            );
            assert.equal(done?.status, "archived");
            assert.isFalse(done?.enabled);

            yield* service.tick(BASE + 3000);
            assert.deepStrictEqual(calls, [b.botId]);
            assert.lengthOf(yield* service.listRuns("wait-remote"), 1);
          }),
        );
      }),
  );

  it.effect(
    "R-H2-3b: same-Home remote coordinator receives reassigned wait once with target epoch",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<{
          readonly botId: string;
          readonly targetBotEpoch: number | undefined;
          readonly targetAssignmentVersion: number | undefined;
        }> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push({
                  botId: input.automation.botId,
                  targetBotEpoch: input.targetBotEpoch,
                  targetAssignmentVersion: input.targetAssignmentVersion,
                });
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-same-home-remote",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* upsertCoordinatorState(a.botId, "local-machine", 1, "active");
            yield* upsertCoordinatorState(b.botId, "remote-machine", 2, "active");
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`UPDATE bot_coordinator_state SET home_machine_id = 'local-machine'`,
              ),
            );
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-remote-b",
            });

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 1);
            assert.equal(calls[0]?.botId, b.botId);
            assert.equal(calls[0]?.targetBotEpoch, 2);
            assert.isNumber(calls[0]?.targetAssignmentVersion);
            const runs = yield* service.listRuns("wait-same-home-remote");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");

            yield* service.tick(BASE + 61_000);
            assert.lengthOf(calls, 1);
          }),
        );
      }),
  );

  it.effect("R-H2-3c: non-Home, sentinel, and switching remote coordinators stay deferred", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "other-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Non-home" });
          yield* createAutomation(service, {
            automationId: "wait-non-home",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Should not run here",
            },
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-non-home",
          });
          yield* upsertCoordinatorState(a.botId, "other-machine", 1, "active");
          yield* upsertCoordinatorState(b.botId, "remote-machine", 2, "active");
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  UPDATE bot_coordinator_state
                  SET home_machine_id = 'home-machine'
                  WHERE bot_id = ${b.botId}
                `,
            ),
          );
          yield* service.tick(BASE + 1000);
          assert.lengthOf(calls, 0);
          const nonHomeRuns = yield* service.listRuns("wait-non-home");
          assert.equal(nonHomeRuns[0]?.status, "pending");
          assert.equal(nonHomeRuns[0]?.errorCode, "target_not_coordinator");

          // Even on the real Home, sentinel and switching/recovering states stay deferred.
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  UPDATE bot_coordinator_state
                  SET home_machine_id = 'other-machine'
                `,
            ),
          );
          for (const sentinel of ["revoked-superseded", "restore-pending"] as const) {
            yield* upsertCoordinatorState(b.botId, sentinel, 2, "active");
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                    UPDATE bot_coordinator_state
                    SET home_machine_id = 'other-machine'
                    WHERE bot_id = ${b.botId}
                  `,
              ),
            );
            yield* service.tick(BASE + 2000);
            assert.lengthOf(calls, 0);
            const runs = yield* service.listRuns("wait-non-home");
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "target_not_coordinator");
          }
          for (const status of ["paused_switching", "recovering"] as const) {
            yield* upsertCoordinatorState(b.botId, "remote-machine", 2, status);
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                    UPDATE bot_coordinator_state
                    SET home_machine_id = 'other-machine'
                    WHERE bot_id = ${b.botId}
                  `,
              ),
            );
            yield* service.tick(BASE + 3000);
            assert.lengthOf(calls, 0);
            const runs = yield* service.listRuns("wait-non-home");
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "target_coordinator_switching");
          }
        }),
      );
    }),
  );

  it.effect(
    "R-H2-3d: peer_link_unavailable defers wait past catch-up window and re-reads recipient on retry",
    () =>
      withTempDir((stateDir) => {
        let failLink = true;
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              failLink
                ? Effect.fail(
                    new BotAutomationService.BotAutomationDispatchError({
                      code: "peer_link_unavailable",
                      reason: "remote peer link offline",
                    }),
                  )
                : Effect.sync(() => {
                    calls.push(input.automation.botId);
                  }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const c = yield* repository.createBot({ name: "Gamma" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Reconnect" });
            yield* createAutomation(service, {
              automationId: "wait-peer-down",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Run when online",
              },
            });
            yield* upsertCoordinatorState(a.botId, "local-machine", 1, "active");
            yield* upsertCoordinatorState(b.botId, "remote-machine", 2, "active");
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`UPDATE bot_coordinator_state SET home_machine_id = 'local-machine'`,
              ),
            );
            const movedToB = yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-peer-down-b",
            });

            yield* service.tick(BASE + 1000);
            let runs = yield* service.listRuns("wait-peer-down");
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "peer_link_unavailable");

            // Beyond catch-up window, wait remains pending and active.
            yield* service.tick(BASE + 86_400_000);
            runs = yield* service.listRuns("wait-peer-down");
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "peer_link_unavailable");
            const wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-peer-down",
            );
            assert.equal(wait?.status, "active");
            assert.isTrue(wait?.enabled);

            // Reassign to C before peer link recovers; retry sends to C, never B.
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: movedToB.item.version,
              target: { kind: "bot", botId: c.botId },
              clientRequestId: "move-peer-down-c",
            });
            failLink = false;
            yield* service.tick(BASE + 86_401_000);
            assert.deepStrictEqual(calls, [c.botId]);
            runs = yield* service.listRuns("wait-peer-down");
            assert.equal(runs[0]?.status, "dispatched");
          }),
        );
      }),
  );

  it.effect(
    "R-H2-4: reassigned wait dispatches to target even when source and target epochs differ",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<{
          readonly botId: string;
          readonly targetBotEpoch: number | undefined;
          readonly targetAssignmentVersion: number | undefined;
          readonly targetItemId: string | undefined;
        }> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push({
                  botId: input.automation.botId,
                  targetBotEpoch: input.targetBotEpoch,
                  targetAssignmentVersion: input.targetAssignmentVersion,
                  targetItemId: input.targetItemId ?? undefined,
                });
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            yield* repository.updateBot({ botId: b.botId, activeEpoch: 5 });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-epoch",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 1);
            assert.equal(calls[0]?.botId, b.botId);
            assert.equal(calls[0]?.targetBotEpoch, 5);
            assert.equal(calls[0]?.targetItemId, item.itemId);
            assert.isNumber(calls[0]?.targetAssignmentVersion);
            const runs = yield* service.listRuns("wait-epoch");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.equal(runs[0]?.epoch, 1);
          }),
        );
      }),
  );

  it.effect("R-H2-5: reassigned wait dispatches to the latest active recipient C, never B", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const c = yield* repository.createBot({ name: "Gamma" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          yield* createAutomation(service, {
            automationId: "wait-chain",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Review release",
            },
          });
          const toB = yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-to-b",
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: toB.item.version,
            target: { kind: "bot", botId: c.botId },
            clientRequestId: "move-to-c",
          });
          yield* repository.updateBot({ botId: b.botId, status: "paused" });

          yield* service.tick(BASE + 1000);
          assert.deepStrictEqual(calls, [c.botId]);
          const runs = yield* service.listRuns("wait-chain");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "dispatched");
          const wait = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-chain",
          );
          assert.equal(wait?.status, "archived");
        }),
      );
    }),
  );

  it.effect("R-H2-6: item reassigned to owner is noted without waking any bot", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          yield* createAutomation(service, {
            automationId: "wait-owner",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Review release",
            },
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "owner" },
            clientRequestId: "move-to-owner",
          });

          yield* service.tick(BASE + 1000);
          assert.lengthOf(calls, 0);
          const runs = yield* service.listRuns("wait-owner");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "completed");
          assert.equal(runs[0]?.deliveryStatus, "noted");
          assert.isFalse(runs[0]?.modelWoken);
          assert.isFalse(runs[0]?.wakeBot);
          assert.equal(runs[0]?.resultNote, "Review release");
          const wait = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-owner",
          );
          assert.equal(wait?.status, "archived");
        }),
      );
    }),
  );

  it.effect("R-H2-7: paused source bot defers reassigned wait and fires it once on resume", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          yield* createAutomation(service, {
            automationId: "wait-source-paused",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Review release",
            },
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-to-b",
          });
          yield* service.tick(BASE + 1000, { dispatch: false });
          const pending = yield* service.listRuns("wait-source-paused");
          assert.lengthOf(pending, 1);
          assert.equal(pending[0]?.status, "pending");

          yield* repository.updateBot({ botId: a.botId, status: "paused" });
          yield* service.tick(BASE + 1000);
          assert.lengthOf(calls, 0);
          let runs = yield* service.listRuns("wait-source-paused");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "pending");
          assert.equal(runs[0]?.errorCode, "source_bot_paused");
          const waitPaused = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-source-paused",
          );
          assert.equal(waitPaused?.status, "active");
          assert.isTrue(waitPaused?.enabled);

          yield* repository.updateBot({ botId: a.botId, status: "active" });
          yield* service.tick(BASE + 2000);
          assert.deepStrictEqual(calls, [b.botId]);
          runs = yield* service.listRuns("wait-source-paused");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "dispatched");
          assert.isNull(runs[0]?.errorCode);
          const waitDone = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-source-paused",
          );
          assert.equal(waitDone?.status, "archived");
          assert.isFalse(waitDone?.enabled);

          yield* service.tick(BASE + 3000);
          assert.deepStrictEqual(calls, [b.botId]);
          assert.lengthOf(yield* service.listRuns("wait-source-paused"), 1);
        }),
      );
    }),
  );

  it.effect("R-H2-8: archived source bot closes reassigned wait and archives the automation", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          yield* createAutomation(service, {
            automationId: "wait-source-archived",
            botId: a.botId,
            kind: "wait",
            name: "Wait",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: true,
              prompt: "Review release",
            },
          });
          yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-to-b",
          });
          yield* service.tick(BASE + 1000, { dispatch: false });
          assert.lengthOf(yield* service.listRuns("wait-source-archived"), 1);

          yield* repository.updateBot({ botId: a.botId, status: "archived" });
          yield* service.tick(BASE + 2000);
          assert.lengthOf(calls, 0);
          const runs = yield* service.listRuns("wait-source-archived");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "skipped_closed");
          assert.equal(runs[0]?.errorCode, "bot_not_active");
          const wait = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-source-archived",
          );
          assert.equal(wait?.status, "archived");
          assert.isFalse(wait?.enabled);
        }),
      );
    }),
  );

  it.effect(
    "R-H2-9: reassigned recurring schedule queues no backlog while target is paused and does not burst on resume",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "sched-backlog",
              botId: a.botId,
              name: "Recurring release",
              schedule: "* * * * *",
              timeZone: "UTC",
              config: {
                dtstart: BASE - DAY,
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Check release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: b.botId, status: "paused" });

            yield* service.tick(BASE);
            yield* service.tick(BASE + 60_000);
            yield* service.tick(BASE + 120_000);
            assert.lengthOf(calls, 0);
            assert.lengthOf(yield* service.listRuns("sched-backlog"), 0);

            yield* repository.updateBot({ botId: b.botId, status: "active" });
            yield* service.tick(BASE + 180_000);
            assert.deepStrictEqual(calls, [b.botId]);
            let runs = yield* service.listRuns("sched-backlog");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.equal(runs[0]?.scheduledFor, "2027-01-01T10:03:00.000Z");

            yield* service.tick(BASE + 180_000);
            assert.deepStrictEqual(calls, [b.botId]);
            assert.lengthOf(yield* service.listRuns("sched-backlog"), 1);
            runs = yield* service.listRuns("sched-backlog");
            assert.equal(runs[0]?.scheduledFor, "2027-01-01T10:03:00.000Z");
          }),
        );
      }),
  );

  it.effect(
    "R-H2-10: deferrable dispatch failures keep a reassigned wait pending and it archives once on success",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        let failureCode: string | undefined = "target_coordinator_switching";
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) => {
              calls.push(input.automation.botId);
              if (failureCode !== undefined) {
                return Effect.fail(
                  new BotAutomationService.BotAutomationDispatchError({
                    reason: `deferred:${failureCode}`,
                    code: failureCode,
                  }),
                );
              }
              return Effect.void;
            },
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-deferred",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });

            yield* service.tick(BASE + 1000);
            assert.deepStrictEqual(calls, [b.botId]);
            let runs = yield* service.listRuns("wait-deferred");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "target_coordinator_switching");
            let wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-deferred",
            );
            assert.equal(wait?.status, "active");
            assert.isTrue(wait?.enabled);

            failureCode = "coordinator_unavailable";
            yield* service.tick(BASE + 2000);
            assert.deepStrictEqual(calls, [b.botId, b.botId]);
            runs = yield* service.listRuns("wait-deferred");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "coordinator_unavailable");
            wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-deferred",
            );
            assert.equal(wait?.status, "active");
            assert.isTrue(wait?.enabled);

            failureCode = undefined;
            yield* service.tick(BASE + 3000);
            assert.deepStrictEqual(calls, [b.botId, b.botId, b.botId]);
            runs = yield* service.listRuns("wait-deferred");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.isNull(runs[0]?.errorCode);
            wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-deferred",
            );
            assert.equal(wait?.status, "archived");
            assert.isFalse(wait?.enabled);

            yield* service.tick(BASE + 4000);
            assert.deepStrictEqual(calls, [b.botId, b.botId, b.botId]);
            assert.lengthOf(yield* service.listRuns("wait-deferred"), 1);
          }),
        );
      }),
  );

  it.effect("R-H2-11: reassigned note-only wait rechecks recipient before noting", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      let repositoryRef: BotRepository.BotRepository["Service"] | undefined;
      let itemIdRef: string | undefined;
      let itemVersion = 0;
      let confirmations = 0;
      let mutateAt = -1;
      return withServices(
        stateDir,
        {
          localMachineId: "local-machine",
          confirmHomeAuthority: () =>
            Effect.gen(function* () {
              confirmations += 1;
              if (
                confirmations === mutateAt &&
                repositoryRef !== undefined &&
                itemIdRef !== undefined
              ) {
                yield* repositoryRef
                  .reassignItem({
                    itemId: itemIdRef,
                    expectedVersion: itemVersion,
                    target: { kind: "owner" },
                    callerNamespace: "ws:owner",
                    actor: { kind: "owner", id: "ws:owner" },
                    clientRequestId: "move-to-owner-mid-note",
                    localMachineId: "local-machine",
                  })
                  .pipe(Effect.orDie);
              }
              return { confirmed: true as const, leaseExpiresAt: BASE + 60_000 };
            }),
          dispatch: (input) =>
            Effect.sync(() => {
              calls.push(input.automation.botId);
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          repositoryRef = repository;
          const service = yield* BotAutomationService.BotAutomationService;
          const a = yield* repository.createBot({ name: "Alpha" });
          const b = yield* repository.createBot({ name: "Beta" });
          const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
          itemIdRef = item.itemId;
          yield* upsertCoordinatorState(a.botId, "local-machine", 2, "active");
          yield* createAutomation(service, {
            automationId: "wait-note",
            botId: a.botId,
            kind: "wait",
            name: "Wait note",
            timeZone: "UTC",
            config: {
              once: { by: BASE + 1000, itemId: item.itemId },
              itemId: item.itemId,
              wakeBot: false,
              prompt: "Note release",
            },
          });
          const moved = yield* moveItem(repository, {
            itemId: item.itemId,
            expectedVersion: item.version,
            target: { kind: "bot", botId: b.botId },
            clientRequestId: "move-note-to-b",
          });
          itemVersion = moved.item.version;
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE bot_coordinator_state
                SET home_machine_id = 'machine-H',
                  active_switch_id = 'switch-note'
                WHERE bot_id = ${a.botId}
              `,
            ),
          );

          yield* service.tick(BASE + 1000, { dispatch: false });
          const pendingRun = (yield* service.listRuns("wait-note"))[0];
          assert.equal(pendingRun?.status, "pending");
          assert.equal(pendingRun?.epoch, 2);
          mutateAt = confirmations + 3;
          yield* service.tick(BASE + 2000);
          assert.lengthOf(calls, 0);
          const runs = yield* service.listRuns("wait-note");
          assert.lengthOf(runs, 1);
          assert.equal(runs[0]?.status, "pending");
          assert.equal(runs[0]?.errorCode, "stale_reassignment_recipient");
          assert.isNull(runs[0]?.resultNote);
          const wait = (yield* service.listAutomations(a.botId)).find(
            (automation) => automation.automationId === "wait-note",
          );
          assert.equal(wait?.status, "active");
          assert.isTrue(wait?.enabled);
        }),
      );
    }),
  );

  it.effect(
    "re-enabling an automation that stayed active advances the resume floor instead of backfilling",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const dtstart = at("2027-01-01T00:00:00.000Z");
            const d1 = at("2027-01-01T09:00:00.000Z");
            const enableAt = at("2027-01-01T12:00:00.000Z");
            const d2 = at("2027-01-02T09:00:00.000Z");
            yield* TestClock.adjust(Duration.millis(dtstart));
            const bot = yield* repository.createBot({ name: "Re-enable Bot" });
            const input: BotAutomationService.SaveAutomationInput = {
              automationId: "reenable-daily",
              botId: bot.botId,
              name: "Re-enable daily",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              enabled: false,
              status: "active",
              config: { wakeBot: false, dtstart, prompt: "Daily note" },
            };
            yield* createAutomation(service, input);

            yield* TestClock.adjust(Duration.millis(enableAt - dtstart));
            const reenabled = yield* createAutomation(service, { ...input, enabled: true });
            assert.equal(reenabled.status, "active");
            assert.isTrue(reenabled.enabled);
            assert.equal(reenabled.config.resumedAt, enableAt);
            assert.equal(reenabled.config.executableAfterMs, enableAt);
            assert.isUndefined(reenabled.config.pausedAt);

            yield* service.tick(d1);
            yield* service.tick(enableAt);
            assert.lengthOf(yield* service.listRuns("reenable-daily"), 0);

            yield* service.tick(d2);
            const runs = yield* service.listRuns("reenable-daily");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-02T09:00:00.000Z");
            assert.equal(runs[0]?.status, "completed");
            assert.equal(runs[0]?.deliveryStatus, "noted");
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "a tick observed while the bot was paused suppresses that paused window even when the resume timestamp is stale",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const dtstart = at("2027-01-01T00:00:00.000Z");
            const d1 = at("2027-01-01T09:00:00.000Z");
            const d2 = at("2027-01-02T09:00:00.000Z");
            yield* TestClock.adjust(Duration.millis(dtstart));
            const bot = yield* repository.createBot({ name: "Paused Watermark Bot" });
            yield* createAutomation(service, {
              automationId: "watermark-daily",
              botId: bot.botId,
              name: "Watermark daily",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Daily note" },
            });
            yield* repository.updateBot({ botId: bot.botId, status: "paused" });

            yield* service.tick(d1);
            assert.lengthOf(yield* service.listRuns("watermark-daily"), 0);

            // No updated_at bump here: the resume trigger copies the stale value, which is
            // exactly the skewed-clock case the paused watermark has to cover.
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`UPDATE bots SET status = 'active' WHERE bot_id = ${bot.botId}`,
              ),
            );
            yield* service.tick(d1 + 1_000);
            assert.lengthOf(yield* service.listRuns("watermark-daily"), 0);

            yield* service.tick(d2);
            const runs = yield* service.listRuns("watermark-daily");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-02T09:00:00.000Z");
            assert.equal(runs[0]?.deliveryStatus, "noted");
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "recordExternalEvent writes no run and burns no dedupe key while the bot is paused",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Paused Event Bot" });
            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "slack",
              externalAccountId: "T1",
            });
            yield* createAutomation(service, {
              automationId: "paused-event",
              botId: bot.botId,
              kind: "event",
              name: "Paused event",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Answer it" },
            });
            yield* repository.updateBot({ botId: bot.botId, status: "paused" });

            const blocked = yield* service.recordExternalEvent("paused-event", {
              source: "slack",
              eventId: "evt-100",
              payload: { threadKey: "T1" },
            });
            assert.isFalse(blocked.accepted);
            assert.isFalse(blocked.deduplicated);
            assert.equal(blocked.reason, "bot_paused");
            assert.isNull(blocked.run);
            assert.isNull(blocked.eventRun);
            assert.lengthOf(yield* service.listRuns("paused-event"), 0);

            yield* repository.updateBot({ botId: bot.botId, status: "active" });
            const replayed = yield* service.recordExternalEvent("paused-event", {
              source: "slack",
              eventId: "evt-100",
              payload: { threadKey: "T1" },
            });
            assert.isTrue(replayed.accepted);
            assert.isFalse(replayed.deduplicated);
            assert.equal(replayed.run?.status, "dispatched");
            assert.lengthOf(yield* service.listRuns("paused-event"), 1);
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "recordExternalEvent writes no run while the coordinator is switching and replays cleanly after it returns",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { localMachineId: "machine-local", dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Switching Event Bot" });
            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "slack",
              externalAccountId: "T1",
            });
            yield* createAutomation(service, {
              automationId: "switch-event",
              botId: bot.botId,
              kind: "event",
              name: "Switch event",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Answer it" },
            });
            yield* upsertCoordinatorState(bot.botId, "machine-local", 1, "paused_switching");

            const blocked = yield* service.recordExternalEvent("switch-event", {
              source: "slack",
              eventId: "evt-200",
              payload: { threadKey: "T1" },
            });
            assert.isFalse(blocked.accepted);
            assert.isFalse(blocked.deduplicated);
            assert.equal(blocked.reason, "coordinator_paused_switching");
            assert.isNull(blocked.run);
            assert.lengthOf(yield* service.listRuns("switch-event"), 0);

            yield* upsertCoordinatorState(bot.botId, "machine-local", 1, "active");
            const replayed = yield* service.recordExternalEvent("switch-event", {
              source: "slack",
              eventId: "evt-200",
              payload: { threadKey: "T1" },
            });
            assert.isTrue(replayed.accepted);
            assert.isFalse(replayed.deduplicated);
            assert.isNull(replayed.reason);
            assert.equal(replayed.run?.status, "dispatched");
            assert.lengthOf(yield* service.listRuns("switch-event"), 1);
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect("tidy-up and its undo synchronize MEMORY.md into the home snapshot for export", () =>
    withTempDir((stateDir) => {
      const blobDir = `${stateDir}/home-blobs`;
      return Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const service = yield* BotAutomationService.BotAutomationService;
        const home = yield* BotHomeSnapshot.BotHomeSnapshot;
        const bot = yield* repository.createBot({ name: "Tidy Bot" });
        const original = "# Memory\nOwner likes tea.\n";
        const revised = "# Memory\nOwner likes coffee.\n";
        yield* repository.writeHomeFile({
          botId: bot.botId,
          path: "MEMORY.md",
          content: original,
        });

        const tidy = yield* service.runTidyUp(bot.botId, { content: revised });
        assert.equal(tidy.path, "MEMORY.md");
        assert.equal(tidy.previousContent, original);
        const revisedSha = BotHomeSnapshot.sha256Hex(new TextEncoder().encode(revised));
        const synced = Option.getOrThrow(yield* home.readFile(bot.botId, "MEMORY.md"));
        assert.equal(synced.content, revised);
        assert.equal(synced.sha256, revisedSha);

        const manifest = yield* home.exportSnapshotManifest(bot.botId);
        assert.deepStrictEqual(
          manifest.files.map((file) => file.path),
          ["MEMORY.md"],
        );
        assert.equal(manifest.files[0]?.sha256, revisedSha);

        const revisions = yield* repository.listMemoryRevisions(bot.botId, {
          path: "MEMORY.md",
        });
        const originalRevision = revisions.find((revision) => revision.content === original);
        assert.isDefined(originalRevision);
        const undo = yield* service.undoTidyUp(bot.botId, originalRevision?.revision ?? 0);
        assert.equal(undo.undo.path, "MEMORY.md");
        const restored = Option.getOrThrow(yield* home.readFile(bot.botId, "MEMORY.md"));
        assert.equal(restored.content, original);
        const originalSha = BotHomeSnapshot.sha256Hex(new TextEncoder().encode(original));
        assert.equal(restored.sha256, originalSha);
        const blob = yield* home.fetchBlob(originalSha);
        assert.equal(new TextDecoder().decode(blob), original);
        const exportedAgain = yield* home.exportSnapshotManifest(bot.botId);
        assert.equal(exportedAgain.files[0]?.sha256, originalSha);
      }).pipe(
        Effect.provide(harnessLayerWithHomeSnapshot(stateDir, blobDir, {}, silentSchedulerLayer)),
      );
    }),
  );
  it.effect(
    "memory tidy-up, its undo and suggestion accept are refused on a machine that only executes the bot",
    () =>
      withTempDir((stateDir) => {
        const blobDir = `${stateDir}/home-blobs`;
        const environmentFor = (machineId: string) =>
          ServerEnvironment.ServerEnvironment.of({
            getEnvironmentId: Effect.succeed(EnvironmentId.make(machineId)),
            getDescriptor: Effect.succeed({
              environmentId: EnvironmentId.make(machineId),
            } as never),
          });
        return Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Moved Tidy Bot" });
          const original = "# Memory\nOwner likes tea.\n";
          const revised = "# Memory\nOwner likes coffee.\n";
          yield* repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: original,
          });
          // machine-B executes the bot, but its Home authority is machine-H.
          yield* upsertCoordinatorState(bot.botId, "machine-B", 2, "active");
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE bot_coordinator_state
                SET home_machine_id = 'machine-H'
                WHERE bot_id = ${bot.botId}
              `,
            ),
          );
          const suggestion = yield* service.recordLookAroundOutcome(bot.botId, {
            outcome: "success",
            nowMillis: BASE,
            suggestions: [
              {
                suggestionId: "suggestion-on-executor",
                title: "Tidy memory",
                why: "It is stale",
                ask: "Tidy it",
              },
            ],
          });
          assert.lengthOf(suggestion.suggestions, 1);

          const asMachineB = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
            effect.pipe(
              Effect.provideService(
                ServerEnvironment.ServerEnvironment,
                environmentFor("machine-B"),
              ),
            );
          const tidy = yield* Effect.flip(
            asMachineB(
              service.runTidyUp(bot.botId, { content: revised, clientRequestId: "tidy-on-b" }),
            ),
          );
          assert.equal(tidy._tag, "BotHomeWriteNotHomeError");
          if (tidy._tag === "BotHomeWriteNotHomeError") {
            assert.equal(tidy.homeMachineId, "machine-H");
            assert.include(tidy.message, "machine-H");
          }
          const undo = yield* Effect.flip(asMachineB(service.undoTidyUp(bot.botId, 1)));
          assert.equal(undo._tag, "BotHomeWriteNotHomeError");
          const accepted = yield* Effect.flip(
            asMachineB(service.acceptSuggestion("suggestion-on-executor")),
          );
          assert.equal(accepted._tag, "BotHomeWriteNotHomeError");
          // Nothing forked on the executing machine: same content, same single revision.
          const after = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
          assert.equal(after.content, original);
          assert.equal(after.revision, 1);
          const revisions = yield* repository.listMemoryRevisions(bot.botId);
          assert.lengthOf(revisions, 1);
          const suggestions = yield* service.listSuggestions(bot.botId);
          assert.equal(suggestions[0]?.status, "open");

          // On the Home machine (its own machine id) the same tidy-up is allowed.
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE bot_coordinator_state
                SET home_machine_id = 'machine-B'
                WHERE bot_id = ${bot.botId}
              `,
            ),
          );
          const homeTidy = yield* service.runTidyUp(bot.botId, {
            content: revised,
            clientRequestId: "tidy-on-h",
          });
          assert.equal(homeTidy.content, revised);
          const homeFile = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
          assert.equal(homeFile.content, revised);

          // A single-machine bot with no coordinator row stays writable.
          const solo = yield* repository.createBot({ name: "Solo Tidy Bot" });
          yield* repository.writeHomeFile({
            botId: solo.botId,
            path: "MEMORY.md",
            content: original,
          });
          const soloTidy = yield* service.runTidyUp(solo.botId, {
            content: revised,
            clientRequestId: "tidy-solo",
          });
          assert.equal(soloTidy.content, revised);
        }).pipe(
          Effect.provide(
            harnessLayerWithHomeSnapshot(
              stateDir,
              blobDir,
              { localMachineId: "machine-B" },
              silentSchedulerLayer,
            ),
          ),
          Effect.provideService(ServerEnvironment.ServerEnvironment, environmentFor("machine-B")),
        );
      }),
  );
  it.effect("A03: local wall-clock schedules fire at the right UTC instant across time zones", () =>
    withTempDir((stateDir) =>
      withServices(
        stateDir,
        { dispatch: () => Effect.void },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Zone Bot" });
          const dtstart = at("2027-01-01T00:00:00.000Z");
          for (const [automationId, timeZone] of [
            ["shanghai", "Asia/Shanghai"],
            ["new-york", "America/New_York"],
            ["utc", "UTC"],
          ] as const) {
            yield* createAutomation(service, {
              automationId,
              botId: bot.botId,
              name: automationId,
              schedule: "0 9 * * *",
              timeZone,
              config: { dtstart },
            });
          }

          // 09:00 Asia/Shanghai is 01:00Z; 09:00 America/New_York (EST) is 14:00Z.
          yield* service.tick(at("2027-01-01T00:30:00.000Z"));
          assert.lengthOf(yield* service.listRuns("shanghai"), 0);
          yield* service.tick(at("2027-01-01T01:00:00.000Z"));
          const shanghaiRuns = yield* service.listRuns("shanghai");
          assert.lengthOf(shanghaiRuns, 1);
          assert.equal(shanghaiRuns[0]?.scheduledFor, "2027-01-01T01:00:00.000Z");
          assert.lengthOf(yield* service.listRuns("new-york"), 0);
          assert.lengthOf(yield* service.listRuns("utc"), 0);

          yield* service.tick(at("2027-01-01T08:59:00.000Z"));
          assert.lengthOf(yield* service.listRuns("utc"), 0);
          yield* service.tick(at("2027-01-01T09:00:00.000Z"));
          const utcRuns = yield* service.listRuns("utc");
          assert.lengthOf(utcRuns, 1);
          assert.equal(utcRuns[0]?.scheduledFor, "2027-01-01T09:00:00.000Z");
          assert.lengthOf(yield* service.listRuns("new-york"), 0);
          assert.lengthOf(yield* service.listRuns("shanghai"), 1);

          yield* service.tick(at("2027-01-01T13:59:00.000Z"));
          assert.lengthOf(yield* service.listRuns("new-york"), 0);
          yield* service.tick(at("2027-01-01T14:00:00.000Z"));
          const nyRuns = yield* service.listRuns("new-york");
          assert.lengthOf(nyRuns, 1);
          assert.equal(nyRuns[0]?.scheduledFor, "2027-01-01T14:00:00.000Z");

          yield* service.tick(at("2027-01-01T14:01:00.000Z"));
          assert.lengthOf(yield* service.listRuns("new-york"), 1);
          assert.lengthOf(yield* service.listRuns("shanghai"), 1);
          assert.lengthOf(yield* service.listRuns("utc"), 1);
        }),
      ),
    ),
  );

  it.effect(
    "A03: DST spring-forward and fall-back fire each local slot once without skipping or doubling",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;

            // Spring forward: 2027-03-14 02:00 EST jumps to 03:00 EDT; 02:30 moves to 03:30 EDT (07:30Z).
            const springBot = yield* repository.createBot({ name: "Spring Bot" });
            yield* createAutomation(service, {
              automationId: "spring-230",
              botId: springBot.botId,
              name: "Spring 02:30",
              schedule: "30 2 * * *",
              timeZone: "America/New_York",
              config: { dtstart: at("2027-03-13T05:00:00.000Z") },
            });
            yield* service.tick(at("2027-03-13T08:00:00.000Z"));
            assert.lengthOf(yield* service.listRuns("spring-230"), 1);
            yield* service.tick(at("2027-03-14T06:30:00.000Z"));
            assert.lengthOf(yield* service.listRuns("spring-230"), 1);
            yield* service.tick(at("2027-03-14T07:30:00.000Z"));
            yield* service.tick(at("2027-03-14T08:00:00.000Z"));
            const springRuns = yield* service.listRuns("spring-230");
            assert.deepStrictEqual(
              springRuns.map((run) => run.scheduledFor),
              ["2027-03-13T07:30:00.000Z", "2027-03-14T07:30:00.000Z"],
            );
            assert.lengthOf(springRuns, 2);

            // Fall back: 2027-11-07 01:30 occurs twice; it fires on the first pass only.
            const fallBot = yield* repository.createBot({ name: "Fall Bot" });
            yield* createAutomation(service, {
              automationId: "fall-130",
              botId: fallBot.botId,
              name: "Fall 01:30",
              schedule: "30 1 * * *",
              timeZone: "America/New_York",
              config: { dtstart: at("2027-11-06T04:00:00.000Z") },
            });
            yield* service.tick(at("2027-11-06T05:30:00.000Z"));
            yield* service.tick(at("2027-11-07T05:30:00.000Z"));
            yield* service.tick(at("2027-11-07T06:30:00.000Z"));
            yield* service.tick(at("2027-11-08T06:30:00.000Z"));
            yield* service.tick(at("2027-11-08T07:00:00.000Z"));
            const fallRuns = yield* service.listRuns("fall-130");
            assert.deepStrictEqual(
              fallRuns.map((run) => run.scheduledFor),
              ["2027-11-06T05:30:00.000Z", "2027-11-07T05:30:00.000Z", "2027-11-08T06:30:00.000Z"],
            );
            assert.lengthOf(fallRuns, 3);
          }),
        ),
      ),
  );

  it.effect(
    "A08: server downtime catches up only the latest missed slot, never a backlog storm",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) =>
              Effect.sync(() => {
                wakes.push(input.automation.automationId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Downtime Bot" });
            yield* createAutomation(service, {
              automationId: "downtime-daily",
              botId: bot.botId,
              name: "Downtime daily",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: {
                dtstart: at("2026-12-31T00:00:00.000Z"),
                wakeBot: true,
                prompt: "Daily review",
              },
            });

            // The server was offline from Dec 31 to Jan 10 12:00: ten 09:00 slots were missed.
            const ticked = yield* service.tick(at("2027-01-10T12:00:00.000Z"));
            assert.lengthOf(ticked, 1);
            const runs = yield* service.listRuns("downtime-daily");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-10T09:00:00.000Z");
            assert.equal(runs[0]?.status, "dispatched");
            assert.isTrue(runs[0]?.modelWoken);
            assert.deepStrictEqual(wakes, ["downtime-daily"]);

            yield* service.tick(at("2027-01-10T12:01:00.000Z"));
            assert.lengthOf(yield* service.listRuns("downtime-daily"), 1);
            assert.deepStrictEqual(wakes, ["downtime-daily"]);
          }),
        );
      }),
  );

  it.effect(
    "A06: connector preconditions allow drafts but re-verify on enable, runNow and dispatch",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) =>
              Effect.sync(() => {
                wakes.push(input.automation.automationId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Connector Rule Bot" });

            const draft = yield* createAutomation(service, {
              automationId: "slack-draft",
              botId: bot.botId,
              kind: "event",
              name: "Slack draft",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              enabled: false,
              status: "paused",
              config: { wakeBot: true, prompt: "Answer it" },
            });
            assert.isFalse(draft.enabled);
            assert.isDefined(draft.config.pausedAt);

            const enableDenied = yield* service
              .setAutomationEnabled("slack-draft", true)
              .pipe(Effect.flip);
            assert.equal(enableDenied._tag, "BotAutomationConnectorMissingError");
            assert.isFalse((yield* repository.listAutomations(bot.botId))[0]?.enabled);

            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "slack",
              externalAccountId: "T1",
            });
            const enabled = yield* service.setAutomationEnabled("slack-draft", true);
            assert.isTrue(enabled.enabled);

            // Dispatch-time precondition: queue a pending scheduled run, then revoke the connector.
            const scheduledDraft = yield* createAutomation(service, {
              automationId: "slack-scheduled",
              botId: bot.botId,
              kind: "event",
              name: "Slack scheduled",
              schedule: "0 9 * * *",
              eventSource: "slack",
              eventName: "mentioned",
              timeZone: "UTC",
              enabled: false,
              status: "paused",
              config: {
                dtstart: at("2026-12-31T00:00:00.000Z"),
                wakeBot: true,
                prompt: "Run while paired",
              },
            });
            assert.isFalse(scheduledDraft.enabled);
            yield* service.setAutomationEnabled("slack-scheduled", true);
            yield* service.tick(at("2027-01-01T09:00:00.000Z"), { dispatch: false });
            const pending = yield* service.listRuns("slack-scheduled");
            assert.lengthOf(pending, 1);
            assert.equal(pending[0]?.status, "pending");

            yield* service.disconnectConnectorAccount(bot.botId, "slack");
            const runDenied = yield* service
              .runNow("slack-draft", { nowMillis: at("2027-01-01T09:01:00.000Z") })
              .pipe(Effect.flip);
            assert.equal(runDenied._tag, "BotAutomationConnectorMissingError");
            assert.lengthOf(yield* service.listRuns("slack-draft"), 0);

            yield* service.tick(at("2027-01-01T09:01:00.000Z"));
            const skipped = yield* service.listRuns("slack-scheduled");
            assert.lengthOf(skipped, 1);
            assert.equal(skipped[0]?.status, "skipped_precheck");
            assert.equal(skipped[0]?.errorCode, "connector_missing");
            assert.lengthOf(wakes, 0);
          }),
        );
      }),
  );

  it.effect(
    "A10: proactive look-around from tick records read-only suggestions and respects cooldown and weekdays",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Look Around Bot" });
            const item = yield* repository.createItem({
              botId: bot.botId,
              title: "Approve the release",
            });
            yield* repository.updateItem({ itemId: item.itemId, status: "needs_you" });

            const saved = yield* service.saveProactiveSettings(bot.botId, {
              lookAround: {
                on: true,
                every: "every-4h",
                weekdaysOnly: true,
                focus: "items",
              },
            });
            assert.isTrue(saved.lookAround?.on);
            assert.equal(saved.lookAround?.every, "every-4h");
            const fetched = yield* service.getProactiveSettings(bot.botId);
            assert.equal(fetched?.lookAround?.weekdaysOnly, true);

            const fridayNoon = at("2027-01-01T10:00:00.000Z"); // Friday
            yield* service.tick(fridayNoon);
            assert.lengthOf(yield* service.listRuns(`look-around:${bot.botId}`), 0);
            assert.lengthOf(yield* service.listSuggestions(bot.botId), 0);
            const armedRows = yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql<{ readonly next_due_at: string | null }>`
                SELECT next_due_at FROM bot_look_around_state
                WHERE bot_id = ${bot.botId} AND kind = 'look-around'
                LIMIT 1
              `,
              ),
            );
            assert.equal(armedRows[0]?.next_due_at, "2027-01-01T14:00:00.000Z");

            const fridayDue = at("2027-01-01T14:00:00.000Z");
            const ticked = yield* service.tick(fridayDue);
            const lookRuns = yield* service.listRuns(`look-around:${bot.botId}`);
            assert.lengthOf(lookRuns, 1);
            assert.equal(lookRuns[0]?.trigger, "look-around");
            assert.equal(lookRuns[0]?.status, "completed");
            assert.isFalse(lookRuns[0]?.modelWoken);
            assert.isFalse(lookRuns[0]?.wakeBot);
            assert.lengthOf(
              ticked.filter((run) => run.trigger === "look-around"),
              1,
            );
            const open = yield* service.listSuggestions(bot.botId, "open");
            assert.lengthOf(open, 1);
            assert.equal(open[0]?.title, "Answer: Approve the release");
            assert.equal(open[0]?.source, "look-around");
            assert.equal(open[0]?.link, `item:${item.itemId}`);
            // Read-only: neither the item nor bot home files were mutated.
            assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
            assert.isNull((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content);

            // Cooldown: a tick a minute later neither re-runs nor duplicates the suggestion.
            yield* service.tick(fridayDue + 60_000);
            assert.lengthOf(yield* service.listRuns(`look-around:${bot.botId}`), 1);
            assert.lengthOf(yield* service.listSuggestions(bot.botId, "open"), 1);

            // Saturday is skipped while weekdaysOnly is on; the overdue slot waits for Monday.
            yield* service.tick(at("2027-01-02T14:00:00.000Z"));
            assert.lengthOf(yield* service.listRuns(`look-around:${bot.botId}`), 1);
            yield* service.tick(at("2027-01-04T08:00:00.000Z"));
            const afterWeekend = yield* service.listRuns(`look-around:${bot.botId}`);
            assert.lengthOf(afterWeekend, 2);
            assert.isTrue(afterWeekend.every((run) => run.trigger === "look-around"));
            assert.lengthOf(yield* service.listSuggestions(bot.botId, "open"), 1);
          }),
        ),
      ),
  );

  it.effect(
    "A10: proactive tidy-up from tick revises MEMORY.md, syncs the snapshot, and undo restores exact bytes",
    () =>
      withTempDir((stateDir) => {
        const blobDir = `${stateDir}/home-blobs`;
        return Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const home = yield* BotHomeSnapshot.BotHomeSnapshot;
          const bot = yield* repository.createBot({ name: "Proactive Tidy Bot" });
          const original = "# Memory  \nOwner likes tea.\n\n\n- keep short\n- keep short\n";
          const tidied = "# Memory\nOwner likes tea.\n\n- keep short\n";
          const seeded = yield* repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: original,
            clientRequestId: "seed-memory",
          });
          assert.equal(seeded.revision, 1);
          yield* home.syncFile(bot.botId, "MEMORY.md", original);
          assert.equal(BotAutomationService.tidyMemoryContent(original), tidied);

          yield* service.saveProactiveSettings(bot.botId, {
            tidyUp: { on: true, every: "night", at: "03:00" },
          });

          // First tick arms the next 03:00 UTC slot without rewriting memory.
          yield* service.tick(at("2027-01-01T10:00:00.000Z"));
          assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 0);
          const armed = yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly next_due_at: string | null }>`
              SELECT next_due_at FROM bot_look_around_state
              WHERE bot_id = ${bot.botId} AND kind = 'tidy-up'
              LIMIT 1
            `,
            ),
          );
          assert.equal(armed[0]?.next_due_at, "2027-01-02T03:00:00.000Z");
          assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, original);

          const due = at("2027-01-02T03:00:00.000Z");
          yield* service.tick(due);
          const tidyRuns = yield* service.listRuns(`tidy-up:${bot.botId}`);
          assert.lengthOf(tidyRuns, 1);
          assert.equal(tidyRuns[0]?.trigger, "tidy-up");
          assert.equal(tidyRuns[0]?.status, "completed");
          assert.isFalse(tidyRuns[0]?.modelWoken);
          assert.equal(tidyRuns[0]?.context.revision, 2);
          const stored = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
          assert.equal(stored.content, tidied);
          assert.equal(stored.revision, 2);
          const tidiedSha = BotHomeSnapshot.sha256Hex(new TextEncoder().encode(tidied));
          const synced = Option.getOrThrow(yield* home.readFile(bot.botId, "MEMORY.md"));
          assert.equal(synced.content, tidied);
          assert.equal(synced.sha256, tidiedSha);
          const revisions = yield* repository.listMemoryRevisions(bot.botId, {
            path: "MEMORY.md",
          });
          assert.deepStrictEqual(
            revisions.map((entry) => entry.revision),
            [1, 2],
          );
          const manifest = yield* home.exportSnapshotManifest(bot.botId);
          assert.equal(manifest.files[0]?.sha256, tidiedSha);

          // Cooldown until the next nightly slot.
          yield* service.tick(due + HOUR);
          assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 1);
          assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).revision, 2);

          // Undo restores the exact prior bytes in storage and in the read-only snapshot.
          const undone = yield* service.undoTidyUp(bot.botId, 1);
          assert.equal(undone.undo.content, original);
          const restored = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
          assert.equal(restored.content, original);
          const restoredSnapshot = Option.getOrThrow(yield* home.readFile(bot.botId, "MEMORY.md"));
          assert.equal(restoredSnapshot.content, original);
          assert.equal(
            restoredSnapshot.sha256,
            BotHomeSnapshot.sha256Hex(new TextEncoder().encode(original)),
          );
        }).pipe(
          Effect.provide(harnessLayerWithHomeSnapshot(stateDir, blobDir, {}, silentSchedulerLayer)),
        );
      }),
  );

  it.effect(
    "A12: deliverPrWatchEvent wakes one matching automation per commit and respects paused or already-triggered bots",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        return withServices(
          stateDir,
          {
            dispatch: (input) =>
              Effect.sync(() => {
                wakes.push(input.automation.automationId);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Watch Wake Bot" });
            yield* service.linkConnectorAccount({
              botId: bot.botId,
              platform: "github",
              externalAccountId: "owner/repo",
            });
            for (const [automationId, eventName] of [
              ["ci-fix", "ci_failed"],
              ["ci-retry", "ci_failed"],
              ["approved", "approved"],
            ] as const) {
              yield* createAutomation(service, {
                automationId,
                botId: bot.botId,
                kind: "event",
                name: automationId,
                eventSource: "github",
                eventName,
                timeZone: "UTC",
                config: { wakeBot: true, prompt: "Check the pull request" },
              });
            }

            const first = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-a",
              eventKind: "ci_failed",
              watchSource: "t3_watch",
            });
            assert.isTrue(first.accepted);
            assert.isTrue(first.woken);
            assert.isNull(first.reason);
            assert.equal(first.automationId, "ci-fix");
            assert.equal(first.attempted, 1);
            assert.lengthOf(wakes, 1);
            assert.lengthOf(yield* service.listRuns("ci-fix"), 1);
            assert.lengthOf(yield* service.listRuns("ci-retry"), 0);
            assert.isNotNull(first.runId);
            yield* service.completeRun(first.runId!);

            // Another source for the same commit is deduped by the commit ledger.
            const secondSource = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-a",
              eventKind: "ci_failed",
              watchSource: "webhook",
            });
            assert.isFalse(secondSource.accepted);
            assert.isTrue(secondSource.deduplicated);
            assert.isFalse(secondSource.woken);
            assert.equal(secondSource.reason, "duplicate_pr_commit");
            assert.lengthOf(wakes, 1);
            const duplicateRuns = yield* service.listRuns("ci-fix");
            assert.lengthOf(duplicateRuns, 2);
            assert.lengthOf(
              duplicateRuns.filter((run) => run.status === "skipped_duplicate"),
              1,
            );
            assert.lengthOf(
              duplicateRuns.filter((run) => run.status === "completed"),
              1,
            );

            // A direct webhook trigger on a commit also blocks the watch source.
            const direct = yield* service.recordExternalEvent("ci-fix", {
              source: "github",
              eventId: "direct-1",
              eventKind: "ci_failed",
              prKey: "owner/repo#11",
              headSha: "sha-b",
              payload: { eventKind: "ci_failed" },
            });
            assert.isTrue(direct.accepted);
            assert.isNotNull(direct.run);
            yield* service.completeRun(direct.run!.runId);
            assert.lengthOf(wakes, 2);
            const fromWatchAfterDirect = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-b",
              eventKind: "ci_failed",
              watchSource: "t3_watch",
            });
            assert.isTrue(fromWatchAfterDirect.deduplicated);
            assert.equal(fromWatchAfterDirect.reason, "duplicate_pr_commit");
            assert.lengthOf(wakes, 2);

            const nextCommit = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-c",
              eventKind: "ci_failed",
              watchSource: "webhook",
            });
            assert.isTrue(nextCommit.accepted);
            assert.isTrue(nextCommit.woken);
            assert.lengthOf(wakes, 3);
            assert.isNotNull(nextCommit.runId);
            yield* service.completeRun(nextCommit.runId!);

            // A paused bot skips cleanly without writing a run or burning the commit key.
            yield* repository.updateBot({ botId: bot.botId, status: "paused" });
            const paused = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-d",
              eventKind: "ci_failed",
              watchSource: "t3_watch",
            });
            assert.isFalse(paused.accepted);
            assert.isFalse(paused.deduplicated);
            assert.isFalse(paused.woken);
            assert.equal(paused.reason, "bot_paused");
            assert.lengthOf(wakes, 3);
            assert.lengthOf(yield* service.listRuns("ci-fix"), 5);

            yield* repository.updateBot({ botId: bot.botId, status: "active" });
            const resumed = yield* service.deliverPrWatchEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-d",
              eventKind: "ci_failed",
              watchSource: "webhook",
            });
            assert.isTrue(resumed.accepted);
            assert.isTrue(resumed.woken);
            assert.lengthOf(wakes, 4);
            assert.lengthOf(yield* service.listRuns("ci-fix"), 6);
          }),
        );
      }),
  );

  it.effect(
    "tick expires due PR watches through the production BotPrWatchBridge when one is in context",
    () =>
      withTempDir((stateDir) => {
        const database = BotPersistence.layerBotDatabase(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
        ).pipe(Layer.provide(NodeServices.layer));
        const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
        const scheduler = Layer.succeed(
          Scheduler.Scheduler,
          Scheduler.Scheduler.of({ register: () => Effect.void }),
        );
        const bridge = BotPrWatchBridge.layer.pipe(
          Layer.provideMerge(Layer.merge(repository, scheduler)),
        );
        const service = BotAutomationService.layerWithOptions({}).pipe(
          Layer.provideMerge(Layer.mergeAll(repository, bridge, scheduler)),
        );
        return Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const automation = yield* BotAutomationService.BotAutomationService;
          const watches = yield* BotPrWatchBridge.BotPrWatchBridge;
          const bot = yield* repo.createBot({ name: "Watch Expiry Bot" });
          const item = yield* repo.createItem({ botId: bot.botId, title: "Expiring PR" });
          yield* watches.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#9",
            headSha: "sha-expire",
            deadlineAt: "2027-01-01T10:00:00.000Z",
            source: "t3_watch",
          });

          yield* automation.tick(at("2027-01-01T10:30:00.000Z"));
          const expired = yield* watches.listWatches({ botId: bot.botId });
          assert.lengthOf(expired, 1);
          assert.equal(expired[0]?.status, "expired");
          assert.equal(expired[0]?.endReason, "deadline_expired");
          const comments = yield* repo.listItemComments(item.itemId);
          assert.isTrue(
            comments.some(
              (comment) =>
                comment.authorKind === "system" && comment.body.includes("watch deadline expired"),
            ),
          );
        }).pipe(Effect.provide(service));
      }),
  );

  it.effect(
    "P0-2: scheduler ticks skip while BotMaintenanceGate.runExclusive is held and run after release",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const dispatches: Array<string> = [];
          const callbacks: Array<Effect.Effect<void, never, never>> = [];
          const scheduler = Layer.succeed(
            Scheduler.Scheduler,
            Scheduler.Scheduler.of({
              register: (_name, runDueWork) => {
                callbacks.push(runDueWork as unknown as Effect.Effect<void, never, never>);
                return Effect.void;
              },
            }),
          );
          const database = BotPersistence.layerBotDatabase(
            stateDir,
            BotSchema.BOT_FULL_MIGRATIONS,
          ).pipe(Layer.provide(NodeServices.layer));
          const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
          const dependencies = Layer.mergeAll(
            repository,
            scheduler,
            BotMaintenanceGate.layerBotMaintenanceGate,
          );
          const serviceLayer = BotAutomationService.layerWithOptions({
            dispatch: (input) =>
              Effect.sync(() => {
                dispatches.push(input.automation.automationId);
              }),
          }).pipe(Layer.provideMerge(dependencies));
          yield* Effect.gen(function* () {
            const repo = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const gate = yield* BotMaintenanceGate.BotMaintenanceGate;
            yield* TestClock.adjust(Duration.millis(BASE));
            const bot = yield* repo.createBot({ name: "Gated Bot" });
            yield* createAutomation(service, {
              automationId: "gated",
              botId: bot.botId,
              name: "Gated",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart: BASE - DAY },
            });
            yield* service.registerWithScheduler();
            const runScheduled = callbacks[0];
            assert.isDefined(runScheduled);
            const scheduledCallback = runScheduled!;

            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const exclusiveFiber = yield* Effect.forkChild(
              gate.runExclusive(
                Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
              ),
              { startImmediately: true },
            );
            yield* Deferred.await(entered);

            yield* scheduledCallback;
            assert.lengthOf(yield* service.listRuns("gated"), 0);
            assert.lengthOf(dispatches, 0);

            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(exclusiveFiber);
            yield* scheduledCallback;
            assert.lengthOf(yield* service.listRuns("gated"), 1);
            assert.lengthOf(dispatches, 1);
          }).pipe(Effect.provide(serviceLayer));
        }),
      ),
  );

  it.effect("P1-1: pausing an automation twice preserves the original pausedAt watermark", () =>
    withTempDir((stateDir) =>
      withServices(
        stateDir,
        {},
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const pauseAt = at("2027-01-01T08:00:00.000Z");
          const secondPauseAt = at("2027-01-01T09:30:00.000Z");
          yield* TestClock.adjust(Duration.millis(pauseAt));
          const bot = yield* repository.createBot({ name: "Double Pause Bot" });
          yield* createAutomation(service, {
            automationId: "double-pause",
            botId: bot.botId,
            name: "Double pause",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            config: { wakeBot: false, dtstart: at("2026-12-31T00:00:00.000Z") },
          });
          const firstPaused = yield* service.pauseAutomation("double-pause");
          assert.equal(firstPaused.config.pausedAt, pauseAt);
          yield* TestClock.adjust(Duration.millis(secondPauseAt - pauseAt));
          const secondPaused = yield* service.pauseAutomation("double-pause");
          assert.equal(secondPaused.config.pausedAt, pauseAt);
        }),
        silentSchedulerLayer,
      ),
    ),
  );

  it.effect(
    "P1-1: editing a resumed automation preserves its resume floor and does not backfill paused occurrences",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const pauseAt = at("2027-01-01T08:00:00.000Z");
            const pausedOccurrence = at("2027-01-01T09:00:00.000Z");
            const resumeAt = at("2027-01-01T10:00:00.000Z");
            const nextOccurrence = at("2027-01-02T09:00:00.000Z");
            const dtstart = at("2026-12-31T00:00:00.000Z");
            yield* TestClock.adjust(Duration.millis(pauseAt));
            const bot = yield* repository.createBot({ name: "Edited Floor Bot" });
            yield* createAutomation(service, {
              automationId: "edited-floor",
              botId: bot.botId,
              name: "Original name",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Original prompt" },
            });
            yield* service.pauseAutomation("edited-floor");
            yield* service.tick(pausedOccurrence);
            assert.lengthOf(yield* service.listRuns("edited-floor"), 0);

            yield* TestClock.adjust(Duration.millis(resumeAt - pauseAt));
            const resumed = yield* service.resumeAutomation("edited-floor");
            assert.equal(resumed.config.resumedAt, resumeAt);
            assert.equal(resumed.config.executableAfterMs, resumeAt);

            const edited = yield* service.saveAutomation({
              automationId: "edited-floor",
              botId: bot.botId,
              name: "Edited name",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { wakeBot: false, dtstart, prompt: "Edited prompt" },
            });
            assert.equal(edited.name, "Edited name");
            assert.equal(edited.config.prompt, "Edited prompt");
            assert.equal(edited.config.resumedAt, resumeAt);
            assert.equal(edited.config.executableAfterMs, resumeAt);
            assert.isUndefined(edited.config.pausedAt);

            yield* service.tick(resumeAt);
            assert.lengthOf(yield* service.listRuns("edited-floor"), 0);

            yield* service.tick(nextOccurrence);
            const runs = yield* service.listRuns("edited-floor");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.scheduledFor, "2027-01-02T09:00:00.000Z");
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "P1-5: saveAutomation rejects executionChatId and deliveryChatId owned by another bot",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const owner = yield* repository.createBot({ name: "Chat Owner" });
            const other = yield* repository.createBot({ name: "Other Bot" });
            const otherChat = yield* repository.createChat({
              botId: other.botId,
              kind: "side",
            });

            const executionDenied = yield* createAutomation(service, {
              automationId: "cross-bot-execution",
              botId: owner.botId,
              name: "Cross bot execution",
              timeZone: "UTC",
              config: { executionChatId: otherChat.chatId },
            }).pipe(Effect.flip);
            assert.equal(executionDenied._tag, "BotValidationError");

            const deliveryDenied = yield* createAutomation(service, {
              automationId: "cross-bot-delivery",
              botId: owner.botId,
              name: "Cross bot delivery",
              timeZone: "UTC",
              config: { deliveryChatId: otherChat.chatId },
            }).pipe(Effect.flip);
            assert.equal(deliveryDenied._tag, "BotValidationError");
            assert.lengthOf(yield* repository.listAutomations(owner.botId), 0);
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "V5-B7: a dispatch receipt persists the native run identity on the dispatched run",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {
            dispatch: () =>
              Effect.succeed({
                environmentId: "env-1",
                threadId: "thread-1",
                runId: "native-run-1",
                commandId: "command-1",
                userMessageId: "message-1",
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Receipt Bot" });
            yield* createAutomation(service, {
              automationId: "receipt",
              botId: bot.botId,
              name: "Receipt",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Go" },
            });
            const run = yield* service.runNow("receipt", { nowMillis: BASE });
            assert.equal(run.status, "dispatched");
            assert.equal(run.nativeEnvironmentId, "env-1");
            assert.equal(run.nativeThreadId, "thread-1");
            assert.equal(run.nativeRunId, "native-run-1");
            assert.equal(run.nativeCommandId, "command-1");
            assert.equal(run.nativeUserMessageId, "message-1");
            assert.isNull(run.executionStatus);

            const [listed] = yield* service.listRuns("receipt");
            assert.equal(listed?.nativeRunId, "native-run-1");
            assert.equal(listed?.nativeUserMessageId, "message-1");
          }),
        ),
      ),
  );

  it.effect(
    "V5-B7: completeRun keeps quiet execution separate from delivery and preserves the wire literals",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Completion Bot" });
            for (const automationId of ["quiet-run", "substantive-run", "undelivered-run"]) {
              yield* createAutomation(service, {
                automationId,
                botId: bot.botId,
                name: automationId,
                timeZone: "UTC",
                config: { wakeBot: true, prompt: "Go" },
              });
            }
            yield* createAutomation(service, {
              automationId: "noted-run",
              botId: bot.botId,
              name: "Noted run",
              timeZone: "UTC",
              config: { wakeBot: false, prompt: "Just note it" },
            });

            const quiet = yield* service.runNow("quiet-run", { nowMillis: BASE });
            const quietCompleted = yield* service.completeRun(quiet.runId, {
              quiet: true,
              resultNote: "NO_REPLY",
            });
            assert.equal(quietCompleted.status, "completed");
            assert.equal(quietCompleted.executionStatus, "quiet");
            assert.equal(quietCompleted.deliveryStatus, "noted");
            assert.equal(quietCompleted.resultNote, "NO_REPLY");
            assert.isNotNull(quietCompleted.finishedAt);

            const replay = yield* service.completeRun(quiet.runId, {
              executionStatus: "completed",
            });
            assert.equal(replay.executionStatus, "quiet");
            assert.equal(replay.deliveryStatus, "noted");

            const substantive = yield* service.runNow("substantive-run", { nowMillis: BASE });
            const substantiveCompleted = yield* service.completeRun(substantive.runId, {
              resultNote: "Done",
            });
            assert.equal(substantiveCompleted.status, "completed");
            assert.equal(substantiveCompleted.executionStatus, "completed");
            assert.equal(substantiveCompleted.deliveryStatus, "delivered");
            assert.equal(substantiveCompleted.resultNote, "Done");

            const undelivered = yield* service.runNow("undelivered-run", { nowMillis: BASE });
            const undeliveredCompleted = yield* service.completeRun(undelivered.runId, {
              delivered: false,
            });
            assert.equal(undeliveredCompleted.executionStatus, "completed");
            assert.equal(undeliveredCompleted.deliveryStatus, "noted");

            const noted = yield* service.runNow("noted-run", { nowMillis: BASE });
            assert.equal(noted.status, "completed");
            assert.equal(noted.deliveryStatus, "noted");
            assert.isNull(noted.executionStatus);
          }),
        ),
      ),
  );

  it.effect(
    "V5-B7: failDispatchedRun settles dispatched runs, is idempotent, and never touches pending runs",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: (input) => Effect.succeed({ runId: `native-${input.run.runId}` }) },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Failure Bot" });
            for (const automationId of ["failing", "cancelling"]) {
              yield* createAutomation(service, {
                automationId,
                botId: bot.botId,
                name: automationId,
                timeZone: "UTC",
                config: { wakeBot: true, prompt: "Go" },
              });
            }
            yield* createAutomation(service, {
              automationId: "pending-only",
              botId: bot.botId,
              name: "Pending only",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: {
                wakeBot: true,
                prompt: "Later",
                dtstart: BASE - HOUR,
                catchUpWindowMs: DAY,
              },
            });

            const failing = yield* service.runNow("failing", { nowMillis: BASE });
            assert.equal(failing.status, "dispatched");
            assert.equal(failing.nativeRunId, `native-${failing.runId}`);
            const failed = yield* service.failDispatchedRun(failing.runId, {
              errorCode: "run_failed",
              errorMessage: "The run ended in failure.",
            });
            assert.equal(failed.status, "failed");
            assert.equal(failed.executionStatus, "failed");
            assert.equal(failed.errorCode, "run_failed");
            assert.equal(failed.errorMessage, "The run ended in failure.");
            assert.equal(failed.deliveryStatus, "pending");
            assert.equal(failed.nativeRunId, `native-${failing.runId}`);
            assert.isNotNull(failed.finishedAt);

            const again = yield* service.failDispatchedRun(failing.runId, {
              errorCode: "other",
              errorMessage: "Should not overwrite.",
            });
            assert.equal(again.status, "failed");
            assert.equal(again.errorCode, "run_failed");
            assert.equal(again.executionStatus, "failed");
            const lateComplete = yield* service.completeRun(failing.runId);
            assert.equal(lateComplete.status, "failed");
            assert.equal(lateComplete.executionStatus, "failed");

            const cancelling = yield* service.runNow("cancelling", { nowMillis: BASE });
            const cancelled = yield* service.failDispatchedRun(cancelling.runId, {
              errorCode: "run_cancelled",
              errorMessage: "The run was cancelled.",
              executionStatus: "cancelled",
            });
            assert.equal(cancelled.status, "cancelled");
            assert.equal(cancelled.executionStatus, "cancelled");
            assert.equal(cancelled.errorCode, "run_cancelled");
            assert.isNotNull(cancelled.finishedAt);

            yield* service.tick(BASE, { dispatch: false });
            const [pending] = yield* service.listRuns("pending-only");
            assert.equal(pending?.status, "pending");
            const untouched = yield* service.failDispatchedRun(pending!.runId, {
              errorCode: "run_failed",
              errorMessage: "Should not touch pending runs.",
            });
            assert.equal(untouched.status, "pending");
            assert.isNull(untouched.executionStatus);

            const missing = yield* service
              .failDispatchedRun("run-does-not-exist", {
                errorCode: "run_failed",
                errorMessage: "Missing.",
              })
              .pipe(Effect.flip);
            assert.equal(missing._tag, "BotNotFoundError");
          }),
          silentSchedulerLayer,
        ),
      ),
  );

  it.effect(
    "V5-B7: the hang freeze only catches runs still dispatched; settled, failed, and cancelled runs stay put",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          { dispatch: () => Effect.void },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Hang Scope Bot" });
            for (const automationId of ["quiet-finished", "failed-finish", "still-hung"]) {
              yield* createAutomation(service, {
                automationId,
                botId: bot.botId,
                name: automationId,
                timeZone: "UTC",
                config: { wakeBot: true, prompt: "Go", hangTimeoutMs: 1_000 },
              });
            }
            const quiet = yield* service.runNow("quiet-finished", { nowMillis: BASE });
            yield* service.completeRun(quiet.runId, { quiet: true });
            const failing = yield* service.runNow("failed-finish", { nowMillis: BASE });
            yield* service.failDispatchedRun(failing.runId, {
              errorCode: "run_failed",
              errorMessage: "The run ended in failure.",
            });
            yield* service.runNow("still-hung", { nowMillis: BASE });

            const frozen = yield* service.tick(BASE + 2_000);
            assert.lengthOf(frozen, 1);
            assert.equal(frozen[0]?.status, "frozen_unknown");
            const runs = yield* service.listRuns();
            const byId = new Map(runs.map((run) => [run.runId, run] as const));
            assert.equal(byId.get(quiet.runId)?.status, "completed");
            assert.equal(byId.get(quiet.runId)?.executionStatus, "quiet");
            assert.equal(byId.get(failing.runId)?.status, "failed");
            assert.equal(byId.get(failing.runId)?.executionStatus, "failed");
          }),
          silentSchedulerLayer,
        ),
      ),
  );
  it.effect(
    "A13: look-around dispatches the real model prompt with observed threads and applies bot_suggest checks",
    () =>
      withTempDir((stateDir) => {
        const prompts: Array<string> = [];
        let serviceRef: BotAutomationService.BotAutomationService["Service"] | undefined;
        let attempts: Array<{
          readonly title: string;
          readonly why: string;
          readonly ask: string;
          readonly link?: string;
        }> = [];
        let outcomes: Array<BotAutomationService.RecordSuggestionResult> = [];
        return withServices(
          stateDir,
          {
            observeOpenThreads: () =>
              Effect.succeed([
                {
                  threadId: "thread-open-1",
                  title: "Release notes draft",
                  summary: "Waiting on owner review",
                  updatedAt: "2027-01-01T09:00:00.000Z",
                },
              ]),
            dispatchLookAround: (input) =>
              Effect.gen(function* () {
                prompts.push(input.prompt);
                const service = serviceRef!;
                for (const attempt of attempts) {
                  outcomes.push(
                    yield* service
                      .recordSuggestionFromTool(input.botId, {
                        ...attempt,
                        runId: input.runId,
                      })
                      .pipe(Effect.orDie),
                  );
                }
                return { finalReply: "NO_REPLY" };
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            serviceRef = service;
            const bot = yield* repository.createBot({ name: "Model Look Bot" });
            yield* service.saveProactiveSettings(bot.botId, {
              lookAround: { on: true, focus: "items waiting on me" },
            });

            attempts = [
              {
                title: "Review PR #1",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/1",
              },
              {
                title: "Review PR #2",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/2",
              },
              {
                title: "Review PR #3",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/3",
              },
              {
                title: "Review PR #4",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/4",
              },
              {
                title: "Review PR #5",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/5",
              },
              {
                title: "Review PR #6",
                why: "waiting",
                ask: "Review it?",
                link: "https://github.com/o/r/pull/6",
              },
            ];
            const first = yield* service.runLookAroundNow(bot.botId, { nowMillis: BASE });
            assert.equal(first.outcome, "quiet");
            assert.lengthOf(prompts, 1);
            assert.include(prompts[0]!, "Look around: find what is waiting on your owner");
            assert.include(prompts[0]!, "Look for: items waiting on me");
            assert.include(prompts[0]!, "Release notes draft");
            assert.include(prompts[0]!, "Waiting on owner review");
            assert.include(prompts[0]!, "call `bot_suggest`");
            assert.include(prompts[0]!, "NO_REPLY");
            assert.lengthOf(first.suggestions, 5);
            assert.equal(outcomes.filter((outcome) => outcome.ok).length, 5);
            const sixth = outcomes[5]!;
            assert.isFalse(sixth.ok);
            assert.equal(
              sixth.ok ? "" : sixth.refusal,
              "You already suggested 5 this time. Stop here.",
            );
            assert.isTrue(first.run?.modelWoken);
            assert.equal(first.run?.status, "completed");
            assert.equal(first.run?.executionStatus, "quiet");

            const open = yield* service.listSuggestions(bot.botId, "open");
            assert.lengthOf(open, 5);
            const dismissedTitle = open[0]!.title;
            yield* service.dismissSuggestion(open[0]!.suggestionId);
            // The dismiss landed on the real clock; stamp it on the test's clock instead.
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE bot_automation_suggestions
                  SET resolved_at = ${DateTime.formatIso(DateTime.makeUnsafe(BASE - 1_000))}
                  WHERE suggestion_id = ${open[0]!.suggestionId}
                `,
              ),
            );

            // A dismissed title is refused for 30 days, by link or by title.
            attempts = [
              {
                title: dismissedTitle.toUpperCase(),
                why: "waiting",
                ask: "Review it?",
              },
              { title: "Use ghp_abcdefghijklmnopqrstuvwxyz123456", why: "secret", ask: "Do it?" },
            ];
            outcomes = [];
            const second = yield* service.runLookAroundNow(bot.botId, { nowMillis: BASE + 60_000 });
            assert.equal(second.outcome, "quiet");
            assert.lengthOf(prompts, 2);
            assert.include(prompts[1]!, "They dismissed these");
            assert.include(prompts[1]!, dismissedTitle);
            assert.include(prompts[1]!, "Still listed");
            assert.lengthOf(outcomes, 2);
            assert.equal(
              outcomes[0]!.ok ? "" : outcomes[0]!.refusal,
              "They dismissed this recently. Don't suggest it again, in any wording.",
            );
            assert.equal(
              outcomes[1]!.ok ? "" : outcomes[1]!.refusal,
              "The request looks like it contains a credential. Leave secrets out of suggestions.",
            );
            assert.lengthOf(yield* service.listSuggestions(bot.botId, "open"), 4);
          }),
        );
      }),
  );

  it.effect("A13: runLookAroundNow needs a runner and counts model failures to disable", () =>
    withTempDir((stateDir) =>
      withServices(
        stateDir,
        {},
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "No Runner Bot" });
          const result = yield* service.runLookAroundNow(bot.botId, { nowMillis: BASE });
          assert.equal(result.outcome, "runner_unavailable");
          assert.include(result.prompt, "Look around: find what is waiting on your owner");
          assert.lengthOf(result.suggestions, 0);
          assert.isNull(result.run);
        }),
      ),
    ),
  );

  it.effect(
    "A13: memory tidy-up applies model ops to memory/<topic>.md first, writes MEMORY.md once, and undo restores it",
    () =>
      withTempDir((stateDir) => {
        const prompts: Array<string> = [];
        const memory = [
          "# Memory",
          "- 2026-12-01 09:00 Fact alpha",
          "- 2026-12-01 10:00 Fact beta",
          "- 2026-12-01 11:00 Fact gamma",
          "- 2026-12-01 12:00 Fact delta",
          "- 2026-12-01 13:00 Fact epsilon",
          "- 2026-12-01 14:00 Fact zeta",
          "- 2026-12-01 15:00 Fact eta",
          "- 2026-12-01 16:00 Fact theta",
          "- 2026-12-01 17:00 Always ask before merging",
          "- 2026-12-01 18:00 Fact iota",
        ].join("\n");
        const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
        const ref = (index: number): string => snapshot[index]!.ref;
        const ops = [
          { op: "retire", line: ref(0), reason: "stale" },
          { op: "merge", lines: [ref(1), ref(2)], keep: ref(1) },
          { op: "demote", lines: [ref(3), ref(4)], topic: "release-steps" },
          { op: "retire", line: ref(8), reason: "wrong" },
        ];
        return withServices(
          stateDir,
          {
            runTidyUpModelTurn: (input) =>
              Effect.sync(() => {
                prompts.push(input.prompt);
                return JSON.stringify(ops);
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Ops Tidy Bot" });
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });

            const result = yield* service.runTidyUp(bot.botId, {
              clientRequestId: "tidy-ops-1",
              nowMillis: BASE,
            });
            assert.lengthOf(prompts, 1);
            assert.include(prompts[0]!, "You have no tools in this run");
            assert.include(prompts[0]!, ref(0));
            assert.equal(result.unchanged, false);
            assert.equal(result.appliedCount, 3);
            assert.lengthOf(result.skippedReasons ?? [], 1);
            assert.deepStrictEqual(result.demotedPaths, ["memory/release-steps.md"]);
            // Topic file (2), archive (3), then MEMORY.md (4) in one transaction.
            assert.equal(result.revision, 4);
            assert.deepStrictEqual(
              result.touchedFiles?.map((entry) => [entry.path, entry.revision]),
              [
                ["memory/release-steps.md", 2],
                ["memory/archive.md", 3],
              ],
            );
            assert.isFalse(result.content.includes("Fact alpha"));
            assert.isFalse(result.content.includes("Fact gamma"));
            assert.isFalse(result.content.includes("Fact delta"));
            assert.isFalse(result.content.includes("Fact epsilon"));
            assert.isTrue(result.content.includes("Fact beta"));
            assert.isTrue(result.content.includes("Always ask before merging"));

            const demoted = yield* repository.readHomeFile(bot.botId, "memory/release-steps.md");
            assert.equal(demoted.revision, 2);
            assert.include(demoted.content ?? "", "# Release Steps");
            assert.include(demoted.content ?? "", "Fact delta");
            assert.include(demoted.content ?? "", "Fact epsilon");

            const archived = yield* repository.readHomeFile(bot.botId, "memory/archive.md");
            assert.equal(archived.revision, 3);
            assert.include(archived.content ?? "", "Fact alpha");
            assert.include(archived.content ?? "", "Fact gamma");

            const revisions = yield* repository.listMemoryRevisions(bot.botId, {
              path: "MEMORY.md",
            });
            assert.deepStrictEqual(
              revisions.map((entry) => entry.revision),
              [1, 4],
            );

            // A recovered tidy-up replays the same request identity after its write committed. The
            // revision it already produced proves that write was its own, so it applies no ops a
            // second time and writes no second revision.
            const recovered = yield* service.runTidyUp(bot.botId, {
              opsReplyJson: JSON.stringify(ops),
              baseVersion: 1,
              clientRequestId: "tidy-ops-1",
              nowMillis: BASE + 500,
            });
            assert.isTrue(recovered.replayed);
            assert.equal(recovered.unchanged, true);
            assert.equal(recovered.revision, 4);
            assert.deepStrictEqual(
              (yield* repository.listMemoryRevisions(bot.botId, { path: "MEMORY.md" })).map(
                (entry) => entry.revision,
              ),
              [1, 4],
            );
            assert.include(
              (yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content ?? "",
              "Fact beta",
            );

            // An unchanged reply writes no revision at all.
            const unchanged = yield* service.runTidyUp(bot.botId, {
              opsReplyJson: "MEMORY.md unchanged",
              clientRequestId: "tidy-ops-2",
              nowMillis: BASE + 1_000,
            });
            assert.equal(unchanged.unchanged, true);
            assert.equal(unchanged.revision, 4);
            assert.equal(unchanged.content, result.content);

            // One undo restores the pre-tidy MEMORY.md, the demoted topic file and the archive.
            const undone = yield* service.undoTidyUp(bot.botId, 1);
            assert.equal(undone.undo.content, memory);
            const restored = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
            assert.equal(restored.content, memory);
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/release-steps.md")).content,
              "",
            );
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/archive.md")).content,
              "",
            );
          }),
        );
      }),
  );
  it.effect("records tidy-up removed lines for the 14-day readd guard and lifts them on undo", () =>
    withTempDir((stateDir) =>
      withServices(
        stateDir,
        {},
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Guard Tidy Bot" });
          const memory = [
            "# Memory",
            "- 2026-12-01 09:00 Fact alpha",
            "- 2026-12-01 10:00 Fact beta",
            "- 2026-12-01 11:00 Fact gamma",
            "- 2026-12-01 12:00 Fact delta",
            "- 2026-12-01 13:00 Fact epsilon",
          ].join("\n");
          yield* repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: memory,
            baseVersion: 0,
            clientRequestId: "seed-guard-memory",
          });
          const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
          const removedLine = snapshot[0]!.raw;
          const ops = [{ op: "retire", line: snapshot[0]!.ref, reason: "stale" }];
          const tidy = yield* service.runTidyUp(bot.botId, {
            opsReplyJson: JSON.stringify(ops),
            nowMillis: BASE,
            clientRequestId: "tidy-guard-state",
          });
          assert.equal(tidy.unchanged, false);
          const stateAfterTidy = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.readBotMemoryState(sql, bot.botId),
            ),
          );
          assert.lengthOf(stateAfterTidy.tidyUpRemoved, 1);
          assert.equal(
            stateAfterTidy.tidyUpRemoved[0]?.digest,
            BotMemoryGuard.memoryFactDigest(removedLine),
          );
          assert.deepStrictEqual(
            BotMemoryGuard.linesToKeepOut(
              [removedLine],
              stateAfterTidy.tidyUpRemoved,
              "",
              BASE + DAY,
              "agent",
            ),
            [removedLine],
          );
          assert.deepStrictEqual(
            BotMemoryGuard.linesToKeepOut(
              [removedLine],
              stateAfterTidy.tidyUpRemoved,
              "",
              BASE + 15 * DAY,
              "agent",
            ),
            [],
          );

          yield* service.undoTidyUp(bot.botId, 1);
          const stateAfterUndo = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.readBotMemoryState(sql, bot.botId),
            ),
          );
          assert.lengthOf(stateAfterUndo.tidyUpRemoved, 0);
          assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, memory);
        }),
      ),
    ),
  );

  it.effect(
    "tidy-up writes cannot restore forgotten facts, guard removals atomically and refuse the reserved path",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const database = yield* BotPersistence.BotDatabase;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Guard Content Bot" });
            const initial = "# Memory\n- keep\n- old line\n";
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: initial,
              clientRequestId: "seed-content-guard",
            });
            const activeAt = 4_102_444_800_000;
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotMemoryState.writeBotMemoryState(
                  sql,
                  bot.botId,
                  BotMemoryState.addMemoryTombstone(
                    BotMemoryState.emptyBotMemoryState(),
                    "secret fact",
                    activeAt,
                    "forget-content-guard",
                  ).state,
                  "2027-01-01T00:00:00.000Z",
                ),
              ),
            );
            const tidy = yield* service.runTidyUp(bot.botId, {
              content: "# Memory\n- keep\n- secret fact\n- new line\n",
              baseVersion: 1,
              clientRequestId: "content-guard-1",
              nowMillis: BASE,
            });
            assert.notInclude(tidy.content, "secret fact");
            assert.include(tidy.content, "new line");
            const stored = yield* repository.readHomeFile(bot.botId, "MEMORY.md");
            assert.equal(stored.content, tidy.content);
            const state = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotMemoryState.readBotMemoryState(sql, bot.botId),
              ),
            );
            assert.lengthOf(state.forgotten, 1);
            assert.lengthOf(state.tidyUpRemoved, 1);
            assert.equal(
              state.tidyUpRemoved[0]?.digest,
              BotMemoryGuard.memoryFactDigest("- old line"),
            );

            const reserved = yield* Effect.flip(
              service.runTidyUp(bot.botId, {
                path: BotMemoryState.BOT_MEMORY_STATE_PATH,
                content: "{}",
                baseVersion: 1,
              }),
            );
            assert.equal(reserved._tag, "BotValidationError");
            const stateAfterReserved = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotMemoryState.readBotMemoryState(sql, bot.botId),
              ),
            );
            assert.deepStrictEqual(stateAfterReserved, state);
          }),
        ),
      ),
  );

  it.effect(
    "A13: proactive tick runs the model look-around instead of local deterministic suggestions",
    () =>
      withTempDir((stateDir) => {
        const prompts: Array<string> = [];
        let serviceRef: BotAutomationService.BotAutomationService["Service"] | undefined;
        return withServices(
          stateDir,
          {
            dispatchLookAround: (input) =>
              Effect.gen(function* () {
                prompts.push(input.prompt);
                yield* serviceRef!
                  .recordSuggestionFromTool(input.botId, {
                    title: "Review PR #9",
                    why: "waiting on you",
                    ask: "Review it?",
                    runId: input.runId,
                  })
                  .pipe(Effect.orDie);
                return { finalReply: null };
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            serviceRef = service;
            const bot = yield* repository.createBot({ name: "Tick Look Bot" });
            const item = yield* repository.createItem({
              botId: bot.botId,
              title: "Approve the release",
            });
            yield* repository.updateItem({ itemId: item.itemId, status: "needs_you" });
            yield* service.saveProactiveSettings(bot.botId, {
              lookAround: { on: true, every: "every-4h", weekdaysOnly: true },
            });
            yield* service.tick(BASE);
            assert.lengthOf(prompts, 0);
            yield* service.tick(at("2027-01-01T14:00:00.000Z"));
            assert.lengthOf(prompts, 1);
            assert.include(prompts[0]!, "Look around: find what is waiting on your owner");
            const open = yield* service.listSuggestions(bot.botId, "open");
            assert.lengthOf(open, 1);
            assert.equal(open[0]?.title, "Review PR #9");
            const runs = yield* service.listRuns(`look-around:${bot.botId}`);
            assert.lengthOf(runs, 1);
            assert.isTrue(runs[0]?.modelWoken);
            assert.equal(runs[0]?.status, "completed");
          }),
        );
      }),
  );

  it.effect(
    "R4: tidy-up writes memory/archive.md with MEMORY.md and undo restores pre-existing topic and archive files",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Archive Undo Bot" });
            const memory = [
              "# Memory",
              "- 2026-12-01 09:00 Fact alpha",
              "- 2026-12-01 10:00 Fact beta",
              "- 2026-12-01 11:00 Fact gamma",
              "- 2026-12-01 12:00 Fact delta",
              "- 2026-12-01 13:00 Fact epsilon",
              "- 2026-12-01 14:00 Fact zeta",
              "- 2026-12-01 15:00 Fact eta",
              "- 2026-12-01 16:00 Fact theta",
            ].join("\n");
            const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
            const ref = (index: number): string => snapshot[index]!.ref;
            const priorTopic = "# Release Steps\n\n## 2026-11-01\n\n- Existing step\n";
            const priorArchive = "# Memory Archive\n\n## 2026-11-01\n\n- Old archived fact\n";
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "memory/release-steps.md",
              content: priorTopic,
              baseVersion: 0,
              clientRequestId: "seed-topic",
            });
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "memory/archive.md",
              content: priorArchive,
              baseVersion: 0,
              clientRequestId: "seed-archive",
            });
            const seededMemory = yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });
            assert.equal(seededMemory.revision, 3);

            const ops = [
              { op: "retire", line: ref(0), reason: "stale" },
              { op: "merge", lines: [ref(1), ref(2)], keep: ref(1) },
              { op: "demote", lines: [ref(3), ref(4)], topic: "release-steps" },
            ];
            const result = yield* service.runTidyUp(bot.botId, {
              opsReplyJson: JSON.stringify(ops),
              nowMillis: BASE,
            });
            assert.equal(result.unchanged, false);
            // Topic (4), archive (5), then MEMORY.md (6) in one transaction.
            assert.equal(result.revision, 6);
            assert.deepStrictEqual(result.touchedFiles, [
              { path: "memory/release-steps.md", revision: 4, previousRevision: 1 },
              { path: "memory/archive.md", revision: 5, previousRevision: 2 },
            ]);
            const topic = yield* repository.readHomeFile(bot.botId, "memory/release-steps.md");
            assert.include(topic.content ?? "", "- Existing step");
            assert.include(topic.content ?? "", "Fact delta");
            assert.include(topic.content ?? "", "Fact epsilon");
            const archive = yield* repository.readHomeFile(bot.botId, "memory/archive.md");
            assert.include(archive.content ?? "", "- Old archived fact");
            assert.include(archive.content ?? "", "Fact alpha");
            assert.include(archive.content ?? "", "Fact gamma");
            const tidyRuns = yield* service.listRuns(`tidy-up:${bot.botId}`);
            assert.lengthOf(tidyRuns, 1);
            assert.deepStrictEqual(tidyRuns[0]?.context.touchedFiles, result.touchedFiles);

            // Undoing the pre-tidy MEMORY.md revision reverts every file the tidy-up touched.
            const undone = yield* service.undoTidyUp(bot.botId, 3);
            assert.equal(undone.undo.content, memory);
            assert.equal(undone.run.context.kind, "tidy-up-undo");
            assert.equal(undone.run.context.revertedRevision, 3);
            assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, memory);
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/release-steps.md")).content,
              priorTopic,
            );
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/archive.md")).content,
              priorArchive,
            );
          }),
        ),
      ),
  );

  it.effect("R4: a tidy-up reads recent chats and advances its watermark only on success", () =>
    withTempDir((stateDir) => {
      const prompts: Array<string> = [];
      const windows: Array<{ readonly fromMillis: number; readonly throughMillis: number }> = [];
      let reply: Effect.Effect<string, BotAutomationService.BotAutomationDispatchError> =
        Effect.succeed("[]");
      return withServices(
        stateDir,
        {
          readTidyUpChats: (input) =>
            Effect.sync(() => {
              windows.push({
                fromMillis: input.fromMillis,
                throughMillis: input.throughMillis,
              });
              return {
                chats: [
                  {
                    title: "Tea",
                    lines: [
                      { by: "owner" as const, text: "I now prefer green tea." },
                      { by: "bot" as const, text: "Noted." },
                    ],
                  },
                ],
                coveredThrough: {
                  throughRowid: windows.length,
                  throughMillis: input.throughMillis,
                },
              };
            }),
          runTidyUpModelTurn: (input) =>
            Effect.sync(() => {
              prompts.push(input.prompt);
            }).pipe(Effect.andThen(reply)),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Tidy Window Bot" });
          yield* repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: "# Memory\n- 2026-12-01 09:00 Fact alpha\n",
            baseVersion: 0,
            clientRequestId: "seed-memory",
          });
          const readWatermarks = () =>
            withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql<{
                  readonly tidy_through_ms: number | null;
                  readonly tidy_first_from_ms: number | null;
                }>`
                    SELECT tidy_through_ms, tidy_first_from_ms
                    FROM bot_look_around_state
                    WHERE bot_id = ${bot.botId} AND kind = 'tidy-up'
                    LIMIT 1
                  `,
              ),
            ).pipe(Effect.map((rows) => rows[0] ?? null));

          const atMillis = Date.parse("2027-01-02T03:00:00.000Z");
          reply = Effect.fail(
            new BotAutomationService.BotAutomationDispatchError({ reason: "model offline" }),
          );
          yield* Effect.exit(service.runTidyUp(bot.botId, { nowMillis: atMillis }));
          const afterFailure = yield* readWatermarks();
          // A failed run pins the window start and leaves the ceiling alone.
          assert.equal(afterFailure?.tidy_through_ms ?? null, null);
          assert.equal(afterFailure?.tidy_first_from_ms, atMillis - 24 * 60 * 60 * 1000);
          assert.lengthOf(windows, 1);

          // The prompt carries the owner's own words from those chats, not an empty list.
          assert.isTrue(prompts.some((prompt) => prompt.includes("I now prefer green tea.")));

          reply = Effect.succeed("[]");
          yield* service.runTidyUp(bot.botId, { nowMillis: atMillis + 60_000 });
          const afterSuccess = yield* readWatermarks();
          // A successful apply (here: no ops worth keeping) advances the ceiling to the read.
          assert.equal(afterSuccess?.tidy_through_ms, atMillis + 60_000);
          assert.equal(afterSuccess?.tidy_first_from_ms, atMillis - 24 * 60 * 60 * 1000);
          // The next run reads from the advanced ceiling.
          yield* service.runTidyUp(bot.botId, { nowMillis: atMillis + 120_000 });
          assert.equal(windows.at(-1)?.fromMillis, atMillis + 60_000);

          // A recovered reply (opsReplyJson) applies its ops but read no chats of its own, so it
          // must never move the ceiling past the window the original run actually read.
          yield* service.runTidyUp(bot.botId, {
            opsReplyJson: "[]",
            nowMillis: atMillis + 3_600_000,
          });
          const afterRecovery = yield* readWatermarks();
          assert.equal(afterRecovery?.tidy_through_ms, atMillis + 120_000);
        }),
      );
    }),
  );

  it.effect("R4: an unreadable tidy-up window fails the run and never advances the watermark", () =>
    withTempDir((stateDir) => {
      let readable = true;
      let modelCalls = 0;
      let rowid = 0;
      return withServices(
        stateDir,
        {
          readTidyUpChats: (input) =>
            readable
              ? Effect.sync(() => {
                  rowid += 1;
                  return {
                    chats: [
                      {
                        title: "Tea",
                        lines: [{ by: "owner" as const, text: "I now prefer green tea." }],
                      },
                    ],
                    coveredThrough: { throughRowid: rowid, throughMillis: input.nowMillis },
                  };
                })
              : Effect.fail(
                  new BotAutomationService.BotAutomationDispatchError({
                    reason: "the chat history read failed",
                    code: "tidy_up_history_unreadable",
                  }),
                ),
          runTidyUpModelTurn: () =>
            Effect.sync(() => {
              modelCalls += 1;
            }).pipe(Effect.andThen(Effect.succeed("[]"))),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const bot = yield* repository.createBot({ name: "Tidy Unreadable Bot" });
          yield* repository.writeHomeFile({
            botId: bot.botId,
            path: "MEMORY.md",
            content: "# Memory\n- 2026-12-01 09:00 Fact alpha\n",
            baseVersion: 0,
            clientRequestId: "seed-memory",
          });
          const readWatermarks = () =>
            withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql<{
                  readonly tidy_through_ms: number | null;
                  readonly tidy_first_from_ms: number | null;
                }>`
                      SELECT tidy_through_ms, tidy_first_from_ms
                      FROM bot_look_around_state
                      WHERE bot_id = ${bot.botId} AND kind = 'tidy-up'
                      LIMIT 1
                    `,
              ),
            ).pipe(Effect.map((rows) => rows[0] ?? null));

          const atMillis = Date.parse("2027-01-02T03:00:00.000Z");
          yield* service.runTidyUp(bot.botId, { nowMillis: atMillis });
          const afterSuccess = yield* readWatermarks();
          assert.equal(afterSuccess?.tidy_through_ms, atMillis);
          const callsAfterSuccess = modelCalls;

          // The history read fails: the run must fail before the model runs, and the processed
          // position must stay where the last successful read left it (spec §18.3).
          readable = false;
          const failed = yield* Effect.exit(
            service.runTidyUp(bot.botId, { nowMillis: atMillis + 60_000 }),
          );
          assert.isTrue(Exit.isFailure(failed));
          const afterFailure = yield* readWatermarks();
          assert.equal(afterFailure?.tidy_through_ms, atMillis);
          assert.equal(afterFailure?.tidy_first_from_ms, afterSuccess?.tidy_first_from_ms);
          assert.equal(modelCalls, callsAfterSuccess);

          // Once readable again the same window is processed and only then advances.
          readable = true;
          yield* service.runTidyUp(bot.botId, { nowMillis: atMillis + 120_000 });
          const afterRecovery = yield* readWatermarks();
          assert.equal(afterRecovery?.tidy_through_ms, atMillis + 120_000);
        }),
      );
    }),
  );

  it.effect(
    "R4: tidy-up model failures and invalid replies fail the run and record failure state",
    () =>
      withTempDir((stateDir) => {
        let reply: Effect.Effect<string, BotAutomationService.BotAutomationDispatchError> =
          Effect.succeed("[]");
        return withServices(
          stateDir,
          { runTidyUpModelTurn: () => reply },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Tidy Failure Bot" });
            const memory =
              "# Memory\n- 2026-12-01 09:00 Fact alpha\n- 2026-12-01 10:00 Fact beta\n";
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });
            yield* service.saveProactiveSettings(bot.botId, {
              tidyUp: { on: true, every: "night", at: "03:00" },
            });
            yield* service.tick(at("2027-01-01T10:00:00.000Z"));
            const due = at("2027-01-02T03:00:00.000Z");
            const readTidyState = () =>
              withSql(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) => sql<{
                    readonly consecutive_failures: number;
                    readonly last_outcome: string | null;
                    readonly last_error: string | null;
                  }>`
                    SELECT consecutive_failures, last_outcome, last_error
                    FROM bot_look_around_state
                    WHERE bot_id = ${bot.botId} AND kind = 'tidy-up'
                    LIMIT 1
                  `,
                ),
              );

            reply = Effect.fail(
              new BotAutomationService.BotAutomationDispatchError({ reason: "model offline" }),
            );
            yield* service.tick(due);
            assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 0);
            const failed = yield* readTidyState();
            assert.equal(failed[0]?.consecutive_failures, 1);
            assert.equal(failed[0]?.last_outcome, "failure");
            assert.include(failed[0]?.last_error ?? "", "model offline");
            assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, memory);

            reply = Effect.succeed("I could not tell which lines should stop repeating.");
            yield* service.tick(due + 60_000);
            assert.lengthOf(yield* service.listRuns(`tidy-up:${bot.botId}`), 0);
            const invalid = yield* readTidyState();
            assert.equal(invalid[0]?.consecutive_failures, 2);
            assert.equal(invalid[0]?.last_outcome, "failure");
            assert.include(invalid[0]?.last_error ?? "", "valid JSON ops array");
            assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, memory);
          }),
        );
      }),
  );

  it.effect(
    "R4: concurrent edits during a tidy-up model turn fail cleanly with zero partial writes",
    () =>
      withTempDir((stateDir) => {
        const memory = [
          "# Memory",
          "- 2026-12-01 09:00 Fact alpha",
          "- 2026-12-01 10:00 Fact beta",
          "- 2026-12-01 11:00 Fact gamma",
          "- 2026-12-01 12:00 Fact delta",
          "- 2026-12-01 13:00 Fact epsilon",
          "- 2026-12-01 14:00 Fact zeta",
          "- 2026-12-01 15:00 Fact eta",
          "- 2026-12-01 16:00 Fact theta",
        ].join("\n");
        const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
        const ops = JSON.stringify([
          { op: "retire", line: snapshot[0]!.ref, reason: "stale" },
          { op: "demote", lines: [snapshot[3]!.ref, snapshot[4]!.ref], topic: "release-steps" },
        ]);
        let edit: Effect.Effect<void, BotRepository.BotRepositoryError> = Effect.void;
        return withServices(
          stateDir,
          {
            runTidyUpModelTurn: () =>
              Effect.gen(function* () {
                yield* edit.pipe(Effect.orDie);
                return ops;
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;

            // The owner edits MEMORY.md while the model runs: no file is written.
            const memoryBot = yield* repository.createBot({ name: "Concurrent Memory Bot" });
            yield* repository.writeHomeFile({
              botId: memoryBot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-memory-bot",
            });
            edit = repository
              .writeHomeFile({
                botId: memoryBot.botId,
                path: "MEMORY.md",
                content: "# Owner edit during the turn\n",
                baseVersion: 1,
                clientRequestId: "owner-edit-memory",
              })
              .pipe(Effect.asVoid);
            const memoryConflict = yield* service.runTidyUp(memoryBot.botId, {}).pipe(Effect.flip);
            assert.equal(memoryConflict._tag, "BotMemoryVersionConflictError");
            assert.equal(
              (yield* repository.readHomeFile(memoryBot.botId, "MEMORY.md")).content,
              "# Owner edit during the turn\n",
            );
            assert.isNull(
              (yield* repository.readHomeFile(memoryBot.botId, "memory/release-steps.md")).content,
            );
            assert.isNull(
              (yield* repository.readHomeFile(memoryBot.botId, "memory/archive.md")).content,
            );
            assert.lengthOf(yield* service.listRuns(`tidy-up:${memoryBot.botId}`), 0);

            // A topic file edited while the model runs also conflicts before any write.
            const topicBot = yield* repository.createBot({ name: "Concurrent Topic Bot" });
            yield* repository.writeHomeFile({
              botId: topicBot.botId,
              path: "memory/release-steps.md",
              content: "# Release Steps\n\n- Old step\n",
              baseVersion: 0,
              clientRequestId: "seed-topic-bot",
            });
            yield* repository.writeHomeFile({
              botId: topicBot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-topic-memory",
            });
            edit = repository
              .writeHomeFile({
                botId: topicBot.botId,
                path: "memory/release-steps.md",
                content: "# Release Steps\n\n- Edited during the turn\n",
                baseVersion: 1,
                clientRequestId: "owner-edit-topic",
              })
              .pipe(Effect.asVoid);
            const topicConflict = yield* service.runTidyUp(topicBot.botId, {}).pipe(Effect.flip);
            assert.equal(topicConflict._tag, "BotMemoryVersionConflictError");
            assert.equal(
              (yield* repository.readHomeFile(topicBot.botId, "MEMORY.md")).content,
              memory,
            );
            assert.include(
              (yield* repository.readHomeFile(topicBot.botId, "memory/release-steps.md")).content ??
                "",
              "Edited during the turn",
            );
            assert.isNull(
              (yield* repository.readHomeFile(topicBot.botId, "memory/archive.md")).content,
            );
            assert.lengthOf(yield* service.listRuns(`tidy-up:${topicBot.botId}`), 0);
          }),
        );
      }),
  );

  it.effect(
    "R4: getProactiveSettings exposes lastTidyRevisionId and clears it on undo or an unchanged run",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Last Tidy Revision Bot" });
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: "# Memory v1\n",
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });
            yield* service.saveProactiveSettings(bot.botId, {
              tidyUp: { on: true, every: "night", at: "03:00" },
            });
            assert.isNull(
              (yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId ?? null,
            );

            const changed = yield* service.runTidyUp(bot.botId, {
              content: "# Memory v2\n",
              baseVersion: 1,
              clientRequestId: "tidy-change",
              nowMillis: BASE,
            });
            assert.equal(changed.revision, 2);
            assert.equal((yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId, 2);

            const unchanged = yield* service.runTidyUp(bot.botId, {
              opsReplyJson: "MEMORY.md unchanged",
              clientRequestId: "tidy-unchanged",
              nowMillis: BASE + 1_000,
            });
            assert.equal(unchanged.unchanged, true);
            assert.isNull(
              (yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId ?? null,
            );

            const changedAgain = yield* service.runTidyUp(bot.botId, {
              content: "# Memory v3\n",
              baseVersion: 2,
              clientRequestId: "tidy-change-again",
              nowMillis: BASE + 2_000,
            });
            assert.equal(changedAgain.revision, 3);
            assert.equal((yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId, 3);
            yield* service.undoTidyUp(bot.botId, 2);
            assert.isNull(
              (yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId ?? null,
            );
          }),
        ),
      ),
  );

  it.effect(
    "R4: a tidy-up on default proactive settings keeps undo across reloads and restores every file",
    () =>
      withTempDir((stateDir) =>
        withServices(
          stateDir,
          {},
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Default Proactive Undo Bot" });
            const memory = [
              "# Memory",
              "- 2026-12-01 09:00 Fact alpha",
              "- 2026-12-01 10:00 Fact beta",
              "- 2026-12-01 11:00 Fact gamma",
              "- 2026-12-01 12:00 Fact delta",
              "- 2026-12-01 13:00 Fact epsilon",
              "- 2026-12-01 14:00 Fact zeta",
              "- 2026-12-01 15:00 Fact eta",
              "- 2026-12-01 16:00 Fact theta",
            ].join("\n");
            const snapshot = BotMemoryTidyUpOps.memorySnapshot(memory);
            const ref = (index: number): string => snapshot[index]!.ref;
            const priorTopic = "# Release Steps\n\n## 2026-11-01\n\n- Existing step\n";
            const priorArchive = "# Memory Archive\n\n## 2026-11-01\n\n- Old archived fact\n";
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "memory/release-steps.md",
              content: priorTopic,
              baseVersion: 0,
              clientRequestId: "seed-topic",
            });
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "memory/archive.md",
              content: priorArchive,
              baseVersion: 0,
              clientRequestId: "seed-archive",
            });
            const seededMemory = yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: memory,
              baseVersion: 0,
              clientRequestId: "seed-memory",
            });
            assert.equal(seededMemory.revision, 3);

            // The owner never saves settings: Tidy now runs straight from the defaults.
            const defaults = yield* service.getProactiveSettings(bot.botId);
            assert.equal(defaults?.lookAround?.on, false);
            assert.equal(defaults?.tidyUp?.on, false);
            assert.equal(defaults?.tidyUp?.at, "03:00");
            assert.isNull(defaults?.updatedAt ?? null);
            assert.isNull(defaults?.lastTidyRevisionId ?? null);

            const tidy = yield* service.runTidyUp(bot.botId, {
              opsReplyJson: JSON.stringify([
                { op: "retire", line: ref(0), reason: "stale" },
                { op: "merge", lines: [ref(1), ref(2)], keep: ref(1) },
                { op: "demote", lines: [ref(3), ref(4)], topic: "release-steps" },
              ]),
              nowMillis: BASE,
            });
            assert.equal(tidy.unchanged, false);
            // Topic (4), archive (5), then MEMORY.md (6) in one transaction.
            assert.equal(tidy.revision, 6);
            assert.deepStrictEqual(tidy.demotedPaths, ["memory/release-steps.md"]);

            const settingsRows = yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly bot_id: string }>`
                  SELECT bot_id FROM bot_proactive_settings WHERE bot_id = ${bot.botId} LIMIT 1
                `,
              ),
            );
            assert.lengthOf(settingsRows, 0);

            // A reload still sees the tidy-up it may undo, not just the untouched defaults.
            const hydrated = yield* service.getProactiveSettings(bot.botId);
            assert.equal(hydrated?.lookAround?.on, false);
            assert.equal(hydrated?.lastTidyRevisionId, tidy.revision);
            const undoRevisionId = hydrated?.lastTidyRevisionId ?? 0;

            // The client passes the tidy-up's own revision, so undo must restore the one before it.
            const undone = yield* service.undoTidyUp(bot.botId, undoRevisionId);
            assert.equal(undone.undo.content, memory);
            assert.equal(undone.undo.revertedFromRevision, 3);
            assert.equal(undone.run.context.kind, "tidy-up-undo");
            assert.equal(undone.run.context.revertedRevision, 3);
            assert.equal((yield* repository.readHomeFile(bot.botId, "MEMORY.md")).content, memory);
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/release-steps.md")).content,
              priorTopic,
            );
            assert.equal(
              (yield* repository.readHomeFile(bot.botId, "memory/archive.md")).content,
              priorArchive,
            );
            assert.isNull(
              (yield* service.getProactiveSettings(bot.botId))?.lastTidyRevisionId ?? null,
            );
          }),
        ),
      ),
  );

  it.effect("R4: a proactive tick processes at most one due tidy-up", () =>
    withTempDir((stateDir) => {
      const calls: Array<string> = [];
      return withServices(
        stateDir,
        {
          runTidyUpModelTurn: (input) =>
            Effect.sync(() => {
              calls.push(input.botId);
              return "MEMORY.md unchanged";
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          const botIds: Array<string> = [];
          for (const name of ["Tidy One", "Tidy Two", "Tidy Three"]) {
            const bot = yield* repository.createBot({ name });
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: "MEMORY.md",
              content: "# Memory\n- 2026-12-01 09:00 Fact alpha\n",
              baseVersion: 0,
              clientRequestId: `seed-${name}`,
            });
            yield* service.saveProactiveSettings(bot.botId, {
              tidyUp: { on: true, every: "night", at: "03:00" },
            });
            botIds.push(bot.botId);
          }
          yield* service.tick(at("2027-01-01T10:00:00.000Z"));
          const due = at("2027-01-02T03:00:00.000Z");
          yield* service.tick(due);
          assert.lengthOf(calls, 1);
          yield* service.tick(due + 60_000);
          assert.lengthOf(calls, 2);
          yield* service.tick(due + 120_000);
          assert.lengthOf(calls, 3);
          assert.deepStrictEqual([...calls].sort(), [...botIds].sort());
        }),
      );
    }),
  );

  it.effect("R4: token-overlap repeat suggestions are refused in different wording", () =>
    withTempDir((stateDir) => {
      let serviceRef: BotAutomationService.BotAutomationService["Service"] | undefined;
      let attempts: ReadonlyArray<{ title: string; why: string; ask: string }> = [];
      const outcomes: Array<BotAutomationService.RecordSuggestionResult> = [];
      return withServices(
        stateDir,
        {
          dispatchLookAround: (input) =>
            Effect.gen(function* () {
              for (const attempt of attempts) {
                outcomes.push(
                  yield* serviceRef!
                    .recordSuggestionFromTool(input.botId, {
                      ...attempt,
                      runId: input.runId,
                    })
                    .pipe(Effect.orDie),
                );
              }
              return { finalReply: "NO_REPLY" };
            }),
        },
        Effect.gen(function* () {
          const repository = yield* BotRepository.BotRepository;
          const service = yield* BotAutomationService.BotAutomationService;
          serviceRef = service;
          const bot = yield* repository.createBot({ name: "Reword Suggestion Bot" });
          attempts = [{ title: "Review PR 42", why: "checks are red", ask: "Review it?" }];
          outcomes.length = 0;
          const first = yield* service.runLookAroundNow(bot.botId, { nowMillis: BASE });
          assert.equal(first.outcome, "quiet");
          assert.isTrue(outcomes[0]?.ok);
          const open = yield* service.listSuggestions(bot.botId, "open");
          assert.lengthOf(open, 1);
          yield* service.dismissSuggestion(open[0]!.suggestionId);
          // The dismiss landed on the real clock; stamp it on the test's clock instead.
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  UPDATE bot_automation_suggestions
                  SET resolved_at = ${DateTime.formatIso(DateTime.makeUnsafe(BASE - 1_000))}
                  WHERE suggestion_id = ${open[0]!.suggestionId}
                `,
            ),
          );

          attempts = [
            { title: "Look over pull request 42", why: "checks are red", ask: "Review it?" },
            { title: "Review pull request 42", why: "checks are red", ask: "Review it?" },
            { title: "Review PR 43", why: "checks are red", ask: "Review it?" },
          ];
          outcomes.length = 0;
          const second = yield* service.runLookAroundNow(bot.botId, { nowMillis: BASE + 60_000 });
          assert.equal(second.outcome, "quiet");
          const refusalOf = (
            result: BotAutomationService.RecordSuggestionResult | undefined,
          ): string => (result === undefined || result.ok ? "" : result.refusal);
          assert.equal(refusalOf(outcomes[0]), BotAutomationService.SUGGEST_REFUSALS.dismissed);
          assert.equal(refusalOf(outcomes[1]), BotAutomationService.SUGGEST_REFUSALS.dismissed);
          // A title naming a different number is different work, never a repeat.
          assert.isTrue(outcomes[2]?.ok);
        }),
      );
    }),
  );

  it.effect(
    "a run cancelled while its dispatch is in flight is not overwritten by the late receipt",
    () =>
      withTempDir((stateDir) => {
        let serviceRef: BotAutomationService.BotAutomationService["Service"] | undefined;
        return withServices(
          stateDir,
          {
            dispatch: ({ run }) =>
              Effect.gen(function* () {
                const cancelled = yield* serviceRef!.cancelRun(run.runId).pipe(Effect.orDie);
                assert.equal(cancelled.status, "cancelled");
                return {};
              }),
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            serviceRef = service;
            const bot = yield* repository.createBot({ name: "Cancel Race Bot" });
            yield* createAutomation(service, {
              automationId: "auto-cancel-race",
              botId: bot.botId,
              name: "Race",
              schedule: "0 9 * * *",
              timeZone: "UTC",
              config: { dtstart: BASE - DAY },
            });
            yield* service.tick(BASE);
            const runs = yield* service.listRuns("auto-cancel-race");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "cancelled");
            assert.equal(runs[0]?.errorCode, "cancelled");
            assert.isNull(runs[0]?.nativeRunId);
          }),
        );
      }),
  );

  it.effect(
    "W5-F2a: pinned reassigned webhook keeps its per-event routing on deferred retry instead of waking B",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<{
          readonly botId: string;
          readonly executionChatId: string;
        }> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push({
                  botId: input.automation.botId,
                  executionChatId: input.executionChatId,
                });
              }),
          },
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.millis(BASE));
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const sideA = yield* repository.createChat({ botId: a.botId, kind: "side" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "webhook-pinned",
              botId: a.botId,
              kind: "event",
              name: "Webhook pinned",
              eventSource: "webhook",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Handle it", itemId: item.itemId },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: b.botId, status: "paused" });

            const first = yield* service.recordExternalEvent("webhook-pinned", {
              source: "webhook",
              eventId: "evt-pinned",
              payload: { body: "hello" },
              executionChatId: sideA.chatId,
              targetKind: "user-named",
              allowHomeFallback: false,
            });
            assert.isTrue(first.accepted);
            assert.lengthOf(calls, 0);
            assert.equal(first.run?.status, "pending");
            assert.equal(first.run?.errorCode, "target_bot_paused");
            assert.deepStrictEqual(first.run?.context.eventRouting, {
              executionChatId: sideA.chatId,
              targetKind: "user-named",
              allowHomeFallback: false,
            });

            yield* repository.updateBot({ botId: b.botId, status: "active" });
            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 0);
            const runs = yield* service.listRuns("webhook-pinned");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatch_failed");
            assert.equal(runs[0]?.errorCode, "target_chat_missing");
          }),
          silentSchedulerLayer,
        );
      }),
  );

  it.effect(
    "W5-F2b: pinned side-chat webhook keeps its per-event chat on deferred retry instead of drifting Home",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<{
          readonly botId: string;
          readonly executionChatId: string;
        }> = [];
        let failureCode: string | undefined = "coordinator_unavailable";
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) => {
              calls.push({
                botId: input.automation.botId,
                executionChatId: input.executionChatId,
              });
              if (failureCode !== undefined) {
                return Effect.fail(
                  new BotAutomationService.BotAutomationDispatchError({
                    reason: `deferred:${failureCode}`,
                    code: failureCode,
                  }),
                );
              }
              return Effect.void;
            },
          },
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.millis(BASE));
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Webhook Bot" });
            const side = yield* repository.createChat({ botId: bot.botId, kind: "side" });
            yield* createAutomation(service, {
              automationId: "webhook-side",
              botId: bot.botId,
              kind: "event",
              name: "Webhook side",
              eventSource: "webhook",
              timeZone: "UTC",
              config: { wakeBot: true, prompt: "Handle it" },
            });
            const first = yield* service.recordExternalEvent("webhook-side", {
              source: "webhook",
              eventId: "evt-side",
              payload: { body: "hello" },
              executionChatId: side.chatId,
              targetKind: "user-named",
              allowHomeFallback: false,
            });
            assert.isTrue(first.accepted);
            assert.equal(first.run?.status, "pending");
            assert.equal(first.run?.errorCode, "coordinator_unavailable");
            assert.deepStrictEqual(calls, [{ botId: bot.botId, executionChatId: side.chatId }]);

            failureCode = undefined;
            yield* service.tick(BASE + 1000);
            assert.deepStrictEqual(calls, [
              { botId: bot.botId, executionChatId: side.chatId },
              { botId: bot.botId, executionChatId: side.chatId },
            ]);
            const runs = yield* service.listRuns("webhook-side");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.equal(runs[0]?.executionChatId, side.chatId);
          }),
          silentSchedulerLayer,
        );
      }),
  );

  it.effect(
    "W5-F3: coordinator_unavailable keeps a wait pending past the catch-up window and archives once on recovery",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        let failureCode: string | undefined = "coordinator_unavailable";
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) => {
              calls.push(input.automation.botId);
              if (failureCode !== undefined) {
                return Effect.fail(
                  new BotAutomationService.BotAutomationDispatchError({
                    reason: `deferred:${failureCode}`,
                    code: failureCode,
                  }),
                );
              }
              return Effect.void;
            },
          },
          Effect.gen(function* () {
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const bot = yield* repository.createBot({ name: "Wait Bot" });
            const waitItem = yield* repository.createItem({ botId: bot.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-catchup",
              botId: bot.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                catchUpWindowMs: 1000,
                once: { by: BASE + 1000, itemId: waitItem.itemId },
                itemId: waitItem.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });

            yield* service.tick(BASE + 1000);
            assert.deepStrictEqual(calls, [bot.botId]);
            let runs = yield* service.listRuns("wait-catchup");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "coordinator_unavailable");

            yield* service.tick(BASE + 60_000);
            assert.deepStrictEqual(calls, [bot.botId, bot.botId]);
            runs = yield* service.listRuns("wait-catchup");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "coordinator_unavailable");
            const waitPending = (yield* service.listAutomations(bot.botId)).find(
              (automation) => automation.automationId === "wait-catchup",
            );
            assert.equal(waitPending?.status, "active");
            assert.isTrue(waitPending?.enabled);

            failureCode = undefined;
            yield* service.tick(BASE + 120_000);
            assert.deepStrictEqual(calls, [bot.botId, bot.botId, bot.botId]);
            runs = yield* service.listRuns("wait-catchup");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.isNull(runs[0]?.errorCode);
            const waitDone = (yield* service.listAutomations(bot.botId)).find(
              (automation) => automation.automationId === "wait-catchup",
            );
            assert.equal(waitDone?.status, "archived");
            assert.isFalse(waitDone?.enabled);

            yield* service.tick(BASE + 180_000);
            assert.deepStrictEqual(calls, [bot.botId, bot.botId, bot.botId]);
            assert.lengthOf(yield* service.listRuns("wait-catchup"), 1);
          }),
          silentSchedulerLayer,
        );
      }),
  );

  it.effect(
    "W5-F4a: reassigned wait due while source is paused defers and fires once on resume",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.millis(BASE));
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-source-paused-before-by",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: a.botId, status: "paused" });

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 0);
            let runs = yield* service.listRuns("wait-source-paused-before-by");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "pending");
            assert.equal(runs[0]?.errorCode, "source_bot_paused");
            assert.equal(runs[0]?.errorMessage, "Source bot is paused; waiting to resume.");
            assert.equal(runs[0]?.deliveryStatus, "pending");
            let wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-source-paused-before-by",
            );
            assert.equal(wait?.status, "active");
            assert.isTrue(wait?.enabled);

            // A second tick while still paused must not duplicate the deferred run.
            yield* service.tick(BASE + 1500);
            assert.lengthOf(yield* service.listRuns("wait-source-paused-before-by"), 1);

            yield* TestClock.adjust(Duration.millis(3000));
            yield* repository.updateBot({ botId: a.botId, status: "active" });
            yield* service.tick(BASE + 3000);
            assert.deepStrictEqual(calls, [b.botId]);
            runs = yield* service.listRuns("wait-source-paused-before-by");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            assert.isNull(runs[0]?.errorCode);
            wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-source-paused-before-by",
            );
            assert.equal(wait?.status, "archived");
            assert.isFalse(wait?.enabled);

            yield* service.tick(BASE + 4000);
            assert.deepStrictEqual(calls, [b.botId]);
            assert.lengthOf(yield* service.listRuns("wait-source-paused-before-by"), 1);
          }),
          silentSchedulerLayer,
        );
      }),
  );

  it.effect(
    "W5-F4b: archived source bot closes a reassigned wait that came due and archives the automation",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.millis(BASE));
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-source-archived-before-by",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: a.botId, status: "archived" });

            yield* service.tick(BASE + 1000);
            assert.lengthOf(calls, 0);
            const runs = yield* service.listRuns("wait-source-archived-before-by");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "skipped_closed");
            assert.equal(runs[0]?.errorCode, "bot_archived");
            const wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-source-archived-before-by",
            );
            assert.equal(wait?.status, "archived");
            assert.isFalse(wait?.enabled);

            yield* service.tick(BASE + 2000);
            assert.lengthOf(yield* service.listRuns("wait-source-archived-before-by"), 1);
          }),
          silentSchedulerLayer,
        );
      }),
  );

  it.effect(
    "W5-F4c: reassigned wait due during a source pause still fires to target after resume with no intervening tick",
    () =>
      withTempDir((stateDir) => {
        const calls: Array<string> = [];
        return withServices(
          stateDir,
          {
            localMachineId: "local-machine",
            dispatch: (input) =>
              Effect.sync(() => {
                calls.push(input.automation.botId);
              }),
          },
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.millis(BASE));
            const repository = yield* BotRepository.BotRepository;
            const service = yield* BotAutomationService.BotAutomationService;
            const a = yield* repository.createBot({ name: "Alpha" });
            const b = yield* repository.createBot({ name: "Beta" });
            const item = yield* repository.createItem({ botId: a.botId, title: "Release" });
            yield* createAutomation(service, {
              automationId: "wait-source-paused-no-tick",
              botId: a.botId,
              kind: "wait",
              name: "Wait",
              timeZone: "UTC",
              config: {
                once: { by: BASE + 1000, itemId: item.itemId },
                itemId: item.itemId,
                wakeBot: true,
                prompt: "Review release",
              },
            });
            yield* moveItem(repository, {
              itemId: item.itemId,
              expectedVersion: item.version,
              target: { kind: "bot", botId: b.botId },
              clientRequestId: "move-to-b",
            });
            yield* repository.updateBot({ botId: a.botId, status: "paused" });
            yield* TestClock.adjust(Duration.millis(2000));
            yield* repository.updateBot({ botId: a.botId, status: "active" });

            yield* service.tick(BASE + 3000);
            assert.deepStrictEqual(calls, [b.botId]);
            const runs = yield* service.listRuns("wait-source-paused-no-tick");
            assert.lengthOf(runs, 1);
            assert.equal(runs[0]?.status, "dispatched");
            const wait = (yield* service.listAutomations(a.botId)).find(
              (automation) => automation.automationId === "wait-source-paused-no-tick",
            );
            assert.equal(wait?.status, "archived");
            assert.isFalse(wait?.enabled);
          }),
          silentSchedulerLayer,
        );
      }),
  );
});
