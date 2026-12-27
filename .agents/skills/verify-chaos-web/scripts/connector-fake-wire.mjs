// Deterministic in-process provider wire fixture for verify-chaos-web; enabled only when
// CHAOS_VERIFY_CONNECTOR_FIXTURE=1 and never opens a real provider connection.
const enabled = process.env.CHAOS_VERIFY_CONNECTOR_FIXTURE === "1";

if (enabled) {
  const fixtureLog = (message) => {
    process.stderr.write(`[verify-fixture] ${message}\n`);
  };
  fixtureLog("deterministic connector wire active; provider calls stay in-process");

  const responseJson = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const providerHosts = new Set([
    "accounts.feishu.cn",
    "accounts.larksuite.com",
    "open.feishu.cn",
    "open.larksuite.com",
    "api.telegram.org",
    "slack.com",
    "discord.com",
  ]);

  const larkRegistrationState = {
    begun: 0,
    pollCounts: new Map(),
  };
  const larkApps = new Map([
    [
      "cli_00000000000000a1",
      {
        secret: "FAKE-fixture-lark-secret-a1",
        suffix: "a1",
        activateStatus: 1,
        botName: "Fixture Pending Bot",
        tenantName: "Fixture Pending Workspace",
        ownerOpenId: "ou_fixture_owner_a1",
        ownerName: "Fixture Owner",
        region: "feishu",
      },
    ],
    [
      "cli_00000000000000c3",
      {
        secret: "FAKE-fixture-lark-secret-c3",
        suffix: "c3",
        activateStatus: 2,
        botName: "Fixture Feishu Bot",
        tenantName: "Fixture Workspace",
        ownerOpenId: "ou_fixture_owner_c3",
        ownerName: "Fixture Owner",
        region: "feishu",
      },
    ],
    [
      "cli_00000000000000d4",
      {
        secret: "FAKE-fixture-lark-secret-d4",
        suffix: "d4",
        activateStatus: 2,
        botName: "Fixture Manual Lark Bot",
        tenantName: "Fixture Workspace",
        ownerOpenId: "ou_fixture_owner_d4",
        ownerName: "Fixture Owner",
        region: "feishu",
      },
    ],
  ]);
  const larkTokens = new Map();

  const parseRequestBody = async (input, init) => {
    const raw = init?.body;
    if (typeof raw === "string") return raw;
    if (raw instanceof URLSearchParams) return raw.toString();
    if (raw instanceof Uint8Array) return Buffer.from(raw).toString("utf8");
    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
    if (ArrayBuffer.isView(raw)) {
      return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8");
    }
    if (input instanceof Request && init?.body === undefined) {
      try {
        return await input.clone().text();
      } catch {
        return "";
      }
    }
    return "";
  };

  const parseJsonBody = (raw) => {
    if (raw.trim().length === 0) return {};
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };

  const handleLarkRegistration = async (url, rawBody) => {
    const params = new URLSearchParams(rawBody);
    const action = params.get("action") ?? "";
    const region = url.hostname === "accounts.larksuite.com" ? "lark" : "feishu";
    const origin = `https://${url.hostname}`;
    if (action === "init") return responseJson(200, { code: 0 });
    if (action === "begin") {
      larkRegistrationState.begun += 1;
      const n = larkRegistrationState.begun;
      const deviceCode = `fixture-device-${n}`;
      larkRegistrationState.pollCounts.set(deviceCode, 0);
      return responseJson(200, {
        device_code: deviceCode,
        user_code: `FIXTURE-${n}`,
        verification_uri_complete: `${origin}/oauth/v1/app/registration?user_code=FIXTURE-${n}`,
        expires_in: 300,
        interval: 1,
      });
    }
    if (action === "poll") {
      const deviceCode = params.get("device_code") ?? "";
      const count = (larkRegistrationState.pollCounts.get(deviceCode) ?? 0) + 1;
      larkRegistrationState.pollCounts.set(deviceCode, count);
      if (count <= 2) {
        return responseJson(400, { error: "authorization_pending" });
      }
      const suffix = deviceCode === "fixture-device-2" ? "c3" : "a1";
      const appId = `cli_00000000000000${suffix}`;
      const app = larkApps.get(appId);
      return responseJson(200, {
        client_id: appId,
        client_secret: app?.secret ?? `FAKE-fixture-lark-secret-${suffix}`,
        user_info: {
          open_id: app?.ownerOpenId ?? `ou_fixture_owner_${suffix}`,
          name: app?.ownerName ?? "Fixture Owner",
          tenant_name: app?.tenantName ?? "Fixture Workspace",
          tenant_brand: region,
        },
      });
    }
    return responseJson(400, { error: "unexpected_registration_action" });
  };

  const handleLarkOpenApi = async (url, method, rawBody, headers) => {
    const body = parseJsonBody(rawBody);
    if (url.pathname === "/callback/ws/endpoint" && method === "POST") {
      const requestedAppId = typeof body.AppID === "string" ? body.AppID : "";
      const wsApp = larkApps.get(requestedAppId);
      if (wsApp === undefined || body.AppSecret !== wsApp.secret) {
        return responseJson(200, { code: 1000040345, msg: "invalid credentials" });
      }
      return responseJson(200, {
        code: 0,
        data: {
          URL: `wss://fake-lark.fixture.test/ws?service_id=1&app_id=${encodeURIComponent(requestedAppId)}`,
          ClientConfig: {
            PingInterval: 30,
            ReconnectCount: 2,
            ReconnectInterval: 1,
            ReconnectNonce: 0,
          },
        },
      });
    }
    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal" && method === "POST") {
      const appId = typeof body.app_id === "string" ? body.app_id : "";
      const app = larkApps.get(appId);
      if (app === undefined || body.app_secret !== app.secret) {
        return responseJson(401, { code: 10014, msg: "invalid app_secret" });
      }
      const region = url.hostname === "open.larksuite.com" ? "lark" : "feishu";
      const token = `fixture-token:${appId}:${region}`;
      larkTokens.set(token, appId);
      return responseJson(200, { code: 0, tenant_access_token: token, expire: 7200 });
    }
    const auth = headers.authorization ?? headers.get?.("authorization") ?? "";
    const token = String(auth).replace(/^Bearer\s+/u, "");
    const appId = larkTokens.get(token);
    const app = appId === undefined ? undefined : larkApps.get(appId);
    if (app === undefined) return responseJson(401, { code: 99991663, msg: "invalid token" });
    if (url.pathname === "/open-apis/bot/v3/info" && method === "GET") {
      return responseJson(200, {
        code: 0,
        bot: {
          open_id: `ou_fixture_bot_${app.suffix}`,
          app_name: app.botName,
          activate_status: app.activateStatus,
        },
      });
    }
    if (url.pathname === "/open-apis/application/v6/scopes" && method === "GET") {
      return responseJson(200, {
        code: 0,
        data: {
          scopes: [
            { scope_name: "im:message:send_as_bot", grant_status: 1 },
            { scope_name: "im:message.group_msg", grant_status: 1 },
          ],
        },
      });
    }
    if (
      method === "POST" &&
      (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/u.test(url.pathname) ||
        url.pathname === "/open-apis/im/v1/messages")
    ) {
      return responseJson(200, {
        code: 0,
        msg: "ok",
        data: { message_id: "om_fixture_reply" },
      });
    }
    return responseJson(404, { code: 404, msg: "unexpected fixture path" });
  };

  const handleTelegram = async (url, rawBody) => {
    const match = /^\/bot([^/]+)\/([A-Za-z]+)$/u.exec(url.pathname);
    if (match === null) return responseJson(404, { ok: false, error_code: 404 });
    const token = decodeURIComponent(match[1] ?? "");
    const method = match[2] ?? "";
    const body = parseJsonBody(rawBody);
    if (token.includes("invalid")) {
      return responseJson(401, { ok: false, error_code: 401, description: "Unauthorized" });
    }
    if (method === "getMe") {
      return responseJson(200, {
        ok: true,
        result: {
          id: 424242,
          is_bot: true,
          username: "fixture_bot",
          first_name: "Fixture Telegram Bot",
          can_join_groups: true,
          can_read_all_group_messages: false,
        },
      });
    }
    if (method === "getWebhookInfo") {
      const conflict = token.includes("conflict");
      return responseJson(200, {
        ok: true,
        result: conflict
          ? {
              url: "https://webhook.fixture.test/telegram-conflict",
              pending_update_count: 2,
              max_connections: 40,
              last_error_message: "fixture conflict",
            }
          : { url: "", pending_update_count: 0, max_connections: 40 },
      });
    }
    if (method === "deleteWebhook") {
      return responseJson(200, { ok: true, result: true });
    }
    if (method === "getUpdates") {
      return responseJson(200, { ok: true, result: [] });
    }
    if (method === "sendMessage") {
      return responseJson(200, {
        ok: true,
        result: {
          message_id: 424243,
          date: Math.floor(Date.now() / 1000),
          chat: { id: body.chat_id ?? 424242 },
          text: body.text ?? "fixture reply",
        },
      });
    }
    return responseJson(404, { ok: false, error_code: 404, description: "Not Found" });
  };

  const handleSlack = async (url, rawBody, headers) => {
    if (url.pathname === "/api/apps.connections.open") {
      const auth = String(headers.authorization ?? headers.get?.("authorization") ?? "");
      if (!auth.startsWith("Bearer xapp-") || auth.includes("invalid")) {
        return responseJson(200, { ok: false, error: "invalid_auth" });
      }
      return responseJson(200, {
        ok: true,
        url: "wss://fake-slack.fixture.test/link/?ticket=fixture-ticket",
      });
    }
    if (url.pathname === "/api/chat.postMessage") {
      const body = parseJsonBody(rawBody);
      return responseJson(200, {
        ok: true,
        channel: body.channel ?? "C_FIXTURE",
        ts: "1760000000.000100",
        message: { text: body.text ?? "", ts: "1760000000.000100" },
      });
    }
    return responseJson(404, { ok: false, error: "unknown_fixture_path" });
  };

  const handleDiscord = async (url, method, rawBody, headers) => {
    const auth = String(headers.authorization ?? headers.get?.("authorization") ?? "");
    if (!auth.startsWith("Bot ") || auth.includes("invalid")) {
      return responseJson(401, { code: 0, message: "401: Unauthorized" });
    }
    if (url.pathname.endsWith("/gateway/bot") && method === "GET") {
      return responseJson(200, {
        url: "wss://fake-discord.fixture.test",
        shards: 1,
        session_start_limit: {
          total: 1000,
          remaining: 999,
          reset_after: 1000,
          max_concurrency: 1,
        },
      });
    }
    if (method === "POST" && /\/channels\/[^/]+\/messages$/u.test(url.pathname)) {
      const body = parseJsonBody(rawBody);
      return responseJson(200, {
        id: "fixture-discord-message-1",
        timestamp: new Date().toISOString(),
        content: body.content ?? "",
      });
    }
    return responseJson(404, { code: 0, message: "Not Found" });
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const inputUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input instanceof Request
            ? input.url
            : String(input);
    let url;
    try {
      url = new URL(inputUrl);
    } catch {
      return originalFetch(input, init);
    }
    if (!providerHosts.has(url.hostname)) return originalFetch(input, init);
    const method = (
      init?.method ??
      (input instanceof Request ? input.method : undefined) ??
      "GET"
    ).toUpperCase();
    const headers = init?.headers ?? (input instanceof Request ? input.headers : {});
    const rawBody = await parseRequestBody(input, init);
    const host = url.hostname;
    if (host === "accounts.feishu.cn" || host === "accounts.larksuite.com") {
      return handleLarkRegistration(url, rawBody);
    }
    if (host === "open.feishu.cn" || host === "open.larksuite.com") {
      return handleLarkOpenApi(url, method, rawBody, headers);
    }
    if (host === "api.telegram.org") return handleTelegram(url, rawBody);
    if (host === "slack.com") return handleSlack(url, rawBody, headers);
    if (host === "discord.com") return handleDiscord(url, method, rawBody, headers);
    return originalFetch(input, init);
  };

  const OriginalWebSocket = globalThis.WebSocket;
  class FixtureWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = String(url);
      this.binaryType = "arraybuffer";
      this.readyState = 0;
      this.listeners = new Map();
      this.host = (() => {
        try {
          return new URL(this.url).hostname;
        } catch {
          return "";
        }
      })();
      this.timers = new Set();
      this.closed = false;
      this.queue(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.dispatch("open", {});
      });
      if (this.host === "fake-slack.fixture.test") {
        this.queue(() => {
          this.dispatch("message", {
            data: JSON.stringify({
              type: "hello",
              connection_info: { app_id: "A_FIXTURE" },
              num_connections: 1,
              debug_info: { approximate_connection_time: 3600 },
            }),
          });
        }, 10);
      }
      if (this.host === "fake-discord.fixture.test") {
        this.queue(() => {
          this.dispatch("message", {
            data: JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }),
          });
        }, 10);
      }
    }

    queue(fn, delayMs = 0) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (!this.closed) fn();
      }, delayMs);
      timer.unref?.();
      this.timers.add(timer);
    }

    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }

    removeEventListener(type, listener) {
      const list = this.listeners.get(type);
      if (list === undefined) return;
      this.listeners.set(
        type,
        list.filter((entry) => entry !== listener),
      );
    }

    dispatch(type, event) {
      for (const listener of this.listeners.get(type) ?? []) {
        try {
          listener(event);
        } catch {
          // Fixture listeners must not break the socket.
        }
      }
    }

    send(data) {
      if (this.readyState !== 1) return;
      if (this.host !== "fake-discord.fixture.test") return;
      let payload;
      try {
        payload = JSON.parse(String(data));
      } catch {
        return;
      }
      if (payload?.op === 1) {
        this.queue(() => this.dispatch("message", { data: JSON.stringify({ op: 11 }) }), 5);
        return;
      }
      if (payload?.op === 2 || payload?.op === 6) {
        const resumed = payload.op === 6;
        this.queue(
          () =>
            this.dispatch("message", {
              data: JSON.stringify(
                resumed
                  ? { op: 0, s: 2, t: "RESUMED", d: {} }
                  : {
                      op: 0,
                      s: 1,
                      t: "READY",
                      d: {
                        session_id: "fixture-discord-session",
                        resume_gateway_url: "wss://fake-discord.fixture.test",
                        user: { id: "900000000000000001", username: "fixture_discord_bot" },
                      },
                    },
              ),
            }),
          10,
        );
      }
    }

    close(code = 1000, reason = "") {
      if (this.closed) return;
      this.closed = true;
      for (const timer of this.timers) clearTimeout(timer);
      this.timers.clear();
      const wasOpen = this.readyState === 1;
      this.readyState = 3;
      if (wasOpen) {
        const timer = setTimeout(() => this.dispatch("close", { code, reason }), 0);
        timer.unref?.();
      }
    }
  }

  if (typeof OriginalWebSocket === "function") {
    globalThis.WebSocket = new Proxy(OriginalWebSocket, {
      construct(target, args) {
        const url = String(args[0] ?? "");
        try {
          const host = new URL(url).hostname;
          if (
            host === "fake-slack.fixture.test" ||
            host === "fake-discord.fixture.test" ||
            host === "fake-lark.fixture.test"
          ) {
            return new FixtureWebSocket(url);
          }
        } catch {
          // Fall through to the original WebSocket for unparseable URLs.
        }
        return Reflect.construct(target, args);
      },
    });
  }
}
