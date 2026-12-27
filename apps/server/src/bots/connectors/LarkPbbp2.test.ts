import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyLarkWsConfig,
  decodePbbp2Frame,
  defaultLarkWsConfig,
  encodeLarkPingFrame,
  encodePbbp2Frame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type Pbbp2Frame,
} from "./LarkPbbp2.ts";

describe("Lark pbbp2 codec and frame processor", () => {
  it("round-trips full frames including 64-bit uint64 IDs and negative int32 values", () => {
    const original: Pbbp2Frame = {
      seqId: 0xffff_ffff_ffff_ffffn,
      logId: (1n << 62n) + 987_654_321n,
      service: -42,
      method: 1,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "msg_unicode_中文_🚀" },
        { key: "sum", value: "1" },
        { key: "seq", value: "0" },
      ],
      payloadEncoding: "utf8",
      payloadType: "json",
      payload: Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff]),
      logIdNew: "log_new_123",
    };

    const decoded = decodePbbp2Frame(encodePbbp2Frame(original));
    expect(decoded).toEqual(original);
    expect(decoded.seqId).toBe(0xffff_ffff_ffff_ffffn);
    expect(decoded.logId).toBe((1n << 62n) + 987_654_321n);
    expect(decoded.service).toBe(-42);
  });

  it("matches hand-built protobuf wire bytes independent of our encoder", () => {
    const hex =
      "08011002180320012a0c0a0474797065120470696e673204757466383a046a736f6e420261624a0178";
    const expected: Pbbp2Frame = {
      seqId: 1n,
      logId: 2n,
      service: 3,
      method: 1,
      headers: [{ key: "type", value: "ping" }],
      payloadEncoding: "utf8",
      payloadType: "json",
      payload: Buffer.from("ab", "utf-8"),
      logIdNew: "x",
    };

    expect(encodePbbp2Frame(expected).toString("hex")).toBe(hex);
    expect(decodePbbp2Frame(Buffer.from(hex, "hex"))).toEqual(expected);

    const negBytes = encodePbbp2Frame({
      seqId: 0n,
      logId: 0n,
      service: -1,
      method: 0,
      headers: [],
    });
    expect(negBytes.toString("hex")).toBe("0800100018ffffffffffffffffff012000");
    expect(decodePbbp2Frame(negBytes).service).toBe(-1);
  });

  it("skips unknown future fields of wire types 0, 1, 2, and 5 inside Frame and Header", () => {
    const base = encodePbbp2Frame({
      seqId: 7n,
      logId: 9n,
      service: 1,
      method: 0,
      headers: [{ key: "type", value: "ping" }],
    });
    const unknownFields = Buffer.from([
      0x78, 0x96, 0x01, 0x81, 0x01, 1, 2, 3, 4, 5, 6, 7, 8, 0x8a, 0x01, 0x03, 0x61, 0x62, 0x63,
      0x95, 0x01, 9, 10, 11, 12,
    ]);
    const headerWithUnknown = Buffer.from([0x0a, 0x01, 0x6b, 0x48, 0x05, 0x12, 0x01, 0x76]);
    const extraHeaderField = Buffer.concat([
      Buffer.from([0x2a, headerWithUnknown.length]),
      headerWithUnknown,
    ]);

    const decoded = decodePbbp2Frame(Buffer.concat([base, unknownFields, extraHeaderField]));
    expect(decoded.seqId).toBe(7n);
    expect(decoded.logId).toBe(9n);
    expect(decoded.headers).toEqual([
      { key: "type", value: "ping" },
      { key: "k", value: "v" },
    ]);
  });

  it("rejects malformed frames with bounds, varint, and wire-type errors", () => {
    const malformedCases: Array<[string, Buffer]> = [
      ["empty buffer", Buffer.alloc(0)],
      ["missing method", Buffer.from([0x08, 0x01, 0x10, 0x01, 0x18, 0x01])],
      [
        "embedded Header missing value",
        Buffer.from([0x08, 0x00, 0x10, 0x00, 0x18, 0x00, 0x20, 0x00, 0x2a, 0x03, 0x0a, 0x01, 0x6b]),
      ],
      ["field number 0", Buffer.from([0x00, 0x01])],
      ["truncated varint", Buffer.from([0x08, 0x80])],
      [
        "varint longer than 10 bytes",
        Buffer.from([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]),
      ],
      [
        "varint overflowing 64 bits",
        Buffer.from([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]),
      ],
      ["unsupported wire type 3", Buffer.from([0x7b])],
      [
        "length exceeding bounds",
        Buffer.from([0x08, 0x00, 0x10, 0x00, 0x18, 0x00, 0x20, 0x00, 0x42, 0x20, 0x01, 0x02]),
      ],
      [
        "huge 64-bit length",
        Buffer.from([0x42, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]),
      ],
      ["truncated fixed64", Buffer.from([0x81, 0x01, 1, 2, 3])],
      ["truncated fixed32", Buffer.from([0x95, 0x01, 1, 2])],
    ];

    for (const [label, buffer] of malformedCases) {
      expect(() => decodePbbp2Frame(buffer), label).toThrow(/pbbp2/);
    }
  });

  it("updates config from pong, rejects overflowing delays, and sweeps stale fragments", async () => {
    const cfg = defaultLarkWsConfig();
    cfg.pingMs = 50;
    const fragments: LarkFragmentMap = new Map([
      ["stale_msg", { chunks: [Buffer.from("{"), undefined], at: 0 }],
    ]);
    const pongFrame = encodePbbp2Frame({
      seqId: 0n,
      logId: 0n,
      service: 1,
      method: 0,
      headers: [{ key: "type", value: "pong" }],
      payload: Buffer.from(
        JSON.stringify({
          PingInterval: 0.03,
          ReconnectCount: 4,
          ReconnectInterval: 0,
          ReconnectNonce: 0,
        }),
      ),
    });
    await processLarkWsFrame(pongFrame, cfg, fragments, {});
    expect(cfg).toEqual({ pingMs: 30, reconnectCount: 4, intervalMs: 0, nonceMs: 0 });
    expect(fragments.has("stale_msg")).toBe(false);

    applyLarkWsConfig(cfg, {
      PingInterval: 2_147_484,
      ReconnectInterval: 2_147_484,
      ReconnectNonce: 2_147_484,
    });
    expect(cfg).toEqual({ pingMs: 30, reconnectCount: 4, intervalMs: 0, nonceMs: 0 });
  });

  it("evicts only the oldest fragment at cap 64 and dispatches v1 envelopes by event.type", async () => {
    const cfg = defaultLarkWsConfig();
    const fragments: LarkFragmentMap = new Map();
    for (let index = 0; index < 65; index += 1) {
      const chunk0 = encodePbbp2Frame({
        seqId: BigInt(index),
        logId: BigInt(index),
        service: 1,
        method: 1,
        headers: [
          { key: "type", value: "event" },
          { key: "message_id", value: `m_${index}` },
          { key: "sum", value: "2" },
          { key: "seq", value: "0" },
        ],
        payload: Buffer.from('{"token":"t","event":'),
      });
      expect(await processLarkWsFrame(chunk0, cfg, fragments, {})).toBeNull();
    }
    expect(fragments.size).toBe(64);
    expect(fragments.has("m_0")).toBe(false);
    expect(fragments.has("m_1")).toBe(true);

    const onV1 = vi.fn();
    const chunk1 = encodePbbp2Frame({
      seqId: 1n,
      logId: 1n,
      service: 1,
      method: 1,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "m_1" },
        { key: "sum", value: "2" },
        { key: "seq", value: "1" },
      ],
      payload: Buffer.from('{"type":"app_open","app_id":"cli_123"}}'),
    });
    const ack = await processLarkWsFrame(chunk1, cfg, fragments, { app_open: onV1 });
    expect(ack).not.toBeNull();
    expect(onV1).toHaveBeenCalledWith({ type: "app_open", app_id: "cli_123", token: "t" });
  });

  it("flattens v2 events, encodes handler results in ACK, reports 500 on throw, and ignores prototype keys", async () => {
    const cfg = defaultLarkWsConfig();
    const fragments: LarkFragmentMap = new Map();
    const frame = encodePbbp2Frame({
      seqId: 42n,
      logId: 99n,
      service: 1,
      method: 1,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "m_v2" },
        { key: "sum", value: "1" },
        { key: "seq", value: "0" },
      ],
      payload: Buffer.from(
        JSON.stringify({
          schema: "2.0",
          header: {
            event_id: "evt_1",
            event_type: "im.message.receive_v1",
            create_time: "1767225600000",
          },
          event: {
            sender: { sender_id: { open_id: "ou_user" }, sender_type: "user" },
            message: { message_id: "om_1", chat_id: "oc_1", message_type: "text", content: "{}" },
          },
        }),
      ),
    });
    const handler = vi.fn(() => ({ ok: true }));
    const ack = await processLarkWsFrame(frame, cfg, fragments, {
      "im.message.receive_v1": handler,
    });
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        schema: "2.0",
        event_id: "evt_1",
        event_type: "im.message.receive_v1",
        message: expect.objectContaining({ message_id: "om_1" }),
      }),
    );
    const decodedAck = decodePbbp2Frame(ack!);
    expect(decodedAck.seqId).toBe(42n);
    expect(decodedAck.logId).toBe(99n);
    expect(JSON.parse(decodedAck.payload!.toString("utf8"))).toEqual({
      code: 200,
      data: Buffer.from(JSON.stringify({ ok: true }), "utf8").toString("base64"),
    });
    expect(decodedAck.headers.find((header) => header.key === "biz_rt")).toBeDefined();

    const boomAck = await processLarkWsFrame(
      encodePbbp2Frame({
        seqId: 43n,
        logId: 100n,
        service: 1,
        method: 1,
        headers: [
          { key: "type", value: "event" },
          { key: "message_id", value: "m_boom" },
          { key: "sum", value: "1" },
          { key: "seq", value: "0" },
        ],
        payload: Buffer.from(
          JSON.stringify({
            schema: "2.0",
            header: { event_id: "evt_boom", event_type: "boom.event" },
            event: {},
          }),
        ),
      }),
      cfg,
      fragments,
      {
        "boom.event": () => {
          throw new Error("handler exploded");
        },
      },
    );
    expect(JSON.parse(decodePbbp2Frame(boomAck!).payload!.toString("utf8"))).toEqual({
      code: 500,
    });

    const ctorAck = await processLarkWsFrame(
      encodePbbp2Frame({
        seqId: 44n,
        logId: 101n,
        service: 1,
        method: 1,
        headers: [
          { key: "type", value: "event" },
          { key: "message_id", value: "m_ctor" },
          { key: "sum", value: "1" },
          { key: "seq", value: "0" },
        ],
        payload: Buffer.from(
          JSON.stringify({
            schema: "2.0",
            header: { event_id: "evt_ctor", event_type: "constructor" },
            event: {},
          }),
        ),
      }),
      cfg,
      fragments,
      {},
    );
    expect(JSON.parse(decodePbbp2Frame(ctorAck!).payload!.toString("utf8"))).toEqual({
      code: 200,
    });
  });

  it("encodes control ping frames with method 0 and the service id", () => {
    const ping = decodePbbp2Frame(encodeLarkPingFrame(7));
    expect(ping).toMatchObject({
      seqId: 0n,
      logId: 0n,
      service: 7,
      method: 0,
      headers: [{ key: "type", value: "ping" }],
    });
  });
});
