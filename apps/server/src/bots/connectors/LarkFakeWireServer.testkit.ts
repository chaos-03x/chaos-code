// oxlint-disable effecttsgo/node-builtin-import -- loopback fake Feishu/Lark HTTP + WebSocket wire fixture.
// oxlint-disable effecttsgo/global-date -- event envelope timestamps mirror the provider wire shape.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

import { decodePbbp2Frame, encodePbbp2Frame, type Pbbp2Frame } from "./LarkPbbp2.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface FakeLarkAppConfig {
  readonly appId: string;
  readonly appSecret: string;
  readonly botOpenId?: string;
  readonly botName?: string;
  readonly activateStatus?: number;
  readonly scopes?: ReadonlyArray<string>;
}

export interface FakeLarkEndpointOverride {
  readonly httpStatus?: number;
  readonly body?: unknown;
  readonly code?: number;
  readonly msg?: string;
}

export interface FakeLarkPushAck {
  readonly ackCode: number;
  readonly ackData: unknown;
  readonly seqId: bigint;
  readonly logId: bigint;
  readonly payloadEncoding?: string;
  readonly payloadType?: string;
}

export interface FakeLarkRecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: unknown;
  readonly rawBody: string;
}

export interface FakeLarkRegistrationReply {
  readonly status?: number;
  readonly body: unknown;
}

type SocketState = {
  readonly appId: string;
  readonly socket: NodeStream.Duplex;
  buffer: Buffer;
};

type Waiter = { readonly count: number; readonly resolve: () => void };

const encodeServerFrame = (opcode: number, payload: Buffer): Buffer => {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
};

const parseFrames = (
  state: SocketState,
  onFrame: (opcode: number, payload: Buffer) => void,
): void => {
  let buffer = state.buffer;
  for (;;) {
    if (buffer.length < 2) break;
    const first = buffer[0]!;
    const second = buffer[1]!;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < offset + 2) break;
      length = buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      if (buffer.length < offset + 8) break;
      const big = buffer.readBigUInt64BE(offset);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("frame too large");
      length = Number(big);
      offset += 8;
    }
    let mask: Buffer | undefined;
    if (masked) {
      if (buffer.length < offset + 4) break;
      mask = buffer.subarray(offset, offset + 4);
      offset += 4;
    }
    if (buffer.length < offset + length) break;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (mask !== undefined) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] = payload[index]! ^ mask[index % 4]!;
      }
    }
    onFrame(opcode, payload);
    buffer = buffer.subarray(offset + length);
  }
  state.buffer = buffer;
};

const parseJson = (raw: string): unknown => {
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
};

export class LarkFakeWireServer {
  private readonly server: NodeHttp.Server;
  private readonly apps = new Map<string, FakeLarkAppConfig>();
  private readonly tokens = new Map<string, string>();
  private readonly sockets = new Map<string, SocketState>();
  private readonly connectionWaiters = new Map<string, Array<Waiter>>();
  private readonly pingWaiters = new Map<string, Array<Waiter>>();
  private readonly pingCounts = new Map<string, number>();
  private readonly ackWaiters = new Map<
    string,
    (ack: { readonly code: number; readonly data?: string }) => void
  >();
  private readonly connectCounts = new Map<string, number>();
  private readonly replyIds = new Map<string, string>();
  private port = 0;
  private seqCounter = 1;
  private messageCounter = 1;

  readonly requests: Array<FakeLarkRecordedRequest> = [];
  readonly endpointCalls: Array<{ readonly appId: string; readonly locale?: string }> = [];
  readonly endpointOverrides: Array<FakeLarkEndpointOverride> = [];
  readonly pings: Array<{ readonly appId: string; readonly frame: Pbbp2Frame }> = [];
  readonly replies: Array<{ readonly messageId: string; readonly body: Record<string, unknown> }> =
    [];
  registrationHandler?: (
    params: URLSearchParams,
  ) => FakeLarkRegistrationReply | Promise<FakeLarkRegistrationReply>;
  wsClientConfig: {
    readonly PingInterval: number;
    readonly ReconnectCount: number;
    readonly ReconnectInterval: number;
    readonly ReconnectNonce: number;
  } = {
    PingInterval: 30,
    ReconnectCount: -1,
    ReconnectInterval: 0.02,
    ReconnectNonce: 0,
  };
  suppressPong = false;

  constructor() {
    this.server = NodeHttp.createServer((request, response) => {
      let raw = "";
      request.on("data", (chunk) => {
        raw += String(chunk);
      });
      request.on("end", () => {
        const url = new URL(request.url ?? "/", this.baseUrl);
        const recorded: FakeLarkRecordedRequest = {
          method: request.method ?? "GET",
          path: url.pathname,
          headers: request.headers,
          body: parseJson(raw),
          rawBody: raw,
        };
        this.requests.push(recorded);
        void this.handleHttp(recorded, url, response).catch(() => {
          if (!response.headersSent) response.writeHead(500);
          response.end();
        });
      });
    });
    this.server.on("upgrade", (request, socket, head) => {
      this.handleUpgrade(request, socket, head);
    });
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  registerApp(config: FakeLarkAppConfig): void {
    this.apps.set(config.appId, config);
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Expected TCP address");
    }
    this.port = address.port;
    return this.baseUrl;
  }

  async close(): Promise<void> {
    for (const state of this.sockets.values()) {
      state.socket.destroy();
    }
    this.sockets.clear();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  sendRawFrame(appId: string, bytes: Buffer): void {
    const state = this.sockets.get(appId);
    if (state === undefined || state.socket.destroyed) {
      throw new Error(`No open WS connection for ${appId}`);
    }
    state.socket.write(encodeServerFrame(0x2, bytes));
  }

  forceDisconnect(appId: string, code = 1006): void {
    const state = this.sockets.get(appId);
    if (state === undefined) return;
    this.sockets.delete(appId);
    if (code === 1000) {
      state.socket.write(encodeServerFrame(0x8, Buffer.alloc(0)));
      state.socket.end();
    } else {
      state.socket.destroy();
    }
  }

  waitForConnection(appId: string, count = 1): Promise<void> {
    if ((this.connectCounts.get(appId) ?? 0) >= count) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = this.connectionWaiters.get(appId) ?? [];
      waiters.push({ count, resolve });
      this.connectionWaiters.set(appId, waiters);
    });
  }

  waitForPing(appId: string, count = 1): Promise<void> {
    if ((this.pingCounts.get(appId) ?? 0) >= count) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = this.pingWaiters.get(appId) ?? [];
      waiters.push({ count, resolve });
      this.pingWaiters.set(appId, waiters);
    });
  }

  connectionCount(appId: string): number {
    return this.connectCounts.get(appId) ?? 0;
  }

  async pushEvent(
    appId: string,
    eventType: string,
    eventPayload: Readonly<Record<string, unknown>>,
    options: {
      readonly eventId?: string;
      readonly chunks?: number;
      readonly reverseOrder?: boolean;
      readonly seqId?: bigint;
      readonly logId?: bigint;
      readonly payloadEncoding?: string;
      readonly payloadType?: string;
    } = {},
  ): Promise<FakeLarkPushAck> {
    const state = this.sockets.get(appId);
    if (state === undefined || state.socket.destroyed) {
      throw new Error(`No open WS connection for ${appId}`);
    }
    const seqCounter = this.seqCounter++;
    const seqId = options.seqId ?? BigInt(seqCounter);
    const logId = options.logId ?? BigInt(seqCounter);
    const messageId = `ws_frame_${seqCounter}`;
    const envelope = {
      schema: "2.0",
      header: {
        event_id: options.eventId ?? `evt_${seqCounter}`,
        event_type: eventType,
        app_id: appId,
        create_time: String(Date.now()),
        token: "fake_verify_token",
        tenant_key: "fake_tenant",
      },
      event: eventPayload,
    };
    const payloadBytes = Buffer.from(JSON.stringify(envelope), "utf-8");
    const chunkCount = options.chunks ?? 1;
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 1024) {
      throw new RangeError(`Invalid chunks count: ${chunkCount}`);
    }
    const chunkSize = Math.ceil(payloadBytes.byteLength / chunkCount);
    const parts: Array<{ readonly seq: number; readonly bytes: Buffer }> = [];
    for (let index = 0; index < chunkCount; index += 1) {
      parts.push({
        seq: index,
        bytes: payloadBytes.subarray(
          index * chunkSize,
          Math.min((index + 1) * chunkSize, payloadBytes.byteLength),
        ),
      });
    }
    if (options.reverseOrder === true) parts.reverse();
    const frames = parts.map((part) =>
      encodePbbp2Frame({
        seqId,
        logId,
        service: 1,
        method: 1,
        headers: [
          { key: "type", value: "event" },
          { key: "message_id", value: messageId },
          { key: "sum", value: String(chunkCount) },
          { key: "seq", value: String(part.seq) },
        ],
        ...(options.payloadEncoding === undefined
          ? {}
          : { payloadEncoding: options.payloadEncoding }),
        ...(options.payloadType === undefined ? {} : { payloadType: options.payloadType }),
        payload: part.bytes,
      }),
    );
    const ackKey = `${seqId.toString()}:${logId.toString()}`;
    const ackPromise = new Promise<{ readonly code: number; readonly data?: string }>((resolve) => {
      this.ackWaiters.set(ackKey, resolve);
    });
    for (const frame of frames) {
      state.socket.write(encodeServerFrame(0x2, frame));
    }
    const ack = await ackPromise;
    return {
      ackCode: ack.code,
      ackData:
        ack.data === undefined
          ? undefined
          : (parseJson(Buffer.from(ack.data, "base64").toString("utf-8")) as unknown),
      seqId,
      logId,
      ...(options.payloadEncoding === undefined
        ? {}
        : { payloadEncoding: options.payloadEncoding }),
      ...(options.payloadType === undefined ? {} : { payloadType: options.payloadType }),
    };
  }

  private sendJson(response: NodeHttp.ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }

  private async handleHttp(
    request: FakeLarkRecordedRequest,
    url: URL,
    response: NodeHttp.ServerResponse,
  ): Promise<void> {
    if (url.pathname === "/oauth/v1/app/registration" && request.method === "POST") {
      const params = new URLSearchParams(request.rawBody);
      const reply = await this.registrationHandler?.(params);
      if (reply === undefined) {
        this.sendJson(response, 404, { error: "unexpected_registration_request" });
        return;
      }
      this.sendJson(response, reply.status ?? 200, reply.body);
      return;
    }
    if (url.pathname === "/callback/ws/endpoint" && request.method === "POST") {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const appId = typeof body.AppID === "string" ? body.AppID : "";
      const locale = request.headers.locale;
      this.endpointCalls.push({
        appId,
        ...(typeof locale === "string" ? { locale } : {}),
      });
      const override = this.endpointOverrides.shift();
      if (override !== undefined) {
        if (override.httpStatus !== undefined) {
          this.sendJson(response, override.httpStatus, override.body ?? { error: "injected" });
          return;
        }
        this.sendJson(response, 200, { code: override.code ?? 0, msg: override.msg ?? "" });
        return;
      }
      const app = this.apps.get(appId);
      if (app === undefined || app.appSecret !== body.AppSecret) {
        this.sendJson(response, 200, { code: 1000040345, msg: "invalid credentials" });
        return;
      }
      this.sendJson(response, 200, {
        code: 0,
        data: {
          URL: `ws://127.0.0.1:${this.port}/ws?device_id=dev_${appId}&service_id=1&app_id=${encodeURIComponent(appId)}`,
          ClientConfig: this.wsClientConfig,
        },
      });
      return;
    }
    if (
      url.pathname === "/open-apis/auth/v3/tenant_access_token/internal" &&
      request.method === "POST"
    ) {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const appId = typeof body.app_id === "string" ? body.app_id : "";
      const app = this.apps.get(appId);
      if (app === undefined || app.appSecret !== body.app_secret) {
        this.sendJson(response, 401, { code: 10014, msg: "invalid app_secret" });
        return;
      }
      const token = `tok_${appId}`;
      this.tokens.set(token, appId);
      this.sendJson(response, 200, { code: 0, tenant_access_token: token, expire: 7200 });
      return;
    }
    const authHeader = request.headers.authorization ?? "";
    const token = authHeader.replace(/^Bearer\s+/, "");
    const appId = this.tokens.get(token);
    const app = appId === undefined ? undefined : this.apps.get(appId);
    if (app === undefined) {
      this.sendJson(response, 401, { code: 99991663, msg: "invalid token" });
      return;
    }
    if (url.pathname === "/open-apis/bot/v3/info" && request.method === "GET") {
      this.sendJson(response, 200, {
        code: 0,
        bot: {
          open_id: app.botOpenId ?? `ou_${app.appId}`,
          app_name: app.botName ?? "Fake Lark Bot",
          activate_status: app.activateStatus ?? 2,
        },
      });
      return;
    }
    if (url.pathname === "/open-apis/application/v6/scopes" && request.method === "GET") {
      const scopes = app.scopes ?? ["im:message:send_as_bot", "im:message.group_msg"];
      this.sendJson(response, 200, {
        code: 0,
        data: {
          scopes: scopes.map((scopeName) => ({ scope_name: scopeName, grant_status: 1 })),
        },
      });
      return;
    }
    const replyMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/.exec(url.pathname);
    if (replyMatch !== null && request.method === "POST") {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const uuid = typeof body.uuid === "string" ? body.uuid : undefined;
      const existing = uuid === undefined ? undefined : this.replyIds.get(uuid);
      const messageId = existing ?? `om_reply_${this.messageCounter++}`;
      if (uuid !== undefined && existing === undefined) this.replyIds.set(uuid, messageId);
      if (existing === undefined) {
        this.replies.push({ messageId, body });
      }
      this.sendJson(response, 200, { code: 0, msg: "ok", data: { message_id: messageId } });
      return;
    }
    if (url.pathname === "/open-apis/im/v1/messages" && request.method === "POST") {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const uuid = typeof body.uuid === "string" ? body.uuid : undefined;
      const existing = uuid === undefined ? undefined : this.replyIds.get(uuid);
      const messageId = existing ?? `om_send_${this.messageCounter++}`;
      if (uuid !== undefined && existing === undefined) this.replyIds.set(uuid, messageId);
      if (existing === undefined) {
        this.replies.push({ messageId, body });
      }
      this.sendJson(response, 200, { code: 0, msg: "ok", data: { message_id: messageId } });
      return;
    }
    this.sendJson(response, 404, { code: 404, msg: "unexpected path" });
  }

  private handleUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
  ): void {
    const url = new URL(request.url ?? "/", this.baseUrl);
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = NodeCrypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    const appId = url.searchParams.get("app_id") ?? "";
    const state: SocketState = { appId, socket, buffer: Buffer.alloc(0) };
    this.sockets.set(appId, state);
    const count = (this.connectCounts.get(appId) ?? 0) + 1;
    this.connectCounts.set(appId, count);
    const waiters = this.connectionWaiters.get(appId);
    if (waiters !== undefined) {
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index]!;
        if (count >= waiter.count) {
          waiter.resolve();
          waiters.splice(index, 1);
        }
      }
    }
    const onData = (chunk: Buffer): void => {
      state.buffer = Buffer.concat([state.buffer, chunk]);
      parseFrames(state, (opcode, payload) => {
        if (opcode === 0x8) {
          socket.write(encodeServerFrame(0x8, Buffer.alloc(0)));
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          socket.write(encodeServerFrame(0xa, payload));
          return;
        }
        if (opcode !== 0x1 && opcode !== 0x2) return;
        const frame = decodePbbp2Frame(payload);
        this.handleClientFrame(appId, state, frame);
      });
    };
    socket.on("data", onData);
    if (head.length > 0) onData(head);
    socket.on("error", () => undefined);
    socket.on("close", () => {
      if (this.sockets.get(appId) === state) this.sockets.delete(appId);
    });
  }

  private handleClientFrame(appId: string, state: SocketState, frame: Pbbp2Frame): void {
    const headers = Object.fromEntries(frame.headers.map((header) => [header.key, header.value]));
    if (frame.method === 0 && headers.type === "ping") {
      this.pings.push({ appId, frame });
      const count = (this.pingCounts.get(appId) ?? 0) + 1;
      this.pingCounts.set(appId, count);
      const waiters = this.pingWaiters.get(appId);
      if (waiters !== undefined) {
        for (let index = waiters.length - 1; index >= 0; index -= 1) {
          const waiter = waiters[index]!;
          if (count >= waiter.count) {
            waiter.resolve();
            waiters.splice(index, 1);
          }
        }
      }
      if (!this.suppressPong && !state.socket.destroyed && state.socket.writable) {
        state.socket.write(
          encodeServerFrame(
            0x2,
            encodePbbp2Frame({
              seqId: 0n,
              logId: 0n,
              service: frame.service,
              method: 0,
              headers: [{ key: "type", value: "pong" }],
              payload: Buffer.from(JSON.stringify(this.wsClientConfig), "utf-8"),
            }),
          ),
        );
      }
      return;
    }
    if (frame.method === 1 && frame.payload !== undefined) {
      const ackKey = `${frame.seqId.toString()}:${frame.logId.toString()}`;
      const resolve = this.ackWaiters.get(ackKey);
      if (resolve !== undefined) {
        this.ackWaiters.delete(ackKey);
        resolve(parseJson(frame.payload.toString("utf-8")) as { code: number; data?: string });
      }
    }
  }
}
