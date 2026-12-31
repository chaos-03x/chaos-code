/**
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Coverage for BotGroupService: persistent rooms with cross-machine member refs, multi-topic
 * threads, @mention fan-out with a bot hop cap, clientRequestId idempotency across DB reopen,
 * stop generations, removed-member refusal, and transient SQLite storage-failure recovery.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotGroups from "./BotGroupService.ts";

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, FileSystem.FileSystem>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-groups-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const botGroupLayer = (stateDir: string) =>
  BotGroups.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir).pipe(Layer.provide(NodeServices.layer)),
    ),
  );

const withBotGroups = <A, E>(
  stateDir: string,
  use: Effect.Effect<A, E, BotGroups.BotGroupService | BotPersistence.BotDatabase>,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(botGroupLayer(stateDir)));

const fullSchemaBotGroupLayer = (stateDir: string) =>
  BotGroups.layer.pipe(
    Layer.provideMerge(
      BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const withFullSchemaBotGroups = <A, E>(
  stateDir: string,
  use: Effect.Effect<A, E, BotGroups.BotGroupService | BotPersistence.BotDatabase>,
): Effect.Effect<A, E | BotPersistence.BotDatabaseError | BotPersistence.BotMigrationError> =>
  use.pipe(Effect.provide(fullSchemaBotGroupLayer(stateDir)));

const runSql = (statement: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe(statement)),
    );
  });

const updateTurnStateJsonForTest = (groupId: string, threadId: string, activeTurnsJson: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          UPDATE bot_group_turn_state
          SET active_turns_json = ${activeTurnsJson}
          WHERE group_id = ${groupId} AND thread_id = ${threadId}
        `,
      ),
    );
  });

describe("BotGroupService", () => {
  it.effect(
    "persists rooms with cross-machine refs, multi-topic threads and @mention fan-out",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const group = yield* service.createGroup({
              id: "group-1",
              name: "Release room",
              replyMode: { kind: "mentions" },
              members: [
                { botId: "bot-alice", handle: "Alice", sessionId: "session-alice" },
                { botId: "bot-bob", handle: "Bob", sessionId: "session-bob" },
                { botId: "bot-carol", machineId: "mac-mini", handle: "Carol" },
              ],
            });
            assert.equal(group.scope, "group_room");
            assert.equal(group.replyMode.kind, "mentions");

            const members = yield* service.listMembers("group-1");
            assert.lengthOf(members, 3);
            const remote = members.find((member) => member.botId === "bot-carol");
            assert.equal(remote?.mentionKey, "remote:mac-mini:bot-carol");
            assert.equal(remote?.machineId, "mac-mini");
            assert.equal(remote?.handle, "Carol");
            assert.isTrue(remote?.active);

            const extra = yield* service.addMember({
              groupId: "group-1",
              botId: "bot-dave",
              machineId: "build-box",
              handle: "Dave",
            });
            assert.equal(extra.mentionKey, "remote:build-box:bot-dave");
            assert.isFalse(extra.active === false);

            const design = yield* service.newThread({
              groupId: "group-1",
              title: "  Design   notes ",
              id: "thread-design",
            });
            const ops = yield* service.newThread({ groupId: "group-1", title: "Ops" });
            assert.equal(design.title, "Design notes");
            const renamed = yield* service.renameThread({
              groupId: "group-1",
              threadId: design.id,
              title: "Design review",
            });
            assert.equal(renamed?.title, "Design review");
            const threads = yield* service.listThreads("group-1");
            assert.deepEqual(threads.map((thread) => thread.title).toSorted(), [
              "Design review",
              "Ops",
            ]);

            const sent = yield* service.sendMessage({
              groupId: "group-1",
              threadId: "thread-design",
              senderKind: "user",
              text: "Hey @Alice and @Carol, can @Bob check?",
              clientRequestId: "req-1",
            });
            assert.isFalse(sent.replayed);
            assert.deepEqual(sent.targets, ["bot-alice", "remote:mac-mini:bot-carol", "bot-bob"]);
            assert.deepEqual(sent.message.mentions, [
              "bot-alice",
              "remote:mac-mini:bot-carol",
              "bot-bob",
            ]);
            assert.equal(sent.message.scope, "group_room");
            assert.equal(sent.message.threadId, "thread-design");
            assert.equal(sent.message.hopDepth, 0);
            assert.equal(sent.nextHopDepth, 1);
            assert.equal(sent.turnGeneration, 0);
            assert.isFalse(sent.loopStopped);

            const state = yield* service.getTurnState("group-1", "thread-design");
            assert.lengthOf(state.turns, 3);
            assert.lengthOf(state.activeTurns, 3);
            assert.deepEqual(
              state.turns.map((turn) => turn.hopDepth),
              [1, 1, 1],
            );
            assert.deepEqual(
              state.turns.map((turn) => turn.memberKey),
              ["bot-alice", "remote:mac-mini:bot-carol", "bot-bob"],
            );

            const otherThread = yield* service.sendMessage({
              groupId: "group-1",
              threadId: ops.id,
              senderKind: "user",
              text: "No mentions here",
              clientRequestId: "req-ops",
            });
            assert.deepEqual(otherThread.targets, []);
            assert.lengthOf(yield* service.listMessages("group-1", design.id), 1);
            assert.lengthOf(yield* service.listMessages("group-1", ops.id), 1);
            assert.lengthOf(yield* service.listMessages("group-1", ops.id), 1);
            assert.lengthOf(yield* service.listMessages("group-1"), 0);

            const broadcast = yield* service.sendMessage({
              groupId: "group-1",
              senderKind: "user",
              text: "@everyone stand up",
              clientRequestId: "req-all",
            });
            assert.isTrue(broadcast.message.mentionedAll);
            assert.deepEqual(broadcast.targets.toSorted(), [
              "bot-alice",
              "bot-bob",
              "remote:build-box:bot-dave",
              "remote:mac-mini:bot-carol",
            ]);

            const updated = yield* service.updateGroup("group-1", {
              name: "Release war room",
              replyMode: { kind: "all" },
            });
            assert.equal(updated?.name, "Release war room");
            assert.deepEqual(updated?.replyMode, { kind: "all" });
            assert.deepEqual(
              (yield* service.listGroups()).map((listed) => listed.id),
              ["group-1"],
            );
            assert.isTrue(yield* service.deleteGroup("group-1"));
            assert.isFalse(yield* service.deleteGroup("group-1"));
            assert.deepEqual(yield* service.listGroups(), []);
          }),
        ),
      ),
  );

  it.effect("routes a CJK-prefixed mention only after the shared start boundary separator", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "cjk-prefix",
            name: "CJK prefix",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });

          const glued = yield* service.sendMessage({
            groupId: "cjk-prefix",
            senderKind: "user",
            text: "请@Alice 你好",
            clientRequestId: "cjk-glued",
          });
          assert.deepEqual(glued.targets, []);
          assert.deepEqual(glued.message.mentions, []);

          const separated = yield* service.sendMessage({
            groupId: "cjk-prefix",
            senderKind: "user",
            text: "请 @Alice 你好",
            clientRequestId: "cjk-separated",
          });
          assert.deepEqual(separated.targets, ["bot-alice"]);
          assert.deepEqual(separated.message.mentions, ["bot-alice"]);
        }),
      ),
    ),
  );

  it.effect("stops bot-to-bot mention ping-pong cleanly at the hop depth cap", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          assert.equal(BotGroups.DEFAULT_MAX_BOT_HOP_DEPTH, 4);
          yield* service.createGroup({
            id: "ping",
            name: "Ping pong",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          const first = yield* service.sendMessage({
            groupId: "ping",
            senderKind: "user",
            text: "@Alice kick off",
            clientRequestId: "user-1",
          });
          assert.deepEqual(first.targets, ["bot-alice"]);
          assert.equal(first.nextHopDepth, 1);

          const reply1 = yield* service.recordBotReply({
            groupId: "ping",
            botId: "bot-alice",
            turnGeneration: 0,
            text: "@Bob pass it on",
            clientRequestId: "reply-1",
          });
          assert.isTrue(reply1.ok);
          if (!reply1.ok) return;
          assert.deepEqual(reply1.targets, ["bot-bob"]);
          assert.equal(reply1.hopDepth, 1);
          assert.equal(reply1.nextHopDepth, 2);
          assert.isFalse(reply1.loopStopped);

          const reply2 = yield* service.recordBotReply({
            groupId: "ping",
            botId: "bot-bob",
            turnGeneration: 0,
            text: "@Alice back to you",
            clientRequestId: "reply-2",
          });
          assert.isTrue(reply2.ok);
          if (!reply2.ok) return;
          assert.deepEqual(reply2.targets, ["bot-alice"]);
          assert.equal(reply2.hopDepth, 2);
          assert.equal(reply2.nextHopDepth, 3);
          assert.isFalse(reply2.loopStopped);

          const reply3 = yield* service.recordBotReply({
            groupId: "ping",
            botId: "bot-alice",
            turnGeneration: 0,
            text: "@Bob one more",
            clientRequestId: "reply-3",
          });
          assert.isTrue(reply3.ok);
          if (!reply3.ok) return;
          assert.deepEqual(reply3.targets, ["bot-bob"]);
          assert.equal(reply3.hopDepth, 3);
          assert.equal(reply3.nextHopDepth, 4);
          assert.isFalse(reply3.loopStopped);

          const reply4 = yield* service.recordBotReply({
            groupId: "ping",
            botId: "bot-bob",
            turnGeneration: 0,
            text: "@Alice ping again",
            clientRequestId: "reply-4",
          });
          assert.isTrue(reply4.ok);
          if (!reply4.ok) return;
          assert.deepEqual(reply4.targets, []);
          assert.equal(reply4.hopDepth, 4);
          assert.equal(reply4.nextHopDepth, 4);
          assert.isTrue(reply4.loopStopped);
          assert.lengthOf(
            (yield* service.getTurnState("ping")).turns.filter((turn) => turn.status === "active"),
            0,
          );

          const cappedSend = yield* service.sendMessage({
            groupId: "ping",
            senderKind: "bot",
            senderBotId: "bot-bob",
            hopDepth: 4,
            text: "@Alice should not wake",
            clientRequestId: "bot-cap",
          });
          assert.deepEqual(cappedSend.targets, []);
          assert.isTrue(cappedSend.loopStopped);
          assert.equal(cappedSend.hopDepth, 4);

          const underCapSend = yield* service.sendMessage({
            groupId: "ping",
            senderKind: "bot",
            senderBotId: "bot-bob",
            hopDepth: 3,
            text: "@Alice can wake",
            clientRequestId: "bot-under",
          });
          assert.deepEqual(underCapSend.targets, ["bot-alice"]);
          assert.isFalse(underCapSend.loopStopped);
          assert.equal(underCapSend.nextHopDepth, 4);
          const activeTurns = (yield* service.getTurnState("ping")).activeTurns;
          assert.lengthOf(activeTurns, 1);
          assert.equal(activeTurns[0]?.hopDepth, 4);

          const removedSender = yield* service
            .sendMessage({
              groupId: "ping",
              senderKind: "bot",
              senderBotId: "bot-missing",
              text: "@Alice hi",
              clientRequestId: "bot-missing",
            })
            .pipe(Effect.flip);
          assert.equal(removedSender._tag, "BotGroupMemberLeftError");
        }),
      ),
    ),
  );

  it.effect("keeps sendMessage strictly idempotent by clientRequestId across DB reopen", () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const first = yield* withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "idem",
              name: "Idempotent room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
            const sent = yield* service.sendMessage({
              groupId: "idem",
              senderKind: "user",
              text: "@Alice hello",
              clientRequestId: "same-req",
            });
            assert.isFalse(sent.replayed);
            return sent;
          }),
        );

        yield* withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const replay = yield* service.sendMessage({
              groupId: "idem",
              senderKind: "user",
              text: "@Alice hello",
              clientRequestId: "same-req",
            });
            assert.isTrue(replay.replayed);
            assert.equal(replay.message.id, first.message.id);
            assert.equal(replay.message.sequence, first.message.sequence);
            assert.equal(replay.message.text, "@Alice hello");
            assert.equal(replay.message.scope, "group_room");
            assert.deepEqual(replay.targets, ["bot-alice"]);
            assert.lengthOf(yield* service.listMessages("idem"), 1);
            const state = yield* service.getTurnState("idem");
            assert.lengthOf(state.turns, 1);
            assert.lengthOf(state.activeTurns, 1);

            // The same key with different content is a different request, not a retry.
            const conflicted = yield* Effect.flip(
              service.sendMessage({
                groupId: "idem",
                senderKind: "user",
                text: "@Alice different text",
                clientRequestId: "same-req",
              }),
            );
            assert.equal(conflicted._tag, "BotGroupClientRequestConflictError");
            assert.lengthOf(yield* service.listMessages("idem"), 1);
            assert.equal(
              (yield* service.getTurnState("idem")).turns.length,
              1,
              "a refused replay must not schedule another turn",
            );
          }),
        );
      }),
    ),
  );

  it.effect("stopGroupRun increments generation and rejects late replies from stale turns", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "stop",
            name: "Stop room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          const sent = yield* service.sendMessage({
            groupId: "stop",
            senderKind: "user",
            text: "@Alice please answer",
            clientRequestId: "u-1",
          });
          assert.equal(sent.turnGeneration, 0);
          assert.lengthOf((yield* service.getTurnState("stop")).activeTurns, 1);

          const stopped = yield* service.stopGroupRun("stop");
          assert.equal(stopped.turnGeneration, 1);
          assert.equal(stopped.cancelledTurns, 1);
          assert.isNull(stopped.threadId);
          const state = yield* service.getTurnState("stop");
          assert.equal(state.turnGeneration, 1);
          assert.isTrue(state.turns.every((turn) => turn.status === "cancelled"));
          assert.lengthOf(state.activeTurns, 0);

          const late = yield* service.recordBotReply({
            groupId: "stop",
            botId: "bot-alice",
            turnGeneration: 0,
            text: "too late",
            clientRequestId: "late-1",
          });
          assert.isFalse(late.ok);
          if (!late.ok) assert.equal(late.error, "stale_turn_generation");
          assert.lengthOf(yield* service.listMessages("stop"), 1);

          const next = yield* service.sendMessage({
            groupId: "stop",
            senderKind: "user",
            text: "@Alice try again",
            clientRequestId: "u-2",
          });
          assert.equal(next.turnGeneration, 1);
          assert.deepEqual(next.targets, ["bot-alice"]);
          const timely = yield* service.recordBotReply({
            groupId: "stop",
            botId: "bot-alice",
            turnGeneration: 1,
            text: "on time",
            clientRequestId: "reply-2",
          });
          assert.isTrue(timely.ok);
          if (timely.ok) {
            assert.equal(timely.message.scope, "group_room");
            assert.equal(timely.message.text, "on time");
            assert.deepEqual(timely.targets, []);
          }
          assert.lengthOf(yield* service.listMessages("stop"), 3);

          const stoppedAgain = yield* service.stopGroupRun("stop");
          assert.equal(stoppedAgain.turnGeneration, 2);
          assert.equal(stoppedAgain.cancelledTurns, 0);
        }),
      ),
    ),
  );

  it.effect(
    "revokes removed members from routing, replies and automations while keeping history",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "leave",
              name: "Leave room",
              members: [
                { botId: "bot-alice", handle: "Alice", sessionId: "session-alice" },
                { botId: "bot-bob", handle: "Bob", sessionId: "session-bob" },
              ],
            });
            const sent = yield* service.sendMessage({
              groupId: "leave",
              senderKind: "user",
              text: "@Alice and @Bob report",
              clientRequestId: "u-1",
            });
            assert.deepEqual(sent.targets, ["bot-alice", "bot-bob"]);

            const beforeLeft = yield* service.checkGroupAutomationAllowed({
              groupId: "leave",
              botId: "bot-alice",
              automationId: "auto-alice",
            });
            assert.isTrue(beforeLeft.ok);
            if (beforeLeft.ok) {
              assert.equal(beforeLeft.sessionId, "session-alice");
              assert.equal(beforeLeft.destination, "chat");
              assert.equal(beforeLeft.automationId, "auto-alice");
            }

            const removed = yield* service.removeMember({
              groupId: "leave",
              botId: "bot-alice",
            });
            assert.isNotNull(removed);
            assert.isFalse(removed?.active);
            assert.isString(removed?.leftAt);
            const members = yield* service.listMembers("leave");
            assert.isFalse(members.find((member) => member.botId === "bot-alice")?.active);
            assert.isTrue(members.find((member) => member.botId === "bot-bob")?.active);
            assert.lengthOf(yield* service.listMessages("leave"), 1);

            const state = yield* service.getTurnState("leave");
            const aliceTurn = state.turns.find((turn) => turn.botId === "bot-alice");
            const bobTurn = state.turns.find((turn) => turn.botId === "bot-bob");
            assert.equal(aliceTurn?.status, "cancelled");
            assert.equal(bobTurn?.status, "active");

            const late = yield* service.recordBotReply({
              groupId: "leave",
              botId: "bot-alice",
              turnGeneration: 0,
              text: "still here",
              clientRequestId: "late-alice",
            });
            assert.isFalse(late.ok);
            if (!late.ok) assert.equal(late.error, "member_left_group");

            const followUp = yield* service.sendMessage({
              groupId: "leave",
              senderKind: "user",
              text: "@Alice @Bob follow up",
              clientRequestId: "u-2",
            });
            assert.deepEqual(followUp.targets, ["bot-bob"]);

            const afterLeft = yield* service.checkGroupAutomationAllowed({
              groupId: "leave",
              botId: "bot-alice",
              automationId: "auto-alice",
            });
            assert.isFalse(afterLeft.ok);
            if (!afterLeft.ok) {
              assert.equal(afterLeft.error, "member_left_group");
              assert.equal(afterLeft.automationId, "auto-alice");
            }
            const bobAutomation = yield* service.checkGroupAutomationAllowed({
              groupId: "leave",
              botId: "bot-bob",
              automationId: "auto-bob",
            });
            assert.isTrue(bobAutomation.ok);

            const bobReply = yield* service.recordBotReply({
              groupId: "leave",
              botId: "bot-bob",
              turnGeneration: 0,
              text: "on it",
              clientRequestId: "bob-1",
            });
            assert.isTrue(bobReply.ok);
            assert.lengthOf(yield* service.listMessages("leave"), 3);
          }),
        ),
      ),
  );

  it.effect(
    "survives transient storage failures without losing commits or duplicating replies",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "recovery",
              name: "Recovery room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
            const committed = yield* service.sendMessage({
              groupId: "recovery",
              senderKind: "user",
              text: "@Alice hello",
              clientRequestId: "req-committed-1",
            });
            const before = yield* service.listMessages("recovery");
            assert.lengthOf(before, 1);
            assert.equal(before[0]?.id, committed.message.id);

            yield* runSql(
              "CREATE TRIGGER fail_bot_group_message BEFORE INSERT ON bot_group_messages WHEN NEW.client_request_id = 'req-fail-send' BEGIN SELECT RAISE(ABORT, 'simulated transient write failure'); END",
            );
            const failedSend = yield* Effect.flip(
              service.sendMessage({
                groupId: "recovery",
                senderKind: "user",
                text: "@Alice retry me",
                clientRequestId: "req-fail-send",
              }),
            );
            assert.isTrue(
              SqlError.isSqlError(failedSend) || failedSend._tag === "BotDatabaseError",
            );
            const afterFailure = yield* service.listMessages("recovery");
            assert.lengthOf(afterFailure, 1);
            assert.equal(afterFailure[0]?.id, committed.message.id);
            assert.lengthOf((yield* service.getTurnState("recovery")).turns, 1);

            yield* runSql("DROP TRIGGER fail_bot_group_message");
            const retriedSend = yield* service.sendMessage({
              groupId: "recovery",
              senderKind: "user",
              text: "@Alice retry me",
              clientRequestId: "req-fail-send",
            });
            assert.isFalse(retriedSend.replayed);
            assert.notEqual(retriedSend.message.id, committed.message.id);
            assert.lengthOf(yield* service.listMessages("recovery"), 2);

            yield* runSql(
              "CREATE TRIGGER fail_bot_group_reply BEFORE INSERT ON bot_group_messages WHEN NEW.client_request_id = 'req-fail-reply' BEGIN SELECT RAISE(ABORT, 'simulated transient write failure'); END",
            );
            const failedReply = yield* Effect.flip(
              service.recordBotReply({
                groupId: "recovery",
                botId: "bot-alice",
                turnGeneration: 0,
                text: "reply text",
                clientRequestId: "req-fail-reply",
              }),
            );
            assert.isTrue(
              SqlError.isSqlError(failedReply) || failedReply._tag === "BotDatabaseError",
            );
            assert.lengthOf(yield* service.listMessages("recovery"), 2);
            const afterReplyFailure = yield* service.getTurnState("recovery");
            assert.isTrue(afterReplyFailure.turns.every((turn) => turn.status === "active"));

            yield* runSql("DROP TRIGGER fail_bot_group_reply");
            const reply = yield* service.recordBotReply({
              groupId: "recovery",
              botId: "bot-alice",
              turnGeneration: 0,
              text: "reply text",
              clientRequestId: "req-fail-reply",
            });
            assert.isTrue(reply.ok);
            if (!reply.ok) return;
            const replayedReply = yield* service.recordBotReply({
              groupId: "recovery",
              botId: "bot-alice",
              turnGeneration: 0,
              text: "reply text",
              clientRequestId: "req-fail-reply",
            });
            assert.isTrue(replayedReply.ok);
            if (replayedReply.ok) {
              assert.isTrue(replayedReply.replayed);
              assert.equal(replayedReply.message.id, reply.message.id);
            }
            const finalMessages = yield* service.listMessages("recovery");
            assert.lengthOf(finalMessages, 3);
            assert.equal(
              finalMessages.filter((message) => message.clientRequestId === "req-fail-reply")
                .length,
              1,
            );
            assert.equal(finalMessages[0]?.id, committed.message.id);
          }),
        ),
      ),
  );

  it.effect(
    "attributes a reply to the mentioned machine, not to another machine's same bot id",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "shared-bot",
              name: "Shared bot room",
              members: [
                { botId: "bot-shared", machineId: "machine-a", handle: "alpha" },
                { botId: "bot-shared", machineId: "machine-b", handle: "beta" },
              ],
            });
            const sent = yield* service.sendMessage({
              groupId: "shared-bot",
              senderKind: "user",
              text: "@beta take this",
              clientRequestId: "user-1",
            });
            assert.deepEqual(sent.targets, ["remote:machine-b:bot-shared"]);
            const turn = (yield* service.getTurnState("shared-bot")).activeTurns[0];
            assert.equal(turn?.machineId, "machine-b");
            assert.equal(turn?.botId, "bot-shared");

            const reply = yield* service.recordBotReply({
              groupId: "shared-bot",
              botId: "bot-shared",
              machineId: "machine-b",
              turnGeneration: 0,
              text: "handled on beta",
              clientRequestId: "reply-beta",
            });
            assert.isTrue(reply.ok);
            const state = yield* service.getTurnState("shared-bot");
            assert.equal(
              state.turns.find((entry) => entry.status === "completed")?.machineId,
              "machine-b",
            );

            // machine-a never got a turn, so its late reply is stale, not a second answer.
            const otherMachine = yield* service.recordBotReply({
              groupId: "shared-bot",
              botId: "bot-shared",
              machineId: "machine-a",
              turnGeneration: 0,
              text: "from alpha",
              clientRequestId: "reply-alpha",
            });
            assert.isFalse(otherMachine.ok);
            if (!otherMachine.ok) assert.equal(otherMachine.error, "stale_turn_generation");

            // Both machines are active members of one bot id: the reply has no owner.
            const members = yield* service.listMembers("shared-bot");
            assert.deepEqual(
              members.filter((member) => member.active).map((member) => member.machineId),
              ["machine-a", "machine-b"],
            );
            const unscoped = yield* service.recordBotReply({
              groupId: "shared-bot",
              botId: "bot-shared",
              turnGeneration: 0,
              text: "which machine?",
              clientRequestId: "reply-unscoped",
            });
            assert.isFalse(unscoped.ok);
            if (!unscoped.ok) assert.equal(unscoped.error, "ambiguous_member_machine");
            assert.lengthOf(yield* service.listMessages("shared-bot"), 2);
          }),
        ),
      ),
  );

  it.effect("drives a real multi-bot room turn by turn and stops at the hop cap", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "drive",
            name: "Drive room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          yield* service.sendMessage({
            groupId: "drive",
            senderKind: "user",
            text: "@Alice start",
            clientRequestId: "u-1",
          });

          const calls: Array<{
            readonly botId: string;
            readonly hopDepth: number;
            readonly threadId: string | null;
            readonly history: number;
            readonly members: number;
            readonly scope: string;
          }> = [];
          const executor: BotGroups.BotGroupTurnExecutor = (turn) =>
            Effect.sync(() => {
              calls.push({
                botId: turn.turn.botId,
                hopDepth: turn.turn.hopDepth,
                threadId: turn.threadId,
                history: turn.messages.length,
                members: turn.members.length,
                scope: turn.messages[0]?.scope ?? "",
              });
              return turn.turn.botId === "bot-alice"
                ? { status: "replied" as const, text: "@Bob your turn" }
                : { status: "replied" as const, text: "@Alice again" };
            });

          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.deepEqual(
            calls.map((call) => call.botId),
            ["bot-alice", "bot-bob", "bot-alice", "bot-bob"],
          );
          assert.deepEqual(
            calls.map((call) => call.hopDepth),
            [1, 2, 3, 4],
          );
          assert.deepEqual(
            calls.map((call) => call.history),
            [1, 2, 3, 4],
          );
          assert.deepEqual(
            calls.map((call) => call.members),
            [2, 2, 2, 2],
          );
          assert.deepEqual(
            calls.map((call) => call.scope),
            ["group_room", "group_room", "group_room", "group_room"],
          );
          assert.isNull(calls[0]?.threadId);
          assert.equal(driven.replied, 4);
          assert.equal(driven.failed, 0);
          assert.equal(driven.stopped, 0);
          assert.isTrue(driven.loopStopped);

          const messages = yield* service.listMessages("drive");
          assert.lengthOf(messages, 5);
          assert.deepEqual(
            messages.slice(1).map((message) => message.hopDepth),
            [1, 2, 3, 4],
          );
          assert.isTrue(messages[4]?.loopStopped);
          assert.lengthOf((yield* service.getTurnState("drive")).activeTurns, 0);

          // Nothing is left to drive, so the executor is not asked again.
          const idle = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(idle.scanned, 0);
          assert.lengthOf(calls, 4);
        }),
      ),
    ),
  );

  it.effect("rejects a late group reply after stopGroupRun and never reopens the turn", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "late",
            name: "Late room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          yield* service.sendMessage({
            groupId: "late",
            senderKind: "user",
            text: "@Alice report",
            clientRequestId: "u-1",
          });

          // The owner stops the run while the bot is still answering.
          const executor: BotGroups.BotGroupTurnExecutor = () =>
            Effect.gen(function* () {
              const stopped = yield* service.stopGroupRun("late").pipe(Effect.orDie);
              assert.equal(stopped.cancelledTurns, 1);
              return { status: "replied" as const, text: "late answer" };
            });

          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(driven.replied, 0);
          assert.equal(driven.stopped, 1);
          assert.lengthOf(yield* service.listMessages("late"), 1);
          const state = yield* service.getTurnState("late");
          assert.equal(state.turnGeneration, 1);
          assert.isTrue(state.turns.every((turn) => turn.status === "cancelled"));
          assert.lengthOf(state.activeTurns, 0);
        }),
      ),
    ),
  );

  it.effect("rejects a member's reply when it left the room while the turn was in flight", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "leave-late",
            name: "Leave late room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          yield* service.sendMessage({
            groupId: "leave-late",
            senderKind: "user",
            text: "@Alice report",
            clientRequestId: "u-1",
          });

          const executor: BotGroups.BotGroupTurnExecutor = () =>
            Effect.gen(function* () {
              const removed = yield* service
                .removeMember({
                  groupId: "leave-late",
                  botId: "bot-alice",
                })
                .pipe(Effect.orDie);
              assert.isFalse(removed?.active);
              return { status: "replied" as const, text: "still here" };
            });

          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(driven.replied, 0);
          assert.equal(driven.stopped, 1);
          assert.lengthOf(yield* service.listMessages("leave-late"), 1);
          const state = yield* service.getTurnState("leave-late");
          assert.isTrue(
            state.turns
              .filter((turn) => turn.botId === "bot-alice")
              .every((turn) => turn.status === "cancelled"),
          );
        }),
      ),
    ),
  );

  it.effect("replays a group send and a driven reply without duplicating messages", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "idem-turns",
            name: "Idempotent turns",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          const first = yield* service.sendMessage({
            groupId: "idem-turns",
            senderKind: "user",
            text: "@Alice hello",
            clientRequestId: "same-send",
          });
          const replayedSend = yield* service.sendMessage({
            groupId: "idem-turns",
            senderKind: "user",
            text: "@Alice hello",
            clientRequestId: "same-send",
          });
          assert.isTrue(replayedSend.replayed);
          assert.equal(replayedSend.message.id, first.message.id);
          assert.lengthOf((yield* service.getTurnState("idem-turns")).activeTurns, 1);

          const executor: BotGroups.BotGroupTurnExecutor = () =>
            Effect.succeed({ status: "replied" as const, text: "first answer" });
          yield* service.drivePendingGroupTurns({ executor });
          assert.lengthOf(yield* service.listMessages("idem-turns"), 2);

          const next = yield* service.sendMessage({
            groupId: "idem-turns",
            senderKind: "user",
            text: "@Alice one more",
            clientRequestId: "second-send",
          });
          const nextState = yield* service.getTurnState("idem-turns");
          const turn = nextState.activeTurns.find(
            (entry) => entry.generation === next.turnGeneration,
          );
          assert.isDefined(turn);
          if (turn === undefined) return;
          const turnRequestId = `group-turn:${turn.turnId}`;
          const reply = yield* service.recordBotReply({
            groupId: "idem-turns",
            threadId: nextState.threadId,
            botId: turn.botId,
            machineId: turn.machineId,
            turnGeneration: turn.generation,
            text: "driven answer",
            clientRequestId: turnRequestId,
          });
          assert.isTrue(reply.ok);
          if (!reply.ok) return;
          const replayedReply = yield* service.recordBotReply({
            groupId: "idem-turns",
            threadId: nextState.threadId,
            botId: turn.botId,
            machineId: turn.machineId,
            turnGeneration: turn.generation,
            text: "driven answer",
            clientRequestId: turnRequestId,
          });
          assert.isTrue(replayedReply.ok);
          if (replayedReply.ok) {
            assert.isTrue(replayedReply.replayed);
            assert.equal(replayedReply.message.id, reply.message.id);
          }
          assert.lengthOf(yield* service.listMessages("idem-turns"), 4);
        }),
      ),
    ),
  );

  it.effect("isolates failing bot turns so the healthy sibling still answers", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "isolation",
            name: "Isolation room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
              { botId: "bot-carol", handle: "Carol" },
            ],
          });
          yield* service.sendMessage({
            groupId: "isolation",
            senderKind: "user",
            text: "@Alice @Bob @Carol report",
            clientRequestId: "u-1",
          });

          const calls: string[] = [];
          const executor: BotGroups.BotGroupTurnExecutor = (turn) => {
            calls.push(turn.turn.botId);
            if (turn.turn.botId === "bot-alice") {
              // A thrown failure must be stored as that turn's failure, not kill the drive.
              return Effect.die(new Error("model exploded"));
            }
            if (turn.turn.botId === "bot-carol") {
              return Effect.succeed({ status: "failed" as const, error: "no quota left" });
            }
            return Effect.succeed({ status: "replied" as const, text: "on it" });
          };

          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(driven.scanned, 3);
          assert.equal(driven.replied, 1);
          assert.equal(driven.failed, 2);
          assert.deepEqual(calls, ["bot-alice", "bot-bob", "bot-carol"]);

          const state = yield* service.getTurnState("isolation");
          const alice = state.turns.find((turn) => turn.botId === "bot-alice");
          const bob = state.turns.find((turn) => turn.botId === "bot-bob");
          const carol = state.turns.find((turn) => turn.botId === "bot-carol");
          assert.equal(alice?.status, "failed");
          assert.isString(alice?.finishedAt);
          assert.equal(bob?.status, "completed");
          assert.equal(carol?.status, "failed");
          assert.lengthOf(yield* service.listMessages("isolation"), 2);
          assert.equal((yield* service.listMessages("isolation"))[1]?.senderBotId, "bot-bob");

          // A failed turn is never retried, and the drive has nothing left to scan.
          const again = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(again.scanned, 0);
          assert.deepEqual(calls, ["bot-alice", "bot-bob", "bot-carol"]);
        }),
      ),
    ),
  );

  it.effect("marks an async-dispatched group turn so it is never dispatched twice", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "async",
            name: "Async room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          yield* service.sendMessage({
            groupId: "async",
            senderKind: "user",
            text: "@Alice think",
            clientRequestId: "u-1",
          });
          const calls: string[] = [];
          const executor: BotGroups.BotGroupTurnExecutor = (turn) => {
            calls.push(turn.turn.turnId);
            return Effect.succeed({ status: "dispatched_async" as const });
          };

          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(driven.dispatched, 1);
          assert.lengthOf(calls, 1);
          const state = yield* service.getTurnState("async");
          assert.equal(state.turns[0]?.status, "dispatched");
          assert.lengthOf(state.activeTurns, 1);

          const again = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(again.scanned, 0);
          assert.lengthOf(calls, 1);

          // The dispatched run posts its reply later under the same turn id.
          const reply = yield* service.recordBotReply({
            groupId: "async",
            botId: "bot-alice",
            machineId: "local",
            turnGeneration: 0,
            text: "async answer",
            clientRequestId: `group-turn:${calls[0]}`,
          });
          assert.isTrue(reply.ok);
          assert.lengthOf(yield* service.listMessages("async"), 2);
          assert.lengthOf((yield* service.getTurnState("async")).activeTurns, 0);
        }),
      ),
    ),
  );

  it.effect(
    "reconciles a dispatched group turn into the room and wakes the member it mentions",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "reconcile",
              name: "Reconcile room",
              members: [
                { botId: "bot-alice", handle: "Alice" },
                { botId: "bot-bob", handle: "Bob" },
              ],
            });
            yield* service.sendMessage({
              groupId: "reconcile",
              senderKind: "user",
              text: "@Alice start",
              clientRequestId: "u-1",
            });

            const executor: BotGroups.BotGroupTurnExecutor = (turn) =>
              Effect.succeed({
                status: "dispatched_async" as const,
                threadId: `thread:${turn.turn.botId}`,
                runId: `run:${turn.turn.botId}:${turn.turn.hopDepth}`,
                environmentId: "env-test",
              });
            const checks: string[] = [];
            const scripted: Record<string, "pending" | "completed" | "failed" | "empty"> = {
              "bot-alice": "pending",
            };
            const checkDispatchedTurn: BotGroups.BotGroupDispatchedTurnChecker = (turn) => {
              const state = scripted[turn.turn.botId] ?? "pending";
              checks.push(`${turn.turn.botId}:${state}`);
              if (state === "completed") {
                return Effect.succeed({ status: "completed" as const, text: "Done @Bob" });
              }
              if (state === "failed") {
                return Effect.succeed({ status: "failed" as const, error: "run_died" });
              }
              if (state === "empty") {
                return Effect.succeed({ status: "completed" as const, text: "   " });
              }
              return Effect.succeed({ status: "pending" as const });
            };

            const first = yield* service.drivePendingGroupTurns({
              executor,
              checkDispatchedTurn,
            });
            assert.equal(first.dispatched, 1);
            assert.equal(first.replied, 0);
            assert.lengthOf(checks, 0);
            const dispatched = (yield* service.getTurnState("reconcile")).turns[0];
            assert.equal(dispatched?.status, "dispatched");
            assert.equal(dispatched?.dispatchedThreadId, "thread:bot-alice");
            assert.equal(dispatched?.dispatchedRunId, "run:bot-alice:1");
            assert.equal(dispatched?.dispatchedEnvironmentId, "env-test");

            // A run that is still working keeps its turn in flight, metadata and all.
            const pending = yield* service.drivePendingGroupTurns({
              executor,
              checkDispatchedTurn,
            });
            assert.equal(pending.replied, 0);
            assert.equal(pending.dispatched, 0);
            assert.deepEqual(checks, ["bot-alice:pending"]);
            const stillDispatched = (yield* service.getTurnState("reconcile")).turns[0];
            assert.equal(stillDispatched?.status, "dispatched");
            assert.equal(stillDispatched?.dispatchedRunId, "run:bot-alice:1");

            // Its finished text is the room reply, and the member it mentions wakes in this call.
            scripted["bot-alice"] = "completed";
            const completed = yield* service.drivePendingGroupTurns({
              executor,
              checkDispatchedTurn,
            });
            assert.equal(completed.replied, 1);
            assert.equal(completed.dispatched, 1);
            const messages = yield* service.listMessages("reconcile");
            assert.lengthOf(messages, 2);
            assert.equal(messages[1]?.senderBotId, "bot-alice");
            assert.equal(messages[1]?.text, "Done @Bob");
            const afterReply = yield* service.getTurnState("reconcile");
            assert.equal(afterReply.turns[0]?.status, "completed");
            const bobTurn = afterReply.turns.find((turn) => turn.botId === "bot-bob");
            assert.equal(bobTurn?.status, "dispatched");
            assert.equal(bobTurn?.dispatchedRunId, "run:bot-bob:2");

            // A run that dies settles its turn instead of leaving the room waiting forever.
            scripted["bot-bob"] = "failed";
            const failed = yield* service.drivePendingGroupTurns({ executor, checkDispatchedTurn });
            assert.equal(failed.failed, 1);
            assert.equal(failed.replied, 0);
            assert.lengthOf(yield* service.listMessages("reconcile"), 2);
            const settled = yield* service.getTurnState("reconcile");
            assert.equal(settled.turns.find((turn) => turn.botId === "bot-bob")?.status, "failed");
            assert.lengthOf(settled.activeTurns, 0);
          }),
        ),
      ),
  );

  it.effect("settles a dispatched turn whose run finished with no reply text", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "empty-reply",
            name: "Empty reply room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          yield* service.sendMessage({
            groupId: "empty-reply",
            senderKind: "user",
            text: "@Alice answer",
            clientRequestId: "u-1",
          });
          yield* service.drivePendingGroupTurns({
            executor: () => Effect.succeed({ status: "dispatched_async" as const, runId: "run-1" }),
          });
          const driven = yield* service.drivePendingGroupTurns({
            executor: () => Effect.die("the reconciler must not re-dispatch a settled turn"),
            checkDispatchedTurn: () =>
              Effect.succeed({ status: "completed" as const, text: " \n " }),
          });
          assert.equal(driven.failed, 1);
          assert.equal(driven.replied, 0);
          const state = yield* service.getTurnState("empty-reply");
          assert.equal(state.turns[0]?.status, "failed");
          assert.lengthOf(state.activeTurns, 0);
          assert.lengthOf(yield* service.listMessages("empty-reply"), 1);

          // F9: a checker that cannot read the thread is not proof the run failed. The turn stays
          // dispatched so a transient read failure can never swallow a reply that still arrives.
          yield* service.sendMessage({
            groupId: "empty-reply",
            senderKind: "user",
            text: "@Alice retry",
            clientRequestId: "u-2",
          });
          yield* service.drivePendingGroupTurns({
            executor: () => Effect.succeed({ status: "dispatched_async" as const }),
          });
          const thrown = yield* service.drivePendingGroupTurns({
            executor: () => Effect.die("nothing to run"),
            checkDispatchedTurn: () => Effect.die(new Error("projection unavailable")),
          });
          assert.equal(thrown.failed, 0);
          assert.equal((yield* service.getTurnState("empty-reply")).turns[1]?.status, "dispatched");

          // Once the projection is readable again the same turn settles normally.
          const recovered = yield* service.drivePendingGroupTurns({
            executor: () => Effect.die("nothing to run"),
            checkDispatchedTurn: () =>
              Effect.succeed({ status: "completed" as const, text: "Recovered reply" }),
          });
          assert.equal(recovered.replied, 1);
          const recoveredState = yield* service.getTurnState("empty-reply");
          assert.equal(recoveredState.turns[1]?.status, "completed");
          assert.lengthOf(yield* service.listMessages("empty-reply"), 3);
        }),
      ),
    ),
  );

  it.effect("never reopens a turn its executor stopped while dispatching", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "stop-dispatch",
            name: "Stop dispatch room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          yield* service.sendMessage({
            groupId: "stop-dispatch",
            senderKind: "user",
            text: "@Alice go",
            clientRequestId: "u-1",
          });
          const executor: BotGroups.BotGroupTurnExecutor = () =>
            Effect.gen(function* () {
              const stopped = yield* service.stopGroupRun("stop-dispatch").pipe(Effect.orDie);
              assert.equal(stopped.cancelledTurns, 1);
              return {
                status: "dispatched_async" as const,
                threadId: "thread:stopped",
                runId: "run:stopped",
              };
            });
          const driven = yield* service.drivePendingGroupTurns({ executor });
          assert.equal(driven.dispatched, 0);
          assert.equal(driven.stopped, 1);
          const state = yield* service.getTurnState("stop-dispatch");
          assert.isTrue(state.turns.every((turn) => turn.status === "cancelled"));
          assert.isTrue(state.turns.every((turn) => turn.dispatchedRunId === undefined));
          assert.lengthOf(state.activeTurns, 0);
        }),
      ),
    ),
  );

  it.effect(
    "drives a member registered under this host's real environment id, not a remote one",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "machines",
              name: "Machines room",
              members: [
                { botId: "bot-alice", machineId: "env-real-1", handle: "Alice" },
                { botId: "bot-bob", machineId: "env-remote-2", handle: "Bob" },
              ],
            });
            yield* service.sendMessage({
              groupId: "machines",
              senderKind: "user",
              text: "@Alice @Bob report",
              clientRequestId: "u-1",
            });
            const executor: BotGroups.BotGroupTurnExecutor = (turn) =>
              Effect.succeed({ status: "replied" as const, text: `${turn.turn.handle} here` });

            const local = yield* service.drivePendingGroupTurns({
              executor,
              localMachineIds: ["local"],
            });
            assert.equal(local.scanned, 0);
            assert.equal(local.replied, 0);
            assert.equal(local.skipped, 0);
            assert.lengthOf((yield* service.getTurnState("machines")).activeTurns, 2);

            // The legacy sentinel and this host's real environment id are both this process.
            const own = yield* service.drivePendingGroupTurns({
              executor,
              localMachineIds: ["local", "env-real-1"],
            });
            assert.equal(own.scanned, 1);
            assert.equal(own.replied, 1);
            assert.equal(own.skipped, 0);
            const afterOwn = yield* service.getTurnState("machines");
            assert.equal(
              afterOwn.turns.find((turn) => turn.botId === "bot-alice")?.status,
              "completed",
            );
            assert.equal(afterOwn.turns.find((turn) => turn.botId === "bot-bob")?.status, "active");

            // The remote machine's own driver is the one allowed to answer its turn.
            const remote = yield* service.drivePendingGroupTurns({
              executor,
              localMachineIds: ["env-remote-2"],
            });
            assert.equal(remote.scanned, 1);
            assert.equal(remote.replied, 1);
            const afterRemote = yield* service.getTurnState("machines");
            assert.isTrue(afterRemote.turns.every((turn) => turn.status === "completed"));
            assert.lengthOf(afterRemote.activeTurns, 0);
          }),
        ),
      ),
  );

  it.effect(
    "refuses a reused reply key with different text and scopes a bot sender by machine",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "conflict",
              name: "Conflict room",
              members: [
                { botId: "bot-shared", machineId: "machine-a", handle: "alpha" },
                { botId: "bot-shared", machineId: "machine-b", handle: "beta" },
              ],
            });
            yield* service.sendMessage({
              groupId: "conflict",
              senderKind: "user",
              text: "@beta take this",
              clientRequestId: "u-1",
            });
            const reply = yield* service.recordBotReply({
              groupId: "conflict",
              botId: "bot-shared",
              machineId: "machine-b",
              turnGeneration: 0,
              text: "handled on beta",
              clientRequestId: "reply-1",
            });
            assert.isTrue(reply.ok);
            const replay = yield* service.recordBotReply({
              groupId: "conflict",
              botId: "bot-shared",
              machineId: "machine-b",
              turnGeneration: 0,
              text: "handled on beta",
              clientRequestId: "reply-1",
            });
            assert.isTrue(replay.ok);
            if (replay.ok) assert.isTrue(replay.replayed);
            const conflict = yield* service.recordBotReply({
              groupId: "conflict",
              botId: "bot-shared",
              machineId: "machine-b",
              turnGeneration: 0,
              text: "something else entirely",
              clientRequestId: "reply-1",
            });
            assert.isFalse(conflict.ok);
            if (!conflict.ok) assert.equal(conflict.error, "client_request_conflict");
            assert.lengthOf(yield* service.listMessages("conflict"), 2);

            // A bot id that is a member on two machines has no author without its machine.
            const ambiguous = yield* Effect.flip(
              service.sendMessage({
                groupId: "conflict",
                senderKind: "bot",
                senderBotId: "bot-shared",
                text: "@alpha ping",
                clientRequestId: "bot-ambiguous",
              }),
            );
            assert.equal(ambiguous._tag, "BotGroupAmbiguousMemberError");
            const scoped = yield* service.sendMessage({
              groupId: "conflict",
              senderKind: "bot",
              senderBotId: "bot-shared",
              senderMachineId: "machine-b",
              text: "on beta",
              clientRequestId: "bot-scoped",
            });
            assert.equal(scoped.message.senderBotId, "bot-shared");
            assert.deepEqual(scoped.targets, []);
          }),
        ),
      ),
  );

  it.effect(
    "completes quiet NO_REPLY group turns without posting a message or failing the turn",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "quiet",
              name: "Quiet room",
              members: [
                { botId: "bot-alice", handle: "Alice" },
                { botId: "bot-bob", handle: "Bob" },
              ],
            });

            yield* service.sendMessage({
              groupId: "quiet",
              senderKind: "user",
              text: "@Alice stay quiet",
              clientRequestId: "u-1",
            });
            const executorQuiet: BotGroups.BotGroupTurnExecutor = () =>
              Effect.succeed({ status: "quiet" as const });
            const drivenQuiet = yield* service.drivePendingGroupTurns({ executor: executorQuiet });
            assert.equal(drivenQuiet.quiet, 1);
            assert.equal(drivenQuiet.failed, 0);
            assert.equal(drivenQuiet.replied, 0);
            assert.lengthOf(yield* service.listMessages("quiet"), 1);
            let state = yield* service.getTurnState("quiet");
            assert.equal(state.turns[0]?.status, "completed");
            assert.isString(state.turns[0]?.finishedAt);
            assert.lengthOf(state.activeTurns, 0);

            yield* service.sendMessage({
              groupId: "quiet",
              senderKind: "user",
              text: "@Bob async quiet",
              clientRequestId: "u-2",
            });
            yield* service.drivePendingGroupTurns({
              executor: () =>
                Effect.succeed({
                  status: "dispatched_async" as const,
                  threadId: "thread-bob",
                  runId: "run-bob",
                }),
            });
            const checks: Array<string> = [];
            const checker: BotGroups.BotGroupDispatchedTurnChecker = (turn) => {
              checks.push(turn.turn.botId);
              return Effect.succeed({ status: "quiet" as const });
            };
            const drivenReconcile = yield* service.drivePendingGroupTurns({
              executor: () => Effect.die("no active turns to run"),
              checkDispatchedTurn: checker,
            });
            assert.deepEqual(checks, ["bot-bob"]);
            assert.equal(drivenReconcile.quiet, 1);
            assert.equal(drivenReconcile.failed, 0);
            assert.lengthOf(yield* service.listMessages("quiet"), 2);
            state = yield* service.getTurnState("quiet");
            assert.equal(state.turns.find((turn) => turn.botId === "bot-bob")?.status, "completed");
            assert.lengthOf(state.activeTurns, 0);

            // The explicit helper lets the outcome service's group deliverer settle a quiet turn.
            yield* service.sendMessage({
              groupId: "quiet",
              senderKind: "user",
              text: "@Alice direct quiet",
              clientRequestId: "u-3",
            });
            const active = (yield* service.getTurnState("quiet")).activeTurns.find(
              (turn) => turn.botId === "bot-alice",
            );
            assert.isDefined(active);
            if (active === undefined) return;
            const settleInput = {
              groupId: "quiet",
              turnId: active.turnId,
              botId: active.botId,
              machineId: active.machineId,
              generation: active.generation,
            };
            assert.isTrue(yield* service.settleQuietBotTurn(settleInput));
            assert.lengthOf(yield* service.listMessages("quiet"), 3);
            state = yield* service.getTurnState("quiet");
            assert.equal(
              state.turns.find((turn) => turn.turnId === active.turnId)?.status,
              "completed",
            );
            assert.lengthOf(state.activeTurns, 0);
            assert.isTrue(yield* service.settleQuietBotTurn(settleInput));
            assert.isFalse(
              yield* service.settleQuietBotTurn({
                ...settleInput,
                generation: active.generation + 1,
              }),
            );
          }),
        ),
      ),
  );

  it.effect(
    "fails pending and dispatched turns whose member was deactivated instead of dispatching them",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "inactive",
              name: "Inactive room",
              members: [
                { botId: "bot-alice", handle: "Alice" },
                { botId: "bot-bob", handle: "Bob" },
              ],
            });
            yield* service.sendMessage({
              groupId: "inactive",
              senderKind: "user",
              text: "@Alice @Bob report",
              clientRequestId: "u-1",
            });
            // deleteBot flips the member inactive without cancelling its turns like removeMember does.
            yield* runSql(
              "UPDATE bot_group_members SET active = 0, left_at = '2026-06-01T00:00:00.000Z' WHERE group_id = 'inactive' AND bot_id = 'bot-alice'",
            );
            const calls: Array<string> = [];
            const driven = yield* service.drivePendingGroupTurns({
              executor: (turn) => {
                calls.push(turn.turn.botId);
                return Effect.succeed({ status: "replied" as const, text: "here" });
              },
            });
            assert.deepEqual(calls, ["bot-bob"]);
            assert.equal(driven.failed, 1);
            assert.equal(driven.replied, 1);
            assert.lengthOf(yield* service.listMessages("inactive"), 2);
            let state = yield* service.getTurnState("inactive");
            assert.equal(state.turns.find((turn) => turn.botId === "bot-alice")?.status, "failed");
            assert.equal(state.turns.find((turn) => turn.botId === "bot-bob")?.status, "completed");
            assert.lengthOf(state.activeTurns, 0);

            yield* service.createGroup({
              id: "inactive-dispatched",
              name: "Inactive dispatched room",
              members: [{ botId: "bot-carol", handle: "Carol" }],
            });
            yield* service.sendMessage({
              groupId: "inactive-dispatched",
              senderKind: "user",
              text: "@Carol async",
              clientRequestId: "u-2",
            });
            yield* service.drivePendingGroupTurns({
              executor: () =>
                Effect.succeed({ status: "dispatched_async" as const, runId: "run-carol" }),
            });
            yield* runSql(
              "UPDATE bot_group_members SET active = 0, left_at = '2026-06-01T00:00:00.000Z' WHERE group_id = 'inactive-dispatched' AND bot_id = 'bot-carol'",
            );
            const checks: Array<string> = [];
            const reconciled = yield* service.drivePendingGroupTurns({
              executor: () => Effect.die("no active turns to run"),
              checkDispatchedTurn: () => {
                checks.push("called");
                return Effect.succeed({ status: "quiet" as const });
              },
            });
            assert.lengthOf(checks, 0);
            assert.equal(reconciled.failed, 1);
            state = yield* service.getTurnState("inactive-dispatched");
            assert.equal(state.turns[0]?.status, "failed");
            assert.lengthOf(state.activeTurns, 0);
          }),
        ),
      ),
  );

  it.effect("drives interleaved turns across two isolated group rooms and threads", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "room-a",
            name: "Room A",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          yield* service.createGroup({
            id: "room-b",
            name: "Room B",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          const design = yield* service.newThread({
            groupId: "room-a",
            title: "Design",
            id: "thread-design",
          });
          const ops = yield* service.newThread({
            groupId: "room-a",
            title: "Ops",
            id: "thread-ops",
          });
          yield* service.sendMessage({
            groupId: "room-a",
            threadId: design.id,
            senderKind: "user",
            text: "@Alice and @Bob plan design",
            clientRequestId: "a-design-1",
          });
          yield* service.sendMessage({
            groupId: "room-a",
            threadId: ops.id,
            senderKind: "user",
            text: "@Alice plan ops",
            clientRequestId: "a-ops-1",
          });
          yield* service.sendMessage({
            groupId: "room-b",
            senderKind: "user",
            text: "@Alice plan room b",
            clientRequestId: "b-1",
          });

          const calls: Array<string> = [];
          const driven = yield* service.drivePendingGroupTurns({
            executor: (turn) => {
              calls.push(`${turn.group.id}:${turn.threadId ?? "root"}:${turn.turn.botId}`);
              return Effect.succeed({
                status: "replied" as const,
                text: `${turn.group.name} answer from ${turn.turn.handle}`,
              });
            },
          });
          assert.equal(driven.replied, 4);
          assert.equal(driven.failed, 0);
          assert.deepEqual(
            calls.toSorted(),
            [
              "room-a:thread-design:bot-alice",
              "room-a:thread-design:bot-bob",
              "room-a:thread-ops:bot-alice",
              "room-b:root:bot-alice",
            ].toSorted(),
          );

          const designMessages = yield* service.listMessages("room-a", design.id);
          const opsMessages = yield* service.listMessages("room-a", ops.id);
          const roomBMessages = yield* service.listMessages("room-b");
          assert.lengthOf(designMessages, 3);
          assert.lengthOf(opsMessages, 2);
          assert.lengthOf(roomBMessages, 2);
          assert.isTrue(
            designMessages.every(
              (message) => /Room A/.test(message.text) || message.senderKind === "user",
            ),
          );
          assert.isTrue(
            opsMessages.every(
              (message) => /Room A/.test(message.text) || message.senderKind === "user",
            ),
          );
          assert.isTrue(
            roomBMessages.every(
              (message) => /Room B/.test(message.text) || message.senderKind === "user",
            ),
          );
          assert.lengthOf((yield* service.getTurnState("room-a", design.id)).activeTurns, 0);
          assert.lengthOf((yield* service.getTurnState("room-a", ops.id)).activeTurns, 0);
          assert.lengthOf((yield* service.getTurnState("room-b")).activeTurns, 0);
        }),
      ),
    ),
  );

  it.effect(
    "anchors recordBotReply to the exact turnId when a bot has multiple in-flight turns",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "turn-anchor",
              name: "Turn anchor",
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
            yield* service.sendMessage({
              groupId: "turn-anchor",
              senderKind: "user",
              text: "@Alice first",
              clientRequestId: "anchor-u1",
            });
            yield* service.sendMessage({
              groupId: "turn-anchor",
              senderKind: "user",
              text: "@Alice second",
              clientRequestId: "anchor-u2",
            });
            const before = yield* service.getTurnState("turn-anchor");
            assert.lengthOf(before.turns, 2);
            const firstTurn = before.turns[0];
            const secondTurn = before.turns[1];
            assert.isDefined(firstTurn);
            assert.isDefined(secondTurn);
            if (firstTurn === undefined || secondTurn === undefined) return;
            const secondReply = yield* service.recordBotReply({
              groupId: "turn-anchor",
              botId: "bot-alice",
              machineId: "local",
              turnId: secondTurn.turnId,
              turnGeneration: before.turnGeneration,
              text: "second reply",
              clientRequestId: "anchor-reply-2",
            });
            assert.isTrue(secondReply.ok);
            const midway = yield* service.getTurnState("turn-anchor");
            assert.equal(
              midway.turns.find((turn) => turn.turnId === secondTurn.turnId)?.status,
              "completed",
            );
            assert.equal(
              midway.turns.find((turn) => turn.turnId === firstTurn.turnId)?.status,
              "active",
            );
            const firstReply = yield* service.recordBotReply({
              groupId: "turn-anchor",
              botId: "bot-alice",
              machineId: "local",
              turnId: firstTurn.turnId,
              turnGeneration: before.turnGeneration,
              text: "first reply",
              clientRequestId: "anchor-reply-1",
            });
            assert.isTrue(firstReply.ok);
            const after = yield* service.getTurnState("turn-anchor");
            assert.isTrue(after.turns.every((turn) => turn.status === "completed"));
            assert.lengthOf(after.activeTurns, 0);
          }),
        ),
      ),
  );

  it.effect("paginates threads and messages with keyset cursors and validates bounds", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({ id: "paged-group", name: "Paged room" });
          for (const threadId of ["t1", "t2", "t3", "t4", "t5"]) {
            yield* service.newThread({ groupId: "paged-group", id: threadId, title: threadId });
          }
          yield* runSql(`
            UPDATE bot_group_threads
            SET created_at = CASE thread_id
              WHEN 't1' THEN '2026-01-01T00:00:01.000Z'
              WHEN 't2' THEN '2026-01-01T00:00:01.000Z'
              WHEN 't3' THEN '2026-01-01T00:00:02.000Z'
              WHEN 't4' THEN '2026-01-01T00:00:03.000Z'
              WHEN 't5' THEN '2026-01-01T00:00:03.000Z'
            END
            WHERE group_id = 'paged-group'
          `);

          const firstThreads = yield* service.listThreadsPage({ groupId: "paged-group", limit: 2 });
          assert.deepEqual(
            firstThreads.threads.map((thread) => thread.id),
            ["t1", "t2"],
          );
          assert.isNotNull(firstThreads.nextCursor);
          const secondThreads = yield* service.listThreadsPage({
            groupId: "paged-group",
            limit: 2,
            cursor: firstThreads.nextCursor ?? "",
          });
          assert.deepEqual(
            secondThreads.threads.map((thread) => thread.id),
            ["t3", "t4"],
          );
          assert.isNotNull(secondThreads.nextCursor);
          const thirdThreads = yield* service.listThreadsPage({
            groupId: "paged-group",
            limit: 2,
            cursor: secondThreads.nextCursor ?? "",
          });
          assert.deepEqual(
            thirdThreads.threads.map((thread) => thread.id),
            ["t5"],
          );
          assert.isNull(thirdThreads.nextCursor);

          const malformed = yield* service
            .listThreadsPage({ groupId: "paged-group", cursor: "not a cursor" })
            .pipe(Effect.flip);
          assert.equal(malformed._tag, "BotGroupValidationError");
          if (malformed._tag === "BotGroupValidationError") {
            assert.equal(malformed.field, "cursor");
          }
          const emptyCursor = yield* service
            .listThreadsPage({ groupId: "paged-group", cursor: "e30" })
            .pipe(Effect.flip);
          assert.equal(emptyCursor._tag, "BotGroupValidationError");

          for (let index = 1; index <= 5; index += 1) {
            yield* service.sendMessage({
              groupId: "paged-group",
              threadId: "t1",
              senderKind: "user",
              text: `Message ${index}`,
              clientRequestId: `paged-msg-${index}`,
            });
          }

          const allMessages = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
          });
          assert.deepEqual(
            allMessages.messages.map((message) => message.sequence),
            [1, 2, 3, 4, 5],
          );
          assert.isFalse(allMessages.hasMore);
          assert.isFalse(allMessages.hasMoreOlder);
          assert.isFalse(allMessages.hasMoreNewer);
          assert.equal(allMessages.nextAfterSequence, 5);
          assert.equal(allMessages.latestSequence, 5);

          const newest = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
            limit: 2,
          });
          assert.deepEqual(
            newest.messages.map((message) => message.sequence),
            [4, 5],
          );
          assert.isTrue(newest.hasMore);
          assert.isTrue(newest.hasMoreOlder);
          assert.isFalse(newest.hasMoreNewer);
          assert.equal(newest.nextAfterSequence, 5);
          assert.equal(newest.latestSequence, 5);

          const before = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
            beforeSequence: 5,
            limit: 2,
          });
          assert.deepEqual(
            before.messages.map((message) => message.sequence),
            [3, 4],
          );
          assert.isTrue(before.hasMore);
          assert.isTrue(before.hasMoreOlder);
          assert.isTrue(before.hasMoreNewer);
          assert.equal(before.nextAfterSequence, 4);
          assert.equal(before.latestSequence, 5);

          const oldest = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
            beforeSequence: 3,
            limit: 2,
          });
          assert.deepEqual(
            oldest.messages.map((message) => message.sequence),
            [1, 2],
          );
          assert.isFalse(oldest.hasMore);
          assert.isFalse(oldest.hasMoreOlder);
          assert.isTrue(oldest.hasMoreNewer);
          assert.equal(oldest.nextAfterSequence, 2);

          const after = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
            afterSequence: 2,
            limit: 2,
          });
          assert.deepEqual(
            after.messages.map((message) => message.sequence),
            [3, 4],
          );
          assert.isTrue(after.hasMore);
          assert.isTrue(after.hasMoreOlder);
          assert.isTrue(after.hasMoreNewer);
          assert.equal(after.nextAfterSequence, 4);
          assert.equal(after.latestSequence, 5);

          const afterTail = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "t1",
            afterSequence: 4,
            limit: 2,
          });
          assert.deepEqual(
            afterTail.messages.map((message) => message.sequence),
            [5],
          );
          assert.isFalse(afterTail.hasMore);
          assert.isTrue(afterTail.hasMoreOlder);
          assert.isFalse(afterTail.hasMoreNewer);
          assert.equal(afterTail.nextAfterSequence, 5);

          const bothBounds = yield* service
            .listMessagesPage({
              groupId: "paged-group",
              threadId: "t1",
              beforeSequence: 4,
              afterSequence: 1,
            })
            .pipe(Effect.flip);
          assert.equal(bothBounds._tag, "BotGroupValidationError");
          if (bothBounds._tag === "BotGroupValidationError") {
            assert.equal(bothBounds.field, "beforeSequence");
          }

          const unknownThread = yield* service
            .listMessagesPage({
              groupId: "paged-group",
              threadId: "missing",
            })
            .pipe(Effect.flip);
          assert.equal(unknownThread._tag, "BotGroupThreadNotFoundError");
          if (unknownThread._tag === "BotGroupThreadNotFoundError") {
            assert.equal(unknownThread.groupId, "paged-group");
            assert.equal(unknownThread.threadId, "missing");
          }
          const roomLevel = yield* service.listMessagesPage({
            groupId: "paged-group",
            threadId: "",
          });
          assert.deepEqual(roomLevel.messages, []);
        }),
      ),
    ),
  );

  it.effect("deleteGroup closes member chats, bindings and cancels that group's outcomes", () =>
    withTempDir((stateDir) =>
      withFullSchemaBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          const database = yield* BotPersistence.BotDatabase;
          yield* service.createGroup({
            id: "group-delete",
            name: "Delete cleanup",
            members: [{ botId: "bot-delete", handle: "Delete" }],
          });
          yield* runSql(
            "INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('bot-delete', 'Delete', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO chats (chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at) VALUES ('chat-group-delete', 'bot-delete', 'group', 'Delete cleanup', 'open', '{}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO chat_bindings (chat_id, generation, bot_id, environment_id, thread_id, status, operation_id, is_current, failure_json, created_at, updated_at) VALUES ('chat-group-delete', 2, 'bot-delete', 'env-test', 'thread-group-delete', 'ready', 'op-delete', 1, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO bot_group_member_chats (group_id, group_thread_id, machine_id, bot_id, chat_id, created_at, updated_at) VALUES ('group-delete', 'thread-group-delete', 'machine-a', 'bot-delete', 'chat-group-delete', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO bot_run_outcomes (outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind, consumer_ref_json, result_state, run_wait_started_at, created_at, updated_at) VALUES ('outcome-delete-group', 'bot-delete', 'env-test', 'thread-group-delete', 'cmd-delete-group', 'group', '{\"groupId\":\"group-delete\"}', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO bot_run_outcomes (outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind, consumer_ref_json, result_state, run_wait_started_at, created_at, updated_at) VALUES ('outcome-keep-group', 'bot-delete', 'env-test', 'thread-group-delete', 'cmd-keep-group', 'group', '{\"groupId\":\"other-group\"}', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );

          assert.isTrue(yield* service.deleteGroup("group-delete"));

          const rows = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.all({
                chats: sql<{ readonly status: string; readonly closed_at: string | null }>`
                  SELECT status, closed_at FROM chats WHERE chat_id = 'chat-group-delete'
                `,
                bindings: sql<{ readonly status: string; readonly is_current: number }>`
                  SELECT status, is_current FROM chat_bindings
                  WHERE chat_id = 'chat-group-delete'
                `,
                outcomes: sql<{
                  readonly outcome_id: string;
                  readonly result_state: string;
                  readonly error_code: string | null;
                }>`
                  SELECT outcome_id, result_state, error_code FROM bot_run_outcomes
                  ORDER BY outcome_id ASC
                `,
              }),
            ),
          );
          assert.equal(rows.chats[0]?.status, "closed");
          assert.isString(rows.chats[0]?.closed_at);
          assert.equal(rows.bindings[0]?.status, "closed");
          assert.equal(Number(rows.bindings[0]?.is_current), 0);
          const deletedOutcome = rows.outcomes.find(
            (row) => row.outcome_id === "outcome-delete-group",
          );
          assert.equal(deletedOutcome?.result_state, "interrupted");
          assert.equal(deletedOutcome?.error_code, "group_deleted");
          const keptOutcome = rows.outcomes.find((row) => row.outcome_id === "outcome-keep-group");
          assert.equal(keptOutcome?.result_state, "pending");
        }),
      ),
    ),
  );

  it.effect(
    "deleteThread removes one topic's messages, turn state, member chats and open outcomes without touching siblings",
    () =>
      withTempDir((stateDir) =>
        withFullSchemaBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const database = yield* BotPersistence.BotDatabase;
            yield* service.createGroup({
              id: "topic-delete",
              name: "Topic delete room",
              members: [{ botId: "bot-delete", handle: "Delete" }],
            });
            yield* service.newThread({
              groupId: "topic-delete",
              id: "topic-keep",
              title: "Keep",
            });
            yield* service.newThread({
              groupId: "topic-delete",
              id: "topic-target",
              title: "Target",
            });
            yield* service.sendMessage({
              groupId: "topic-delete",
              threadId: "topic-target",
              senderKind: "user",
              text: "@Delete target message",
              clientRequestId: "topic-target-msg",
            });
            yield* service.sendMessage({
              groupId: "topic-delete",
              threadId: "topic-keep",
              senderKind: "user",
              text: "@Delete keep message",
              clientRequestId: "topic-keep-msg",
            });
            yield* runSql(
              "INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('bot-delete', 'Delete', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO chats (chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at) VALUES ('chat-topic-target', 'bot-delete', 'group', 'Target chat', 'open', '{}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO chats (chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at) VALUES ('chat-topic-keep', 'bot-delete', 'group', 'Keep chat', 'open', '{}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO chat_bindings (chat_id, generation, bot_id, environment_id, thread_id, status, operation_id, is_current, failure_json, created_at, updated_at) VALUES ('chat-topic-target', 2, 'bot-delete', 'env-test', 'native-target', 'ready', 'op-target', 1, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO chat_bindings (chat_id, generation, bot_id, environment_id, thread_id, status, operation_id, is_current, failure_json, created_at, updated_at) VALUES ('chat-topic-keep', 2, 'bot-delete', 'env-test', 'native-keep', 'ready', 'op-keep', 1, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO bot_group_member_chats (group_id, group_thread_id, machine_id, bot_id, chat_id, created_at, updated_at) VALUES ('topic-delete', 'topic-target', 'machine-a', 'bot-delete', 'chat-topic-target', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO bot_group_member_chats (group_id, group_thread_id, machine_id, bot_id, chat_id, created_at, updated_at) VALUES ('topic-delete', 'topic-keep', 'machine-a', 'bot-delete', 'chat-topic-keep', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            const insertOutcome = (input: {
              readonly id: string;
              readonly commandId: string;
              readonly consumerRef: string;
              readonly resultState: string;
              readonly resultRevision: number;
              readonly settledAt?: string;
              readonly nextCheckAt?: string;
              readonly updatedAt?: string;
            }) =>
              database.transaction(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) => sql`
                  INSERT INTO bot_run_outcomes (
                    outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
                    consumer_ref_json, result_state, result_revision, error_code, error_message,
                    settled_at, next_check_at, run_wait_started_at, created_at, updated_at
                  ) VALUES (
                    ${input.id}, 'bot-delete', 'env-test', 'native-thread', ${input.commandId},
                    'group', ${input.consumerRef}, ${input.resultState}, ${input.resultRevision},
                    NULL, NULL, ${input.settledAt ?? null}, ${input.nextCheckAt ?? null},
                    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
                    ${input.updatedAt ?? "2026-01-01T00:00:00.000Z"}
                  )
                `,
                ),
              );
            yield* insertOutcome({
              id: "outcome-target-pending",
              commandId: "cmd-target-pending",
              consumerRef: JSON.stringify({ groupId: "topic-delete", threadId: "topic-target" }),
              resultState: "pending",
              resultRevision: 0,
            });
            yield* insertOutcome({
              id: "outcome-target-unknown",
              commandId: "cmd-target-unknown",
              consumerRef: JSON.stringify({ groupId: "topic-delete", threadId: "topic-target" }),
              resultState: "unknown",
              resultRevision: 2,
              nextCheckAt: "2026-01-02T00:00:00.000Z",
            });
            yield* insertOutcome({
              id: "outcome-target-settled",
              commandId: "cmd-target-settled",
              consumerRef: JSON.stringify({ groupId: "topic-delete", threadId: "topic-target" }),
              resultState: "success",
              resultRevision: 5,
              settledAt: "2026-01-01T00:00:00.000Z",
            });
            yield* insertOutcome({
              id: "outcome-other-topic",
              commandId: "cmd-other-topic",
              consumerRef: JSON.stringify({ groupId: "topic-delete", threadId: "topic-keep" }),
              resultState: "pending",
              resultRevision: 0,
            });
            yield* insertOutcome({
              id: "outcome-other-group",
              commandId: "cmd-other-group",
              consumerRef: JSON.stringify({
                groupId: "other-topic-group",
                threadId: "topic-target",
              }),
              resultState: "pending",
              resultRevision: 0,
            });

            assert.isTrue(
              yield* service.deleteThread({ groupId: "topic-delete", threadId: "topic-target" }),
            );

            assert.deepEqual(
              (yield* service.listThreads("topic-delete")).map((thread) => thread.id),
              ["topic-keep"],
            );
            assert.lengthOf(yield* service.listMessages("topic-delete", "topic-target"), 0);
            assert.lengthOf(yield* service.listMessages("topic-delete", "topic-keep"), 1);
            const targetState = yield* service.getTurnState("topic-delete", "topic-target");
            assert.lengthOf(targetState.turns, 0);
            assert.lengthOf(targetState.activeTurns, 0);
            const keepState = yield* service.getTurnState("topic-delete", "topic-keep");
            assert.lengthOf(keepState.activeTurns, 1);
            assert.equal((yield* service.getGroup("topic-delete"))?.id, "topic-delete");

            const rows = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.all({
                  memberChats: sql<{
                    readonly group_thread_id: string;
                    readonly chat_id: string;
                  }>`
                    SELECT group_thread_id, chat_id FROM bot_group_member_chats
                    WHERE group_id = 'topic-delete'
                    ORDER BY group_thread_id ASC
                  `,
                  chats: sql<{
                    readonly chat_id: string;
                    readonly status: string;
                    readonly closed_at: string | null;
                  }>`
                    SELECT chat_id, status, closed_at FROM chats
                    WHERE chat_id IN ('chat-topic-target', 'chat-topic-keep')
                    ORDER BY chat_id ASC
                  `,
                  bindings: sql<{
                    readonly chat_id: string;
                    readonly status: string;
                    readonly is_current: number;
                  }>`
                    SELECT chat_id, status, is_current FROM chat_bindings
                    WHERE chat_id IN ('chat-topic-target', 'chat-topic-keep')
                    ORDER BY chat_id ASC
                  `,
                  outcomeRows: sql<{
                    readonly outcome_id: string;
                    readonly result_state: string;
                    readonly result_revision: number;
                    readonly error_code: string | null;
                    readonly error_message: string | null;
                    readonly settled_at: string | null;
                    readonly next_check_at: string | null;
                    readonly updated_at: string;
                  }>`
                    SELECT
                      outcome_id, result_state, result_revision, error_code, error_message,
                      settled_at, next_check_at, updated_at
                    FROM bot_run_outcomes
                    ORDER BY outcome_id ASC
                  `,
                }),
              ),
            );

            assert.deepEqual(rows.memberChats, [
              { group_thread_id: "topic-keep", chat_id: "chat-topic-keep" },
            ]);
            assert.deepEqual(
              rows.chats.map((row) => ({ chat_id: row.chat_id, status: row.status })),
              [
                { chat_id: "chat-topic-keep", status: "open" },
                { chat_id: "chat-topic-target", status: "closed" },
              ],
            );
            assert.isNull(rows.chats[0]?.closed_at);
            assert.isString(rows.chats[1]?.closed_at);
            assert.deepEqual(
              rows.bindings.map((row) => ({
                chat_id: row.chat_id,
                status: row.status,
                is_current: Number(row.is_current),
              })),
              [
                { chat_id: "chat-topic-keep", status: "ready", is_current: 1 },
                { chat_id: "chat-topic-target", status: "closed", is_current: 0 },
              ],
            );

            const byId = new Map(rows.outcomeRows.map((row) => [row.outcome_id, row] as const));
            const pending = byId.get("outcome-target-pending");
            assert.equal(pending?.result_state, "interrupted");
            assert.equal(pending?.result_revision, 1);
            assert.equal(pending?.error_code, "topic_deleted");
            assert.equal(pending?.error_message, "The topic was deleted");
            assert.isString(pending?.settled_at);
            assert.isNull(pending?.next_check_at);
            const unknown = byId.get("outcome-target-unknown");
            assert.equal(unknown?.result_state, "interrupted");
            assert.equal(unknown?.result_revision, 3);
            assert.equal(unknown?.error_code, "topic_deleted");
            assert.isString(unknown?.settled_at);
            assert.isNull(unknown?.next_check_at);
            const settled = byId.get("outcome-target-settled");
            assert.equal(settled?.result_state, "success");
            assert.equal(settled?.result_revision, 5);
            assert.isNull(settled?.error_code);
            assert.equal(settled?.updated_at, "2026-01-01T00:00:00.000Z");
            const otherTopic = byId.get("outcome-other-topic");
            assert.equal(otherTopic?.result_state, "pending");
            assert.equal(otherTopic?.result_revision, 0);
            assert.isNull(otherTopic?.error_code);
            const otherGroup = byId.get("outcome-other-group");
            assert.equal(otherGroup?.result_state, "pending");
            assert.equal(otherGroup?.result_revision, 0);
            assert.isNull(otherGroup?.error_code);
          }),
        ),
      ),
  );

  it.effect(
    "deleteThread cancels active turns and late sends, replies or quiet settlements cannot resurrect the topic",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const database = yield* BotPersistence.BotDatabase;
            yield* service.createGroup({
              id: "topic-late",
              name: "Late topic room",
              members: [{ botId: "bot-late", handle: "Late" }],
            });
            yield* service.newThread({
              groupId: "topic-late",
              id: "topic-late-1",
              title: "Late topic",
            });
            const sent = yield* service.sendMessage({
              groupId: "topic-late",
              threadId: "topic-late-1",
              senderKind: "user",
              text: "@Late hello",
              clientRequestId: "topic-late-msg",
            });
            assert.deepEqual(sent.targets, ["bot-late"]);
            const before = yield* service.getTurnState("topic-late", "topic-late-1");
            assert.lengthOf(before.activeTurns, 1);
            const turn = before.activeTurns[0];
            if (turn === undefined) return;

            assert.isTrue(
              yield* service.deleteThread({ groupId: "topic-late", threadId: "topic-late-1" }),
            );

            const after = yield* service.getTurnState("topic-late", "topic-late-1");
            assert.deepEqual(after.turns, []);
            assert.deepEqual(after.activeTurns, []);
            assert.isNull(after.updatedAt);
            let executed = 0;
            const driven = yield* service.drivePendingGroupTurns({
              executor: () => {
                executed += 1;
                return Effect.succeed({ status: "replied" as const, text: "late" });
              },
            });
            assert.equal(executed, 0);
            assert.equal(driven.scanned, 0);

            const lateSend = yield* service
              .sendMessage({
                groupId: "topic-late",
                threadId: "topic-late-1",
                senderKind: "user",
                text: "@Late again",
                clientRequestId: "topic-late-msg-2",
              })
              .pipe(Effect.flip);
            assert.equal(lateSend._tag, "BotGroupThreadNotFoundError");
            const lateReply = yield* service
              .recordBotReply({
                groupId: "topic-late",
                threadId: "topic-late-1",
                botId: "bot-late",
                turnGeneration: turn.generation,
                turnId: turn.turnId,
                text: "late reply",
                clientRequestId: "topic-late-reply",
              })
              .pipe(Effect.flip);
            assert.equal(lateReply._tag, "BotGroupThreadNotFoundError");
            const lateQuiet = yield* service
              .settleQuietBotTurn({
                groupId: "topic-late",
                threadId: "topic-late-1",
                turnId: turn.turnId,
                botId: "bot-late",
                generation: turn.generation,
              })
              .pipe(Effect.flip);
            assert.equal(lateQuiet._tag, "BotGroupThreadNotFoundError");

            assert.lengthOf(yield* service.listThreads("topic-late"), 0);
            assert.lengthOf(yield* service.listMessages("topic-late", "topic-late-1"), 0);
            const counts = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.all({
                  threads: sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_group_threads
                    WHERE group_id = 'topic-late' AND thread_id = 'topic-late-1'
                  `,
                  messages: sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_group_messages
                    WHERE group_id = 'topic-late' AND thread_id = 'topic-late-1'
                  `,
                  turnStates: sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_group_turn_state
                    WHERE group_id = 'topic-late' AND thread_id = 'topic-late-1'
                  `,
                }),
              ),
            );
            assert.equal(Number(counts.threads[0]?.count), 0);
            assert.equal(Number(counts.messages[0]?.count), 0);
            assert.equal(Number(counts.turnStates[0]?.count), 0);
          }),
        ),
      ),
  );

  it.effect("deleteThread is idempotent, validates ids and requires the room", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "topic-idempotent",
            name: "Idempotent room",
            members: [{ botId: "bot-idem", handle: "Idem" }],
          });
          yield* service.newThread({
            groupId: "topic-idempotent",
            id: "topic-only",
            title: "Only",
          });
          assert.isTrue(
            yield* service.deleteThread({
              groupId: "topic-idempotent",
              threadId: "topic-only",
            }),
          );
          assert.isFalse(
            yield* service.deleteThread({
              groupId: "topic-idempotent",
              threadId: "topic-only",
            }),
          );
          assert.lengthOf(yield* service.listThreads("topic-idempotent"), 0);

          const missingGroup = yield* service
            .deleteThread({ groupId: "missing-room", threadId: "topic-only" })
            .pipe(Effect.flip);
          assert.equal(missingGroup._tag, "BotGroupNotFoundError");
          const emptyGroup = yield* service
            .deleteThread({ groupId: "  ", threadId: "topic-only" })
            .pipe(Effect.flip);
          assert.equal(emptyGroup._tag, "BotGroupInvalidInputError");
          if (emptyGroup._tag === "BotGroupInvalidInputError") {
            assert.equal(emptyGroup.field, "groupId");
          }
          const emptyThread = yield* service
            .deleteThread({ groupId: "topic-idempotent", threadId: "  " })
            .pipe(Effect.flip);
          assert.equal(emptyThread._tag, "BotGroupInvalidInputError");
          if (emptyThread._tag === "BotGroupInvalidInputError") {
            assert.equal(emptyThread.field, "threadId");
          }
        }),
      ),
    ),
  );

  it.effect("deleting the last remaining topic leaves the room valid with 0 topics", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "last-topic-room",
            name: "Last topic room",
            members: [{ botId: "bot-last", handle: "Last" }],
          });
          yield* service.newThread({
            groupId: "last-topic-room",
            id: "topic-last",
            title: "Last",
          });
          yield* service.sendMessage({
            groupId: "last-topic-room",
            threadId: "topic-last",
            senderKind: "user",
            text: "@Last hello",
            clientRequestId: "last-topic-msg",
          });

          assert.isTrue(
            yield* service.deleteThread({ groupId: "last-topic-room", threadId: "topic-last" }),
          );
          assert.equal((yield* service.getGroup("last-topic-room"))?.id, "last-topic-room");
          assert.lengthOf(yield* service.listThreads("last-topic-room"), 0);
          assert.lengthOf(yield* service.listMembers("last-topic-room"), 1);
          assert.include(
            (yield* service.listGroups()).map((group) => group.id),
            "last-topic-room",
          );

          const replacement = yield* service.newThread({
            groupId: "last-topic-room",
            id: "topic-new",
            title: "New",
          });
          assert.equal(replacement.id, "topic-new");
        }),
      ),
    ),
  );

  it.effect(
    "lists only active member rooms for the exact bot and machine, including empty rooms",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "empty-room",
              name: "Empty room",
              members: [
                { botId: "bot-a", handle: "Alice" },
                { botId: "bot-b", machineId: "mac-mini", handle: "Bob" },
              ],
            });
            yield* service.createGroup({
              id: "topic-room",
              name: "Topic room",
              members: [{ botId: "bot-a", handle: "Alice" }],
            });
            for (let index = 1; index <= 4; index += 1) {
              yield* service.addMember({
                groupId: "topic-room",
                botId: `bot-extra-${index}`,
                handle: `Extra ${index}`,
              });
            }
            for (let index = 1; index <= 3; index += 1) {
              yield* service.newThread({
                groupId: "topic-room",
                id: `topic-${index}`,
                title: `Topic ${index}`,
              });
            }
            yield* service.createGroup({
              id: "other-room",
              name: "Other room",
              members: [{ botId: "bot-other", handle: "Other" }],
            });
            yield* service.createGroup({
              id: "removed-room",
              name: "Removed room",
              members: [{ botId: "bot-a", handle: "Alice" }],
            });
            yield* service.removeMember({
              groupId: "removed-room",
              botId: "bot-a",
              machineId: "local",
            });
            yield* service.createGroup({
              id: "collision",
              name: "Collision room",
              members: [
                { botId: "bot-shared", machineId: "machine-a", handle: "alpha" },
                { botId: "bot-shared", machineId: "machine-b", handle: "beta" },
              ],
            });

            const listed = yield* service.listMemberRooms({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
            });
            assert.deepEqual(listed.rooms.map((room) => room.group.id).toSorted(), [
              "empty-room",
              "topic-room",
            ]);
            const empty = listed.rooms.find((room) => room.group.id === "empty-room");
            assert.deepEqual(empty?.topics, []);
            assert.isFalse(empty?.topicsTruncated);
            assert.equal(empty?.self.handle, "Alice");
            assert.isTrue(empty?.self.available);
            const bob = empty?.members.find((member) => member.botId === "bot-b");
            assert.isFalse(bob?.available);

            const bounded = yield* service.listMemberRooms({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              maxTopics: 2,
              maxMembers: 2,
            });
            const topicRoom = bounded.rooms.find((room) => room.group.id === "topic-room");
            assert.lengthOf(topicRoom?.topics ?? [], 2);
            assert.isTrue(topicRoom?.topicsTruncated);
            assert.lengthOf(topicRoom?.members ?? [], 2);
            assert.isTrue(topicRoom?.membersTruncated);

            const beta = yield* service.listMemberRooms({
              botId: "bot-shared",
              environmentId: "machine-b",
              hostMachineId: "host-1",
            });
            assert.lengthOf(beta.rooms, 1);
            assert.equal(beta.rooms[0]?.self.handle, "beta");
            assert.equal(beta.rooms[0]?.self.machineId, "machine-b");

            // A moved bot executing away from the room host still resolves its Home seat.
            const moved = yield* service.listMemberRooms({
              botId: "bot-a",
              environmentId: "remote-exec",
              hostMachineId: "host-1",
            });
            assert.deepEqual(moved.rooms.map((room) => room.group.id).toSorted(), [
              "empty-room",
              "topic-room",
            ]);
            assert.equal(moved.rooms[0]?.self.machineId, "local");
          }),
        ),
      ),
  );

  it.effect(
    "reads only an explicit existing member topic and rejects non-members and unknown topics",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "read-room",
              name: "Read room",
              members: [
                { botId: "bot-a", handle: "Alice" },
                { botId: "bot-b", handle: "Bob" },
              ],
            });
            yield* service.createGroup({
              id: "private-room",
              name: "Private room",
              members: [{ botId: "bot-other", handle: "Other" }],
            });
            yield* service.newThread({ groupId: "read-room", id: "t1", title: "Topic one" });
            yield* service.newThread({ groupId: "read-room", id: "t2", title: "Topic two" });
            yield* service.newThread({ groupId: "private-room", id: "secret", title: "Secret" });
            for (const [index, text] of ["one", "two", "three"].entries()) {
              yield* service.sendMessage({
                groupId: "read-room",
                threadId: "t1",
                senderKind: "user",
                text,
                clientRequestId: `t1-${index}`,
              });
            }
            yield* service.sendMessage({
              groupId: "read-room",
              threadId: "t2",
              senderKind: "user",
              text: "other topic private words",
              clientRequestId: "t2-0",
            });
            yield* service.sendMessage({
              groupId: "private-room",
              threadId: "secret",
              senderKind: "user",
              text: "unrelated tenant secret",
              clientRequestId: "secret-0",
            });

            const newest = yield* service.readMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "read-room",
              threadId: "t1",
              limit: 2,
            });
            assert.deepEqual(
              newest.messages.map((message) => message.text),
              ["two", "three"],
            );
            assert.isTrue(newest.hasMoreOlder);
            assert.equal(newest.topic.title, "Topic one");
            const older = yield* service.readMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "read-room",
              threadId: "t1",
              limit: 2,
              beforeSequence: newest.messages[0]?.sequence ?? 0,
            });
            assert.deepEqual(
              older.messages.map((message) => message.text),
              ["one"],
            );

            const notMember = yield* service
              .readMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "private-room",
                threadId: "secret",
              })
              .pipe(Effect.flip);
            assert.equal(notMember._tag, "BotGroupMemberLeftError");
            const missingTopic = yield* service
              .readMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "read-room",
                threadId: "missing",
              })
              .pipe(Effect.flip);
            assert.equal(missingTopic._tag, "BotGroupThreadNotFoundError");
            const missingRoom = yield* service
              .readMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "missing-room",
                threadId: "t1",
              })
              .pipe(Effect.flip);
            assert.equal(missingRoom._tag, "BotGroupNotFoundError");
          }),
        ),
      ),
  );

  it.effect(
    "posts genuine bot messages idempotently with explicit targets, hop budget and no broadcast",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "post-room",
              name: "Post room",
              members: [
                { botId: "bot-a", handle: "Alice" },
                { botId: "bot-b", handle: "Bob" },
                { botId: "bot-c", handle: "Carol" },
              ],
            });
            yield* service.newThread({ groupId: "post-room", id: "topic-1", title: "Topic" });
            yield* service.createGroup({
              id: "outsider-room",
              name: "Outsider room",
              members: [{ botId: "bot-other", handle: "Other" }],
            });
            yield* service.newThread({ groupId: "outsider-room", id: "topic-x", title: "X" });

            const posted = yield* service.postMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "post-room",
              threadId: "topic-1",
              clientRequestId: "post-1",
              text: "@Bob please check",
            });
            assert.isFalse(posted.route.replayed);
            assert.equal(posted.route.message.senderKind, "bot");
            assert.equal(posted.route.message.senderBotId, "bot-a");
            assert.equal(posted.route.message.text, "@Bob please check");
            assert.deepEqual(posted.route.targets, ["bot-b"]);
            assert.equal(posted.route.hopDepth, 0);
            assert.equal(posted.route.nextHopDepth, 1);
            assert.equal(posted.sender.handle, "Alice");
            const state = yield* service.getTurnState("post-room", "topic-1");
            assert.deepEqual(
              state.turns.map((turn) => [turn.botId, turn.hopDepth, turn.status]),
              [["bot-b", 1, "active"]],
            );

            const replay = yield* service.postMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "post-room",
              threadId: "topic-1",
              clientRequestId: "post-1",
              text: "@Bob please check",
            });
            assert.isTrue(replay.route.replayed);
            assert.equal(replay.route.message.id, posted.route.message.id);
            assert.lengthOf(yield* service.listMessages("post-room", "topic-1"), 1);
            assert.lengthOf((yield* service.getTurnState("post-room", "topic-1")).turns, 1);

            const conflict = yield* service
              .postMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "post-room",
                threadId: "topic-1",
                clientRequestId: "post-1",
                text: "different text",
              })
              .pipe(Effect.flip);
            assert.equal(conflict._tag, "BotGroupClientRequestConflictError");

            const broadcast = yield* service.postMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "post-room",
              threadId: "topic-1",
              clientRequestId: "post-2",
              text: "@everyone hello",
            });
            assert.deepEqual(broadcast.route.targets, []);
            assert.isFalse(broadcast.route.message.mentionedAll);
            assert.isFalse(broadcast.route.loopStopped);
            assert.lengthOf((yield* service.getTurnState("post-room", "topic-1")).turns, 1);

            const capped = yield* service.postMemberRoom({
              botId: "bot-a",
              environmentId: "local",
              hostMachineId: "host-1",
              groupId: "post-room",
              threadId: "topic-1",
              clientRequestId: "post-3",
              text: "@Carol at the cap",
              hopDepth: BotGroups.DEFAULT_MAX_BOT_HOP_DEPTH,
            });
            assert.deepEqual(capped.route.targets, []);
            assert.isTrue(capped.route.loopStopped);
            assert.lengthOf((yield* service.getTurnState("post-room", "topic-1")).turns, 1);

            const outsider = yield* service
              .postMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "outsider-room",
                threadId: "topic-x",
                clientRequestId: "post-outsider",
                text: "not allowed",
              })
              .pipe(Effect.flip);
            assert.equal(outsider._tag, "BotGroupMemberLeftError");

            const missingTopic = yield* service
              .postMemberRoom({
                botId: "bot-a",
                environmentId: "local",
                hostMachineId: "host-1",
                groupId: "post-room",
                threadId: "missing-topic",
                clientRequestId: "post-missing-topic",
                text: "no implicit topic",
              })
              .pipe(Effect.flip);
            assert.equal(missingTopic._tag, "BotGroupThreadNotFoundError");
            assert.isFalse(
              (yield* service.listThreads("post-room")).some(
                (thread) => thread.id === "missing-topic",
              ),
            );
            assert.lengthOf(yield* service.listMessages("post-room", "topic-1"), 3);
          }),
        ),
      ),
  );

  it.effect("removeMember marks mapped member chats inactive and re-add marks them active", () =>
    withTempDir((stateDir) =>
      withFullSchemaBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          const database = yield* BotPersistence.BotDatabase;
          yield* service.createGroup({
            id: "member-chat-room",
            name: "Member chat room",
            members: [{ botId: "bot-a", handle: "Alice" }],
          });
          yield* runSql(
            "INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('bot-a', 'Alice', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO chats (chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at) VALUES ('chat-member-a', 'bot-a', 'group', 'Room', 'open', '{\"kind\":\"group\",\"memberActive\":true}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* runSql(
            "INSERT INTO bot_group_member_chats (group_id, group_thread_id, machine_id, bot_id, chat_id, created_at, updated_at) VALUES ('member-chat-room', 'topic', 'local', 'bot-a', 'chat-member-a', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          );
          yield* service.removeMember({
            groupId: "member-chat-room",
            botId: "bot-a",
            machineId: "local",
          });
          const inactive = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = 'chat-member-a'
              `,
            ),
          );
          assert.isFalse(JSON.parse(inactive[0]?.metadata_json ?? "{}").memberActive);
          yield* service.addMember({
            groupId: "member-chat-room",
            botId: "bot-a",
            machineId: "local",
            handle: "Alice",
          });
          const active = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly metadata_json: string }>`
                SELECT metadata_json FROM chats WHERE chat_id = 'chat-member-a'
              `,
            ),
          );
          assert.isTrue(JSON.parse(active[0]?.metadata_json ?? "{}").memberActive);
        }),
      ),
    ),
  );

  it.effect(
    "resolves legacy UUID handles through authoritative Bot labels, renamed names, custom handles and legacy aliases without changing stored membership",
    () =>
      withTempDir((stateDir) =>
        withFullSchemaBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const database = yield* BotPersistence.BotDatabase;
            const uuidA = "0b0f5a2e-6a1d-4a6e-9f5f-2f6a8f0c9d11";
            const uuidB = "1c1f5a2e-6a1d-4a6e-9f5f-2f6a8f0c9d22";
            yield* runSql(
              `INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('${uuidA}', 'Alpha', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
            );
            yield* runSql(
              `INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('${uuidB}', 'Beta', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
            );
            yield* service.createGroup({
              id: "labels-room",
              name: "Labels room",
              members: [{ botId: uuidA }, { botId: uuidB, handle: "Captain" }],
            });
            const members = yield* service.listMembers("labels-room");
            assert.deepEqual(
              members.map((member) => [member.botId, member.handle, member.mentionKey]),
              [
                [uuidA, "Alpha", uuidA],
                [uuidB, "Captain", uuidB],
              ],
            );
            assert.include(members[0]?.aliases ?? [], uuidA);
            assert.include(members[0]?.aliases ?? [], "Alpha");
            assert.include(members[1]?.aliases ?? [], uuidB);
            assert.include(members[1]?.aliases ?? [], "Captain");
            assert.include(members[1]?.aliases ?? [], "Beta");

            const rawHandles = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly bot_id: string; readonly handle: string }>`
                  SELECT bot_id, handle FROM bot_group_members
                  WHERE group_id = 'labels-room'
                  ORDER BY bot_id ASC
                `,
              ),
            );
            assert.deepEqual(
              rawHandles.map((row) => [row.bot_id, row.handle]),
              [
                [uuidA, uuidA],
                [uuidB, "Captain"],
              ],
            );

            const readable = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: "@Alpha please check",
              clientRequestId: "labels-1",
            });
            assert.deepEqual(readable.targets, [uuidA]);
            const legacyUuid = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: `@${uuidA} legacy mention`,
              clientRequestId: "labels-2",
            });
            assert.deepEqual(legacyUuid.targets, [uuidA]);
            const custom = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: "@Captain review",
              clientRequestId: "labels-3",
            });
            assert.deepEqual(custom.targets, [uuidB]);
            const catalogAlias = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: "@Beta review too",
              clientRequestId: "labels-4",
            });
            assert.deepEqual(catalogAlias.targets, [uuidB]);

            yield* runSql(`UPDATE bots SET name = 'Gamma' WHERE bot_id = '${uuidA}'`);
            const renamed = yield* service.listMembers("labels-room");
            assert.equal(renamed.find((member) => member.botId === uuidA)?.handle, "Gamma");
            const renamedSend = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: "@Gamma and @Captain report",
              clientRequestId: "labels-5",
            });
            assert.deepEqual(renamedSend.targets, [uuidA, uuidB]);
            const legacyAfterRename = yield* service.sendMessage({
              groupId: "labels-room",
              senderKind: "user",
              text: `@${uuidA} still accepted`,
              clientRequestId: "labels-6",
            });
            assert.deepEqual(legacyAfterRename.targets, [uuidA]);
          }),
        ),
      ),
  );

  it.effect(
    "disambiguates duplicate names deterministically and never silently routes ambiguous shorthand",
    () =>
      withTempDir((stateDir) =>
        withFullSchemaBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* runSql(
              "INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('bot-1', 'Alice', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* runSql(
              "INSERT INTO bots (bot_id, name, created_at, updated_at) VALUES ('bot-2', 'Alice', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            );
            yield* service.createGroup({
              id: "duplicate-names",
              name: "Duplicate names",
              members: [
                { botId: "bot-1", machineId: "machine-a" },
                { botId: "bot-2", machineId: "machine-b" },
              ],
            });
            const members = yield* service.listMembers("duplicate-names");
            assert.deepEqual(
              members.map((member) => member.handle),
              ["Alice (machine-a)", "Alice (machine-b)"],
            );
            const shorthand = yield* service.sendMessage({
              groupId: "duplicate-names",
              senderKind: "user",
              text: "@Alice take this",
              clientRequestId: "dup-1",
            });
            assert.deepEqual(shorthand.targets, []);
            const single = yield* service.sendMessage({
              groupId: "duplicate-names",
              senderKind: "user",
              text: "@Alice (machine-a) take this",
              clientRequestId: "dup-2",
            });
            assert.deepEqual(single.targets, ["remote:machine-a:bot-1"]);
            const reply = yield* service.recordBotReply({
              groupId: "duplicate-names",
              botId: "bot-1",
              machineId: "machine-a",
              turnGeneration: 0,
              text: "@Alice (machine-b) your turn",
              clientRequestId: "dup-reply-1",
            });
            assert.isTrue(reply.ok);
            if (reply.ok) assert.deepEqual(reply.targets, ["remote:machine-b:bot-2"]);

            yield* service.createGroup({
              id: "same-machine-duplicates",
              name: "Same machine duplicates",
              members: [{ botId: "bot-1" }, { botId: "bot-2" }],
            });
            const sameMachine = yield* service.listMembers("same-machine-duplicates");
            assert.deepEqual(
              sameMachine.map((member) => member.handle),
              ["Alice (local bot1)", "Alice (local bot2)"],
            );
            const sameMachineShorthand = yield* service.sendMessage({
              groupId: "same-machine-duplicates",
              senderKind: "user",
              text: "@Alice check",
              clientRequestId: "same-1",
            });
            assert.deepEqual(sameMachineShorthand.targets, []);
            const sameMachineSingle = yield* service.sendMessage({
              groupId: "same-machine-duplicates",
              senderKind: "user",
              text: "@Alice (local bot2) check",
              clientRequestId: "same-2",
            });
            assert.deepEqual(sameMachineSingle.targets, ["bot-2"]);
          }),
        ),
      ),
  );

  it.effect(
    "keeps composite identity for a bot id reused across machines while aliases target only one seat",
    () =>
      withTempDir((stateDir) =>
        withFullSchemaBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "composite-room",
              name: "Composite room",
              members: [
                { botId: "bot-shared", machineId: "machine-a", handle: "alpha" },
                { botId: "bot-shared", machineId: "machine-b", handle: "beta" },
              ],
            });
            const ambiguous = yield* service.sendMessage({
              groupId: "composite-room",
              senderKind: "user",
              text: "@bot-shared ping",
              clientRequestId: "composite-1",
            });
            assert.deepEqual(ambiguous.targets, []);
            const toBeta = yield* service.sendMessage({
              groupId: "composite-room",
              senderKind: "user",
              text: "@beta start",
              clientRequestId: "composite-2",
            });
            assert.deepEqual(toBeta.targets, ["remote:machine-b:bot-shared"]);
            const captured: Array<{
              readonly botId: string;
              readonly handle: string;
              readonly machineId: string;
              readonly memberKeys: ReadonlyArray<string>;
              readonly handles: ReadonlyArray<string>;
            }> = [];
            const driven = yield* service.drivePendingGroupTurns({
              executor: (turn) => {
                captured.push({
                  botId: turn.turn.botId,
                  handle: turn.turn.handle,
                  machineId: turn.turn.machineId,
                  memberKeys: turn.members.map((member) => member.mentionKey),
                  handles: turn.members.map((member) => member.handle),
                });
                return Effect.succeed({
                  status: "replied" as const,
                  text: "@alpha take over",
                });
              },
              localMachineIds: ["machine-b"],
            });
            assert.equal(driven.replied, 1);
            assert.deepEqual(captured, [
              {
                botId: "bot-shared",
                handle: "beta",
                machineId: "machine-b",
                memberKeys: ["remote:machine-a:bot-shared", "remote:machine-b:bot-shared"],
                handles: ["alpha", "beta"],
              },
            ]);
            const state = yield* service.getTurnState("composite-room");
            assert.deepEqual(
              state.turns.map((turn) => [turn.memberKey, turn.machineId, turn.status]).toSorted(),
              [
                ["remote:machine-a:bot-shared", "machine-a", "active"],
                ["remote:machine-b:bot-shared", "machine-b", "completed"],
              ],
            );
            const messages = yield* service.listMessages("composite-room");
            const botMessage = messages.find((message) => message.senderKind === "bot");
            assert.equal(botMessage?.senderBotId, "bot-shared");
            assert.equal(botMessage?.senderMachineId, "machine-b");
          }),
        ),
      ),
  );

  it.effect(
    "creates the initial topic atomically with the room and members, and rolls back an invalid title",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const created = yield* service.createGroup({
              id: "atomic-room",
              name: "Atomic room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
              initialTopicTitle: "  General  ",
            });
            assert.equal(created.id, "atomic-room");
            assert.equal(created.initialThread?.groupId, "atomic-room");
            assert.equal(created.initialThread?.title, "General");
            assert.deepEqual(
              (yield* service.listThreads("atomic-room")).map((thread) => thread.id),
              [created.initialThread?.id],
            );
            assert.deepEqual(
              (yield* service.listMembers("atomic-room")).map((member) => member.botId),
              ["bot-alice"],
            );

            const invalid = yield* Effect.exit(
              service.createGroup({
                id: "rolled-back-room",
                name: "Rolled back room",
                members: [{ botId: "bot-bob", handle: "Bob" }],
                initialTopicTitle: "   ",
              }),
            );
            assert.isTrue(Exit.isFailure(invalid));
            assert.isNull(yield* service.getGroup("rolled-back-room"));
            const database = yield* BotPersistence.BotDatabase;
            const counts = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.all({
                  members: sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_group_members
                    WHERE group_id = 'rolled-back-room'
                  `,
                  threads: sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM bot_group_threads
                    WHERE group_id = 'rolled-back-room'
                  `,
                }),
              ),
            );
            assert.equal(Number(counts.members[0]?.count ?? -1), 0);
            assert.equal(Number(counts.threads[0]?.count ?? -1), 0);
          }),
        ),
      ),
  );

  it.effect(
    "replays a stable create intent with the same room and topic and leaves legacy empty rooms untouched",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            const first = yield* service.createGroup({
              id: "retry-room",
              name: "Retry room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
              initialTopicTitle: "General",
            });
            const retry = yield* service.createGroup({
              id: "retry-room",
              name: "Retry room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
              initialTopicTitle: "General",
            });
            assert.equal(retry.id, first.id);
            assert.equal(retry.initialThread?.id, first.initialThread?.id);
            assert.equal(retry.initialThread?.title, "General");
            assert.lengthOf(yield* service.listThreads("retry-room"), 1);

            const legacy = yield* service.createGroup({
              id: "legacy-room",
              name: "Legacy room",
              members: [{ botId: "bot-bob", handle: "Bob" }],
            });
            assert.isUndefined(legacy.initialThread);
            assert.lengthOf(yield* service.listThreads("legacy-room"), 0);
            const retriedLegacy = yield* service.createGroup({
              id: "legacy-room",
              name: "Changed name",
              members: [
                { botId: "bot-bob", handle: "Bob" },
                { botId: "bot-new", handle: "New" },
              ],
              initialTopicTitle: "General",
            });
            assert.equal(retriedLegacy.name, "Legacy room");
            assert.isUndefined(retriedLegacy.initialThread);
            assert.lengthOf(yield* service.listThreads("legacy-room"), 0);
            assert.deepEqual(
              (yield* service.listMembers("legacy-room")).map((member) => member.botId),
              ["bot-bob"],
            );

            const plain = yield* service.createGroup({
              id: "plain-room",
              name: "Plain room",
              members: [{ botId: "bot-carol", handle: "Carol" }],
            });
            assert.equal(plain.id, "plain-room");
            assert.isUndefined(plain.initialThread);
            assert.lengthOf(yield* service.listThreads("plain-room"), 0);
          }),
        ),
      ),
  );

  it.effect(
    "P0-1: preserves a queued trigger message after 21 follow-ups and across a restart",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const question = yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              yield* service.createGroup({
                id: "queued-trigger",
                name: "Queued trigger room",
                members: [
                  { botId: "bot-alice", handle: "Alice" },
                  { botId: "bot-bob", handle: "Bob" },
                ],
              });
              const sent = yield* service.sendMessage({
                groupId: "queued-trigger",
                senderKind: "user",
                text: "@Alice find invoice 743",
                clientRequestId: "q",
              });
              for (let index = 0; index < 21; index += 1) {
                yield* service.sendMessage({
                  groupId: "queued-trigger",
                  senderKind: "user",
                  text: `@Bob follow-up ${index}`,
                  clientRequestId: `b-${index}`,
                });
              }
              const state = yield* service.getTurnState("queued-trigger");
              const aliceTurn = state.turns.find((turn) => turn.botId === "bot-alice");
              assert.equal(aliceTurn?.triggerMessageId, sent.message.id);
              assert.equal(aliceTurn?.triggerSequence, sent.message.sequence);
              return sent.message;
            }),
          );

          yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              const captured: Array<BotGroups.BotGroupDispatchTurn> = [];
              const driven = yield* service.drivePendingGroupTurns({
                limit: 1,
                executor: (turn) => {
                  captured.push(turn);
                  return Effect.succeed({ status: "replied" as const, text: "invoice found" });
                },
              });
              assert.equal(driven.replied, 1);
              assert.lengthOf(captured, 1);
              const dispatch = captured[0]!;
              assert.equal(dispatch.turn.botId, "bot-alice");
              assert.equal(dispatch.turn.triggerMessageId, question.id);
              assert.equal(dispatch.turn.triggerSequence, question.sequence);
              assert.equal(dispatch.triggerMessage?.id, question.id);
              assert.equal(dispatch.triggerMessage?.sequence, question.sequence);
              assert.equal(dispatch.triggerMessage?.text, "@Alice find invoice 743");
              assert.equal(dispatch.triggerMessage?.senderKind, "user");
              assert.equal(
                dispatch.messages.filter((message) => message.id === question.id).length,
                1,
              );
              assert.equal(dispatch.messages[0]?.id, question.id);
              assert.equal(dispatch.messages[0]?.text, "@Alice find invoice 743");
              assert.isAbove(dispatch.messages.length, 20);
              assert.equal(dispatch.messages.at(-1)?.text, "@Bob follow-up 20");
              for (let index = 1; index < dispatch.messages.length; index += 1) {
                assert.isAbove(
                  dispatch.messages[index]!.sequence,
                  dispatch.messages[index - 1]!.sequence,
                );
              }
            }),
          );
        }),
      ),
  );

  it.effect(
    "P0-1: binds consecutive backlogged turns to their own question and handles legacy rows",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "consecutive",
              name: "Consecutive room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
            const first = yield* service.sendMessage({
              groupId: "consecutive",
              senderKind: "user",
              text: "@Alice first question",
              clientRequestId: "q-1",
            });
            const second = yield* service.sendMessage({
              groupId: "consecutive",
              senderKind: "user",
              text: "@Alice second question",
              clientRequestId: "q-2",
            });
            const captured: Array<{
              readonly triggerId: string | null | undefined;
              readonly triggerMessageId: string | null | undefined;
              readonly triggerSequence: number | null | undefined;
              readonly triggerText: string | null | undefined;
              readonly messages: ReadonlyArray<BotGroups.BotGroupMessageRecord>;
            }> = [];
            const driven = yield* service.drivePendingGroupTurns({
              limit: 2,
              executor: (turn) => {
                captured.push({
                  triggerId: turn.turn.triggerMessageId,
                  triggerMessageId: turn.triggerMessage?.id,
                  triggerSequence: turn.turn.triggerSequence,
                  triggerText: turn.triggerMessage?.text,
                  messages: turn.messages,
                });
                return Effect.succeed({ status: "dispatched_async" as const });
              },
            });
            assert.equal(driven.dispatched, 2);
            assert.lengthOf(captured, 2);
            assert.deepEqual(
              captured.map((entry) => [
                entry.triggerId,
                entry.triggerMessageId,
                entry.triggerSequence,
                entry.triggerText,
              ]),
              [
                [
                  first.message.id,
                  first.message.id,
                  first.message.sequence,
                  "@Alice first question",
                ],
                [
                  second.message.id,
                  second.message.id,
                  second.message.sequence,
                  "@Alice second question",
                ],
              ],
            );
            for (const entry of captured) {
              const ids = entry.messages.map((message) => message.id);
              assert.equal(new Set(ids).size, ids.length);
              assert.deepEqual(
                entry.messages.map((message) => message.sequence),
                entry.messages.map((message) => message.sequence).toSorted((a, b) => a - b),
              );
              assert.equal(
                entry.messages.find((message) => message.id === entry.triggerId)?.text,
                entry.triggerText,
              );
            }
            assert.equal(captured[1]?.messages.length, 2);

            yield* service.createGroup({
              id: "legacy-queue",
              name: "Legacy queue room",
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
            yield* service.sendMessage({
              groupId: "legacy-queue",
              senderKind: "user",
              text: "@Alice legacy question",
              clientRequestId: "legacy-1",
            });
            yield* service.sendMessage({
              groupId: "legacy-queue",
              senderKind: "user",
              text: "ambient note",
              clientRequestId: "legacy-2",
            });
            const legacyState = yield* service.getTurnState("legacy-queue");
            const legacyTurns = JSON.parse(JSON.stringify(legacyState.turns)) as Array<
              Record<string, unknown>
            >;
            for (const turn of legacyTurns) {
              delete turn.triggerMessageId;
              delete turn.triggerSequence;
            }
            yield* updateTurnStateJsonForTest("legacy-queue", "", JSON.stringify(legacyTurns));

            const legacyCaptured: Array<BotGroups.BotGroupDispatchTurn> = [];
            const legacyDriven = yield* service.drivePendingGroupTurns({
              limit: 1,
              executor: (turn) => {
                if (turn.group.id === "legacy-queue") legacyCaptured.push(turn);
                return Effect.succeed({ status: "dispatched_async" as const });
              },
            });
            assert.equal(legacyDriven.dispatched, 1);
            assert.lengthOf(legacyCaptured, 1);
            const legacyDispatch = legacyCaptured[0]!;
            assert.equal(legacyDispatch.turn.botId, "bot-alice");
            assert.isUndefined(legacyDispatch.turn.triggerMessageId);
            assert.isUndefined(legacyDispatch.turn.triggerSequence);
            assert.isNull(legacyDispatch.triggerMessage);
            assert.deepEqual(
              legacyDispatch.messages.map((message) => message.text),
              ["@Alice legacy question", "ambient note"],
            );
            const afterLegacy = yield* service.getTurnState("legacy-queue");
            assert.isUndefined(afterLegacy.turns[0]?.triggerMessageId);
            assert.isUndefined(afterLegacy.turns[0]?.triggerSequence);
          }),
        ),
      ),
  );

  it.effect("P0-1: attaches trigger metadata to mention-all (@everyone) and bot relays", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "fanout",
            name: "Fanout room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          const broadcast = yield* service.sendMessage({
            groupId: "fanout",
            senderKind: "user",
            text: "@everyone stand up",
            clientRequestId: "all-1",
          });
          assert.deepEqual(broadcast.targets.toSorted(), ["bot-alice", "bot-bob"]);
          const fanout: Array<{
            readonly botId: string;
            readonly triggerMessageId: string | null | undefined;
            readonly triggerSequence: number | null | undefined;
            readonly triggerId: string | undefined;
            readonly messages: ReadonlyArray<BotGroups.BotGroupMessageRecord>;
          }> = [];
          const fanoutDriven = yield* service.drivePendingGroupTurns({
            limit: 2,
            executor: (turn) => {
              fanout.push({
                botId: turn.turn.botId,
                triggerMessageId: turn.turn.triggerMessageId,
                triggerSequence: turn.turn.triggerSequence,
                triggerId: turn.triggerMessage?.id,
                messages: turn.messages,
              });
              return Effect.succeed({ status: "quiet" as const });
            },
          });
          assert.equal(fanoutDriven.quiet, 2);
          assert.deepEqual(fanout.map((entry) => entry.botId).toSorted(), ["bot-alice", "bot-bob"]);
          for (const entry of fanout) {
            assert.equal(entry.triggerMessageId, broadcast.message.id);
            assert.equal(entry.triggerSequence, broadcast.message.sequence);
            assert.equal(entry.triggerId, broadcast.message.id);
            assert.equal(
              entry.messages.filter((message) => message.id === broadcast.message.id).length,
              1,
            );
          }

          yield* service.createGroup({
            id: "relay",
            name: "Relay room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          yield* service.sendMessage({
            groupId: "relay",
            senderKind: "user",
            text: "@Alice start relay",
            clientRequestId: "relay-in",
          });
          yield* service.drivePendingGroupTurns({
            limit: 1,
            executor: (turn) => {
              assert.equal(turn.turn.botId, "bot-alice");
              return Effect.succeed({ status: "replied" as const, text: "@Bob handle relay" });
            },
          });
          const relayTrigger = (yield* service.listMessages("relay")).find(
            (message) => message.senderBotId === "bot-alice",
          );
          assert.isDefined(relayTrigger);
          const relayCaptured: Array<BotGroups.BotGroupDispatchTurn> = [];
          yield* service.drivePendingGroupTurns({
            limit: 1,
            executor: (turn) => {
              relayCaptured.push(turn);
              return Effect.succeed({ status: "dispatched_async" as const });
            },
          });
          assert.lengthOf(relayCaptured, 1);
          const bobRelay = relayCaptured[0]!;
          assert.equal(bobRelay.turn.botId, "bot-bob");
          assert.equal(bobRelay.turn.triggerMessageId, relayTrigger?.id);
          assert.equal(bobRelay.turn.triggerSequence, relayTrigger?.sequence);
          assert.equal(bobRelay.triggerMessage?.id, relayTrigger?.id);
          assert.equal(bobRelay.triggerMessage?.senderKind, "bot");
          assert.equal(bobRelay.triggerMessage?.senderBotId, "bot-alice");
          assert.equal(bobRelay.triggerMessage?.senderMachineId, "local");
          assert.equal(bobRelay.triggerMessage?.text, "@Bob handle relay");
          assert.deepEqual(
            bobRelay.messages.map((message) => message.text),
            ["@Alice start relay", "@Bob handle relay"],
          );

          yield* service.createGroup({
            id: "bot-send",
            name: "Bot send room",
            members: [
              { botId: "bot-alice", handle: "Alice" },
              { botId: "bot-bob", handle: "Bob" },
            ],
          });
          const botSent = yield* service.sendMessage({
            groupId: "bot-send",
            senderKind: "bot",
            senderBotId: "bot-alice",
            senderMachineId: "local",
            text: "@Bob direct relay",
            clientRequestId: "bot-send-1",
          });
          const directCaptured: Array<BotGroups.BotGroupDispatchTurn> = [];
          yield* service.drivePendingGroupTurns({
            limit: 1,
            executor: (turn) => {
              directCaptured.push(turn);
              return Effect.succeed({ status: "dispatched_async" as const });
            },
          });
          assert.lengthOf(directCaptured, 1);
          const directTurn = directCaptured[0]!;
          assert.equal(directTurn.turn.botId, "bot-bob");
          assert.equal(directTurn.turn.triggerMessageId, botSent.message.id);
          assert.equal(directTurn.turn.triggerSequence, botSent.message.sequence);
          assert.equal(directTurn.triggerMessage?.id, botSent.message.id);
          assert.equal(directTurn.triggerMessage?.senderKind, "bot");
          assert.equal(directTurn.triggerMessage?.senderBotId, "bot-alice");
          assert.equal(directTurn.triggerMessage?.text, "@Bob direct relay");
          assert.deepEqual(
            directTurn.messages.map((message) => message.text),
            ["@Bob direct relay"],
          );
        }),
      ),
    ),
  );

  it.effect("P0-1: keeps trigger messages and topic history isolated per thread", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "topics",
            name: "Topics room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
            initialTopicTitle: "General",
          });
          yield* service.newThread({ groupId: "topics", id: "topic-a", title: "Topic A" });
          yield* service.newThread({ groupId: "topics", id: "topic-b", title: "Topic B" });
          const first = yield* service.sendMessage({
            groupId: "topics",
            threadId: "topic-a",
            senderKind: "user",
            text: "@Alice topic A question",
            clientRequestId: "topic-a-1",
          });
          const second = yield* service.sendMessage({
            groupId: "topics",
            threadId: "topic-b",
            senderKind: "user",
            text: "@Alice topic B question",
            clientRequestId: "topic-b-1",
          });
          yield* service.sendMessage({
            groupId: "topics",
            threadId: "topic-a",
            senderKind: "user",
            text: "ambient A",
            clientRequestId: "topic-a-2",
          });
          yield* service.sendMessage({
            groupId: "topics",
            threadId: "topic-b",
            senderKind: "user",
            text: "ambient B",
            clientRequestId: "topic-b-2",
          });
          const captured = new Map<string, BotGroups.BotGroupDispatchTurn>();
          const driven = yield* service.drivePendingGroupTurns({
            limit: 2,
            executor: (turn) => {
              captured.set(turn.threadId ?? "root", turn);
              return Effect.succeed({ status: "dispatched_async" as const });
            },
          });
          assert.equal(driven.dispatched, 2);
          const topicA = captured.get("topic-a");
          const topicB = captured.get("topic-b");
          assert.isDefined(topicA);
          assert.isDefined(topicB);
          assert.equal(topicA?.turn.triggerMessageId, first.message.id);
          assert.equal(topicB?.turn.triggerMessageId, second.message.id);
          assert.deepEqual(
            topicA?.messages.map((message) => message.text),
            ["@Alice topic A question", "ambient A"],
          );
          assert.deepEqual(
            topicB?.messages.map((message) => message.text),
            ["@Alice topic B question", "ambient B"],
          );
        }),
      ),
    ),
  );

  it.effect("P0-2: filters foreign-machine turns before the budget and leaves them untouched", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          yield* service.createGroup({
            id: "0remote",
            name: "Remote room",
            members: [{ botId: "bot-other", machineId: "peer-other", handle: "Other" }],
          });
          for (let index = 0; index < 16; index += 1) {
            yield* service.sendMessage({
              groupId: "0remote",
              senderKind: "user",
              text: `@Other do it ${index}`,
              clientRequestId: `r-${index}`,
            });
          }
          yield* service.createGroup({
            id: "a",
            name: "Local room",
            members: [{ botId: "bot-alice", handle: "Alice" }],
          });
          yield* service.sendMessage({
            groupId: "a",
            senderKind: "user",
            text: "@Alice my local work",
            clientRequestId: "local-1",
          });
          const remoteBefore = yield* service.getTurnState("0remote");
          assert.lengthOf(remoteBefore.turns, 16);
          assert.isTrue(remoteBefore.turns.every((turn) => turn.status === "active"));
          const calls: Array<{ readonly groupId: string; readonly botId: string }> = [];
          const firstTick = yield* service.drivePendingGroupTurns({
            limit: 1,
            localMachineIds: ["local"],
            executor: (turn) => {
              calls.push({ groupId: turn.group.id, botId: turn.turn.botId });
              return Effect.succeed({ status: "replied" as const, text: "local done" });
            },
          });
          assert.equal(firstTick.scanned, 1);
          assert.equal(firstTick.replied, 1);
          assert.deepEqual(calls, [{ groupId: "a", botId: "bot-alice" }]);
          assert.equal((yield* service.getTurnState("a")).turns[0]?.status, "completed");
          assert.deepEqual(yield* service.getTurnState("0remote"), remoteBefore);

          const homeProxy = yield* service.drivePendingGroupTurns({
            limit: 1,
            localMachineIds: ["local", "peer-other"],
            executor: (turn) => {
              calls.push({ groupId: turn.group.id, botId: turn.turn.botId });
              return Effect.succeed({ status: "dispatched_async" as const });
            },
          });
          assert.equal(homeProxy.dispatched, 1);
          assert.deepEqual(calls.at(-1), { groupId: "0remote", botId: "bot-other" });
          const remoteAfter = yield* service.getTurnState("0remote");
          assert.equal(remoteAfter.turns.filter((turn) => turn.status === "active").length, 15);
          assert.lengthOf(
            remoteAfter.turns.filter((turn) => turn.status === "dispatched"),
            1,
          );
        }),
      ),
    ),
  );

  it.effect("P0-2: rotates fairly across local rooms under sustained writes", () =>
    withTempDir((stateDir) =>
      withBotGroups(
        stateDir,
        Effect.gen(function* () {
          const service = yield* BotGroups.BotGroupService;
          for (const groupId of ["0a", "1b"]) {
            yield* service.createGroup({
              id: groupId,
              name: `Room ${groupId}`,
              members: [{ botId: "bot-alice", handle: "Alice" }],
            });
          }
          yield* service.sendMessage({
            groupId: "0a",
            senderKind: "user",
            text: "@Alice room 0a initial",
            clientRequestId: "0a-0",
          });
          yield* service.sendMessage({
            groupId: "1b",
            senderKind: "user",
            text: "@Alice room 1b initial",
            clientRequestId: "1b-0",
          });
          const served: string[] = [];
          for (let tick = 0; tick < 4; tick += 1) {
            if (tick > 0) {
              yield* service.sendMessage({
                groupId: "0a",
                senderKind: "user",
                text: `@Alice room 0a write ${tick}`,
                clientRequestId: `0a-${tick}`,
              });
              yield* service.sendMessage({
                groupId: "1b",
                senderKind: "user",
                text: `@Alice room 1b write ${tick}`,
                clientRequestId: `1b-${tick}`,
              });
            }
            const driven = yield* service.drivePendingGroupTurns({
              limit: 1,
              localMachineIds: ["local"],
              executor: (turn) => {
                served.push(turn.group.id);
                return Effect.succeed({ status: "replied" as const, text: "served" });
              },
            });
            assert.equal(driven.replied, 1);
          }
          assert.deepEqual(served, ["0a", "1b", "0a", "1b"]);
          assert.isAbove((yield* service.getTurnState("0a")).activeTurns.length, 0);
          assert.isAbove((yield* service.getTurnState("1b")).activeTurns.length, 0);
        }),
      ),
    ),
  );

  it.effect(
    "P1-1: rotates pending dispatched checks and settles the last queued turn after restart",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const seeded = yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              yield* service.createGroup({
                id: "check-rotation",
                name: "Check rotation room",
                members: [{ botId: "bot-alice", handle: "Alice" }],
              });
              for (let index = 0; index < 17; index += 1) {
                yield* service.sendMessage({
                  groupId: "check-rotation",
                  senderKind: "user",
                  text: `@Alice dispatched question ${index}`,
                  clientRequestId: `dispatched-${index}`,
                });
              }
              const executor: BotGroups.BotGroupTurnExecutor = (turn) =>
                Effect.succeed({
                  status: "dispatched_async" as const,
                  runId: `run:${turn.turn.turnId}`,
                });
              yield* service.drivePendingGroupTurns({ executor });
              yield* service.drivePendingGroupTurns({ executor });
              const state = yield* service.getTurnState("check-rotation");
              assert.lengthOf(state.turns, 17);
              assert.isTrue(state.turns.every((turn) => turn.status === "dispatched"));
              const ordered = [...state.turns].sort((left, right) =>
                left.turnId < right.turnId ? -1 : left.turnId > right.turnId ? 1 : 0,
              );
              const first16 = ordered.slice(0, 16);
              const target = ordered[16]!;
              const firstChecked: string[] = [];
              const firstTick = yield* service.drivePendingGroupTurns({
                checkDispatchedTurn: (turn) => {
                  firstChecked.push(turn.turn.turnId);
                  return Effect.succeed({ status: "pending" as const });
                },
              });
              assert.equal(firstTick.skipped, 16);
              assert.deepEqual(
                firstChecked,
                first16.map((turn) => turn.turnId),
              );
              const afterFirstTick = yield* service.getTurnState("check-rotation");
              const untouchedTarget = afterFirstTick.turns.find(
                (turn) => turn.turnId === target.turnId,
              );
              assert.deepEqual(untouchedTarget, target);
              for (const checked of firstChecked) {
                const turn = afterFirstTick.turns.find((entry) => entry.turnId === checked);
                assert.equal(turn?.status, "dispatched");
                assert.equal(turn?.generation, 0);
                assert.equal(turn?.checkAttempt, 1);
                assert.isString(turn?.lastCheckedAt);
              }
              return {
                targetId: target.turnId,
                checkedSampleId: firstChecked[0]!,
                checkedState: afterFirstTick,
              };
            }),
          );

          yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              const persisted = yield* service.getTurnState("check-rotation");
              assert.deepEqual(persisted, seeded.checkedState);
              const secondChecked: string[] = [];
              const secondTick = yield* service.drivePendingGroupTurns({
                checkDispatchedTurn: (turn) => {
                  secondChecked.push(turn.turn.turnId);
                  return Effect.succeed(
                    turn.turn.turnId === seeded.targetId
                      ? { status: "completed" as const, text: "settled after restart" }
                      : { status: "pending" as const },
                  );
                },
              });
              assert.equal(secondChecked[0], seeded.targetId);
              assert.include(secondChecked, seeded.targetId);
              assert.equal(secondTick.replied, 1);
              const afterSecondTick = yield* service.getTurnState("check-rotation");
              const settled = afterSecondTick.turns.find((turn) => turn.turnId === seeded.targetId);
              assert.equal(settled?.status, "completed");
              assert.isString(settled?.finishedAt);
              const reply = (yield* service.listMessages("check-rotation")).find(
                (message) => message.senderKind === "bot",
              );
              assert.equal(reply?.text, "settled after restart");
              const otherPending = afterSecondTick.turns.find(
                (turn) => turn.turnId === seeded.checkedSampleId,
              );
              assert.equal(otherPending?.status, "dispatched");
              assert.equal(otherPending?.checkAttempt, 2);
            }),
          );
        }),
      ),
  );

  it.effect(
    "P1-1: advancing clock does not let continuous fresh dispatches starve an older checked turn across restart",
    () =>
      withTempDir((stateDir) =>
        Effect.gen(function* () {
          const oldTurnId = yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              yield* service.createGroup({
                id: "fresh-flood",
                name: "Fresh flood room",
                members: [{ botId: "bot-alice", handle: "Alice" }],
              });
              yield* service.sendMessage({
                groupId: "fresh-flood",
                senderKind: "user",
                text: "@Alice oldest question",
                clientRequestId: "old-0",
              });
              const executor: BotGroups.BotGroupTurnExecutor = (turn) =>
                Effect.succeed({
                  status: "dispatched_async" as const,
                  runId: `run:${turn.turn.turnId}`,
                });
              yield* service.drivePendingGroupTurns({ executor });
              const initial = yield* service.getTurnState("fresh-flood");
              assert.lengthOf(initial.turns, 1);
              const oldTurn = initial.turns[0]!;
              assert.equal(oldTurn.status, "dispatched");
              assert.isString(oldTurn.dispatchedAt);

              yield* TestClock.adjust("1 second");
              const firstChecked: string[] = [];
              yield* service.drivePendingGroupTurns({
                checkDispatchedTurn: (turn) => {
                  firstChecked.push(turn.turn.turnId);
                  return Effect.succeed({ status: "pending" as const });
                },
              });
              assert.deepEqual(firstChecked, [oldTurn.turnId]);

              yield* TestClock.adjust("1 second");
              for (let index = 0; index < 16; index += 1) {
                yield* service.sendMessage({
                  groupId: "fresh-flood",
                  senderKind: "user",
                  text: `@Alice fresh question ${index}`,
                  clientRequestId: `fresh-${index}`,
                });
              }
              const dispatchedFresh = yield* service.drivePendingGroupTurns({ executor });
              assert.equal(dispatchedFresh.dispatched, 16);
              return oldTurn.turnId;
            }),
          );

          yield* TestClock.adjust("1 second");
          yield* withBotGroups(
            stateDir,
            Effect.gen(function* () {
              const service = yield* BotGroups.BotGroupService;
              const checked: string[] = [];
              const tick = yield* service.drivePendingGroupTurns({
                checkDispatchedTurn: (turn) => {
                  checked.push(turn.turn.turnId);
                  return Effect.succeed(
                    turn.turn.turnId === oldTurnId
                      ? { status: "completed" as const, text: "older turn settled" }
                      : { status: "pending" as const },
                  );
                },
              });
              assert.equal(checked[0], oldTurnId);
              assert.equal(tick.replied, 1);
              const after = yield* service.getTurnState("fresh-flood");
              assert.equal(
                after.turns.find((turn) => turn.turnId === oldTurnId)?.status,
                "completed",
              );
            }),
          );
        }),
      ),
  );

  it.effect(
    "P0-1: direct bot relay preserves senderMachineId and triggerSenderHandle when sender leaves",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "relay-author",
              name: "Relay author room",
              members: [
                { botId: "bot-shared", machineId: "mac", handle: "HelperMac" },
                { botId: "bot-shared", machineId: "local", handle: "HelperLinux" },
                { botId: "bot-alice", handle: "Alice" },
              ],
            });
            const relay = yield* service.sendMessage({
              groupId: "relay-author",
              senderKind: "bot",
              senderBotId: "bot-shared",
              senderMachineId: "mac",
              text: "@Alice review this patch",
              clientRequestId: "relay-mac-1",
            });
            yield* service.removeMember({
              groupId: "relay-author",
              botId: "bot-shared",
              machineId: "mac",
            });
            const captured: Array<BotGroups.BotGroupDispatchTurn> = [];
            const driven = yield* service.drivePendingGroupTurns({
              executor: (turn) => {
                captured.push(turn);
                return Effect.succeed({ status: "replied" as const, text: "reviewed" });
              },
            });
            assert.equal(driven.replied, 1);
            assert.lengthOf(captured, 1);
            const dispatch = captured[0]!;
            assert.equal(dispatch.turn.triggerMessageId, relay.message.id);
            assert.equal(dispatch.turn.triggerSenderMachineId, "mac");
            assert.equal(dispatch.turn.triggerSenderHandle, "HelperMac");
            assert.equal(dispatch.triggerMessage?.id, relay.message.id);
            assert.equal(dispatch.triggerMessage?.senderMachineId, "mac");
          }),
        ),
      ),
  );

  it.effect(
    "P0-1: persisted triggerSenderMachineId overrides same-millisecond turn completion inference",
    () =>
      withTempDir((stateDir) =>
        withBotGroups(
          stateDir,
          Effect.gen(function* () {
            const service = yield* BotGroups.BotGroupService;
            yield* service.createGroup({
              id: "relay-collision-ts",
              name: "Same-ms relay room",
              members: [
                { botId: "bot-shared", machineId: "mac", handle: "HelperMac" },
                { botId: "bot-shared", machineId: "local", handle: "HelperLinux" },
                { botId: "bot-alice", handle: "Alice" },
              ],
            });
            // Linux completes a turn at the exact frozen TestClock timestamp.
            yield* service.sendMessage({
              groupId: "relay-collision-ts",
              senderKind: "user",
              text: "@HelperLinux finish your check",
              clientRequestId: "linux-trigger",
            });
            const linuxDone = yield* service.drivePendingGroupTurns({
              limit: 1,
              executor: () => Effect.succeed({ status: "replied" as const, text: "linux done" }),
            });
            assert.equal(linuxDone.replied, 1);

            // Mac sends a direct bot relay at the exact same millisecond.
            const relay = yield* service.sendMessage({
              groupId: "relay-collision-ts",
              senderKind: "bot",
              senderBotId: "bot-shared",
              senderMachineId: "mac",
              text: "@Alice review Mac relay",
              clientRequestId: "mac-relay-same-ms",
            });
            const captured: Array<BotGroups.BotGroupDispatchTurn> = [];
            const aliceDone = yield* service.drivePendingGroupTurns({
              limit: 1,
              executor: (turn) => {
                captured.push(turn);
                return Effect.succeed({ status: "replied" as const, text: "alice reviewed" });
              },
            });
            assert.equal(aliceDone.replied, 1);
            assert.lengthOf(captured, 1);
            const dispatch = captured[0]!;
            assert.equal(dispatch.turn.triggerMessageId, relay.message.id);
            assert.equal(dispatch.turn.triggerSenderMachineId, "mac");
            assert.equal(dispatch.triggerMessage?.id, relay.message.id);
            assert.equal(dispatch.triggerMessage?.senderMachineId, "mac");
          }),
        ),
      ),
  );
});
