import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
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
              [{ kind: "pr", ref: "owner/repo#1" }],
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
            assert.equal(persisted?.prKey, "owner/repo#7");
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
});
