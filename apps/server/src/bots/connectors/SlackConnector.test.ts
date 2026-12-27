import { assert, describe, it } from "@effect/vitest";

import {
  createHttpSlackTransport,
  isSlackTransportError,
  normalizeSlackEnvelope,
  readSlackConnectorCredentials,
  SlackConnectorAdapter,
  validateSlackConnectorCredentials,
  type SlackConnectorInboundEvent,
  type SlackConnectorTransport,
  type SlackOutboundMessage,
  type SlackSendMessageResult,
  type SlackSocketConnection,
} from "./SlackConnectorAdapter.ts";
import {
  createSlackConnectorSocketMode,
  type SlackConnectorLifecycleRuntime,
  type SlackConnectorTimerHandle,
} from "./SlackConnectorSocketMode.ts";

const APP_TOKEN = "xapp-test-token-12345";
const BOT_TOKEN = "xoxb-test-token-12345";

interface FakeTimer {
  readonly delayMs: number;
  readonly callback: () => void | Promise<void>;
  cancelled: boolean;
  fired: boolean;
}

const makeFakeRuntime = (randomValue = 0.5) => {
  const timers: Array<FakeTimer> = [];
  const runtime: SlackConnectorLifecycleRuntime = {
    now: () => "2026-01-01T00:00:00.000Z",
    random: () => randomValue,
    setTimeout: (callback, delayMs): SlackConnectorTimerHandle => {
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

interface FakeSocket extends SlackSocketConnection {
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

const makeSlackTransport = () => {
  const sockets: Array<FakeSocket> = [];
  const urls: Array<string> = [];
  const openedUrls: Array<string> = [];
  const sends: Array<SlackOutboundMessage> = [];
  let openCount = 0;
  let openImpl: () => Promise<string> = async () => `wss://fixture.slack.test/link/${++openCount}`;
  let sendImpl: (input: SlackOutboundMessage) => Promise<SlackSendMessageResult> = async () => ({
    messageId: "1700000000.000200",
    externalMessageId: "1700000000.000200",
  });
  const transport: SlackConnectorTransport = {
    openSocketUrl: async () => {
      const url = await openImpl();
      openedUrls.push(url);
      return url;
    },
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
  };
  return {
    transport,
    sockets,
    urls,
    openedUrls,
    sends,
    setOpenImpl: (next: () => Promise<string>) => {
      openImpl = next;
    },
    setSendImpl: (next: (input: SlackOutboundMessage) => Promise<SlackSendMessageResult>) => {
      sendImpl = next;
    },
  };
};

const slackHello = () =>
  JSON.stringify({
    type: "hello",
    connection_info: { app_id: "A123" },
    num_connections: 1,
    debug_info: { approximate_connection_time: 3600 },
  });

const slackEventEnvelope = (
  overrides: {
    readonly envelopeId?: string;
    readonly eventId?: string;
    readonly event?: Readonly<Record<string, unknown>>;
  } = {},
) =>
  JSON.stringify({
    type: "events_api",
    envelope_id: overrides.envelopeId ?? "env-1",
    accepts_response_payload: false,
    payload: {
      type: "event_callback",
      event_id: overrides.eventId ?? "Ev123",
      event_time: 1735689600,
      event: {
        type: "app_mention",
        user: "UUSER",
        text: "hello <@UBOT>",
        ts: "1735689600.000100",
        channel: "C123",
        thread_ts: "1735689600.000050",
        ...overrides.event,
      },
    },
  });

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe("Slack connector credentials and transport", () => {
  it("validates credential shapes without exposing secret values", () => {
    const missing = validateSlackConnectorCredentials({});
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "missing");
    assert.deepStrictEqual(missing.issues, ["app_token_missing", "bot_token_missing"]);
    assert.equal(JSON.stringify(missing).includes("xapp-"), false);

    const invalid = validateSlackConnectorCredentials({
      appToken: APP_TOKEN,
      botToken: "xoxp-user-token-12345",
      apiBaseUrl: "ftp://slack.test",
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, "invalid");
    assert.deepStrictEqual(invalid.issues, ["bot_token_invalid_format", "api_base_url_invalid"]);
    assert.equal(JSON.stringify(invalid).includes(BOT_TOKEN), false);

    const valid = validateSlackConnectorCredentials({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      apiBaseUrl: "https://slack.test",
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.status, "ready");
    assert.deepStrictEqual(valid.issues, []);
    assert.deepStrictEqual(
      readSlackConnectorCredentials({ appToken: APP_TOKEN, botToken: BOT_TOKEN }),
      { appToken: APP_TOKEN, botToken: BOT_TOKEN },
    );
    assert.equal(
      readSlackConnectorCredentials({ appToken: "bad", botToken: BOT_TOKEN }),
      undefined,
    );

    let thrown: unknown;
    try {
      createHttpSlackTransport({ appToken: "xapp-secret-value-12345", botToken: "bad" });
    } catch (error) {
      thrown = error;
    }
    assert.equal(isSlackTransportError(thrown), true);
    assert.equal(String((thrown as Error).message).includes("xapp-secret-value-12345"), false);
  });

  it("calls apps.connections.open and chat.postMessage with official payloads", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    const responses: Array<Response> = [
      new Response(JSON.stringify({ ok: true, url: "wss://wss.slack.test/link/?ticket=fixture" }), {
        status: 200,
      }),
      new Response(JSON.stringify({ ok: true, ts: "1700000000.000200", channel: "C123" }), {
        status: 200,
      }),
    ];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return responses.shift()!;
    }) as typeof fetch;
    const transport = createHttpSlackTransport({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      fetchImpl,
    });

    const url = await transport.openSocketUrl();
    assert.equal(url, "wss://wss.slack.test/link/?ticket=fixture");
    const openCall = calls[0]!;
    assert.equal(openCall.url, "https://slack.com/api/apps.connections.open");
    assert.equal(openCall.init?.method, "POST");
    const openHeaders = new Headers(openCall.init?.headers ?? {});
    assert.equal(openHeaders.get("authorization"), `Bearer ${APP_TOKEN}`);
    assert.equal(openHeaders.get("content-type"), "application/x-www-form-urlencoded");

    const result = await transport.sendMessage({
      accountId: "slack-account",
      chatId: "C123",
      messageId: "1700000000.000100",
      threadId: "1700000000.000050",
      text: "reply text",
    });
    assert.equal(result.messageId, "1700000000.000200");
    assert.equal(result.externalMessageId, "1700000000.000200");
    assert.equal(result.sentAt, "2023-11-14T22:13:20.000Z");
    const sendCall = calls[1]!;
    assert.equal(sendCall.url, "https://slack.com/api/chat.postMessage");
    assert.equal(
      new Headers(sendCall.init?.headers ?? {}).get("authorization"),
      `Bearer ${BOT_TOKEN}`,
    );
    assert.deepStrictEqual(JSON.parse(String(sendCall.init?.body)), {
      channel: "C123",
      text: "reply text",
      thread_ts: "1700000000.000050",
    });

    const topLevel = createHttpSlackTransport({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: true, ts: "1700000000.000300" }), {
          status: 200,
        })) as typeof fetch,
    });
    const topLevelResult = await topLevel.sendMessage({
      accountId: "slack-account",
      chatId: "C123",
      messageId: "1700000000.000100",
      text: "top level reply",
    });
    assert.equal(topLevelResult.externalMessageId, "1700000000.000300");
  });

  it("redacts tokens from transport failures and rejects invalid Socket Mode URLs", async () => {
    const failingFetch = (async () => {
      throw new Error(`request failed with ${APP_TOKEN} and ${BOT_TOKEN}`);
    }) as typeof fetch;
    const transport = createHttpSlackTransport({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      fetchImpl: failingFetch,
    });
    let error: unknown;
    try {
      await transport.openSocketUrl();
    } catch (cause) {
      error = cause;
    }
    assert.equal(isSlackTransportError(error), true);
    const message = String((error as Error).message);
    assert.equal(message.includes(APP_TOKEN), false);
    assert.equal(message.includes(BOT_TOKEN), false);
    assert.equal(message.includes("[redacted]"), true);

    const badUrlTransport = createHttpSlackTransport({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: true, url: "https://slack.test/not-ws" }), {
          status: 200,
        })) as typeof fetch,
    });
    let badUrlError: unknown;
    try {
      await badUrlTransport.openSocketUrl();
    } catch (cause) {
      badUrlError = cause;
    }
    assert.equal(isSlackTransportError(badUrlError), true);
    assert.equal(String((badUrlError as Error).message).includes("not-ws"), false);

    const apiErrorTransport = createHttpSlackTransport({
      appToken: APP_TOKEN,
      botToken: BOT_TOKEN,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: false, error: "invalid_auth" }), {
          status: 200,
        })) as typeof fetch,
    });
    let apiError: unknown;
    try {
      await apiErrorTransport.openSocketUrl();
    } catch (cause) {
      apiError = cause;
    }
    assert.equal(isSlackTransportError(apiError), true);
    assert.equal(String((apiError as Error).message).includes("invalid_auth"), true);
  });

  it("delegates adapter sends with the bound account id", async () => {
    const fake = makeSlackTransport();
    const adapter = new SlackConnectorAdapter(fake.transport, { accountId: "slack-account" });
    await adapter.sendMessage({
      chatId: "C123",
      messageId: "1700000000.000100",
      text: "adapter reply",
    });
    assert.equal(fake.sends.length, 1);
    assert.equal(fake.sends[0]?.accountId, "slack-account");
    assert.equal(fake.sends[0]?.text, "adapter reply");
  });
});

describe("Slack event normalization", () => {
  it("normalizes app_mention envelopes with thread origin, files, and sanitized text", () => {
    const envelope = JSON.parse(
      slackEventEnvelope({
        event: {
          text: "hello <@UBOT> \u202E\u0000please check",
          files: [{ id: "F123", name: "shot.png", mimetype: "image/png" }],
        },
      }),
    ) as unknown;
    const normalized = normalizeSlackEnvelope(envelope, {
      accountId: "slack-account",
      botUserId: "UBOT",
      allowedSenderIds: ["UUSER"],
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(normalized?.eventId, "Ev123");
    assert.equal(normalized?.envelopeId, "env-1");
    assert.equal(normalized?.pairingCodeMatched, false);
    const event = normalized?.event;
    assert.ok(event !== undefined);
    assert.equal(event.platform, "slack");
    assert.equal(event.accountId, "slack-account");
    assert.equal(event.eventId, "Ev123");
    assert.deepStrictEqual(event.sender, { senderId: "UUSER", isBot: false });
    assert.deepStrictEqual(event.origin, {
      chatId: "C123",
      messageId: "1735689600.000100",
      threadId: "1735689600.000050",
    });
    assert.equal(event.text, "hello <@UBOT> please check");
    assert.deepStrictEqual(event.attachments, [
      { attachmentId: "F123", kind: "image", fileName: "shot.png", mimeType: "image/png" },
    ]);
    assert.equal(event.receivedAt, "2026-01-01T00:00:00.000Z");
    assert.equal(event.isAllowedSender, true);
  });

  it("handles DMs, pairing codes, mention gating, and sender authorization", () => {
    const dm = JSON.parse(
      slackEventEnvelope({
        event: {
          type: "message",
          channel: "D123",
          channel_type: "im",
          text: "PAIR-1234",
          ts: "1735689601.000100",
        },
      }),
    ) as unknown;
    const paired = normalizeSlackEnvelope(dm, {
      accountId: "slack-account",
      botUserId: "UBOT",
      pairingCode: "PAIR-1234",
    });
    assert.equal(paired?.pairingCodeMatched, true);
    assert.equal(paired?.event?.isAllowedSender, true);
    assert.equal(paired?.event?.platform, "slack");

    const unauthorized = normalizeSlackEnvelope(dm, {
      accountId: "slack-account",
      botUserId: "UBOT",
      ownerSenderId: "UOWNER",
    });
    assert.equal(unauthorized?.event?.isAllowedSender, false);

    const unaddressed = JSON.parse(
      slackEventEnvelope({
        event: {
          type: "message",
          channel: "C123",
          channel_type: "channel",
          text: "not for the bot",
          ts: "1735689602.000100",
        },
      }),
    ) as unknown;
    const ignored = normalizeSlackEnvelope(unaddressed, {
      accountId: "slack-account",
      botUserId: "UBOT",
    });
    assert.equal(ignored?.event, undefined);
    assert.equal(ignored?.ignoredReason, "not_addressed");

    const addressed = normalizeSlackEnvelope(
      JSON.parse(
        slackEventEnvelope({
          event: {
            type: "message",
            channel: "C123",
            channel_type: "channel",
            text: "<@UBOT|helper> please look",
            ts: "1735689603.000100",
          },
        }),
      ) as unknown,
      { accountId: "slack-account", botUserId: "UBOT" },
    );
    assert.equal(addressed?.event, undefined);
    assert.equal(addressed?.ignoredReason, "duplicate_mention_event");

    const noBotId = normalizeSlackEnvelope(unaddressed, { accountId: "slack-account" });
    assert.equal(noBotId?.ignoredReason, "not_addressed");
  });

  it("ignores bot/self messages, disallowed subtypes, empty messages, and non-event envelopes", () => {
    const self = normalizeSlackEnvelope(
      JSON.parse(
        slackEventEnvelope({
          event: { user: "UBOT", text: "<@UBOT> self" },
        }),
      ) as unknown,
      { accountId: "slack-account", botUserId: "UBOT" },
    );
    assert.equal(self?.event, undefined);
    assert.equal(self?.ignoredReason, "self_message");

    const bot = normalizeSlackEnvelope(
      JSON.parse(
        slackEventEnvelope({
          event: { bot_id: "B123", subtype: "bot_message", text: "from a bot" },
        }),
      ) as unknown,
      { accountId: "slack-account", botUserId: "UBOT" },
    );
    assert.equal(bot?.ignoredReason, "bot_message");

    const edited = normalizeSlackEnvelope(
      JSON.parse(
        slackEventEnvelope({
          event: { type: "message", subtype: "message_changed", text: "edited" },
        }),
      ) as unknown,
      { accountId: "slack-account", botUserId: "UBOT" },
    );
    assert.equal(edited?.ignoredReason, "ignored_subtype");

    const empty = normalizeSlackEnvelope(
      JSON.parse(
        slackEventEnvelope({
          event: { text: "   " },
        }),
      ) as unknown,
      { accountId: "slack-account", botUserId: "UBOT" },
    );
    assert.equal(empty?.ignoredReason, "empty_message");

    assert.equal(normalizeSlackEnvelope({ type: "hello" }, { accountId: "slack" }), undefined);
    assert.equal(normalizeSlackEnvelope(null, { accountId: "slack" }), undefined);

    const adapter = new SlackConnectorAdapter(makeSlackTransport().transport, {
      accountId: "slack-account",
      pairingCode: "PAIR-1234",
    });
    assert.equal(
      adapter.pairingCodeMatches(
        JSON.parse(
          slackEventEnvelope({
            event: { type: "message", channel: "D123", channel_type: "im", text: "PAIR-1234" },
          }),
        ) as unknown,
      ),
      true,
    );
  });
});

describe("Slack Socket Mode lifecycle", () => {
  it("ACKs an events_api envelope only after the host handler resolves", async () => {
    const fake = makeSlackTransport();
    const fakeRuntime = makeFakeRuntime();
    const gate = deferred<void>();
    const events: Array<SlackConnectorInboundEvent> = [];
    const metas: Array<{ readonly envelopeId: string; readonly pairingCodeMatched: boolean }> = [];
    const lifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      normalization: { botUserId: "UBOT", allowedSenderIds: ["UUSER"] },
      onEvent: async (event, meta) => {
        events.push(event);
        metas.push(meta);
        await gate.promise;
      },
      reconnect: { baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 2, jitterFactor: 0 },
      handshakeTimeoutMs: 5000,
      runtime: fakeRuntime.runtime,
    });

    await lifecycle.start();
    assert.equal(lifecycle.status().state, "connecting");
    const socket = fake.sockets[0]!;
    socket.emitOpen();
    socket.emitMessage(slackHello());
    assert.equal(lifecycle.status().state, "connected");
    assert.deepStrictEqual(lifecycle.status().connection, {
      appId: "A123",
      numConnections: 1,
      approximateConnectionTimeSeconds: 3600,
    });

    socket.emitMessage(slackEventEnvelope({ envelopeId: "env-accepted" }));
    assert.equal(events.length, 1);
    assert.deepStrictEqual(metas[0], {
      envelopeId: "env-accepted",
      pairingCodeMatched: false,
    });
    assert.equal(socket.sent.length, 0);
    assert.equal(lifecycle.status().lastEventAt, "2026-01-01T00:00:00.000Z");

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(socket.sent.length, 1);
    assert.deepStrictEqual(JSON.parse(socket.sent[0]!), { envelope_id: "env-accepted" });

    const failingLifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      normalization: { botUserId: "UBOT", allowedSenderIds: ["UUSER"] },
      onEvent: async () => {
        throw new Error("host unavailable");
      },
      runtime: fakeRuntime.runtime,
    });
    await failingLifecycle.start();
    const failingSocket = fake.sockets[1]!;
    failingSocket.emitMessage(slackHello());
    failingSocket.emitMessage(slackEventEnvelope({ envelopeId: "env-failed" }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(failingSocket.sent.length, 0);
    assert.equal(failingLifecycle.status().lastError, "event_handler_failed");
    assert.equal(failingLifecycle.status().state, "connected");

    const ignoredLifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      normalization: { botUserId: "UBOT" },
      onEvent: async () => {
        throw new Error("should not run for bot messages");
      },
      runtime: fakeRuntime.runtime,
    });
    await ignoredLifecycle.start();
    const ignoredSocket = fake.sockets[2]!;
    ignoredSocket.emitMessage(slackHello());
    ignoredSocket.emitMessage(
      slackEventEnvelope({ envelopeId: "env-bot", event: { bot_id: "B1", text: "bot" } }),
    );
    assert.deepStrictEqual(JSON.parse(ignoredSocket.sent[0]!), { envelope_id: "env-bot" });
  });

  it("reconnects with bounded exponential backoff and fresh Socket Mode URLs", async () => {
    const fake = makeSlackTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      normalization: { botUserId: "UBOT" },
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 1500, maxAttempts: 3, jitterFactor: 0 },
      handshakeTimeoutMs: 5000,
      runtime: fakeRuntime.runtime,
    });
    await lifecycle.start();
    const firstSocket = fake.sockets[0]!;
    firstSocket.emitMessage(slackHello());
    firstSocket.emitMessage(JSON.stringify({ type: "disconnect", reason: "warning" }));
    assert.equal(lifecycle.status().state, "connected");
    assert.equal(fakeRuntime.pending().length, 0);

    firstSocket.emitMessage(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
    assert.equal(firstSocket.closed.at(-1)?.code, 1000);
    assert.equal(lifecycle.status().state, "reconnecting");
    assert.equal(lifecycle.status().lastDisconnectReason, "refresh_requested");
    const firstRetry = fakeRuntime.pending()[0]!;
    assert.equal(firstRetry.delayMs, 1000);
    await fakeRuntime.fire(firstRetry);
    assert.equal(fake.urls.length, 2);
    assert.notEqual(fake.urls[0], fake.urls[1]);
    const secondSocket = fake.sockets[1]!;
    secondSocket.emitMessage(slackHello());
    assert.equal(lifecycle.status().state, "connected");
    assert.equal(lifecycle.status().reconnectAttempts, 0);

    secondSocket.emitClose(1006, "gone");
    const secondRetry = fakeRuntime.pending()[0]!;
    assert.equal(secondRetry.delayMs, 1000);
    await fakeRuntime.fire(secondRetry);
    fake.sockets[2]!.emitClose(1006, "gone again");
    const thirdRetry = fakeRuntime.pending()[0]!;
    assert.equal(thirdRetry.delayMs, 1500);
    await fakeRuntime.fire(thirdRetry);
    fake.sockets[3]!.emitClose(1006, "gone again");
    const fourthRetry = fakeRuntime.pending()[0]!;
    assert.equal(fourthRetry.delayMs, 1500);
    await fakeRuntime.fire(fourthRetry);
    fake.sockets[4]!.emitClose(1006, "final");
    assert.equal(lifecycle.status().state, "failed");
    assert.equal(fakeRuntime.pending().length, 0);
  });

  it("stops cleanly, cancels timers, and keeps secrets out of status", async () => {
    const fake = makeSlackTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      normalization: { botUserId: "UBOT" },
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 2, jitterFactor: 0 },
      handshakeTimeoutMs: 5000,
      runtime: fakeRuntime.runtime,
    });
    await lifecycle.start();
    const socket = fake.sockets[0]!;
    socket.emitMessage(slackHello());
    socket.emitMessage(slackEventEnvelope({ envelopeId: "env-before-stop" }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(socket.sent.length, 1);

    await lifecycle.stop();
    assert.equal(lifecycle.status().state, "stopped");
    assert.equal(socket.closed.at(-1)?.code, 1000);
    assert.equal(socket.closed.at(-1)?.reason, "connector_stopped");
    assert.equal(fakeRuntime.pending().length, 0);
    socket.emitMessage(slackEventEnvelope({ envelopeId: "env-after-stop" }));
    socket.emitClose(1006, "late");
    assert.equal(socket.sent.length, 1);
    assert.equal(fake.sockets.length, 1);
    await lifecycle.start();
    assert.equal(fake.sockets.length, 1);

    const secret = "xapp-super-secret-token-999";
    const failing = makeSlackTransport();
    failing.setOpenImpl(async () => {
      throw new Error(`failed with ${secret}`);
    });
    const failingLifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: failing.transport,
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 1000, maxAttempts: 0, jitterFactor: 0 },
      runtime: fakeRuntime.runtime,
    });
    await failingLifecycle.start();
    assert.equal(failingLifecycle.status().state, "failed");
    assert.equal(JSON.stringify(failingLifecycle.status()).includes(secret), false);
    assert.equal(failingLifecycle.status().lastError, "connection_failed");
  });

  it("reconnects when the Slack hello handshake times out", async () => {
    const fake = makeSlackTransport();
    const fakeRuntime = makeFakeRuntime();
    const lifecycle = createSlackConnectorSocketMode({
      accountId: "slack-account",
      transport: fake.transport,
      onEvent: async () => {},
      reconnect: { baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 2, jitterFactor: 0 },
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
    assert.equal(fakeRuntime.pending()[0]?.delayMs, 1000);
  });
});
