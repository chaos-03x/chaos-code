import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import * as botRpc from "./botRpc.ts";
import {
  BOT_WS_METHODS,
  BotConnectorCredentials,
  BotConnectorsLarkCancelQrResult,
  BotConnectorsLarkPollQrResult,
  BotConnectorsLarkStartQrResult,
  BotConnectorsTelegramSetupInput,
  BotConnectorsTelegramSetupResult,
  BotOffersConfirmResult,
  BotOffersGetResult,
  BotOffersPreviewResult,
  BotSwitchMoveInput,
  BotSwitchPreflightResult,
  BotWsRpcGroup,
} from "./botRpc.ts";
import {
  BotConnectorDiscordStatus,
  BotConnectorLarkStatus,
  BotConnectorPlatform,
  BotConnectorSlackStatus,
} from "./bots.ts";
import * as rpc from "./rpc.ts";
import { WS_METHODS } from "./rpc.ts";

const decodeLarkStartQr = Schema.decodeSync(BotConnectorsLarkStartQrResult);
const decodeLarkPollQr = Schema.decodeSync(BotConnectorsLarkPollQrResult);
const decodeLarkCancelQr = Schema.decodeSync(BotConnectorsLarkCancelQrResult);
const decodeLarkStatus = Schema.decodeSync(BotConnectorLarkStatus);
const decodeSlackStatus = Schema.decodeSync(BotConnectorSlackStatus);
const decodeDiscordStatus = Schema.decodeSync(BotConnectorDiscordStatus);
const decodeCredentials = Schema.decodeSync(BotConnectorCredentials);
const decodePlatform = Schema.decodeSync(BotConnectorPlatform);
const decodeTelegramSetupInput = Schema.decodeSync(BotConnectorsTelegramSetupInput);
const decodeTelegramSetupResult = Schema.decodeSync(BotConnectorsTelegramSetupResult);
const decodeOffersGetResult = Schema.decodeSync(BotOffersGetResult);
const decodeOffersPreviewResult = Schema.decodeSync(BotOffersPreviewResult);
const decodeOffersConfirmResult = Schema.decodeSync(BotOffersConfirmResult);

describe("Bot WebSocket RPC contracts", () => {
  it("registers every BOT_WS_METHODS key in WS_METHODS and exposes all 106 methods on the group", () => {
    const keys = Object.keys(BOT_WS_METHODS) as Array<keyof typeof BOT_WS_METHODS>;
    const wsMethods: Readonly<Record<string, string>> = WS_METHODS;

    expect(keys).toHaveLength(106);
    for (const key of keys) {
      expect(wsMethods[key]).toBe(BOT_WS_METHODS[key]);
    }

    const requestTags = [...BotWsRpcGroup.requests.keys()];
    expect(requestTags).toHaveLength(106);
    expect(new Set(requestTags).size).toBe(106);
    expect(requestTags.toSorted()).toEqual(Object.values(BOT_WS_METHODS).toSorted());
  });

  it("re-exports the same bot RPC bindings from rpc.ts", () => {
    const botExports: Readonly<Record<string, unknown>> = botRpc;
    const rpcExports: Readonly<Record<string, unknown>> = rpc;

    for (const name of Object.keys(botExports)) {
      expect(rpcExports[name]).toBe(botExports[name]);
    }
    expect(rpcExports["BOT_WS_METHODS"]).toBe(botRpc.BOT_WS_METHODS);
    expect(rpcExports["BotWsRpcGroup"]).toBe(botRpc.BotWsRpcGroup);
  });

  it("decodes the Lark QR connector wire contracts and sanitized status view", () => {
    expect(BOT_WS_METHODS.botConnectorsLarkStartQr).toBe("bots.connectors.lark.startQr");
    expect(BOT_WS_METHODS.botConnectorsLarkPollQr).toBe("bots.connectors.lark.pollQr");
    expect(BOT_WS_METHODS.botConnectorsLarkCancelQr).toBe("bots.connectors.lark.cancelQr");
    expect(WS_METHODS.botConnectorsLarkStartQr).toBe("bots.connectors.lark.startQr");

    expect(
      decodeLarkStartQr({
        sessionId: "session-1",
        verificationUriComplete: "https://accounts.feishu.cn/qr?user_code=ABCD",
        intervalSec: 5,
        expiresAt: 1_600_000,
        expiresInSec: 600,
        region: "feishu",
      }).region,
    ).toBe("feishu");

    expect(decodeLarkPollQr({ status: "expired" })).toEqual({ status: "expired" });
    expect(decodeLarkPollQr({ status: "denied", message: "denied" })).toEqual({
      status: "denied",
      message: "denied",
    });
    expect(decodeLarkPollQr({ status: "error", error: "invalid_credentials" })).toEqual({
      status: "error",
      error: "invalid_credentials",
    });
    const status = decodeLarkStatus({
      region: "lark",
      connectionMode: "long_connection",
      wsState: "connected",
      botOpenId: "ou_bot",
    });
    expect(status.connectionMode).toBe("long_connection");
    const connected = decodeLarkPollQr({
      status: "connected",
      account: {
        accountId: "lark-account",
        botId: "bot-1",
        platform: "lark",
        externalAccountId: "cli_0123456789abcdef",
        displayName: "Lark Bot",
        status: "paired",
        config: { appId: "cli_0123456789abcdef", region: "lark" },
        lark: status,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        revokedAt: null,
      },
    });
    expect(connected.status).toBe("connected");
    expect(decodeLarkCancelQr({ cancelled: true })).toEqual({
      cancelled: true,
    });
  });

  it("decodes Slack/Discord platforms, credentials, statuses and Telegram setup", () => {
    expect(decodePlatform("slack")).toBe("slack");
    expect(decodePlatform("discord")).toBe("discord");
    expect(
      decodeCredentials({ appToken: "xapp-fixture-token", botToken: "xoxb-fixture-token" }),
    ).toEqual({
      appToken: "xapp-fixture-token",
      botToken: "xoxb-fixture-token",
    });
    const slackStatus = decodeSlackStatus({
      state: "connected",
      reconnectAttempts: 0,
      connection: { appId: "A123", numConnections: 1, approximateConnectionTimeSeconds: 3600 },
      appTokenConfigured: true,
      botTokenConfigured: true,
    });
    expect(slackStatus.state).toBe("connected");
    expect(
      decodeSlackStatus({
        state: "disconnected",
        reconnectAttempts: 0,
        appTokenConfigured: false,
        botTokenConfigured: false,
      }).state,
    ).toBe("disconnected");
    const discordStatus = decodeDiscordStatus({
      state: "reconnecting",
      reconnectAttempts: 2,
      nextRetryDelayMs: 4000,
      hasSession: true,
      resumeAvailable: true,
      botUserId: "BOTUSER",
      botTokenConfigured: true,
    });
    expect(discordStatus.hasSession).toBe(true);
    expect(
      decodeDiscordStatus({
        state: "failed",
        reconnectAttempts: 8,
        hasSession: false,
        resumeAvailable: false,
        lastError: "gateway_closed_4014",
        botTokenConfigured: true,
      }).state,
    ).toBe("failed");

    expect(BOT_WS_METHODS.botConnectorsTelegramSetup).toBe("bots.connectors.telegram.setup");
    expect(WS_METHODS.botConnectorsTelegramSetup).toBe("bots.connectors.telegram.setup");
    expect(decodeTelegramSetupInput({ botToken: "12345:fixture" })).toEqual({
      botToken: "12345:fixture",
    });
    expect(
      decodeTelegramSetupResult({
        status: "ready",
        bot: { id: "12345", username: "fixture_bot" },
        webhook: { url: "" },
        deletedExistingWebhook: false,
      }).status,
    ).toBe("ready");
    expect(
      decodeTelegramSetupResult({
        status: "webhook_conflict",
        bot: { id: "12345", username: "fixture_bot" },
        webhookUrl: "https://example.test/hook",
      }),
    ).toEqual({
      status: "webhook_conflict",
      bot: { id: "12345", username: "fixture_bot" },
      webhookUrl: "https://example.test/hook",
    });
    expect(decodeTelegramSetupResult({ status: "auth_error", error: "unauthorized" }).status).toBe(
      "auth_error",
    );
  });

  it("decodes the Bot offer wire views and input bounds", () => {
    expect(BOT_WS_METHODS.botOffersGet).toBe("bots.offers.get");
    expect(BOT_WS_METHODS.botOffersPreview).toBe("bots.offers.preview");
    expect(BOT_WS_METHODS.botOffersConfirm).toBe("bots.offers.confirm");
    expect(BOT_WS_METHODS.botOffersDismiss).toBe("bots.offers.dismiss");

    const offer = decodeOffersGetResult({
      offer: {
        offerId: "bot-offer:1",
        proposer: {
          botId: "bot-1",
          botName: "Planner",
          chatId: "chat-1",
          threadId: "thread-1",
        },
        state: "open",
        proposal: { name: "Release Bot", purpose: "Watch releases.", templateId: null },
        destination: { environmentId: "env-1", label: "Mac" },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        createdBotId: null,
        createdBotExists: false,
        resolvedAt: null,
      },
    });
    expect(offer.offer.state).toBe("open");

    const preview = decodeOffersPreviewResult({
      preview: {
        offerId: "bot-offer:1",
        state: "open",
        proposal: { name: "Release Bot", purpose: "Watch releases.", templateId: "release" },
        template: {
          templateId: "release",
          name: "Release readiness",
          line: "Checks releases.",
          firstChat: null,
          needsSetup: null,
          skills: [],
          schedules: [{ when: "Fridays", what: "Release check" }],
        },
        destination: { environmentId: "env-1", label: "Mac" },
        issues: [],
        previewDigest: "digest-1",
        canConfirm: true,
      },
    });
    expect(preview.preview.canConfirm).toBe(true);

    const confirmed = decodeOffersConfirmResult({
      offer: offer.offer,
      outcome: "replayed",
      bot: null,
      homeChat: null,
    });
    expect(confirmed.outcome).toBe("replayed");
  });

  it("decodes group create stable intent, optional initial topic and optional initial thread", () => {
    const decodeInput = Schema.decodeSync(botRpc.BotGroupsCreateInput);
    const decodeResult = Schema.decodeSync(botRpc.BotGroupsCreateResult);
    const input = decodeInput({
      id: " room-1 ",
      name: " Release Room ",
      memberBotIds: [" bot-1 "],
      initialTopicTitle: " General ",
    });
    expect(input).toEqual({
      id: "room-1",
      name: "Release Room",
      memberBotIds: ["bot-1"],
      initialTopicTitle: "General",
    });
    const legacyInput = decodeInput({ name: "Legacy Room" });
    expect(legacyInput.id).toBeUndefined();
    expect(legacyInput.initialTopicTitle).toBeUndefined();
    expect(() => decodeInput({ name: "Room", initialTopicTitle: "   " })).toThrow();

    const T0 = "2026-01-01T00:00:00.000Z";
    const group = {
      id: "room-1",
      name: "Release Room",
      replyMode: { kind: "mentions" as const },
      scope: "group_room" as const,
      createdAt: T0,
      updatedAt: T0,
    };
    const thread = {
      groupId: "room-1",
      id: "topic-1",
      title: "General",
      createdAt: T0,
      updatedAt: T0,
    };
    expect(decodeResult({ group, initialThread: thread }).initialThread).toEqual(thread);
    expect(decodeResult({ group }).initialThread).toBeUndefined();
  });

  it("decodes the group topic delete input and result", () => {
    const decodeInput = Schema.decodeSync(botRpc.BotGroupsThreadDeleteInput);
    const decodeResult = Schema.decodeSync(botRpc.BotGroupsThreadDeleteResult);
    expect(BOT_WS_METHODS.botGroupsThreadDelete).toBe("bots.groups.thread.delete");
    expect(decodeInput({ groupId: " room-1 ", threadId: " topic-1 " })).toEqual({
      groupId: "room-1",
      threadId: "topic-1",
    });
    expect(() => decodeInput({ groupId: "room-1", threadId: "   " })).toThrow();
    expect(decodeResult({ groupId: "room-1", threadId: "topic-1", deleted: true })).toEqual({
      groupId: "room-1",
      threadId: "topic-1",
      deleted: true,
    });
  });

  it("decodes the switch preflight takeover facts and stable switch id input", () => {
    const decodePreflight = Schema.decodeUnknownSync(BotSwitchPreflightResult);
    const report = decodePreflight({
      ok: true,
      botId: "bot-1",
      targetMachineId: "machine-b",
      requiredTools: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
      sourceReachability: "unreachable",
      homeReachable: true,
      lastConfirmedAt: "2026-01-01T00:00:00.000Z",
      unresolvedActions: [
        {
          actionId: "action-1",
          botId: "bot-1",
          source: "inflight",
          machineId: "machine-a",
          epoch: 2,
          description: "send chat reply",
          status: "unknown",
          outcome: "unknown",
          commandId: null,
          recordedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      sourceBoundWorkers: [
        {
          workerId: "worker-1",
          botId: "bot-1",
          workerEnvironmentId: "machine-a",
          workerThreadId: "thread-1",
          title: null,
          status: "running",
          runStatus: "running",
          controlState: "bot_managed",
          itemId: "item-1",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(report.sourceReachability).toBe("unreachable");
    expect(report.homeReachable).toBe(true);
    expect(report.lastConfirmedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(report.unresolvedActions[0]?.actionId).toBe("action-1");
    expect(report.sourceBoundWorkers[0]?.workerId).toBe("worker-1");
    expect(() =>
      decodePreflight({
        ok: true,
        botId: "bot-1",
        targetMachineId: "machine-b",
        requiredTools: [],
        checkedAt: "2026-01-01T00:00:00.000Z",
        sourceReachability: "offline",
        homeReachable: true,
        lastConfirmedAt: null,
        unresolvedActions: [],
        sourceBoundWorkers: [],
      }),
    ).toThrow();

    const decodeMove = Schema.decodeUnknownSync(BotSwitchMoveInput);
    expect(
      decodeMove({
        botId: "bot-1",
        targetEnvironmentId: "machine-b",
        switchId: " switch-stable-1 ",
        expectedEpoch: 2,
        sourceOffline: true,
      }),
    ).toEqual({
      botId: "bot-1",
      targetEnvironmentId: "machine-b",
      switchId: "switch-stable-1",
      expectedEpoch: 2,
      sourceOffline: true,
    });
  });

  it("decodes item get/reassign contracts with optional assignment metadata", () => {
    const T0 = "2026-01-01T00:00:00.000Z";
    expect(BOT_WS_METHODS.botItemGet).toBe("bots.items.get");
    expect(BOT_WS_METHODS.botItemReassign).toBe("bots.items.reassign");
    const item = {
      itemId: "item-1",
      botId: "bot-b",
      chatId: "chat-b",
      number: 2,
      title: "Reassigned work",
      description: null,
      doneMeans: "Done",
      status: "working" as const,
      version: 4,
      snoozedUntil: null,
      closeNote: null,
      lastActivityAt: T0,
      createdAt: T0,
      updatedAt: T0,
      closedAt: null,
      assigneeKind: "bot" as const,
      assignmentVersion: 3,
      handoffStatus: "waiting_to_notify" as const,
      handoffError: null,
      legacyAliases: [{ botId: "bot-a", botName: "Planner", number: 1 }],
      assignmentEvents: [
        {
          eventId: "event-1",
          itemId: "item-1",
          versionAfter: 3,
          fromBotId: "bot-a",
          fromBotName: "Planner",
          fromAssigneeKind: "bot" as const,
          fromChatId: "chat-a",
          fromNumber: 1,
          toBotId: "bot-b",
          toBotName: "Builder",
          toAssigneeKind: "bot" as const,
          toChatId: "chat-b",
          toNumber: 2,
          actorKind: "owner" as const,
          actorId: "ws:owner",
          note: "Take over",
          createdAt: T0,
        },
      ],
    };
    const decodeGet = Schema.decodeUnknownSync(botRpc.BotItemGetResult);
    expect(decodeGet({ item, movedFrom: null, assignmentEvents: [] }).item.itemId).toBe("item-1");
    const decodeReassign = Schema.decodeUnknownSync(botRpc.BotItemReassignInput);
    expect(
      decodeReassign({
        itemId: "item-1",
        expectedVersion: 3,
        target: { kind: "bot", botId: "bot-b", chatId: "chat-b" },
        note: "Please take over",
        clientRequestId: "reassign-1",
      }).target,
    ).toEqual({ kind: "bot", botId: "bot-b", chatId: "chat-b" });
    const decodeResult = Schema.decodeUnknownSync(botRpc.BotItemReassignResult);
    expect(
      decodeResult({
        item,
        event: item.assignmentEvents[0],
        unchanged: false,
        replayed: false,
        handoffStatus: "waiting_to_notify",
        handoffError: null,
      }).handoffStatus,
    ).toBe("waiting_to_notify");
  });

  it("decodes Bot webhook wire views and RPC mutation payloads", () => {
    expect(BOT_WS_METHODS.botWebhooksGet).toBe("bots.webhooks.get");
    expect(BOT_WS_METHODS.botWebhooksCreate).toBe("bots.webhooks.create");
    expect(BOT_WS_METHODS.botWebhooksRotate).toBe("bots.webhooks.rotate");
    expect(BOT_WS_METHODS.botWebhooksSignatureUpdate).toBe("bots.webhooks.signature.update");
    expect(BOT_WS_METHODS.botWebhooksDelete).toBe("bots.webhooks.delete");

    const decodeMutation = Schema.decodeUnknownSync(botRpc.BotWebhookMutationResult);
    const webhook = decodeMutation({
      webhook: {
        hookId: "bwh_1",
        botId: "bot-1",
        automationId: "auto-1",
        chatId: null,
        enabled: true,
        url: null,
        localPath: "/api/hooks/bwh_1/token",
        reachability: "local_only",
        reachabilityNote: "No relay hook address is configured.",
        hmacEnabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        rotatedAt: null,
      },
      hmacSecret: "secret-once",
    });
    expect(webhook.webhook.reachability).toBe("local_only");
    expect(webhook.hmacSecret).toBe("secret-once");

    const decodeCreate = Schema.decodeUnknownSync(botRpc.BotWebhookCreateInput);
    expect(
      decodeCreate({
        botId: "bot-1",
        automationId: "auto-1",
        chatId: "chat-1",
        hmacSecret: "secret",
        enabled: true,
      }),
    ).toMatchObject({ botId: "bot-1", automationId: "auto-1", chatId: "chat-1" });

    const decodeSignature = Schema.decodeUnknownSync(botRpc.BotWebhookSignatureUpdateInput);
    expect(
      decodeSignature({
        botId: "bot-1",
        automationId: "auto-1",
        hmacEnabled: true,
        rotateSecret: true,
      }).rotateSecret,
    ).toBe(true);
  });

  it("decodes the bots capability and stays compatible with official servers that omit it", () => {
    const decode = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);

    const withBots = decode({ bots: true });
    expect(withBots.bots).toBe(true);
    expect(withBots.repositoryIdentity).toBe(false);

    const withoutBots = decode({ repositoryIdentity: true });
    expect(withoutBots.repositoryIdentity).toBe(true);
    expect(withoutBots.bots).toBeUndefined();
    expect("bots" in withoutBots).toBe(false);

    const empty = decode({});
    expect(empty.repositoryIdentity).toBe(false);
    expect(empty.bots).toBeUndefined();
  });
});
