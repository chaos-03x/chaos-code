import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import * as botRpc from "./botRpc.ts";
import { BOT_WS_METHODS, BotWsRpcGroup } from "./botRpc.ts";
import * as rpc from "./rpc.ts";
import { WS_METHODS } from "./rpc.ts";

describe("Bot WebSocket RPC contracts", () => {
  it("registers every BOT_WS_METHODS key in WS_METHODS and exposes all 90 methods on the group", () => {
    const keys = Object.keys(BOT_WS_METHODS) as Array<keyof typeof BOT_WS_METHODS>;
    const wsMethods: Readonly<Record<string, string>> = WS_METHODS;

    expect(keys).toHaveLength(90);
    for (const key of keys) {
      expect(wsMethods[key]).toBe(BOT_WS_METHODS[key]);
    }

    const requestTags = [...BotWsRpcGroup.requests.keys()];
    expect(requestTags).toHaveLength(90);
    expect(new Set(requestTags).size).toBe(90);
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
