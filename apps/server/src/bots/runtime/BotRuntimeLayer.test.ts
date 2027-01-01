import { CommandId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, it } from "@effect/vitest";

import { OrchestratorCommandRejectedError } from "../../orchestration-v2/Orchestrator.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import { botGroupTurnPrompt, isDeterministicTargetRejection } from "./BotRuntimeLayer.ts";
import * as BotUpstreamHooks from "./BotUpstreamHooks.ts";

const message = (
  overrides: Partial<BotGroupService.BotGroupMessageRecord> &
    Pick<BotGroupService.BotGroupMessageRecord, "id" | "sequence" | "text">,
): BotGroupService.BotGroupMessageRecord => ({
  groupId: "group-1",
  threadId: null,
  senderKind: "user",
  senderBotId: null,
  scope: BotGroupService.BOT_GROUP_MESSAGE_SCOPE,
  mentions: [],
  mentionedAll: false,
  targets: [],
  loopStopped: false,
  hopDepth: 0,
  nextHopDepth: 1,
  turnGeneration: 0,
  clientRequestId: overrides.id,
  createdAt: "2026-12-30T00:00:00.000Z",
  ...overrides,
});

const member = (botId: string, handle: string): BotGroupService.BotGroupMemberRecord => ({
  groupId: "group-1",
  botId,
  machineId: "local",
  handle,
  sessionId: null,
  mentionKey: botId,
  active: true,
  joinedAt: "2026-12-30T00:00:00.000Z",
  leftAt: null,
});

const dispatchTurn = (input: {
  readonly triggerMessageId?: string | null;
  readonly triggerSequence?: number | null;
  readonly messages: ReadonlyArray<BotGroupService.BotGroupMessageRecord>;
  readonly triggerMessage?: BotGroupService.BotGroupMessageRecord | null;
}): BotGroupService.BotGroupDispatchTurn => ({
  group: {
    id: "group-1",
    name: "chat",
    replyMode: { kind: "mentions" },
    scope: BotGroupService.BOT_GROUP_MESSAGE_SCOPE,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
  },
  threadId: null,
  topicTitle: null,
  turn: {
    turnId: "turn-1",
    botId: "bot-alice",
    machineId: "local",
    memberKey: "bot-alice",
    handle: "Alice",
    generation: 0,
    hopDepth: 1,
    status: "active",
    startedAt: "2026-12-30T00:00:00.000Z",
    finishedAt: null,
    ...(input.triggerMessageId === undefined ? {} : { triggerMessageId: input.triggerMessageId }),
    ...(input.triggerSequence === undefined ? {} : { triggerSequence: input.triggerSequence }),
  },
  messages: input.messages,
  ...(input.triggerMessage === undefined ? {} : { triggerMessage: input.triggerMessage }),
  members: [member("bot-alice", "Alice"), member("bot-bob", "Bob")],
  maxBotHopDepth: 6,
});

describe("botGroupTurnPrompt", () => {
  it("surfaces the trigger message alongside deduplicated chronological topic history", () => {
    const question = message({
      id: "msg-1",
      sequence: 1,
      text: "@Alice find invoice 743",
    });
    const followUp = message({
      id: "msg-2",
      sequence: 2,
      text: "@Bob follow-up 0",
    });
    const prompt = botGroupTurnPrompt(
      dispatchTurn({
        triggerMessageId: "msg-1",
        triggerSequence: 1,
        triggerMessage: question,
        messages: [question, followUp, question],
      }),
    );
    assert.include(prompt, "Triggering message you must answer: owner: @Alice find invoice 743");
    assert.include(
      prompt,
      "Room messages in this topic, oldest first:\nowner: @Alice find invoice 743\nowner: @Bob follow-up 0",
    );
    assert.equal(prompt.match(/owner: @Alice find invoice 743/g)?.length, 2);
    assert.notInclude(prompt, "Verify which message in the topic requires a reply");
  });

  it("names the bot speaker for a relayed trigger message", () => {
    const trigger = message({
      id: "msg-bot",
      sequence: 3,
      senderKind: "bot",
      senderBotId: "bot-bob",
      senderMachineId: "local",
      text: "@Alice handle this",
    });
    const prompt = botGroupTurnPrompt(
      dispatchTurn({
        triggerMessageId: trigger.id,
        triggerSequence: trigger.sequence,
        triggerMessage: trigger,
        messages: [trigger],
      }),
    );
    assert.include(prompt, "Triggering message you must answer: @Bob: @Alice handle this");
  });

  it("uses triggerSenderHandle instead of another machine member sharing the same botId when sender left", () => {
    const trigger = message({
      id: "msg-relay-left",
      sequence: 4,
      senderKind: "bot",
      senderBotId: "bot-shared",
      senderMachineId: "mac",
      text: "@Alice check this",
    });
    const base = dispatchTurn({
      triggerMessageId: trigger.id,
      triggerSequence: trigger.sequence,
      triggerMessage: trigger,
      messages: [trigger],
    });
    const prompt = botGroupTurnPrompt({
      ...base,
      turn: {
        ...base.turn,
        triggerSenderMachineId: "mac",
        triggerSenderHandle: "HelperMac",
      },
      members: [
        member("bot-alice", "Alice"),
        {
          ...member("bot-shared", "HelperLinux"),
          machineId: "linux",
          mentionKey: "remote:linux:bot-shared",
        },
      ],
    });
    assert.include(prompt, "Triggering message you must answer: @HelperMac: @Alice check this");
    assert.notInclude(prompt, "@HelperLinux: @Alice check this");
  });

  it("warns a legacy queued turn without a trigger id to verify which message to answer", () => {
    const question = message({
      id: "msg-legacy",
      sequence: 1,
      text: "@Alice legacy question",
    });
    const prompt = botGroupTurnPrompt(dispatchTurn({ messages: [question] }));
    assert.notInclude(prompt, "Triggering message you must answer:");
    assert.include(
      prompt,
      "Verify which message in the topic requires a reply instead of assuming the last message.",
    );
    assert.include(
      prompt,
      "Room messages in this topic, oldest first:\nowner: @Alice legacy question",
    );
  });
});

describe("isDeterministicTargetRejection", () => {
  const wrapControlRejection = (code: BotUpstreamHooks.BotOrchestrationControlRejectionCode) =>
    new OrchestratorCommandRejectedError({
      commandId: CommandId.make("command-control-test"),
      commandType: "message.dispatch",
      cause: new BotUpstreamHooks.BotOrchestrationControlRejectedError({
        threadId: "thread-control-test",
        commandId: "command-control-test",
        reason: `Rejected (${code})`,
        code,
      }),
    });

  it("treats control_unavailable as ambiguous rather than a deterministic rejection", () => {
    assert.isFalse(isDeterministicTargetRejection(wrapControlRejection("control_unavailable")));
  });

  it("treats deterministic control rejection codes as target rejections", () => {
    for (const code of [
      "thread_not_bot_managed",
      "stale_control",
      "quarantined",
      "missing_bot_control",
    ] as const) {
      assert.isTrue(isDeterministicTargetRejection(wrapControlRejection(code)), code);
    }
  });
});
