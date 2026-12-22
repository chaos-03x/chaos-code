/**
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Coverage for BotGroupService: persistent rooms with cross-machine member refs, multi-topic
 * threads, @mention fan-out with a bot hop cap, clientRequestId idempotency across DB reopen,
 * stop generations, removed-member refusal, and transient SQLite storage-failure recovery.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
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

const runSql = (statement: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe(statement)),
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
              text: "@Alice different text",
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
            text: "@Alice hello again",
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
});
