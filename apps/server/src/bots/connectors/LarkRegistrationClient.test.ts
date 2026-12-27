import * as NodeZlib from "node:zlib";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { LarkFakeWireServer } from "./LarkFakeWireServer.testkit.ts";
import {
  LARK_CALLBACKS,
  LARK_GROUP_MSG_SCOPE,
  LARK_SETUP_TENANT_SCOPES,
  LARK_TENANT_EVENTS,
  larkEndpoints,
  larkPermissionsImportJson,
} from "./LarkEndpoints.ts";
import {
  beginLarkRegistration,
  pollLarkRegistration,
  type LarkRegistrationSession,
} from "./LarkRegistrationClient.ts";

describe("Lark registration client", () => {
  const servers: Array<LarkFakeWireServer> = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
  });

  async function startServer(): Promise<LarkFakeWireServer> {
    const server = new LarkFakeWireServer();
    await server.start();
    servers.push(server);
    return server;
  }

  it("maps both regions and setup scopes to the official hosts", () => {
    expect(larkEndpoints("feishu")).toMatchObject({
      openApiBaseUrl: "https://open.feishu.cn",
      accountsBaseUrl: "https://accounts.feishu.cn",
    });
    expect(larkEndpoints("lark")).toMatchObject({
      openApiBaseUrl: "https://open.larksuite.com",
      accountsBaseUrl: "https://accounts.larksuite.com",
    });
    expect(LARK_SETUP_TENANT_SCOPES).toContain(LARK_GROUP_MSG_SCOPE);
    expect(LARK_TENANT_EVENTS).toContain("im.message.receive_v1");
    expect(LARK_CALLBACKS).toContain("card.action.trigger");
    expect(JSON.parse(larkPermissionsImportJson())).toEqual({
      scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES], user: [] },
    });
  });

  it("begins QR registration with SDK addons and polls pending, slow_down and completion", async () => {
    const server = await startServer();
    const registrationRequests: Array<URLSearchParams> = [];
    let pollCount = 0;
    server.registrationHandler = (params) => {
      registrationRequests.push(params);
      const action = params.get("action");
      if (action === "init") return { body: { supported_auth_methods: ["client_secret"] } };
      if (action === "begin") {
        return {
          body: {
            device_code: "dev_code_secret",
            user_code: "ABCD-EFGH",
            verification_uri: "https://open.larksuite.com/page/launcher",
            verification_uri_complete:
              "https://open.larksuite.com/page/launcher?user_code=ABCD-EFGH",
            interval: 5,
            expires_in: 600,
          },
        };
      }
      pollCount += 1;
      if (pollCount === 1) {
        return { status: 400, body: { error: "authorization_pending" } };
      }
      if (pollCount === 2) {
        return { status: 400, body: { error: "slow_down" } };
      }
      return {
        body: {
          client_id: "cli_0123456789abcdef",
          client_secret: "sec_created_secret",
          user_info: { open_id: "ou_owner_10", tenant_brand: "lark" },
        },
      };
    };
    const options = {
      accountsBaseUrlByRegion: { lark: server.baseUrl },
      now: () => 1_000,
    };
    const session = await beginLarkRegistration(
      { region: "lark", botName: "Scout", botDesc: "Ask Scout from Lark." },
      options,
    );
    expect(session.deviceCode).toBe("dev_code_secret");
    expect(session.intervalSec).toBe(5);
    expect(session.expiresAt).toBe(601_000);
    expect(session.region).toBe("lark");

    const beginParams = registrationRequests.find((params) => params.get("action") === "begin");
    expect(Object.fromEntries(beginParams?.entries() ?? [])).toEqual({
      action: "begin",
      archetype: "PersonalAgent",
      auth_method: "client_secret",
      request_user_info: "open_id",
    });
    const qrUrl = new URL(session.verificationUriComplete);
    expect(`${qrUrl.origin}${qrUrl.pathname}`).toBe("https://open.larksuite.com/page/launcher");
    expect(qrUrl.searchParams.get("user_code")).toBe("ABCD-EFGH");
    expect(qrUrl.searchParams.get("from")).toBe("sdk");
    expect(qrUrl.searchParams.get("source")).toBe("node-sdk/chaos-code");
    expect(qrUrl.searchParams.get("tp")).toBe("sdk");
    expect(qrUrl.searchParams.get("name")).toBe("Scout");
    expect(qrUrl.searchParams.get("desc")).toBe("Ask Scout from Lark.");
    expect(qrUrl.searchParams.get("createOnly")).toBe("true");
    const addons = qrUrl.searchParams.get("addons") ?? "";
    expect(addons).toMatch(/^[A-Za-z0-9_-]+$/);
    const decodedAddons = JSON.parse(
      NodeZlib.gunzipSync(
        Buffer.from(addons.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
      ).toString("utf8"),
    ) as unknown;
    expect(decodedAddons).toEqual({
      preset: false,
      scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] },
      events: { items: { tenant: [...LARK_TENANT_EVENTS] } },
      callbacks: { items: [...LARK_CALLBACKS] },
    });

    expect(await pollLarkRegistration(session, options)).toEqual({
      status: "pending",
      region: "lark",
      nextIntervalSec: 5,
    });
    expect(await pollLarkRegistration(session, options)).toEqual({
      status: "pending",
      region: "lark",
      nextIntervalSec: 10,
    });
    expect(await pollLarkRegistration(session, options)).toEqual({
      status: "completed",
      clientId: "cli_0123456789abcdef",
      clientSecret: "sec_created_secret",
      region: "lark",
      ownerOpenId: "ou_owner_10",
    });
  });

  it("handles symmetric brand switches, expiry, denial, and sanitized terminal errors", async () => {
    const server = await startServer();
    let beginCount = 0;
    server.registrationHandler = (params) => {
      const action = params.get("action");
      if (action === "init") return { body: {} };
      if (action === "begin") {
        beginCount += 1;
        return {
          body: {
            device_code: beginCount === 1 ? "dev_begin" : "dev_l2f",
            user_code: "ABCD-EFGH",
            verification_uri: "https://accounts.feishu.cn/verify",
            interval: 3,
            expires_in: 600,
          },
        };
      }
      const deviceCode = params.get("device_code");
      if (deviceCode === "dev_begin") {
        return { body: { error: "authorization_pending", user_info: { tenant_brand: "lark" } } };
      }
      if (deviceCode === "dev_l2f") {
        return { body: { error: "authorization_pending", user_info: { tenant_brand: "feishu" } } };
      }
      if (deviceCode === "dev_denied") {
        return {
          status: 400,
          body: {
            error: "access_denied",
            error_description: "  user\u202E denied\r\n" + "x".repeat(300),
          },
        };
      }
      if (deviceCode === "dev_error") {
        return {
          status: 400,
          body: {
            error: "invalid_request",
            error_description: "bad dev_error and sec_created_secret",
          },
        };
      }
      return { body: {} };
    };
    const options = {
      accountsBaseUrlByRegion: { feishu: server.baseUrl, lark: server.baseUrl },
      now: () => 5_000,
    };
    const session = await beginLarkRegistration({ region: "feishu", botName: "Scout" }, options);
    const switched = await pollLarkRegistration(session, options);
    expect(switched).toEqual({ status: "domain_switched", region: "lark", nextIntervalSec: 3 });
    const switchedSession: LarkRegistrationSession = { ...session, region: "lark" };
    expect(await pollLarkRegistration(switchedSession, options)).toEqual({
      status: "pending",
      region: "lark",
      nextIntervalSec: 3,
    });

    const larkSession = await beginLarkRegistration({ region: "lark", botName: "Pip" }, options);
    expect(await pollLarkRegistration(larkSession, options)).toEqual({
      status: "domain_switched",
      region: "feishu",
      nextIntervalSec: 3,
    });
    expect(
      await pollLarkRegistration({ ...larkSession, region: "feishu", expiresAt: 4_999 }, options),
    ).toEqual({ status: "expired" });

    const denied = await pollLarkRegistration(
      { ...session, deviceCode: "dev_denied", expiresAt: 999_999 },
      options,
    );
    expect(denied.status).toBe("denied");
    if (denied.status === "denied") {
      expect(denied.message?.length).toBeLessThanOrEqual(200);
      expect(denied.message).not.toContain("\u202E");
      expect(denied.message).not.toContain("\r");
    }
    const failed = await pollLarkRegistration(
      { ...session, deviceCode: "dev_error", expiresAt: 999_999 },
      options,
    );
    expect(failed).toEqual({
      status: "error",
      error: "invalid_request",
      message: "bad [redacted] and sec_created_secret",
    });
  });

  it("uses the user code fallback and sanitizes begin failures without device codes", async () => {
    const server = await startServer();
    server.registrationHandler = (params) => {
      if (params.get("action") === "init") return { body: {} };
      if (params.get("action") === "begin") {
        return {
          body: {
            device_code: "dev_fallback",
            user_code: "WXYZ-1234",
            verification_uri: "https://accounts.feishu.cn/verify",
          },
        };
      }
      return {
        status: 400,
        body: { error: "expired_token", error_description: "expired dev_fallback" },
      };
    };
    const session = await beginLarkRegistration(
      { region: "feishu", botName: "Scout" },
      { accountsBaseUrlByRegion: { feishu: server.baseUrl }, now: () => 1_000 },
    );
    expect(new URL(session.verificationUriComplete).searchParams.get("user_code")).toBe(
      "WXYZ-1234",
    );
    expect(await pollLarkRegistration(session)).toEqual({ status: "expired" });

    const failingServer = await startServer();
    failingServer.registrationHandler = () => ({
      status: 500,
      body: { error: "server_error", error_description: "  boom\u0000  " + "y".repeat(300) },
    });
    await expect(
      beginLarkRegistration(
        { region: "lark", botName: "Scout" },
        { accountsBaseUrlByRegion: { lark: failingServer.baseUrl } },
      ),
    ).rejects.toMatchObject({
      code: "server_error",
      detail: expect.stringMatching(/^Lark registration begin failed \(server_error\): boom y+/),
    });
    try {
      await beginLarkRegistration(
        { region: "lark", botName: "Scout" },
        { accountsBaseUrlByRegion: { lark: failingServer.baseUrl } },
      );
    } catch (error) {
      expect(String(error)).not.toContain("dev_fallback");
      expect(String(error).length).toBeLessThan(400);
    }
  });
});
