import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as Client from "./BotHomeAuthorityClient.ts";
import * as Home from "./BotHomeSnapshot.ts";

const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });

const makePeerLinks = (input: {
  readonly url?: string;
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
  readonly resolveFailure?: string;
}): Pick<PeerLinks.PeerLinks["Service"], "resolve"> => ({
  resolve: () =>
    input.resolveFailure !== undefined
      ? Effect.fail(new PeerLinkError({ reason: "unreachable", message: input.resolveFailure }))
      : Effect.succeed({
          link: {} as PeerLinks.ResolvedPeerLink["link"],
          url: input.url ?? "http://peer.test",
          token: input.token ?? "peer-token",
          capabilities: {} as PeerLinks.ResolvedPeerLink["capabilities"],
          fetchImpl:
            input.fetchImpl ??
            (() => Promise.reject(new Error("the test did not configure a fetch implementation"))),
        }),
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const baseMcpInput: Client.ForwardHomeMcpToHomeInput = {
  localMachineId: "machine-B",
  homeMachineId: "machine-H",
  botId: "bot-1",
  operation: "memory.undo",
  mode: "write",
  roleKind: "conversation",
  sessionMode: "look_around",
  bindingId: "binding-1",
  environmentId: "machine-B",
  threadId: "thread-1",
  epoch: 2,
  switchId: "switch-1",
  callerNamespace: "bot:bot-1",
  payload: { path: "MEMORY.md", revision: 1 },
};

const baseEnsureChatInput: Client.EnsureRemoteChatOnPeerInput = {
  localMachineId: "machine-H",
  targetMachineId: "machine-B",
  botId: "bot-1",
  chatId: "chat-1",
  chatKind: "home",
  title: "Home",
  metadata: { source: "moved" },
  generation: 2,
  runtimeMode: "default",
  interactionMode: "default",
  expectedEpoch: 2,
  switchId: "switch-1",
};

it.effect("resolveRemoteHomePeerContext classifies local, unmigrated and remote authority", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    // No coordinator table: a single-machine bot is local.
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-local",
        localMachineId: "machine-A",
      }),
      { kind: "local" },
    );

    yield* sql.unsafe(`
      CREATE TABLE bot_coordinator_state (
        bot_id TEXT PRIMARY KEY,
        active_machine_id TEXT NOT NULL,
        active_epoch INTEGER NOT NULL,
        status TEXT NOT NULL,
        pending_switch_id TEXT,
        updated_at TEXT NOT NULL,
        active_switch_id TEXT,
        home_machine_id TEXT
      )
    `);

    // No row yet: local.
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-missing",
        localMachineId: "machine-A",
      }),
      { kind: "local" },
    );

    // A NULL home authority is the original Home machine: local.
    yield* sql`
      INSERT INTO bot_coordinator_state (
        bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
        active_switch_id, home_machine_id
      ) VALUES (
        'bot-null-home', 'machine-A', 1, 'active', NULL, '2026-01-01T00:00:00.000Z',
        'switch-1', NULL
      )
    `;
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-null-home",
        localMachineId: "machine-A",
      }),
      { kind: "local" },
    );

    // A recorded home equal to this machine is local.
    yield* sql`
      INSERT INTO bot_coordinator_state (
        bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
        active_switch_id, home_machine_id
      ) VALUES (
        'bot-self-home', 'machine-A', 2, 'active', NULL, '2026-01-01T00:00:00.000Z',
        'switch-2', 'machine-A'
      )
    `;
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-self-home",
        localMachineId: "machine-A",
      }),
      { kind: "local" },
    );

    // Another machine owns Home, with an active switch recorded.
    yield* sql`
      INSERT INTO bot_coordinator_state (
        bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
        active_switch_id, home_machine_id
      ) VALUES (
        'bot-remote', 'machine-B', 3, 'active', NULL, '2026-01-01T00:00:00.000Z',
        'switch-3', 'machine-H'
      )
    `;
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-remote",
        localMachineId: "machine-B",
      }),
      {
        kind: "remote",
        homeMachineId: "machine-H",
        activeEpoch: 3,
        activeSwitchId: "switch-3",
      },
    );

    // A remote authority with no active switch still reports remote and null switch.
    yield* sql`
      INSERT INTO bot_coordinator_state (
        bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
        active_switch_id, home_machine_id
      ) VALUES (
        'bot-remote-no-switch', 'machine-B', 4, 'recovering', 'switch-pending',
        '2026-01-01T00:00:00.000Z', NULL, 'machine-H'
      )
    `;
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-remote-no-switch",
        localMachineId: "machine-B",
      }),
      {
        kind: "remote",
        homeMachineId: "machine-H",
        activeEpoch: 4,
        activeSwitchId: null,
      },
    );

    // A table predating the authority column cannot prove who writes Home: unmigrated.
    yield* sql.unsafe("DROP TABLE bot_coordinator_state");
    yield* sql.unsafe(`
      CREATE TABLE bot_coordinator_state (
        bot_id TEXT PRIMARY KEY,
        active_machine_id TEXT NOT NULL,
        active_epoch INTEGER NOT NULL,
        status TEXT NOT NULL,
        pending_switch_id TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    assert.deepStrictEqual(
      yield* Client.resolveRemoteHomePeerContext(sql, {
        botId: "bot-unmigrated",
        localMachineId: "machine-A",
      }),
      { kind: "unmigrated" },
    );
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect(
  "forwardHomeMcpToHome sends the verified envelope and returns a successful MCP result",
  () =>
    Effect.gen(function* () {
      const requests: Array<{
        readonly url: string;
        readonly init: RequestInit | undefined;
        readonly body: Record<string, unknown>;
      }> = [];
      const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push({ url: String(url), init, body });
        return Promise.resolve(jsonResponse({ ok: true, result: { undone: true } }));
      }) as typeof fetch;
      const result = yield* Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ url: "http://home.test/", token: "home-token", fetchImpl }),
      });
      assert.deepStrictEqual(result, { ok: true, result: { undone: true } });
      assert.lengthOf(requests, 1);
      const sent = requests[0];
      assert.equal(sent?.url, "http://home.test/bot-switch/home-mcp");
      assert.equal(
        (sent?.init?.headers as Record<string, string> | undefined)?.["authorization"],
        "Bearer home-token",
      );
      assert.equal(sent?.body["targetMachineId"], "machine-H");
      assert.equal(sent?.body["botId"], "bot-1");
      assert.equal(sent?.body["epoch"], 2);
      assert.equal(sent?.body["switchId"], "switch-1");
      assert.equal(sent?.body["operation"], "memory.undo");
      assert.equal(sent?.body["mode"], "write");
      assert.equal(sent?.body["roleKind"], "conversation");
      assert.equal(sent?.body["sessionMode"], "look_around");
      assert.equal(sent?.body["bindingId"], "binding-1");
      assert.equal(sent?.body["environmentId"], "machine-B");
      assert.equal(sent?.body["threadId"], "thread-1");
      assert.equal(sent?.body["callerNamespace"], "bot:bot-1");
      assert.deepStrictEqual(sent?.body["payload"], { path: "MEMORY.md", revision: 1 });
      const envelope = sent?.body["request"] as Record<string, unknown> | undefined;
      assert.equal(envelope?.["v"], 2);
      assert.equal(envelope?.["purpose"], "home-mcp");
      assert.equal(envelope?.["issuer"], "machine-B");
      assert.equal(envelope?.["targetMachineId"], "machine-H");
      assert.equal(envelope?.["botId"], "bot-1");
      assert.equal(envelope?.["epoch"], 2);
      assert.equal(envelope?.["switchId"], "switch-1");
      assert.isNumber(envelope?.["expiresAt"]);
    }),
);

it.effect("forwardHomeMcpToHome preserves a domain MCP refusal from HTTP 200", () =>
  Effect.gen(function* () {
    const fetchImpl = (() =>
      Promise.resolve(
        jsonResponse(
          { ok: false, code: "invalid_request", message: "memory revision not found" },
          200,
        ),
      )) as typeof fetch;
    const result = yield* Client.forwardHomeMcpToHome(baseMcpInput, {
      peerLinks: makePeerLinks({ fetchImpl }),
    });
    assert.deepStrictEqual(result, {
      ok: false,
      code: "invalid_request",
      message: "memory revision not found",
    });
  }),
);

it.effect("forwardHomeMcpToHome maps HTTP failures to typed peer errors", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<{
      readonly status: number;
      readonly body: unknown;
      readonly code: string;
    }> = [
      {
        status: 501,
        body: { error: "home_mcp_handler_not_configured" },
        code: "home_mcp_handler_not_configured",
      },
      { status: 500, body: { error: "storage" }, code: "storage" },
      { status: 403, body: { error: "home_authority_mismatch" }, code: "home_authority_mismatch" },
      { status: 502, body: "upstream failed", code: "http_502" },
    ];
    for (const testCase of cases) {
      const fetchImpl = (() =>
        Promise.resolve(jsonResponse(testCase.body, testCase.status))) as typeof fetch;
      const error = yield* Effect.flip(
        Client.forwardHomeMcpToHome(baseMcpInput, {
          peerLinks: makePeerLinks({ fetchImpl }),
        }),
      );
      assert.equal(error._tag, "BotSwitchPeerError", `HTTP ${testCase.status}`);
      assert.equal(error.code, testCase.code, `HTTP ${testCase.status}`);
      assert.include(error.reason, `HTTP ${testCase.status}`);
    }
  }),
);

it.effect("forwardHomeMcpToHome fails closed on malformed responses and unreachable peers", () =>
  Effect.gen(function* () {
    const malformedJson = (() =>
      Promise.resolve(new Response("not json", { status: 200 }))) as typeof fetch;
    const malformed = yield* Effect.flip(
      Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ fetchImpl: malformedJson }),
      }),
    );
    assert.equal(malformed.code, "malformed_response");

    const wrongShape = (() =>
      Promise.resolve(
        jsonResponse({ ok: true, unexpected: "missing result" }, 200),
      )) as typeof fetch;
    const shapeError = yield* Effect.flip(
      Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ fetchImpl: wrongShape }),
      }),
    );
    assert.equal(shapeError.code, "malformed_response");

    const unreachable = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const unreachableError = yield* Effect.flip(
      Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ fetchImpl: unreachable }),
      }),
    );
    assert.equal(unreachableError.code, "unreachable");

    const noPeer = yield* Effect.flip(
      Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ resolveFailure: "no route to machine-H" }),
      }),
    );
    assert.equal(noPeer.code, "no_peer_link");

    // No peer link service in the Effect context fails closed instead of treating the call as local.
    const noService = yield* Effect.flip(Client.forwardHomeMcpToHome(baseMcpInput));
    assert.equal(noService.code, "no_peer_links");

    const redirect = (() => Promise.resolve(new Response(null, { status: 307 }))) as typeof fetch;
    const redirectError = yield* Effect.flip(
      Client.forwardHomeMcpToHome(baseMcpInput, {
        peerLinks: makePeerLinks({ fetchImpl: redirect }),
      }),
    );
    assert.equal(redirectError.code, "redirect_refused");
  }),
);

it.effect(
  "ensureRemoteChatOnPeer sends the verified envelope and returns the ensured chat binding",
  () =>
    Effect.gen(function* () {
      const requests: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = [];
      const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
        requests.push({
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return Promise.resolve(
          jsonResponse({
            chatId: "chat-1",
            environmentId: "machine-B",
            threadId: "thread-remote",
            generation: 2,
          }),
        );
      }) as typeof fetch;
      const result = yield* Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
        peerLinks: makePeerLinks({ fetchImpl }),
      });
      assert.deepStrictEqual(result, {
        chatId: "chat-1",
        environmentId: "machine-B",
        threadId: "thread-remote",
        generation: 2,
      });
      const sent = requests[0];
      assert.equal(sent?.url, "http://peer.test/bot-switch/ensure-chat");
      assert.equal(sent?.body["targetMachineId"], "machine-B");
      assert.equal(sent?.body["botId"], "bot-1");
      assert.equal(sent?.body["chatId"], "chat-1");
      assert.equal(sent?.body["chatKind"], "home");
      assert.equal(sent?.body["title"], "Home");
      assert.deepStrictEqual(sent?.body["metadata"], { source: "moved" });
      assert.equal(sent?.body["generation"], 2);
      assert.equal(sent?.body["runtimeMode"], "default");
      assert.equal(sent?.body["interactionMode"], "default");
      assert.equal(sent?.body["expectedEpoch"], 2);
      assert.equal(sent?.body["switchId"], "switch-1");
      const envelope = sent?.body["request"] as Record<string, unknown> | undefined;
      assert.equal(envelope?.["v"], 2);
      assert.equal(envelope?.["purpose"], "ensure-chat");
      assert.equal(envelope?.["issuer"], "machine-H");
      assert.equal(envelope?.["targetMachineId"], "machine-B");
      assert.equal(envelope?.["botId"], "bot-1");
      assert.equal(envelope?.["epoch"], 2);
      assert.equal(envelope?.["switchId"], "switch-1");

      // The production path resolves PeerLinks from the Effect context.
      const fromContext = yield* Client.ensureRemoteChatOnPeer(baseEnsureChatInput).pipe(
        Effect.provideService(
          PeerLinks.PeerLinks,
          makePeerLinks({ fetchImpl }) as unknown as PeerLinks.PeerLinks["Service"],
        ),
      );
      assert.equal(fromContext.threadId, "thread-remote");
    }),
);

it.effect("ensureRemoteChatOnPeer rejects a mismatched environment or empty thread id", () =>
  Effect.gen(function* () {
    const wrongEnvironment = (() =>
      Promise.resolve(
        jsonResponse({
          chatId: "chat-1",
          environmentId: "machine-OTHER",
          threadId: "thread-remote",
          generation: 2,
        }),
      )) as typeof fetch;
    const environmentError = yield* Effect.flip(
      Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
        peerLinks: makePeerLinks({ fetchImpl: wrongEnvironment }),
      }),
    );
    assert.equal(environmentError.code, "environment_mismatch");

    const emptyThread = (() =>
      Promise.resolve(
        jsonResponse({
          chatId: "chat-1",
          environmentId: "machine-B",
          threadId: "   ",
          generation: 2,
        }),
      )) as typeof fetch;
    const threadError = yield* Effect.flip(
      Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
        peerLinks: makePeerLinks({ fetchImpl: emptyThread }),
      }),
    );
    assert.equal(threadError.code, "invalid_thread_id");

    const wrongChat = (() =>
      Promise.resolve(
        jsonResponse({
          chatId: "chat-other",
          environmentId: "machine-B",
          threadId: "thread-remote",
          generation: 2,
        }),
      )) as typeof fetch;
    const chatError = yield* Effect.flip(
      Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
        peerLinks: makePeerLinks({ fetchImpl: wrongChat }),
      }),
    );
    assert.equal(chatError.code, "chat_id_mismatch");
  }),
);

it.effect(
  "ensureRemoteChatOnPeer maps HTTP, timeout and unreachable failures to typed errors",
  () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<{
        readonly status: number;
        readonly body: unknown;
        readonly code: string;
      }> = [
        {
          status: 501,
          body: { error: "ensure_chat_handler_not_configured" },
          code: "ensure_chat_handler_not_configured",
        },
        { status: 400, body: { error: "invalid_request" }, code: "invalid_request" },
        { status: 500, body: { error: "storage" }, code: "storage" },
      ];
      for (const testCase of cases) {
        const fetchImpl = (() =>
          Promise.resolve(jsonResponse(testCase.body, testCase.status))) as typeof fetch;
        const error = yield* Effect.flip(
          Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
            peerLinks: makePeerLinks({ fetchImpl }),
          }),
        );
        assert.equal(error.code, testCase.code, `HTTP ${testCase.status}`);
      }

      const timeoutFetch = (() => {
        const error = new Error("The operation timed out");
        error.name = "TimeoutError";
        return Promise.reject(error);
      }) as typeof fetch;
      const timeoutError = yield* Effect.flip(
        Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
          peerLinks: makePeerLinks({ fetchImpl: timeoutFetch }),
        }),
      );
      assert.equal(timeoutError.code, "timeout");
      assert.include(timeoutError.reason, "timed out");

      const unreachableFetch = (() =>
        Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
      const unreachableError = yield* Effect.flip(
        Client.ensureRemoteChatOnPeer(baseEnsureChatInput, {
          peerLinks: makePeerLinks({ fetchImpl: unreachableFetch }),
        }),
      );
      assert.equal(unreachableError.code, "unreachable");

      const noService = yield* Effect.flip(Client.ensureRemoteChatOnPeer(baseEnsureChatInput));
      assert.equal(noService.code, "no_peer_links");
    }),
);

// Guard the exported operation list so a proxied operation cannot silently disappear.
it.effect("BotHomeMcpOperationSchema covers all proxied Home MCP operations", () =>
  Effect.sync(() => {
    assert.deepStrictEqual(
      [...Home.BOT_HOME_MCP_OPERATIONS],
      [
        "memory.read",
        "memory.search",
        "memory.undo",
        "memory.forget",
        "chat.list",
        "chat.open",
        "chat.reset",
        "item.list",
        "item.create",
        "item.update",
        "item.comment",
        "item.reassign",
        "wait.upsert",
        "wait.resolve",
        "automation.list",
        "automation.upsert",
        "automation.pause",
        "webhook.manage",
        "owner.ask",
        "worker.dispatch",
        "worker.list",
        "worker.report",
        "suggest",
      ],
    );
    assert.equal(Home.BOT_SWITCH_HOME_MCP_PATH, "/bot-switch/home-mcp");
    assert.equal(Home.BOT_SWITCH_ENSURE_CHAT_PATH, "/bot-switch/ensure-chat");
  }),
);
