import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type {
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AgentPullRequestEnds from "../../orchestration-v2/AgentPullRequestEnds.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../../orchestration-v2/PullRequestWatchReactor.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotUpstreamHooks from "../runtime/BotUpstreamHooks.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotPrWatchBridgeModule from "./BotPrWatchBridge.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-pr-bridge-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const bridgeLayer = (stateDir: string) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  return BotPrWatchBridgeModule.layer.pipe(Layer.provideMerge(repository));
};

/** The bridge plus thread control, so a test can release a bot's resources and read the ledger. */
const bridgeWithControlLayer = (stateDir: string) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const control = ThreadControlStore.layer.pipe(Layer.provideMerge(database));
  return Layer.mergeAll(
    BotPrWatchBridgeModule.layer.pipe(Layer.provideMerge(repository)),
    repository,
    control,
  );
};

const environmentIdForRelease = EnvironmentId.make("environment:pr-watch-release");

const withBridge = <A, E>(
  stateDir: string,
  use: Effect.Effect<
    A,
    E,
    | BotPrWatchBridgeModule.BotPrWatchBridge
    | BotRepository.BotRepository
    | BotPersistence.BotDatabase
  >,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(bridgeLayer(stateDir)));

const setupItem = Effect.fnUntraced(function* (name: string) {
  const repository = yield* BotRepository.BotRepository;
  const bot = yield* repository.createBot({ name });
  const item = yield* repository.createItem({
    botId: bot.botId,
    title: `${name} PR`,
  });
  return { bot, item };
});

describe("BotPrWatchBridge", () => {
  it.effect(
    "dedupes the same (prKey, headSha, eventKind) across t3_watch, webhook and poll sources",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Dedup Bot");

            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#1",
              headSha: "sha-alpha",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            assert.equal(registration.status, "active");
            assert.equal(registration.headSha, "sha-alpha");

            const wait = yield* repository.getWait(registration.waitId);
            assert.equal(wait.kind, "external_ci");
            assert.equal(wait.status, "active");
            assert.equal(wait.itemId, item.itemId);
            assert.equal(wait.dueAt, "2027-01-01T12:00:00.000Z");

            const passiveItem = yield* repository.getItem(item.itemId);
            assert.equal(passiveItem.status, "waiting");
            assert.notEqual(passiveItem.status, "needs_you");

            const links = yield* repository.listItemLinks(item.itemId);
            assert.deepEqual(
              links.map((link) => ({ kind: link.kind, ref: link.ref })),
              [{ kind: "pr", ref: "github.com/owner/repo#1" }],
            );

            const fromWatch = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#1",
              headSha: "sha-alpha",
              eventKind: "ci_failed",
              source: "t3_watch",
              detail: { check: "unit" },
            });
            assert.isTrue(fromWatch.delivered);
            assert.isFalse(fromWatch.duplicate);
            assert.equal(fromWatch.outcome, "worker_retry");
            assert.isFalse(fromWatch.needsOwnerAction);
            assert.isTrue(fromWatch.wakeBot);
            assert.isTrue(fromWatch.actionable);

            const ciFailureItem = yield* repository.getItem(item.itemId);
            assert.equal(ciFailureItem.status, "waiting");
            assert.notEqual(ciFailureItem.status, "needs_you");

            for (const source of ["webhook", "poll", "t3_watch"] as const) {
              const duplicate = yield* bridge.ingestPrEvent({
                botId: bot.botId,
                prKey: "owner/repo#1",
                headSha: "sha-alpha",
                eventKind: "ci_failed",
                source,
              });
              assert.isFalse(duplicate.delivered);
              assert.isTrue(duplicate.duplicate);
              assert.isFalse(duplicate.wakeBot);
              assert.equal(duplicate.reason, "duplicate_delivery");
            }

            // A different event kind on the same commit is a distinct ledger entry.
            const otherKind = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#1",
              headSha: "sha-alpha",
              eventKind: "ci_passed",
              source: "webhook",
            });
            assert.isTrue(otherKind.delivered);
            assert.isFalse(otherKind.duplicate);

            const deliveries = yield* bridge.listDeliveries({ botId: bot.botId });
            assert.lengthOf(deliveries, 2);
            assert.equal(
              deliveries.filter((delivery) => delivery.eventKind === "ci_failed").length,
              1,
            );
          }),
        ),
      ),
  );

  it.effect(
    "rearmAfterFix accepts fresh events on the new head SHA and rejects late stale-SHA events",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Rearm Bot");

            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#2",
              headSha: "sha-old",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });

            const failedOld = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-old",
              eventKind: "ci_failed",
              source: "t3_watch",
            });
            assert.isTrue(failedOld.delivered);

            const rearmed = yield* bridge.rearmAfterFix({
              watchId: registration.watchId,
              newHeadSha: "sha-new",
              deadlineAt: "2027-01-01T14:00:00.000Z",
            });
            assert.equal(rearmed.headSha, "sha-new");
            assert.equal(rearmed.previousHeadSha, "sha-old");
            assert.equal(rearmed.status, "active");
            assert.equal(rearmed.endReason, null);
            assert.isNull(rearmed.endedAt);
            assert.equal(rearmed.wait.dueAt, "2027-01-01T14:00:00.000Z");
            assert.equal(rearmed.wait.metadata.headSha, "sha-new");
            assert.isTrue(rearmed.wait.metadata.passive);

            const fresh = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-new",
              eventKind: "ci_failed",
              source: "webhook",
            });
            assert.isTrue(fresh.delivered);
            assert.isFalse(fresh.duplicate);
            assert.equal(fresh.watchId, registration.watchId);

            const duplicateFresh = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-new",
              eventKind: "ci_failed",
              source: "poll",
            });
            assert.isFalse(duplicateFresh.delivered);
            assert.isTrue(duplicateFresh.duplicate);

            // A late event on the old commit that was never delivered is still stale.
            const lateStale = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-old",
              eventKind: "changes_requested",
              source: "webhook",
            });
            assert.isFalse(lateStale.delivered);
            assert.isFalse(lateStale.duplicate);
            assert.isTrue(lateStale.stale);
            assert.equal(lateStale.reason, "stale_head_sha");
            assert.isFalse(lateStale.wakeBot);

            // The old commit's previously delivered event remains suppressed by the ledger.
            const lateDuplicate = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-old",
              eventKind: "ci_failed",
              source: "webhook",
            });
            assert.isFalse(lateDuplicate.delivered);
            assert.isTrue(lateDuplicate.duplicate);

            const review = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#2",
              headSha: "sha-new",
              eventKind: "approved",
              source: "t3_watch",
            });
            assert.isTrue(review.delivered);
            assert.equal(review.outcome, "merge_approval");
            assert.isTrue(review.needsOwnerAction);
            const ownerItem = yield* repository.getItem(item.itemId);
            assert.equal(ownerItem.status, "needs_you");
          }),
        ),
      ),
  );

  it.effect(
    "keeps ci_pending as a passive external wait, resolves on merged/closed, and expires due watches",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Outcome Bot");

            const mergedWatch = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });

            const pending = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              eventKind: "ci_pending",
              source: "t3_watch",
            });
            assert.isTrue(pending.delivered);
            assert.equal(pending.outcome, "passive_wait");
            assert.isFalse(pending.needsOwnerAction);
            assert.isFalse(pending.actionable);
            assert.isFalse(pending.wakeBot);
            assert.equal(pending.waitStatus, "active");
            const waitingItem = yield* repository.getItem(item.itemId);
            assert.equal(waitingItem.status, "waiting");
            const waiting = yield* repository.getWait(mergedWatch.waitId);
            assert.equal(waiting.kind, "external_ci");
            assert.equal(waiting.status, "active");
            assert.equal(waiting.metadata.eventKind, "ci_pending");
            assert.isFalse(waiting.metadata.needsOwnerAction);

            const failed = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              eventKind: "ci_failed",
              source: "webhook",
            });
            assert.equal(failed.outcome, "worker_retry");
            assert.isFalse(failed.needsOwnerAction);

            const approval = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              eventKind: "approved",
              source: "webhook",
            });
            assert.equal(approval.outcome, "merge_approval");
            assert.isTrue(approval.needsOwnerAction);
            assert.notEqual((yield* repository.getItem(item.itemId)).status, "waiting");

            const merged = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              eventKind: "merged",
              source: "webhook",
            });
            assert.isTrue(merged.delivered);
            assert.equal(merged.watchStatus, "merged");
            assert.equal(merged.waitStatus, "resolved");
            const mergedWatchRecord = yield* bridge.getWatch(mergedWatch.watchId);
            assert.equal(mergedWatchRecord?.status, "merged");
            assert.equal(mergedWatchRecord?.endReason, "pr_merged");
            assert.equal(mergedWatchRecord?.itemId, item.itemId);
            assert.isNotNull(mergedWatchRecord?.endedAt);
            const resolvedWait = yield* repository.getWait(mergedWatch.waitId);
            assert.equal(resolvedWait.status, "resolved");
            assert.equal(resolvedWait.resolution, "pr_merged");
            assert.equal(resolvedWait.itemId, item.itemId);

            const duplicateMerged = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#3",
              headSha: "sha-merge",
              eventKind: "merged",
              source: "poll",
            });
            assert.isFalse(duplicateMerged.delivered);
            assert.isTrue(duplicateMerged.duplicate);

            const closedItem = yield* repository.createItem({
              botId: bot.botId,
              title: "Closed PR",
            });
            const closedWatch = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: closedItem.itemId,
              prKey: "owner/repo#4",
              headSha: "sha-close",
              source: "webhook",
            });
            const closed = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#4",
              headSha: "sha-close",
              eventKind: "closed",
              source: "webhook",
            });
            assert.isTrue(closed.delivered);
            assert.equal(closed.watchStatus, "closed");
            assert.equal(closed.waitStatus, "resolved");
            const closedWatchRecord = yield* bridge.getWatch(closedWatch.watchId);
            assert.equal(closedWatchRecord?.endReason, "pr_closed");
            const closedWait = yield* repository.getWait(closedWatch.waitId);
            assert.equal(closedWait.status, "resolved");
            assert.equal(closedWait.resolution, "pr_closed");

            const expiringItem = yield* repository.createItem({
              botId: bot.botId,
              title: "Expiring PR",
            });
            const expiringWatch = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: expiringItem.itemId,
              prKey: "owner/repo#5",
              headSha: "sha-expire",
              deadlineAt: "2027-01-01T11:00:00.000Z",
              source: "poll",
            });
            const futureItem = yield* repository.createItem({
              botId: bot.botId,
              title: "Future PR",
            });
            const futureWatch = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: futureItem.itemId,
              prKey: "owner/repo#6",
              headSha: "sha-future",
              deadlineAt: "2027-01-01T13:00:00.000Z",
              source: "poll",
            });

            const expired = yield* bridge.expireDueWatches("2027-01-01T11:30:00.000Z");
            assert.lengthOf(expired, 1);
            const expiredRecord = expired[0];
            assert.equal(expiredRecord?.watchId, expiringWatch.watchId);
            assert.equal(expiredRecord?.status, "expired");
            assert.equal(expiredRecord?.endReason, "deadline_expired");
            assert.equal(expiredRecord?.endedAt, "2027-01-01T11:30:00.000Z");
            assert.equal(expiredRecord?.itemId, expiringItem.itemId);
            const expiredWait = yield* repository.getWait(expiringWatch.waitId);
            assert.equal(expiredWait.status, "expired");
            assert.equal(expiredWait.resolution, "deadline_expired");
            assert.equal(expiredWait.itemId, expiringItem.itemId);

            const futureRecord = yield* bridge.getWatch(futureWatch.watchId);
            assert.equal(futureRecord?.status, "active");
            const comments = yield* repository.listItemComments(expiringItem.itemId);
            assert.isTrue(
              comments.some(
                (comment) =>
                  comment.authorKind === "system" &&
                  comment.body.includes("watch deadline expired"),
              ),
            );

            const active = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.deepEqual(
              active.map((watch) => watch.watchId),
              [futureWatch.watchId],
            );
          }),
        ),
      ),
  );

  it.effect("keeps a still-valid PR watch after the bot's resources are released", () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        let watchId = "";
        let waitId = "";
        let itemId = "";
        yield* Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const control = yield* ThreadControlStore.ThreadControlStore;
          const { bot, item } = yield* setupItem("Released Bot");
          itemId = item.itemId;
          const workerThread = ThreadId.make("thread:released-worker");
          yield* control.bindToBot(
            environmentIdForRelease,
            workerThread,
            bot.botId,
            "binding-1",
            0,
          );
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#9",
            headSha: "sha-released",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          watchId = registration.watchId;
          waitId = registration.waitId;

          // Releasing the bot's execution resources (a takeover revokes session bindings and
          // cancels bot commands) must leave the PR observation itself intact.
          yield* control.takeOverByUser(environmentIdForRelease, workerThread);
          const releaseAll = control.releaseAllForBot;
          assert.isDefined(releaseAll);
          if (releaseAll === undefined) return;
          const released = yield* releaseAll(bot.botId);
          assert.equal(released.releasedThreads, 1);

          const watch = yield* bridge.getWatch(watchId);
          assert.equal(watch?.status, "active");
          assert.equal(watch?.headSha, "sha-released");
          const repository = yield* BotRepository.BotRepository;
          const wait = yield* repository.getWait(waitId);
          assert.equal(wait.status, "active");
          assert.equal(wait.itemId, itemId);
          const links = yield* repository.listItemLinks(itemId);
          assert.deepEqual(
            links.map((link) => link.kind),
            ["pr"],
          );
        }).pipe(Effect.provide(bridgeWithControlLayer(stateDir)));
      }),
    ),
  );

  it.effect("reopening bots.sqlite preserves watches and the delivery dedup ledger", () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        let watchId = "";
        yield* withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const { bot, item } = yield* setupItem("Reopen Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#7",
              headSha: "sha-reopen",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            watchId = registration.watchId;
            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#7",
              headSha: "sha-reopen",
              eventKind: "ci_failed",
              source: "t3_watch",
            });
            assert.isTrue(delivered.delivered);
          }),
        );

        yield* withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const persisted = yield* bridge.getWatch(watchId);
            assert.equal(persisted?.status, "active");
            assert.equal(persisted?.headSha, "sha-reopen");
            assert.equal(persisted?.prKey, "github.com/owner/repo#7");
            assert.equal(persisted?.deadlineAt, "2027-01-01T12:00:00.000Z");
            const watches = yield* bridge.listWatches({ status: "active" });
            assert.lengthOf(watches, 1);
            const deliveries = yield* bridge.listDeliveries();
            assert.lengthOf(deliveries, 1);
            assert.equal(deliveries[0]?.eventKind, "ci_failed");
            assert.equal(deliveries[0]?.source, "t3_watch");
            const wait = yield* repository.getWait(persisted!.waitId);
            assert.equal(wait.kind, "external_ci");
            assert.equal(wait.status, "active");
            assert.equal(wait.itemId, persisted!.itemId);

            const duplicate = yield* bridge.ingestPrEvent({
              botId: persisted!.botId,
              prKey: "owner/repo#7",
              headSha: "sha-reopen",
              eventKind: "ci_failed",
              source: "webhook",
            });
            assert.isFalse(duplicate.delivered);
            assert.isTrue(duplicate.duplicate);
            assert.equal((yield* bridge.listDeliveries()).length, 1);
          }),
        );
      }),
    ),
  );
  it.effect(
    "a watch rebuilt from its surviving wait keeps waking the bot after a machine switch",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const database = yield* BotPersistence.BotDatabase;
            const { bot, item } = yield* setupItem("Switch Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#11",
              headSha: "sha-switch",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });

            // A machine switch carries open waits and leaves the machine-local watch table behind:
            // the target database has the wait and the item, but no watch row pointing at them.
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`DELETE FROM bot_pr_watches WHERE bot_id = ${bot.botId}`,
              ),
            );
            assert.lengthOf(yield* bridge.listWatches({ botId: bot.botId, status: "active" }), 0);

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            assert.equal(recovered[0]?.watchId, registration.watchId);
            assert.equal(recovered[0]?.headSha, "sha-switch");
            assert.equal(recovered[0]?.waitId, registration.waitId);
            assert.equal(recovered[0]?.deadlineAt, "2027-01-01T12:00:00.000Z");

            // Recovery is idempotent: a tick that runs twice must not grow a second watch.
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            assert.lengthOf(yield* bridge.listWatches({ botId: bot.botId, status: "active" }), 1);

            // The rebuilt watch wakes the bot on the very commit it was watching.
            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-switch",
              eventKind: "ci_failed",
              source: "t3_watch",
            });
            assert.isTrue(delivered.delivered);
            assert.equal(delivered.watchId, registration.watchId);
          }),
        ),
      ),
  );
  it.effect(
    "a watch that returns from a switch reconciles an old active row when the surviving wait moved to a new head",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Round Trip Watch Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#11",
              headSha: "sha-old",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });

            // A→B: B recovered the watch from the transferred wait and re-armed it on a new head.
            // B→A: the transferred wait now carries the new head while A still holds its old
            // active watch row for the same PR.
            yield* repository.upsertWait({
              waitId: registration.waitId,
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#11 at sha-new",
              status: "active",
              dueAt: "2027-01-01T14:00:00.000Z",
              metadata: {
                watchId: registration.watchId,
                prKey: "owner/repo#11",
                headSha: "sha-new",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            const active = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.lengthOf(active, 1);
            assert.equal(active[0]?.watchId, registration.watchId);
            assert.equal(active[0]?.headSha, "sha-new");
            assert.equal(active[0]?.waitId, registration.waitId);
            assert.equal(active[0]?.deadlineAt, "2027-01-01T14:00:00.000Z");

            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#11",
              headSha: "sha-new",
              eventKind: "ci_failed",
              source: "t3_watch",
            });
            assert.isTrue(delivered.delivered);
            assert.equal(delivered.reason, null);
            assert.equal(delivered.watchId, registration.watchId);
          }),
        ),
      ),
  );
  it.effect(
    "two items watching one PR recover independently after a machine switch without flipping",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const database = yield* BotPersistence.BotDatabase;
            const bot = yield* repository.createBot({ name: "Two Item Watch Bot" });
            const itemA = yield* repository.createItem({ botId: bot.botId, title: "Item A" });
            const itemB = yield* repository.createItem({ botId: bot.botId, title: "Item B" });
            const registrationA = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: itemA.itemId,
              prKey: "owner/repo#31",
              headSha: "sha-item-a",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            const registrationB = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: itemB.itemId,
              prKey: "owner/repo#31",
              headSha: "sha-item-b",
              deadlineAt: "2027-01-01T14:00:00.000Z",
              source: "webhook",
            });

            // A machine switch keeps the waits and items but not the machine-local watch table.
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`DELETE FROM bot_pr_watches WHERE bot_id = ${bot.botId}`,
              ),
            );
            yield* TestClock.adjust("5 minutes");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 2);
            const active = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.lengthOf(active, 2);
            const byItem = new Map(active.map((watch) => [watch.itemId, watch]));
            const watchA = byItem.get(itemA.itemId);
            const watchB = byItem.get(itemB.itemId);
            assert.equal(watchA?.watchId, registrationA.watchId);
            assert.equal(watchA?.waitId, registrationA.waitId);
            assert.equal(watchA?.headSha, "sha-item-a");
            assert.equal(watchA?.deadlineAt, "2027-01-01T12:00:00.000Z");
            assert.equal(watchB?.watchId, registrationB.watchId);
            assert.equal(watchB?.waitId, registrationB.waitId);
            assert.equal(watchB?.headSha, "sha-item-b");
            assert.equal(watchB?.deadlineAt, "2027-01-01T14:00:00.000Z");
            assert.equal(watchB?.source, "webhook");

            const activityA = (yield* repository.getItem(itemA.itemId)).lastActivityAt;
            const activityB = (yield* repository.getItem(itemB.itemId)).lastActivityAt;
            yield* TestClock.adjust("5 minutes");

            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            const activeAgain = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.deepEqual(activeAgain, active);
            assert.equal((yield* repository.getItem(itemA.itemId)).lastActivityAt, activityA);
            assert.equal((yield* repository.getItem(itemB.itemId)).lastActivityAt, activityB);
          }),
        ),
      ),
  );
  it.effect(
    "two active waits for one item recover only the newest and resolve the superseded wait",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Superseded Wait Bot");
            const prKey = "owner/repo#32";
            yield* repository.upsertWait({
              waitId: "wait-old",
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "old wait",
              status: "active",
              dueAt: "2027-01-01T12:00:00.000Z",
              metadata: {
                watchId: "watch-old",
                prKey,
                headSha: "sha-old",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });
            yield* TestClock.adjust("1 minute");
            yield* repository.upsertWait({
              waitId: "wait-new",
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "new wait",
              status: "active",
              dueAt: "2027-01-01T14:00:00.000Z",
              metadata: {
                watchId: "watch-new",
                prKey,
                headSha: "sha-new",
                source: "poll",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });
            yield* TestClock.adjust("1 minute");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            const active = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.lengthOf(active, 1);
            assert.equal(active[0]?.watchId, "watch-new");
            assert.equal(active[0]?.waitId, "wait-new");
            assert.equal(active[0]?.headSha, "sha-new");
            assert.equal(active[0]?.deadlineAt, "2027-01-01T14:00:00.000Z");
            assert.equal(active[0]?.source, "poll");
            assert.equal((yield* repository.getWait("wait-new")).status, "active");
            const superseded = yield* repository.getWait("wait-old");
            assert.equal(superseded.status, "resolved");
            assert.equal(superseded.resolution, "superseded by recovered wait");

            const activity = (yield* repository.getItem(item.itemId)).lastActivityAt;
            yield* TestClock.adjust("5 minutes");
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            assert.deepEqual(
              yield* bridge.listWatches({ botId: bot.botId, status: "active" }),
              active,
            );
            assert.equal((yield* repository.getItem(item.itemId)).lastActivityAt, activity);
          }),
        ),
      ),
  );
  it.effect(
    "recovering a wait whose deadline changed syncs the existing watch deadline in place",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Deadline Sync Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#33",
              headSha: "sha-deadline",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            yield* repository.upsertWait({
              waitId: registration.waitId,
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#33 at sha-deadline",
              status: "active",
              dueAt: "2027-01-01T18:00:00.000Z",
              metadata: {
                watchId: registration.watchId,
                prKey: "owner/repo#33",
                headSha: "sha-deadline",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });
            yield* TestClock.adjust("5 minutes");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            const active = yield* bridge.listWatches({ botId: bot.botId, status: "active" });
            assert.lengthOf(active, 1);
            assert.equal(active[0]?.watchId, registration.watchId);
            assert.equal(active[0]?.headSha, "sha-deadline");
            assert.equal(active[0]?.deadlineAt, "2027-01-01T18:00:00.000Z");

            const activity = (yield* repository.getItem(item.itemId)).lastActivityAt;
            yield* TestClock.adjust("5 minutes");
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            assert.deepEqual(
              yield* bridge.listWatches({ botId: bot.botId, status: "active" }),
              active,
            );
            assert.equal((yield* repository.getItem(item.itemId)).lastActivityAt, activity);
          }),
        ),
      ),
  );
  it.effect(
    "recovering a wait whose source changed does not pull a needs_you item back to waiting",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Source Drift Owner Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#34",
              headSha: "sha-source-owner",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#34",
              headSha: "sha-source-owner",
              eventKind: "approved",
              source: "webhook",
            });
            assert.isTrue(delivered.delivered);
            const ownerItem = yield* repository.getItem(item.itemId);
            assert.equal(ownerItem.status, "needs_you");
            assert.equal((yield* bridge.getWatch(registration.watchId))?.source, "t3_watch");
            const activity = ownerItem.lastActivityAt;
            yield* TestClock.adjust("5 minutes");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            assert.equal(recovered[0]?.source, "webhook");
            assert.equal(recovered[0]?.headSha, "sha-source-owner");
            assert.equal((yield* bridge.getWatch(registration.watchId))?.source, "webhook");
            const afterRecovery = yield* repository.getItem(item.itemId);
            assert.equal(afterRecovery.status, "needs_you");
            assert.equal(afterRecovery.lastActivityAt, activity);

            yield* TestClock.adjust("5 minutes");
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            const afterSecondTick = yield* repository.getItem(item.itemId);
            assert.equal(afterSecondTick.status, "needs_you");
            assert.equal(afterSecondTick.lastActivityAt, activity);
          }),
        ),
      ),
  );
  it.effect(
    "recovering a wait whose deadline changed does not pull a needs_you item back to waiting",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Deadline Drift Owner Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#35",
              headSha: "sha-deadline-owner",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#35",
              headSha: "sha-deadline-owner",
              eventKind: "changes_requested",
              source: "t3_watch",
            });
            assert.isTrue(delivered.delivered);
            yield* repository.upsertWait({
              waitId: registration.waitId,
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#35 at sha-deadline-owner",
              status: "active",
              dueAt: "2027-01-01T18:00:00.000Z",
              metadata: {
                watchId: registration.watchId,
                prKey: "owner/repo#35",
                headSha: "sha-deadline-owner",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: true,
                eventKind: "changes_requested",
                outcome: "owner_decision",
              },
            });
            const ownerItem = yield* repository.getItem(item.itemId);
            assert.equal(ownerItem.status, "needs_you");
            const activity = ownerItem.lastActivityAt;
            yield* TestClock.adjust("5 minutes");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            assert.equal(recovered[0]?.deadlineAt, "2027-01-01T18:00:00.000Z");
            const afterRecovery = yield* repository.getItem(item.itemId);
            assert.equal(afterRecovery.status, "needs_you");
            assert.equal(afterRecovery.lastActivityAt, activity);

            yield* TestClock.adjust("5 minutes");
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            const afterSecondTick = yield* repository.getItem(item.itemId);
            assert.equal(afterSecondTick.status, "needs_you");
            assert.equal(afterSecondTick.lastActivityAt, activity);
          }),
        ),
      ),
  );
  it.effect("recovering a wait whose head moved keeps a needs_you item status", () =>
    withTempDir((stateDir) =>
      withBridge(
        stateDir,
        Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const repository = yield* BotRepository.BotRepository;
          const { bot, item } = yield* setupItem("Head Drift Owner Bot");
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#36",
            headSha: "sha-old-owner",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const delivered = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#36",
            headSha: "sha-old-owner",
            eventKind: "approved",
            source: "t3_watch",
          });
          assert.isTrue(delivered.delivered);
          assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
          yield* repository.upsertWait({
            waitId: registration.waitId,
            botId: bot.botId,
            itemId: item.itemId,
            kind: "external_ci",
            reason: "Watching pull request owner/repo#36 at sha-new-owner",
            status: "active",
            dueAt: "2027-01-01T12:00:00.000Z",
            metadata: {
              watchId: registration.watchId,
              prKey: "owner/repo#36",
              headSha: "sha-new-owner",
              source: "t3_watch",
              passive: true,
              needsOwnerAction: true,
              eventKind: "approved",
              outcome: "merge_approval",
            },
          });
          yield* TestClock.adjust("5 minutes");

          const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
          assert.lengthOf(recovered, 1);
          assert.equal(recovered[0]?.headSha, "sha-new-owner");
          assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
        }),
      ),
    ),
  );
  it.effect(
    "recovering a wait by claiming it onto an existing watch keeps a needs_you item status",
    () =>
      withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item } = yield* setupItem("Wait Claim Owner Bot");
            const registration = yield* bridge.registerPrWatch({
              botId: bot.botId,
              itemId: item.itemId,
              prKey: "owner/repo#38",
              headSha: "sha-claim-owner",
              deadlineAt: "2027-01-01T12:00:00.000Z",
              source: "t3_watch",
            });
            const delivered = yield* bridge.ingestPrEvent({
              botId: bot.botId,
              prKey: "owner/repo#38",
              headSha: "sha-claim-owner",
              eventKind: "approved",
              source: "t3_watch",
            });
            assert.isTrue(delivered.delivered);
            assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
            yield* repository.upsertWait({
              waitId: "wait-claim-new",
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#38 at sha-claim-owner",
              status: "active",
              dueAt: "2027-01-01T12:00:00.000Z",
              metadata: {
                watchId: registration.watchId,
                prKey: "owner/repo#38",
                headSha: "sha-claim-owner",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: true,
                eventKind: "approved",
                outcome: "merge_approval",
              },
            });
            yield* TestClock.adjust("5 minutes");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            assert.equal(recovered[0]?.watchId, registration.watchId);
            assert.equal(recovered[0]?.waitId, "wait-claim-new");
            assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
          }),
        ),
      ),
  );
  it.effect("rebuilding a watch after a machine switch keeps a needs_you item status", () =>
    withTempDir((stateDir) =>
      withBridge(
        stateDir,
        Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const repository = yield* BotRepository.BotRepository;
          const database = yield* BotPersistence.BotDatabase;
          const { bot, item } = yield* setupItem("Switch Owner Bot");
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#39",
            headSha: "sha-switch-owner",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const delivered = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#39",
            headSha: "sha-switch-owner",
            eventKind: "approved",
            source: "t3_watch",
          });
          assert.isTrue(delivered.delivered);
          assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`DELETE FROM bot_pr_watches WHERE bot_id = ${bot.botId}`,
            ),
          );
          yield* TestClock.adjust("5 minutes");

          const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
          assert.lengthOf(recovered, 1);
          assert.equal(recovered[0]?.watchId, registration.watchId);
          assert.equal((yield* repository.getItem(item.itemId)).status, "needs_you");
        }),
      ),
    ),
  );
  it.effect("recovering a wait normalizes its deadline before comparing and storing it", () =>
    withTempDir((stateDir) =>
      withBridge(
        stateDir,
        Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const repository = yield* BotRepository.BotRepository;
          const { bot, item } = yield* setupItem("Normalized Deadline Bot");
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#37",
            headSha: "sha-normalize",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const waitMetadata = {
            watchId: registration.watchId,
            prKey: "owner/repo#37",
            headSha: "sha-normalize",
            source: "t3_watch",
            passive: true,
            needsOwnerAction: false,
            eventKind: "ci_pending",
            outcome: "passive_wait",
          };
          const upsertWaitWithDueAt = (dueAt: string) =>
            repository.upsertWait({
              waitId: registration.waitId,
              botId: bot.botId,
              itemId: item.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#37 at sha-normalize",
              status: "active",
              dueAt,
              metadata: waitMetadata,
            });

          // The same instant expressed with an offset must not look like a deadline change.
          yield* upsertWaitWithDueAt("2027-01-01T20:00:00+08:00");
          yield* TestClock.adjust("1 minute");
          assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
          assert.equal(
            (yield* bridge.getWatch(registration.watchId))?.deadlineAt,
            "2027-01-01T12:00:00.000Z",
          );

          // An earlier deadline written with an offset is stored in canonical UTC so expiry
          // string comparison does not expire it late.
          yield* upsertWaitWithDueAt("2027-01-01T12:30:00+08:00");
          yield* TestClock.adjust("1 minute");
          const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
          assert.lengthOf(recovered, 1);
          assert.equal(recovered[0]?.deadlineAt, "2027-01-01T04:30:00.000Z");
          const expired = yield* bridge.expireDueWatches("2027-01-01T12:00:00.000Z");
          assert.lengthOf(expired, 1);
          assert.equal(expired[0]?.watchId, registration.watchId);
        }),
      ),
    ),
  );
  it.effect(
    "an invalid wait deadline cancels only that wait and stops re-warning on later ticks",
    () => {
      const warnings: Array<string> = [];
      const warningLogger = Logger.layer(
        [
          Logger.make(({ logLevel, message }) => {
            if (logLevel === "Warn") warnings.push(String(message));
          }),
        ],
        { mergeWithExisting: false },
      );
      return withTempDir((stateDir) =>
        withBridge(
          stateDir,
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            const repository = yield* BotRepository.BotRepository;
            const { bot, item: validItem } = yield* setupItem("Dirty Deadline Bot");
            const invalidItem = yield* repository.createItem({
              botId: bot.botId,
              title: "Invalid Deadline Item",
            });
            const validWait = yield* repository.upsertWait({
              waitId: "wait-valid-deadline",
              botId: bot.botId,
              itemId: validItem.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#40 at sha-valid",
              status: "active",
              dueAt: "2027-01-01T12:00:00.000Z",
              metadata: {
                watchId: "watch-valid-deadline",
                prKey: "owner/repo#40",
                headSha: "sha-valid",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });
            yield* TestClock.adjust("1 minute");
            const invalidWait = yield* repository.upsertWait({
              waitId: "wait-invalid-deadline",
              botId: bot.botId,
              itemId: invalidItem.itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#41 at sha-invalid",
              status: "active",
              dueAt: "not-a-date",
              metadata: {
                watchId: "watch-invalid-deadline",
                prKey: "owner/repo#41",
                headSha: "sha-invalid",
                source: "t3_watch",
                passive: true,
                needsOwnerAction: false,
                eventKind: "ci_pending",
                outcome: "passive_wait",
              },
            });
            const invalidItemBefore = yield* repository.getItem(invalidItem.itemId);
            const invalidWaitBefore = yield* repository.getWait(invalidWait.waitId);
            yield* TestClock.adjust("1 minute");

            const recovered = yield* bridge.recoverWatchesFromWaits(bot.botId);
            assert.lengthOf(recovered, 1);
            assert.equal(recovered[0]?.waitId, validWait.waitId);
            assert.equal(recovered[0]?.itemId, validItem.itemId);
            assert.equal(recovered[0]?.headSha, "sha-valid");
            assert.equal(recovered[0]?.deadlineAt, "2027-01-01T12:00:00.000Z");
            assert.lengthOf(
              yield* bridge.listWatches({ botId: bot.botId, itemId: invalidItem.itemId }),
              0,
            );
            assert.lengthOf(yield* repository.listItemLinks(invalidItem.itemId), 0);
            const invalidItemAfter = yield* repository.getItem(invalidItem.itemId);
            assert.equal(invalidItemAfter.status, invalidItemBefore.status);
            assert.equal(invalidItemAfter.version, invalidItemBefore.version);
            assert.equal(invalidItemAfter.lastActivityAt, invalidItemBefore.lastActivityAt);
            const invalidWaitAfter = yield* repository.getWait(invalidWait.waitId);
            assert.equal(invalidWaitAfter.status, "cancelled");
            assert.equal(invalidWaitAfter.dueAt, "not-a-date");
            assert.isNotNull(invalidWaitAfter.resolvedAt);
            assert.deepStrictEqual(JSON.parse(invalidWaitAfter.resolution ?? "null"), {
              reason: "invalid_deadline",
              rawDueAt: "not-a-date",
            });
            assert.notEqual(invalidWaitAfter.updatedAt, invalidWaitBefore.updatedAt);
            assert.lengthOf(warnings, 1);

            yield* TestClock.adjust("1 minute");
            assert.lengthOf(yield* bridge.recoverWatchesFromWaits(bot.botId), 0);
            assert.lengthOf(yield* bridge.listWatches({ botId: bot.botId, status: "active" }), 1);
            const invalidWaitAfterSecondTick = yield* repository.getWait(invalidWait.waitId);
            assert.equal(invalidWaitAfterSecondTick.status, "cancelled");
            assert.equal(invalidWaitAfterSecondTick.updatedAt, invalidWaitAfter.updatedAt);
            assert.lengthOf(warnings, 1);
            const invalidItemAfterSecondTick = yield* repository.getItem(invalidItem.itemId);
            assert.equal(invalidItemAfterSecondTick.status, invalidItemBefore.status);
            assert.equal(
              invalidItemAfterSecondTick.lastActivityAt,
              invalidItemBefore.lastActivityAt,
            );
          }).pipe(Effect.provide(warningLogger)),
        ),
      );
    },
  );
  it.effect("cancelling a bot's wait ends its watch so later events wake nobody", () =>
    withTempDir((stateDir) =>
      withBridge(
        stateDir,
        Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const repository = yield* BotRepository.BotRepository;
          const { bot, item } = yield* setupItem("Cancel Bot");
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#13",
            headSha: "sha-cancel",
            source: "t3_watch",
          });

          const ended = yield* bridge.endWatch({
            watchId: registration.watchId,
            status: "cancelled",
            reason: "watch_cancelled",
          });
          assert.equal(ended.status, "cancelled");
          assert.equal(ended.endReason, "watch_cancelled");
          assert.isNotNull(ended.endedAt);
          const endedWait = yield* repository.getWait(registration.waitId);
          assert.equal(endedWait.status, "resolved");
          assert.equal(endedWait.resolution, "watch_cancelled");
          const endedItem = yield* repository.getItem(item.itemId);
          assert.equal(endedItem.status, "waiting");

          const later = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#13",
            headSha: "sha-cancel",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isFalse(later.delivered);
          assert.equal(later.reason, "no_active_watch");
          assert.lengthOf(yield* bridge.listDeliveries({ botId: bot.botId }), 0);

          // Ending an ended watch is a replay, not an error: two machines may both report it.
          const replay = yield* bridge.endWatch({
            watchId: registration.watchId,
            status: "closed",
            reason: "pr_closed",
          });
          assert.equal(replay.status, "cancelled");
          assert.equal(replay.endReason, "watch_cancelled");
        }),
      ),
    ),
  );
  it.effect(
    "A12: multi-source CI failure on a watched PR wakes the bot exactly once through BotAutomationService",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        const database = BotPersistence.layerBotDatabase(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
        ).pipe(Layer.provide(NodeServices.layer));
        const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
        const scheduler = Layer.succeed(
          Scheduler.Scheduler,
          Scheduler.Scheduler.of({ register: () => Effect.void }),
        );
        const dependencies = Layer.merge(repository, scheduler);
        const automationLayer = BotAutomationService.layerWithOptions({
          dispatch: (input) =>
            Effect.sync(() => {
              wakes.push(input.automation.automationId);
            }),
        }).pipe(Layer.provideMerge(dependencies));
        const bridgeLayer = BotPrWatchBridgeModule.layer.pipe(Layer.provideMerge(dependencies));
        return Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const automation = yield* BotAutomationService.BotAutomationService;
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const bot = yield* repo.createBot({ name: "Watch Wake Bot" });
          const item = yield* repo.createItem({ botId: bot.botId, title: "Fix CI" });
          yield* automation.linkConnectorAccount({
            botId: bot.botId,
            platform: "github",
            externalAccountId: "owner/repo",
          });
          yield* automation.saveAutomation({
            automationId: "pr-ci-follow-up",
            botId: bot.botId,
            kind: "event",
            name: "Fix CI",
            eventSource: "github",
            eventName: "ci_failed",
            timeZone: "UTC",
            config: { wakeBot: true, prompt: "Fix the failing checks" },
          });

          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#21",
            headSha: "sha-ci-1",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const fromWatch = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#21",
            headSha: "sha-ci-1",
            eventKind: "ci_failed",
            source: "t3_watch",
            detail: { check: "unit" },
          });
          assert.isTrue(fromWatch.delivered);
          assert.isTrue(fromWatch.wakeBot);
          assert.isTrue(fromWatch.followUp.attempted >= 1);
          assert.isTrue(fromWatch.followUp.accepted);
          assert.isTrue(fromWatch.followUp.woken);
          assert.equal(fromWatch.followUp.automationId, "pr-ci-follow-up");
          assert.isNotNull(fromWatch.followUp.runId);
          assert.lengthOf(wakes, 1);
          assert.lengthOf(yield* automation.listRuns("pr-ci-follow-up"), 1);
          yield* automation.completeRun(fromWatch.followUp.runId!);

          // The same commit arriving from the webhook/poller is a duplicate delivery, not a wake.
          const fromWebhook = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#21",
            headSha: "sha-ci-1",
            eventKind: "ci_failed",
            source: "webhook",
          });
          assert.isFalse(fromWebhook.delivered);
          assert.isTrue(fromWebhook.duplicate);
          assert.equal(fromWebhook.followUp.attempted, 0);
          assert.isFalse(fromWebhook.followUp.woken);
          assert.lengthOf(wakes, 1);
          assert.lengthOf(yield* automation.listRuns("pr-ci-follow-up"), 1);

          // Re-arming after a fix accepts a fresh commit and wakes once for it.
          const rearmed = yield* bridge.rearmAfterFix({
            watchId: registration.watchId,
            newHeadSha: "sha-ci-2",
            deadlineAt: "2027-01-01T14:00:00.000Z",
          });
          assert.equal(rearmed.headSha, "sha-ci-2");
          const fromPoll = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#21",
            headSha: "sha-ci-2",
            eventKind: "ci_failed",
            source: "poll",
          });
          assert.isTrue(fromPoll.delivered);
          assert.isTrue(fromPoll.followUp.accepted);
          assert.isTrue(fromPoll.followUp.woken);
          assert.isNotNull(fromPoll.followUp.runId);
          assert.lengthOf(wakes, 2);
          yield* automation.completeRun(fromPoll.followUp.runId!);

          // A commit already triggered by a direct webhook is deduped by the commit ledger.
          const secondItem = yield* repo.createItem({ botId: bot.botId, title: "Second PR" });
          yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: secondItem.itemId,
            prKey: "owner/repo#22",
            headSha: "sha-ci-direct",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const direct = yield* automation.recordExternalEvent("pr-ci-follow-up", {
            source: "github",
            eventId: "webhook-direct-1",
            eventKind: "ci_failed",
            prKey: "owner/repo#22",
            headSha: "sha-ci-direct",
            payload: { eventKind: "ci_failed" },
          });
          assert.isTrue(direct.accepted);
          assert.isNotNull(direct.run);
          assert.lengthOf(wakes, 3);
          yield* automation.completeRun(direct.run!.runId);
          const fromWatchAfterDirect = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#22",
            headSha: "sha-ci-direct",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isTrue(fromWatchAfterDirect.delivered);
          assert.equal(fromWatchAfterDirect.followUp.attempted, 1);
          assert.isFalse(fromWatchAfterDirect.followUp.accepted);
          assert.isTrue(fromWatchAfterDirect.followUp.deduplicated);
          assert.equal(fromWatchAfterDirect.followUp.reason, "duplicate_pr_commit");
          assert.isFalse(fromWatchAfterDirect.followUp.woken);
          assert.lengthOf(wakes, 3);

          // A paused bot returns a non-duplicate paused result without burning the delivery key.
          yield* repo.updateBot({ botId: bot.botId, status: "paused" });
          const thirdItem = yield* repo.createItem({ botId: bot.botId, title: "Paused PR" });
          const pausedRegistration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: thirdItem.itemId,
            prKey: "owner/repo#23",
            headSha: "sha-ci-paused",
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
          const runsBeforePause = yield* automation.listRuns("pr-ci-follow-up");
          const pausedIngest = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#23",
            headSha: "sha-ci-paused",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isFalse(pausedIngest.delivered);
          assert.isFalse(pausedIngest.duplicate);
          assert.equal(pausedIngest.reason, "bot_paused");
          assert.equal(pausedIngest.followUp.attempted, 0);
          assert.isFalse(pausedIngest.followUp.woken);
          assert.lengthOf(wakes, 3);
          assert.lengthOf(yield* automation.listRuns("pr-ci-follow-up"), runsBeforePause.length);
          assert.lengthOf(
            yield* bridge.listDeliveries({
              botId: bot.botId,
              prKey: "owner/repo#23",
              headSha: "sha-ci-paused",
              eventKind: "ci_failed",
            }),
            0,
          );
          assert.equal((yield* bridge.getWatch(pausedRegistration.watchId))?.status, "active");
          assert.equal((yield* repo.getWait(pausedRegistration.waitId)).status, "active");
          yield* repo.updateBot({ botId: bot.botId, status: "active" });
          const resumed = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#23",
            headSha: "sha-ci-paused",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isTrue(resumed.delivered);
          assert.isFalse(resumed.duplicate);
          assert.equal(resumed.followUp.automationId, "pr-ci-follow-up");
          assert.isTrue(resumed.followUp.accepted);
          assert.isTrue(resumed.followUp.woken);
          assert.lengthOf(wakes, 4);
          assert.lengthOf(
            yield* automation.listRuns("pr-ci-follow-up"),
            runsBeforePause.length + 1,
          );
        }).pipe(Effect.provide(Layer.merge(automationLayer, bridgeLayer)));
      }),
  );

  it.effect("delivers the same PR commit independently to two bots watching it", () =>
    withTempDir((stateDir) => {
      const wakes: Array<string> = [];
      const database = BotPersistence.layerBotDatabase(
        stateDir,
        BotSchema.BOT_FULL_MIGRATIONS,
      ).pipe(Layer.provide(NodeServices.layer));
      const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
      const scheduler = Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({ register: () => Effect.void }),
      );
      const dependencies = Layer.merge(repository, scheduler);
      const automationLayer = BotAutomationService.layerWithOptions({
        dispatch: (input) =>
          Effect.sync(() => {
            wakes.push(`${input.automation.botId}:${input.automation.automationId}`);
          }),
      }).pipe(Layer.provideMerge(dependencies));
      const bridgeLayer = BotPrWatchBridgeModule.layer.pipe(Layer.provideMerge(dependencies));
      return Effect.gen(function* () {
        const repo = yield* BotRepository.BotRepository;
        const automation = yield* BotAutomationService.BotAutomationService;
        const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
        const sharedPrKey = "owner/repo#99";
        const sharedHeadSha = "sha-shared";
        const watchers = [
          { name: "Watcher A", automationId: "fix-ci-a" },
          { name: "Watcher B", automationId: "fix-ci-b" },
        ] as const;
        const bots: Array<{ readonly botId: string }> = [];
        for (const watcher of watchers) {
          const bot = yield* repo.createBot({ name: watcher.name });
          bots.push({ botId: bot.botId });
          const item = yield* repo.createItem({ botId: bot.botId, title: "Fix CI" });
          yield* automation.linkConnectorAccount({
            botId: bot.botId,
            platform: "github",
            externalAccountId: "owner/repo",
          });
          yield* automation.saveAutomation({
            automationId: watcher.automationId,
            botId: bot.botId,
            kind: "event",
            name: "Fix CI",
            eventSource: "github",
            eventName: "ci_failed",
            timeZone: "UTC",
            config: { wakeBot: true, prompt: "Fix the failing checks" },
          });
          yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: sharedPrKey,
            headSha: sharedHeadSha,
            deadlineAt: "2027-01-01T12:00:00.000Z",
            source: "t3_watch",
          });
        }
        const [botA, botB] = bots;
        assert.isDefined(botA);
        assert.isDefined(botB);

        const first = yield* bridge.ingestPrEvent({
          botId: botA.botId,
          prKey: sharedPrKey,
          headSha: sharedHeadSha,
          eventKind: "ci_failed",
          source: "t3_watch",
        });
        assert.isTrue(first.delivered);
        assert.isFalse(first.duplicate);
        assert.isTrue(first.followUp.accepted);
        assert.isTrue(first.followUp.woken);
        assert.equal(first.followUp.automationId, "fix-ci-a");
        assert.deepStrictEqual(wakes, [`${botA.botId}:fix-ci-a`]);
        if (first.followUp.runId !== null) {
          yield* automation.completeRun(first.followUp.runId);
        }

        const second = yield* bridge.ingestPrEvent({
          botId: botB.botId,
          prKey: sharedPrKey,
          headSha: sharedHeadSha,
          eventKind: "ci_failed",
          source: "webhook",
        });
        assert.isTrue(second.delivered);
        assert.isFalse(second.duplicate);
        assert.isTrue(second.followUp.accepted);
        assert.isFalse(second.followUp.deduplicated);
        assert.isTrue(second.followUp.woken);
        assert.equal(second.followUp.automationId, "fix-ci-b");
        assert.deepStrictEqual(wakes, [`${botA.botId}:fix-ci-a`, `${botB.botId}:fix-ci-b`]);
      }).pipe(Effect.provide(Layer.merge(automationLayer, bridgeLayer)));
    }),
  );

  it.effect("rejects an inactive coordinator without burning the PR event delivery key", () =>
    withTempDir((stateDir) =>
      withBridge(
        stateDir,
        Effect.gen(function* () {
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const database = yield* BotPersistence.BotDatabase;
          const { bot, item } = yield* setupItem("Coordinator Bot");
          yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey: "owner/repo#60",
            headSha: "sha-60",
            source: "t3_watch",
          });
          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  INSERT INTO bot_coordinator_state (
                    bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
                  ) VALUES (
                    ${bot.botId}, 'machine-a', 1, 'recovering', NULL,
                    '2027-01-01T00:00:00.000Z'
                  )
                `,
            ),
          );
          const blocked = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#60",
            headSha: "sha-60",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isFalse(blocked.delivered);
          assert.isFalse(blocked.duplicate);
          assert.equal(blocked.reason, "coordinator_recovering");
          assert.lengthOf(yield* bridge.listDeliveries({ botId: bot.botId }), 0);

          yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                  UPDATE bot_coordinator_state
                  SET status = 'active'
                  WHERE bot_id = ${bot.botId}
                `,
            ),
          );
          const delivered = yield* bridge.ingestPrEvent({
            botId: bot.botId,
            prKey: "owner/repo#60",
            headSha: "sha-60",
            eventKind: "ci_failed",
            source: "t3_watch",
          });
          assert.isTrue(delivered.delivered);
          assert.isFalse(delivered.duplicate);
          assert.lengthOf(yield* bridge.listDeliveries({ botId: bot.botId }), 1);
        }),
      ),
    ),
  );

  it.effect(
    "C5: a PullRequestWatchReactor transition flows through BotPrWatchEventHook into automation with dedupe and rearm",
    () =>
      withTempDir((stateDir) => {
        const wakes: Array<string> = [];
        const database = BotPersistence.layerBotDatabase(
          stateDir,
          BotSchema.BOT_FULL_MIGRATIONS,
        ).pipe(Layer.provide(NodeServices.layer));
        const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
        const scheduler = Layer.succeed(
          Scheduler.Scheduler,
          Scheduler.Scheduler.of({ register: () => Effect.void }),
        );
        const dependencies = Layer.merge(repository, scheduler);
        const automationLayer = BotAutomationService.layerWithOptions({
          dispatch: (input) =>
            Effect.sync(() => {
              wakes.push(`${input.automation.botId}:${input.automation.automationId}`);
            }),
        }).pipe(Layer.provideMerge(dependencies));
        const bridgeAndDependencies = BotPrWatchBridgeModule.layer.pipe(
          Layer.provideMerge(dependencies),
        );
        const hookLayer = Layer.unwrap(
          Effect.gen(function* () {
            const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
            return BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge);
          }),
        ).pipe(Layer.provideMerge(bridgeAndDependencies));

        const threadId = ThreadId.make("bot-pr-watch-hook-thread");
        const projectId = ProjectId.make("bot-pr-watch-hook-project");
        const prKey = "github.com/owner/repo#21";
        const startedAt = "2027-01-01T10:00:00.000Z";
        const watch: ThreadPullRequestWatch = {
          startedAt,
          headSha: "sha-hook-1",
          failedChecks: [],
          passed: false,
          passedChecks: [],
          remarksThrough: startedAt,
          remarkIds: [],
          conflicting: false,
          wakes: 0,
          checksPending: true,
        };
        const link = {
          host: "github.com",
          repository: "owner/repo",
          number: 21,
          url: "https://github.com/owner/repo/pull/21",
          source: "agent",
          linkedAt: startedAt,
          snapshot: null,
          stack: null,
          watch,
        } as unknown as ThreadPullRequestLink;
        const threads = [
          {
            id: threadId,
            projectId,
            lineage: { relationshipToParent: null },
            settledOverride: null,
            settledAt: null,
            handoff: null,
            pullRequests: [link],
          },
        ] as unknown as ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>;

        let detailHeadSha = "sha-hook-1";
        let detailChecks: PullRequestDetail["checks"] = [
          { name: "ci", status: "pending", description: null, url: null, required: true },
        ];
        const detail = () =>
          ({
            provider: SourceControlProviderKind.make("github"),
            capabilities: {
              diff: true,
              comment: true,
              actions: [],
              mergeMethods: [],
              search: false,
              checksAlwaysReport: true,
              review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
              reviewers: { request: false, listCandidates: false },
            },
            viewerPermissions: {
              actions: [],
              comment: true,
              resolve: true,
              verdicts: [],
              requestReviewers: false,
            },
            projectId,
            projectTitle: "PR Watch Hook",
            workspaceRoot: "/workspace/pr-watch-hook",
            repository: "owner/repo",
            number: 21,
            title: "Watched hook PR",
            body: "",
            url: "https://github.com/owner/repo/pull/21",
            author: { login: "agent", name: null, avatarUrl: null },
            state: "open",
            isDraft: false,
            mergeability: "mergeable",
            additions: 1,
            deletions: 0,
            changedFiles: 1,
            headBranch: "feature",
            headSha: detailHeadSha,
            baseBranch: "main",
            createdAt: startedAt,
            updatedAt: startedAt,
            mergedAt: null,
            closedAt: null,
            reviewers: [],
            labels: [],
            checks: detailChecks,
            mergeCapabilities: { merge: true, squash: true, rebase: true },
            viewer: "agent",
          }) satisfies PullRequestDetail;
        const source: PullRequestWatchReactor.PullRequestWatchSource["Service"] = {
          detail: () => Effect.succeed(detail()),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
          threadComments: () => Effect.succeed({ comments: [], nextCursor: null, hasMore: false }),
          checks: () => Effect.die("unused PullRequestWatchSource.checks"),
          pollsChecks: () => false,
          watchFingerprint: () => Effect.succeed(null),
          invalidate: () => Effect.void,
          changes: () => Effect.succeed(Stream.never),
          withSharedProjectReads: (effect) => effect,
        };
        const projectionLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadsWithPullRequests: () => Effect.succeed(threads),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
        const orchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
          dispatch: () => Effect.void,
        } as unknown as Orchestrator.OrchestratorV2["Service"]);
        const reactorLayer = Layer.mergeAll(
          hookLayer,
          automationLayer,
          projectionLayer,
          orchestratorLayer,
          AgentPullRequestEnds.layer,
          NodeCrypto.layer,
        );

        return Effect.gen(function* () {
          const repo = yield* BotRepository.BotRepository;
          const automation = yield* BotAutomationService.BotAutomationService;
          const bridge = yield* BotPrWatchBridgeModule.BotPrWatchBridge;
          const bot = yield* repo.createBot({ name: "Watch Wake Hook Bot" });
          const item = yield* repo.createItem({ botId: bot.botId, title: "Hook CI" });
          yield* automation.linkConnectorAccount({
            botId: bot.botId,
            platform: "github",
            externalAccountId: "owner/repo",
          });
          yield* automation.saveAutomation({
            automationId: "pr-ci-hook-follow-up",
            botId: bot.botId,
            kind: "event",
            name: "Act on CI pass",
            eventSource: "github",
            eventName: "ci_passed",
            timeZone: "UTC",
            config: { wakeBot: true, prompt: "Act on green checks" },
          });
          const registration = yield* bridge.registerPrWatch({
            botId: bot.botId,
            itemId: item.itemId,
            prKey,
            headSha: "sha-hook-1",
            deadlineAt: "2027-01-02T00:00:00.000Z",
            source: "t3_watch",
          });
          const reactor = yield* PullRequestWatchReactor.makeWithSource(source);

          yield* reactor.sweep;
          yield* TestClock.adjust("10 minutes");
          detailChecks = [
            { name: "ci", status: "success", description: null, url: null, required: true },
          ];
          yield* reactor.sweep;

          const deliveriesAfterFirst = yield* bridge.listDeliveries({ botId: bot.botId });
          assert.lengthOf(deliveriesAfterFirst, 1);
          assert.equal(deliveriesAfterFirst[0]?.eventKind, "ci_passed");
          assert.equal(deliveriesAfterFirst[0]?.headSha, "sha-hook-1");
          assert.deepEqual(wakes, [`${bot.botId}:pr-ci-hook-follow-up`]);
          const runsAfterFirst = yield* automation.listRuns("pr-ci-hook-follow-up");
          assert.lengthOf(runsAfterFirst, 1);
          yield* automation.completeRun(runsAfterFirst[0]!.runId);

          yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;
          assert.lengthOf(yield* bridge.listDeliveries({ botId: bot.botId }), 1);
          assert.lengthOf(wakes, 1);
          assert.lengthOf(yield* automation.listRuns("pr-ci-hook-follow-up"), 1);

          yield* bridge.rearmAfterFix({
            watchId: registration.watchId,
            newHeadSha: "sha-hook-2",
            deadlineAt: "2027-01-02T01:00:00.000Z",
          });
          detailHeadSha = "sha-hook-2";
          detailChecks = [
            { name: "ci", status: "pending", description: null, url: null, required: true },
          ];
          yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;
          detailChecks = [
            { name: "ci", status: "success", description: null, url: null, required: true },
          ];
          yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;

          const deliveriesAfterRearm = yield* bridge.listDeliveries({ botId: bot.botId });
          assert.lengthOf(deliveriesAfterRearm, 2);
          const second = deliveriesAfterRearm.find((delivery) => delivery.headSha === "sha-hook-2");
          assert.equal(second?.eventKind, "ci_passed");
          assert.deepEqual(wakes, [
            `${bot.botId}:pr-ci-hook-follow-up`,
            `${bot.botId}:pr-ci-hook-follow-up`,
          ]);
          const runsAfterRearm = yield* automation.listRuns("pr-ci-hook-follow-up");
          assert.lengthOf(runsAfterRearm, 2);
          yield* automation.completeRun(runsAfterRearm[1]!.runId);
        }).pipe(Effect.provide(reactorLayer));
      }),
  );
});
