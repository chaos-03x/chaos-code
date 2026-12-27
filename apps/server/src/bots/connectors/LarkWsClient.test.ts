import { afterEach, describe, expect, it } from "vite-plus/test";

import { encodePbbp2Frame } from "./LarkPbbp2.ts";
import { LarkFakeWireServer } from "./LarkFakeWireServer.testkit.ts";
import { LarkWsClient } from "./LarkWsClient.ts";

const APP_ID = "cli_a1b2c3d4e5f60099";
const APP_SECRET = "sec_ws_client_test";

describe("LarkWsClient over fake Feishu/Lark wire", () => {
  const servers: Array<LarkFakeWireServer> = [];
  const clients: Array<LarkWsClient> = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    for (const server of servers.splice(0)) await server.close();
  });

  async function startServer(): Promise<LarkFakeWireServer> {
    const server = new LarkFakeWireServer();
    server.registerApp({ appId: APP_ID, appSecret: APP_SECRET, botOpenId: "ou_bot_test" });
    await server.start();
    servers.push(server);
    return server;
  }

  it("discovers the endpoint with locale=zh, sends control ping, and round-trips event ACKs", async () => {
    const server = await startServer();
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: -1,
      ReconnectInterval: 0.02,
      ReconnectNonce: 0,
    };
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const received: Array<unknown> = [];
    let markWarned!: (message: string, errorName: string) => void;
    const warned = new Promise<{ readonly message: string; readonly errorName: string }>(
      (resolve) => {
        markWarned = (message, errorName) => resolve({ message, errorName });
      },
    );
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onReady: markReady,
      warn: markWarned,
    });
    clients.push(client);
    client.start({
      "im.message.receive_v1": (payload) => {
        received.push(payload);
      },
      "card.action.trigger": () => ({ toast: { type: "info", content: "ok" } }),
    });
    await server.waitForConnection(APP_ID);
    await ready;
    await server.waitForPing(APP_ID);
    expect(server.endpointCalls[0]).toEqual({ appId: APP_ID, locale: "zh" });
    expect(server.pings[0]?.frame).toMatchObject({
      seqId: 0n,
      logId: 0n,
      service: 1,
      method: 0,
      headers: [{ key: "type", value: "ping" }],
    });

    const ack = await server.pushEvent(
      APP_ID,
      "im.message.receive_v1",
      { message: { message_id: "om_multi_1" } },
      { chunks: 3, reverseOrder: true, seqId: (1n << 60n) + 42n, logId: (1n << 61n) + 99n },
    );
    expect(ack.ackCode).toBe(200);
    expect(ack.seqId).toBe((1n << 60n) + 42n);
    expect(ack.logId).toBe((1n << 61n) + 99n);
    expect(received).toHaveLength(1);

    const cardAck = await server.pushEvent(APP_ID, "card.action.trigger", { token: "tok" });
    expect(cardAck.ackCode).toBe(200);
    expect(cardAck.ackData).toEqual({ toast: { type: "info", content: "ok" } });

    server.sendRawFrame(APP_ID, Buffer.from([0x08, 0x80]));
    server.sendRawFrame(
      APP_ID,
      encodePbbp2Frame({
        seqId: 99n,
        logId: 99n,
        service: 1,
        method: 1,
        headers: [
          { key: "type", value: "event" },
          { key: "message_id", value: "bad_frag" },
          { key: "sum", value: "0" },
          { key: "seq", value: "0" },
        ],
        payload: Buffer.from("{}"),
      }),
    );
    const warning = await warned;
    expect(warning.message).toContain("[lark-ws]");
    expect(warning.errorName).not.toContain("secret");
    const afterMalformed = await server.pushEvent(APP_ID, "im.message.receive_v1", {
      message: { message_id: "om_after_bad" },
    });
    expect(afterMalformed.ackCode).toBe(200);
    expect(received).toHaveLength(2);
  });

  it("reconnects after forced disconnect through retryable endpoint errors", async () => {
    const server = await startServer();
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: -1,
      ReconnectInterval: 0.01,
      ReconnectNonce: 0,
    };
    const events: Array<string> = [];
    let markReady!: () => void;
    let markReconnected!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const reconnected = new Promise<void>((resolve) => {
      markReconnected = resolve;
    });
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onReady: () => {
        events.push("ready");
        markReady();
      },
      onReconnecting: () => {
        events.push("reconnecting");
        throw new Error("throwing lifecycle callback must not kill reconnect loop");
      },
      onReconnected: () => {
        events.push("reconnected");
        markReconnected();
      },
    });
    clients.push(client);
    client.start({});
    await server.waitForConnection(APP_ID);
    await ready;

    server.endpointOverrides.push({ code: 1000040343, msg: "internal error" }, { httpStatus: 500 });
    server.forceDisconnect(APP_ID, 1000);
    await reconnected;
    expect(events).toEqual(["ready", "reconnecting", "reconnected"]);
    expect(server.endpointCalls.length).toBeGreaterThanOrEqual(4);
    expect(server.connectionCount(APP_ID)).toBe(2);
  });

  it("reconnects a silent socket within the ping timeout and keeps healthy sockets open", async () => {
    const server = await startServer();
    server.wsClientConfig = {
      PingInterval: 0.05,
      ReconnectCount: -1,
      ReconnectInterval: 0.01,
      ReconnectNonce: 0,
    };
    server.suppressPong = true;
    let markReconnected!: () => void;
    const reconnected = new Promise<void>((resolve) => {
      markReconnected = resolve;
    });
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      pingTimeoutSec: 0.05,
      onReconnected: markReconnected,
    });
    clients.push(client);
    client.start({});
    await server.waitForConnection(APP_ID);
    await reconnected;
    expect(server.connectionCount(APP_ID)).toBeGreaterThanOrEqual(2);
  });

  it("surfaces auth-rejected endpoint errors once without leaking the app secret", async () => {
    const server = await startServer();
    server.endpointOverrides.push({
      code: 1000040345,
      msg: `invalid credentials ${APP_SECRET}`,
    });
    let markError!: (error: Error, info: { code?: number; authRejected: boolean }) => void;
    const errorSeen = new Promise<{ error: Error; info: { code?: number; authRejected: boolean } }>(
      (resolve) => {
        markError = (error, info) => resolve({ error, info });
      },
    );
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onError: (error, info) => markError(error, info),
    });
    clients.push(client);
    client.start({});
    const { error, info } = await errorSeen;
    expect(info.authRejected).toBe(true);
    expect(info.code).toBe(1000040345);
    expect(error.message).toContain("code=1000040345");
    expect(error.message).not.toContain(APP_SECRET);
    expect(server.endpointCalls).toHaveLength(1);
  });
});
