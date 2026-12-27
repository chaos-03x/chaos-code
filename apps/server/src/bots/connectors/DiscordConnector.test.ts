import { assert, describe, it } from "@effect/vitest";

import {
  createHttpDiscordTransport,
  DISCORD_CONNECTOR_INTENTS,
  DISCORD_GATEWAY_INTENT_BITS,
  discordHasPermissions,
  isDiscordTransportError,
  normalizeDiscordGatewayUrl,
  normalizeDiscordMessageCreate,
  readDiscordConnectorCredentials,
  validateDiscordConnectorCredentials,
  type DiscordConnectorInboundEvent,
  type DiscordConnectorTransport,
  type DiscordOutboundMessage,
  type DiscordSendMessageResult,
  type DiscordSocketConnection,
} from "./DiscordConnectorAdapter.ts";
import {
  classifyDiscordCloseCode,
  createDiscordConnectorGateway,
  type DiscordConnectorLifecycleRuntime,
  type DiscordConnectorTimerHandle,
} from "./DiscordConnectorGateway.ts";

const BOT_TOKEN = "discord-bot-token-fixture-12345";

interface FakeTimer {
  readonly delayMs: number;
  readonly callback: () => void | Promise<void>;
  cancelled: boolean;
  fired: boolean;
}

const makeFakeRuntime = (randomValue = 0.5) => {
  const timers: Array<FakeTimer> = [];
  const runtime: DiscordConnectorLifecycleRuntime = {
    now: () => "2026-01-01T00:00:00.000Z",
    random: () => randomValue,
    setTimeout: (callback, delayMs): DiscordConnectorTimerHandle => {
      const timer: FakeTimer = { delayMs, callback, cancelled: false, fired: false };
      timers.push(timer);
      return {
        cancel: () => {
          timer.cancelled = true;
        },
      };
    },
  };
  const pending = () => timers.filter((timer) => !timer.cancelled && !timer.fired);
  const fire = async (timer: FakeTimer) => {
    timer.fired = true;
    await timer.callback();
  };
  return { runtime, timers, pending, fire };
};

interface FakeSocket extends DiscordSocketConnection {
  readonly sent: Array<string>;
  readonly closed: Array<{ readonly code?: number; readonly reason?: string }>;
  emitOpen(): void;
  emitMessage(data: string): void;
  emitClose(code?: number, reason?: string): void;
  emitError(error?: Error): void;
}

const makeFakeSocket = (): FakeSocket => {
  let openHandler: (() => void) | undefined;
  let messageHandler: ((data: string) => void) | undefined;
  let closeHandler: ((code: number, reason: string) => void) | undefined;
  let errorHandler: ((error: Error) => void) | undefined;
  const sent: Array<string> = [];
  const closed: Array<{ readonly code?: number; readonly reason?: string }> = [];
  return {
    sent,
    closed,
    send: (data) => {
      sent.push(data);
    },
    close: (code, reason) => {
      closed.push({
        ...(code !== undefined ? { code } : {}),
        ...(reason !== undefined ? { reason } : {}),
      });
    },
    onOpen: (handler) => {
      openHandler = handler;
    },
    onMessage: (handler) => {
      messageHandler = handler;
    },
    onClose: (handler) => {
      closeHandler = handler;
    },
    onError: (handler) => {
      errorHandler = handler;
    },
    emitOpen: () => openHandler?.(),
    emitMessage: (data) => messageHandler?.(data),
    emitClose: (code = 1006, reason = "") => closeHandler?.(code, reason),
    emitError: (error = new Error("socket error")) => errorHandler?.(error),
  };
};

const makeDiscordTransport = () => {
  const sockets: Array<FakeSocket> = [];
  const urls: Array<string> = [];
  const sends: Array<DiscordOutboundMessage> = [];
  const identifyIntents: Array<number> = [];
  const resumeCalls: Array<{ readonly sessionId: string; readonly seq: number | null }> = [];
  let gatewayImpl: () => Promise<{ url: string }> = async () => ({
    url: "wss://gateway.discord.test",
  });
  let sendImpl: (
    input: DiscordOutboundMessage,
  ) => Promise<DiscordSendMessageResult> = async () => ({
    messageId: "900000000000000001",
    externalMessageId: "900000000000000001",
    sentAt: "2026-01-01T00:00:00.000Z",
  });
  const transport: DiscordConnectorTransport = {
    getGateway: async () => gatewayImpl(),
    connectSocket: (url) => {
      urls.push(url);
      const socket = makeFakeSocket();
      sockets.push(socket);
      return socket;
    },
    sendMessage: async (input) => {
      sends.push(input);
      return sendImpl(input);
    },
    identifyData: (intents) => {
      identifyIntents.push(intents);
      return {
        token: "fixture-token",
        intents,
        properties: { os: "node", browser: "chaos-code", device: "chaos-code" },
      };
    },
    resumeData: (sessionId, seq) => {
      resumeCalls.push({ sessionId, seq });
      return { token: "fixture-token", session_id: sessionId, seq };
    },
  };
  return {
    transport,
    sockets,
    urls,
    sends,
    identifyIntents,
    resumeCalls,
    setGatewayImpl: (next: () => Promise<{ url: string }>) => {
      gatewayImpl = next;
    },
    setSendImpl: (next: (input: DiscordOutboundMessage) => Promise<DiscordSendMessageResult>) => {
      sendImpl = next;
    },
  };
};

const gatewayHello = (heartbeatInterval = 45_000) =>
  JSON.stringify({ op: 10, d: { heartbeat_interval: heartbeatInterval } });

const gatewayReady = (overrides: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({
    op: 0,
    s: 1,
    t: "READY",
    d: {
      session_id: "session-1",
      resume_gateway_url: "wss://resume.discord.test",
      user: { id: "BOTUSER" },
      ...overrides,
    },
  });

const gatewayMessageCreate = (overrides: Readonly<Record<string, unknown>> = {}, seq = 2) =>
  JSON.stringify({
    op: 0,
    s: seq,
    t: "MESSAGE_CREATE",
    d: {
      id: "message-1",
      channel_id: "channel-1",
      guild_id: "guild-1",
      author: { id: "user-1", username: "maya" },
      content: "<@BOTUSER> hello",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: 0,
      attachments: [],
      ...overrides,
    },
  });

describe("Discord connector credentials and transport", () => {
  it("validates credentials, intents, and permission boundaries without leaking secrets", () => {
    const missing = validateDiscordConnectorCredentials({});
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "missing");
    assert.deepStrictEqual(missing.issues, ["bot_token_missing"]);

    const invalid = validateDiscordConnectorCredentials({
      botToken: "contains whitespace token",
      apiBaseUrl: "ftp://discord.test",
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, "invalid");
    assert.deepStrictEqual(invalid.issues, ["bot_token_invalid_format", "api_base_url_invalid"]);
    assert.equal(JSON.stringify(invalid).includes("contains whitespace"), false);

    const valid = validateDiscordConnectorCredentials({
      botToken: BOT_TOKEN,
      apiBaseUrl: "https://discord.test/api/v10",
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.status, "ready");
    assert.deepStrictEqual(readDiscordConnectorCredentials({ botToken: BOT_TOKEN }), {
      botToken: BOT_TOKEN,
    });

    assert.equal(
      DISCORD_CONNECTOR_INTENTS,
      DISCORD_GATEWAY_INTENT_BITS.GUILDS |
        DISCORD_GATEWAY_INTENT_BITS.GUILD_MESSAGES |
        DISCORD_GATEWAY_INTENT_BITS.DIRECT_MESSAGES |
        DISCORD_GATEWAY_INTENT_BITS.MESSAGE_CONTENT,
    );
    assert.equal(DISCORD_CONNECTOR_INTENTS, 37377);
    assert.equal(
      discordHasPermissions((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n)),
      true,
    );
    assert.equal(discordHasPermissions(1n << 10n), false);
    assert.equal(discordHasPermissions("not-a-number"), false);

    let thrown: unknown;
    try {
      createHttpDiscordTransport({ botToken: "bad token value" });
    } catch (error) {
      thrown = error;
    }
    assert.equal(isDiscordTransportError(thrown), true);
    assert.equal(String((thrown as Error).message).includes("bad token value"), false);
  });

  it("uses /gateway/bot and creates replies with nonce, reference, and safe mentions", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    const responses: Array<Response> = [
      new Response(
        JSON.stringify({
          url: "wss://gateway.discord.gg",
          shards: 1,
          session_start_limit: {
            total: 1000,
            remaining: 999,
            reset_after: 14400000,
            max_concurrency: 1,
          },
        }),
        { status: 200 },
      ),
      new Response(
        JSON.stringify({
          id: "900000000000000001",
          channel_id: "channel-1",
          timestamp: "2026-01-01T00:00:00.000Z",
        }),
        { status: 200 },
      ),
    ];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return responses.shift()!;
    }) as typeof fetch;
    const transport = createHttpDiscordTransport({ botToken: BOT_TOKEN, fetchImpl });

    const gateway = await transport.getGateway();
    assert.equal(gateway.url, "wss://gateway.discord.gg/?v=10&encoding=json");
    assert.equal(gateway.shards, 1);
    assert.deepStrictEqual(gateway.sessionStartLimit, {
      total: 1000,
      remaining: 999,
      resetAfterMs: 14400000,
      maxConcurrency: 1,
    });
    const gatewayCall = calls[0]!;
    assert.equal(gatewayCall.url, "https://discord.com/api/v10/gateway/bot");
    assert.equal(gatewayCall.init?.method, "GET");
    assert.equal(
      new Headers(gatewayCall.init?.headers ?? {}).get("authorization"),
      `Bot ${BOT_TOKEN}`,
    );

    const result = await transport.sendMessage({
      accountId: "discord-account",
      chatId: "channel-1",
      messageId: "123456789012345678",
      replyToMessageId: "123456789012345678",
      idempotencyKey: "reply-intent-1",
      text: "reply text",
    });
    assert.equal(result.messageId, "900000000000000001");
    assert.equal(result.externalMessageId, "900000000000000001");
    assert.equal(result.sentAt, "2026-01-01T00:00:00.000Z");
    const sendCall = calls[1]!;
    assert.equal(sendCall.url, "https://discord.com/api/v10/channels/channel-1/messages");
    assert.equal(sendCall.init?.method, "POST");
    assert.equal(
      new Headers(sendCall.init?.headers ?? {}).get("authorization"),
      `Bot ${BOT_TOKEN}`,
    );
    assert.deepStrictEqual(JSON.parse(String(sendCall.init?.body)), {
      content: "reply text",
      allowed_mentions: { parse: [], replied_user: false },
      nonce: "reply-intent-1",
      enforce_nonce: true,
      message_reference: {
        message_id: "123456789012345678",
        fail_if_not_exists: false,
      },
    });

    const longKeyTransport = createHttpDiscordTransport({
      botToken: BOT_TOKEN,
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        assert.equal(body.nonce, "123456789012345678");
        assert.equal(body.enforce_nonce, true);
        return new Response(JSON.stringify({ id: "900000000000000002" }), { status: 200 });
      }) as typeof fetch,
    });
    await longKeyTransport.sendMessage({
      accountId: "discord-account",
      chatId: "channel-1",
      messageId: "123456789012345678",
      idempotencyKey: "reply:discord:account:inbound-event-too-long",
      text: "long key reply",
    });

    assert.deepStrictEqual(transport.identifyData(37377), {
      token: BOT_TOKEN,
      intents: 37377,
      properties: { os: "node", browser: "chaos-code", device: "chaos-code" },
    });
    assert.deepStrictEqual(transport.resumeData("session-1", 42), {
      token: BOT_TOKEN,
      session_id: "session-1",
      seq: 42,
    });
  });

  it("redacts tokens from errors and normalizes gateway URLs", async () => {
    const failingFetch = (async () => {
      throw new Error(`request failed with ${BOT_TOKEN}`);
    }) as typeof fetch;
    const transport = createHttpDiscordTransport({ botToken: BOT_TOKEN, fetchImpl: failingFetch });
    let error: unknown;
    try {
      await transport.getGateway();
    } catch (cause) {
      error = cause;
    }
    assert.equal(isDiscordTransportError(error), true);
    const message = String((error as Error).message);
    assert.equal(message.includes(BOT_TOKEN), false);
    assert.equal(message.includes("[redacted]"), true);

    const httpErrorTransport = createHttpDiscordTransport({
      botToken: BOT_TOKEN,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ code: 50013, message: "Missing Permissions" }), {
          status: 403,
        })) as typeof fetch,
    });
    let httpError: unknown;
    try {
      await httpErrorTransport.sendMessage({
        accountId: "discord-account",
        chatId: "channel-1",
        messageId: "123456789012345678",
        text: "hello",
      });
    } catch (cause) {
      httpError = cause;
    }
    assert.equal(isDiscordTransportError(httpError), true);
    assert.equal(String((httpError as Error).message).includes("50013"), true);
    assert.equal(String((httpError as Error).message).includes(BOT_TOKEN), false);

    assert.equal(
      normalizeDiscordGatewayUrl("wss://gateway.discord.gg", "10"),
      "wss://gateway.discord.gg/?v=10&encoding=json",
    );
    assert.equal(
      normalizeDiscordGatewayUrl(
        "wss://resume.discord.test/?v=10&encoding=json&compress=zlib-stream",
      ),
      "wss://resume.discord.test/?v=10&encoding=json&compress=zlib-stream",
    );
    let invalidUrl: unknown;
    try {
      normalizeDiscordGatewayUrl("https://gateway.discord.gg");
    } catch (cause) {
      invalidUrl = cause;
    }
    assert.equal(isDiscordTransportError(invalidUrl), true);
  });
});

describe("Discord message normalization", () => {
  it("normalizes guild mentions, DM pairing, attachments, and sender authorization", () => {
    const guildMessage = {
      id: "message-1",
      channel_id: "channel-1",
      guild_id: "guild-1",
      author: { id: "user-1", username: "maya", global_name: "Maya" },
      member: { nick: "Maya Nick" },
      content: "<@BOTUSER> hello \u202E\u0000there",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: 0,
      attachments: [{ id: "att-1", filename: "notes.txt", content_type: "text/plain" }],
    };
    const normalized = normalizeDiscordMessageCreate(guildMessage, {
      accountId: "discord-account",
      botUserId: "BOTUSER",
      ownerSenderId: "user-1",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(normalized?.eventId, "message-1");
    assert.equal(normalized?.pairingCodeMatched, false);
    const event = normalized?.event;
    assert.ok(event !== undefined);
    assert.equal(event.platform, "discord");
    assert.equal(event.accountId, "discord-account");
    assert.equal(event.eventId, "message-1");
    assert.deepStrictEqual(event.sender, {
      senderId: "user-1",
      displayName: "Maya Nick",
      username: "maya",
      isBot: false,
    });
    assert.deepStrictEqual(event.origin, { chatId: "channel-1", messageId: "message-1" });
    assert.equal(event.text, "<@BOTUSER> hello there");
    assert.deepStrictEqual(event.attachments, [
      { attachmentId: "att-1", kind: "file", fileName: "notes.txt", mimeType: "text/plain" },
    ]);
    assert.equal(event.isAllowedSender, true);

    const dm = {
      id: "message-dm",
      channel_id: "dm-1",
      author: { id: "user-2", username: "owner" },
      content: "PAIR-1234",
      timestamp: "2026-01-01T00:00:01.000Z",
      type: 0,
      attachments: [],
    };
    const paired = normalizeDiscordMessageCreate(dm, {
      accountId: "discord-account",
      botUserId: "BOTUSER",
      pairingCode: "PAIR-1234",
    });
    assert.equal(paired?.pairingCodeMatched, true);
    assert.equal(paired?.event?.isAllowedSender, true);

    const unauthorized = normalizeDiscordMessageCreate(
      { ...dm, content: "hello" },
      {
        accountId: "discord-account",
        botUserId: "BOTUSER",
        ownerSenderId: "someone-else",
      },
    );
    assert.equal(unauthorized?.event?.isAllowedSender, false);

    const noBotId = normalizeDiscordMessageCreate(
      { ...guildMessage, content: "hello" },
      { accountId: "discord-account" },
    );
    assert.equal(noBotId?.ignoredReason, "not_addressed");
  });

  it("enforces bot/self, message type, and guild/channel/DM boundaries", () => {
    const base = {
      id: "message-1",
      channel_id: "channel-1",
      guild_id: "guild-1",
      author: { id: "user-1", username: "maya" },
      content: "<@BOTUSER> hello",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: 0,
      attachments: [],
    };
    const options = {
      accountId: "discord-account",
      botUserId: "BOTUSER",
      allowedGuildIds: ["guild-1"],
      allowedChannelIds: ["channel-1"],
    };
    assert.equal(normalizeDiscordMessageCreate(base, options)?.event?.eventId, "message-1");
    assert.equal(
      normalizeDiscordMessageCreate(
        { ...base, author: { id: "BOTUSER", username: "bot" } },
        options,
      )?.ignoredReason,
      "self_message",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, author: { id: "other-bot", bot: true } }, options)
        ?.ignoredReason,
      "bot_message",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, webhook_id: "webhook-1" }, options)?.ignoredReason,
      "webhook_message",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, type: 7 }, options)?.ignoredReason,
      "unsupported_message_type",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, guild_id: "other-guild" }, options)?.ignoredReason,
      "guild_not_allowed",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, channel_id: "other-channel" }, options)
        ?.ignoredReason,
      "channel_not_allowed",
    );
    const dm = {
      id: "message-dm",
      channel_id: "dm-1",
      author: { id: "user-1", username: "maya" },
      content: "hello",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: 0,
      attachments: [],
    };
    assert.equal(
      normalizeDiscordMessageCreate(dm, { ...options, allowDirectMessages: false })?.ignoredReason,
      "direct_messages_disabled",
    );
    assert.equal(
      normalizeDiscordMessageCreate({ ...base, content: "no mention" }, options)?.ignoredReason,
      "not_addressed",
    );
    assert.equal(
      normalizeDiscordMessageCreate(
        { ...dm, content: "  " },
        { accountId: "discord-account", botUserId: "BOTUSER" },
      )?.ignoredReason,
      "empty_message",
    );
  });
});

describe("Discord Gateway lifecycle", () => {
  it("sends Identify with required intents, heartbeats on schedule, and resumes on reconnect", async () => {
    const fake = makeDiscordTransport();
    const fakeRuntime = makeFakeRuntime();
    const events: Array<DiscordConnectorInboundEvent> = [];
    const lifecycle = createDiscordConnectorGateway({
      accountId: "discord-account",
      transport: fake.transport,
      normalization: { allowedSenderIds: ["user-1"] },
      onEvent: async (event) => {
        events.push(event);
      },
      reconnect: { baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 3, jitterFactor: 0 },
      handshakeTimeoutMs: 15000,
      runtime: fakeRuntime.runtime,
    });

    await lifecycle.start();
    assert.equal(lifecycle.status().state, "connecting");
    assert.equal(fake.urls[0], "wss://gateway.discord.test/?v=10&encoding=json");
    const firstSocket = fake.sockets[0]!;
    firstSocket.emitOpen();
    firstSocket.emitMessage(gatewayHello(45000));
    const identify = JSON.parse(firstSocket.sent[0]!) as {
      readonly op: number;
      readonly d: { readonly token: string; readonly intents: number };
    };
    assert.equal(identify.op, 2);
    assert.equal(identify.d.token, "fixture-token");
    assert.equal(identify.d.intents, DISCORD_CONNECTOR_INTENTS);
    assert.equal(fake.identifyIntents[0], DISCORD_CONNECTOR_INTENTS);
    const heartbeatTimer = fakeRuntime.pending().find((timer) => timer.delayMs === 22500)!;
    await fakeRuntime.fire(heartbeatTimer);
    assert.deepStrictEqual(JSON.parse(firstSocket.sent[1]!), { op: 1, d: null });
    firstSocket.emitMessage(JSON.stringify({ op: 11 }));
    const nextHeartbeat = fakeRuntime.pending().find((timer) => timer.delayMs === 45000)!;
    await fakeRuntime.fire(nextHeartbeat);
    assert.deepStrictEqual(JSON.parse(firstSocket.sent[2]!), { op: 1, d: null });
    firstSocket.emitMessage(JSON.stringify({ op: 11 }));

    firstSocket.emitMessage(gatewayReady());
    assert.equal(lifecycle.status().state, "connected");
    assert.equal(lifecycle.status().hasSession, true);
    assert.equal(lifecycle.status().resumeAvailable, true);
    assert.equal(lifecycle.status().botUserId, "BOTUSER");
    assert.equal(
      fakeRuntime.pending().every((timer) => timer.delayMs === 45000),
      true,
    );

    firstSocket.emitMessage(gatewayMessageCreate());
    assert.equal(events.length, 1);
    assert.equal(events[0]?.platform, "discord");
    assert.equal(events[0]?.eventId, "message-1");
    assert.equal(events[0]?.isAllowedSender, true);
    assert.equal(lifecycle.status().lastEventAt, "2026-01-01T00:00:00.000Z");

    firstSocket.emitMessage(JSON.stringify({ op: 1 }));
    assert.equal(JSON.parse(firstSocket.sent.at(-1)!).op, 1);
    firstSocket.emitMessage(JSON.stringify({ op: 11 }));

    firstSocket.emitMessage(JSON.stringify({ op: 7 }));
    assert.equal(firstSocket.closed.at(-1)?.code, 4000);
    assert.equal(lifecycle.status().state, "reconnecting");
    const retryTimer = fakeRuntime.pending().find((timer) => timer.delayMs === 1000)!;
    await fakeRuntime.fire(retryTimer);
    assert.equal(fake.urls[1], "wss://resume.discord.test/?v=10&encoding=json");
    const secondSocket = fake.sockets[1]!;
    secondSocket.emitMessage(gatewayHello(45000));
    const resume = JSON.parse(secondSocket.sent[0]!) as {
      readonly op: number;
      readonly d: { readonly session_id: string; readonly seq: number };
    };
    assert.equal(resume.op, 6);
    assert.equal(resume.d.session_id, "session-1");
    assert.equal(resume.d.seq, 2);
    assert.deepStrictEqual(fake.resumeCalls[0], { sessionId: "session-1", seq: 2 });
    secondSocket.emitMessage(JSON.stringify({ op: 0, s: 3, t: "RESUMED", d: {} }));
    assert.equal(lifecycle.status().state, "connected");
    assert.equal(lifecycle.status().reconnectAttempts, 0);

    await lifecycle.stop();
    assert.equal(lifecycle.status().state, "stopped");
    assert.equal(secondSocket.closed.at(-1)?.code, 1000);
    assert.equal(secondSocket.closed.at(-1)?.reason, "connector_stopped");
    assert.equal(fakeRuntime.pending().length, 0);
    secondSocket.emitMessage(gatewayMessageCreate({ id: "message-after-stop" }, 4));
    assert.equal(events.length, 1);
  });

  it("handles invalid sessions, reconnectable close codes, and terminal close codes", async () => {
    const fake = makeDiscordTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createDiscordConnectorGateway({
      accountId: "discord-account",
      transport: fake.transport,
      normalization: { botUserId: "BOTUSER" },
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 3, jitterFactor: 0 },
      handshakeTimeoutMs: 15000,
      runtime: fakeRuntime.runtime,
    });
    await lifecycle.start();
    const firstSocket = fake.sockets[0]!;
    firstSocket.emitMessage(gatewayHello());
    firstSocket.emitMessage(gatewayReady());
    assert.equal(lifecycle.status().hasSession, true);

    firstSocket.emitMessage(JSON.stringify({ op: 9, d: false }));
    assert.equal(lifecycle.status().hasSession, false);
    assert.equal(lifecycle.status().lastError, "invalid_session");
    const freshRetry = fakeRuntime.pending().find((timer) => timer.delayMs === 1000)!;
    await fakeRuntime.fire(freshRetry);
    assert.equal(fake.urls[1], "wss://gateway.discord.test/?v=10&encoding=json");
    const secondSocket = fake.sockets[1]!;
    secondSocket.emitMessage(gatewayHello());
    assert.equal(JSON.parse(secondSocket.sent[0]!).op, 2);
    secondSocket.emitMessage(gatewayReady({ session_id: "session-2" }));

    secondSocket.emitMessage(JSON.stringify({ op: 9, d: true }));
    assert.equal(lifecycle.status().hasSession, true);
    const resumeRetry = fakeRuntime.pending().find((timer) => timer.delayMs === 1000)!;
    await fakeRuntime.fire(resumeRetry);
    assert.equal(fake.urls[2], "wss://resume.discord.test/?v=10&encoding=json");
    const thirdSocket = fake.sockets[2]!;
    thirdSocket.emitMessage(gatewayHello());
    assert.equal(JSON.parse(thirdSocket.sent[0]!).op, 6);
    thirdSocket.emitMessage(JSON.stringify({ op: 0, s: 5, t: "RESUMED", d: {} }));

    thirdSocket.emitClose(4007, "invalid seq");
    assert.equal(lifecycle.status().hasSession, false);
    const seqRetry = fakeRuntime.pending().find((timer) => timer.delayMs === 1000)!;
    await fakeRuntime.fire(seqRetry);
    const fourthSocket = fake.sockets[3]!;
    fourthSocket.emitMessage(gatewayHello());
    assert.equal(JSON.parse(fourthSocket.sent[0]!).op, 2);

    fourthSocket.emitClose(4014, "disallowed intents");
    assert.equal(lifecycle.status().state, "failed");
    assert.equal(lifecycle.status().lastError, "gateway_closed_4014");
    assert.equal(fakeRuntime.pending().length, 0);

    assert.equal(classifyDiscordCloseCode(4004), "terminal");
    assert.equal(classifyDiscordCloseCode(4013), "terminal");
    assert.equal(classifyDiscordCloseCode(4003), "reconnect_identify");
    assert.equal(classifyDiscordCloseCode(4009), "reconnect_identify");
    assert.equal(classifyDiscordCloseCode(1000), "reconnect_identify");
    assert.equal(classifyDiscordCloseCode(4000), "reconnect_resume");
    assert.equal(classifyDiscordCloseCode(1006), "reconnect_resume");
  });

  it("bounds reconnect attempts, closes zombie heartbeats, and keeps secrets out of status", async () => {
    const fake = makeDiscordTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createDiscordConnectorGateway({
      accountId: "discord-account",
      transport: fake.transport,
      normalization: { botUserId: "BOTUSER" },
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 1500, maxAttempts: 2, jitterFactor: 0 },
      handshakeTimeoutMs: 15000,
      runtime: fakeRuntime.runtime,
    });
    await lifecycle.start();
    const socket = fake.sockets[0]!;
    socket.emitMessage(gatewayHello(45000));
    socket.emitMessage(gatewayReady());
    const firstHeartbeatTimer = fakeRuntime.pending().find((timer) => timer.delayMs === 22500)!;
    await fakeRuntime.fire(firstHeartbeatTimer);
    assert.equal(JSON.parse(socket.sent.at(-1)!).op, 1);
    const zombieTimer = fakeRuntime.pending().find((timer) => timer.delayMs === 45000)!;
    await fakeRuntime.fire(zombieTimer);
    assert.equal(socket.closed.at(-1)?.code, 4000);
    assert.equal(socket.closed.at(-1)?.reason, "heartbeat_ack_timeout");
    assert.equal(lifecycle.status().lastError, "heartbeat_ack_timeout");
    assert.equal(lifecycle.status().state, "reconnecting");

    const secret = "discord-super-secret-token-999";
    const failing = makeDiscordTransport();
    failing.setGatewayImpl(async () => {
      throw new Error(`gateway failed with ${secret}`);
    });
    const failingRuntime = makeFakeRuntime();
    const failingLifecycle = createDiscordConnectorGateway({
      accountId: "discord-account",
      transport: failing.transport,
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 1500, maxAttempts: 2, jitterFactor: 0 },
      runtime: failingRuntime.runtime,
    });
    await failingLifecycle.start();
    assert.equal(failingLifecycle.status().state, "reconnecting");
    assert.equal(failingLifecycle.status().reconnectAttempts, 1);
    const retryOne = failingRuntime.pending().find((timer) => timer.delayMs === 1000)!;
    await failingRuntime.fire(retryOne);
    assert.equal(failingLifecycle.status().reconnectAttempts, 2);
    const retryTwo = failingRuntime.pending().find((timer) => timer.delayMs === 1500)!;
    await failingRuntime.fire(retryTwo);
    assert.equal(failingLifecycle.status().state, "failed");
    assert.equal(failingLifecycle.status().reconnectAttempts, 2);
    assert.equal(failingRuntime.pending().length, 0);
    assert.equal(JSON.stringify(failingLifecycle.status()).includes(secret), false);
    assert.equal(failingLifecycle.status().lastError, "connection_failed");
  });

  it("times out a missing Gateway hello handshake", async () => {
    const fake = makeDiscordTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createDiscordConnectorGateway({
      accountId: "discord-account",
      transport: fake.transport,
      normalization: { botUserId: "BOTUSER" },
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 1500, maxAttempts: 2, jitterFactor: 0 },
      handshakeTimeoutMs: 5000,
      runtime: fakeRuntime.runtime,
    });
    await lifecycle.start();
    const socket = fake.sockets[0]!;
    const handshakeTimer = fakeRuntime.pending().find((timer) => timer.delayMs === 5000)!;
    await fakeRuntime.fire(handshakeTimer);
    assert.equal(socket.closed.at(-1)?.reason, "handshake_timeout");
    assert.equal(lifecycle.status().state, "reconnecting");
    assert.equal(lifecycle.status().lastError, "handshake_timeout");
  });
});
