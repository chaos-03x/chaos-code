/**
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Coverage for the ported Bot domain rules: needs-you aggregation, handover rollback,
 * and mail/side-chat close routing.
 */

import { describe, expect, it } from "@effect/vitest";

import {
  botActivityRowWaitsOnOwner,
  botNeedsYouCount,
  botNow,
  botWaitingChats,
  type BotChatTreeChatLike,
} from "./botNow.ts";
import { LINEAGE_PARENT_CHANGED, handOverThread, movedSince } from "./handOverFlow.ts";
import {
  handOverClosedSideChat,
  routeAutomationTarget,
  routeWorkerMail,
  type BotChatTarget,
} from "./mailRouting.ts";

const home: BotChatTarget = {
  id: "home-chat",
  kind: "home",
  open: true,
  sessionId: "home-session",
};

describe("botNow needs-you aggregation", () => {
  it("aggregates decision, approval, owner-action, waiting chat and connector sign-in", () => {
    const now = botNow({
      asks: [{ kind: "decision", key: "ask-1", title: "Choose rollout?" }],
      items: [
        { key: "item-2", status: "needs_you", ask: "approval", title: "Deploy" },
        { key: "item-3", status: "needs_you", ask: "owner-action", title: "Rotate key" },
      ],
      waitingChats: [{ sessionId: "side-1", title: "Release side chat" }],
      connectors: [{ key: "slack", title: "Slack" }],
    });

    expect(now.needs.map((need) => need.kind)).toEqual([
      "decision",
      "approval",
      "owner-action",
      "waiting-chat",
      "connector-sign-in",
    ]);
    expect(now.needsYou).toBe(5);
    expect(now.ownNeeds).toHaveLength(5);
    expect(botNeedsYouCount(now.needsYou, 2)).toBe(7);
  });

  it("excludes passive external waits such as waiting on CI from the badge", () => {
    const now = botNow({
      items: [{ key: "release", status: "waiting", title: "Waiting on CI", chatId: "side-1" }],
      externalWaits: [{ key: "ci", label: "CI pipeline", reason: "waiting on CI" }],
      asks: [{ kind: "decision", key: "ask-1" }],
    });

    expect(now.needsYou).toBe(1);
    expect(now.passiveWaits.map((wait) => wait.label)).toEqual(["CI pipeline", "Waiting on CI"]);
    expect(now.needs.map((need) => need.key)).toEqual(["ask-1"]);
  });

  it("consolidates duplicate login failures sharing one root login cause", () => {
    const now = botNow({
      connectors: [
        { key: "slack", rootLoginKey: "slack-oauth", title: "Slack", failureKeys: ["run-1"] },
        { key: "slack-alt", rootLoginKey: "slack-oauth", title: "Slack", failureKeys: ["run-2"] },
      ],
      signInFailures: [
        { key: "fail-1", connectorKey: "slack", rootCause: "slack-oauth", runId: "run-1" },
        { key: "fail-2", connectorKey: "slack", rootCause: "slack-oauth", runId: "run-2" },
        { key: "fail-3", connectorKey: "slack-alt", rootCause: "slack-oauth", runId: "run-3" },
      ],
    });

    const signInNeeds = now.needs.filter((need) => need.kind === "connector-sign-in");
    expect(signInNeeds).toHaveLength(1);
    expect(signInNeeds[0]?.key).toBe("connector:slack-oauth");
    expect(signInNeeds[0]?.kind === "connector-sign-in" ? signInNeeds[0].failureKeys : []).toEqual([
      "run-1",
      "run-2",
      "run-3",
    ]);
    expect(now.needsYou).toBe(1);
    expect(now.loginFailureGroups).toEqual([
      {
        rootCause: "slack-oauth",
        connectorKey: "slack",
        keys: ["fail-1", "fail-2", "fail-3"],
        count: 3,
      },
    ]);
    expect(now.stoppedForSignIn.map((failure) => failure.key)).toEqual([
      "fail-1",
      "fail-2",
      "fail-3",
    ]);
  });

  it("counts a waiting chat once when an activity row already asks for the same session", () => {
    const now = botNow({
      activity: {
        workers: [
          { key: "row-1", kind: "run", sessionId: "side-1", dot: "blocked" },
          { key: "row-2", kind: "thread", sessionId: "side-2-new", dot: "waiting" },
          { key: "row-3", kind: "worker", sessionId: "worker-1", dot: "working" },
        ],
      },
      waitingChats: [
        { sessionId: "side-1", title: "Release side chat" },
        { sessionId: "side-2-old", liveSessionId: "side-2-new", title: "Cleared chat" },
        { sessionId: "side-3", title: "Open question" },
      ],
      chatState: "working",
    });

    expect(now.needs.map((need) => need.key)).toEqual(["waiting-chat:side-3", "row-1", "row-2"]);
    expect(now.needs.map((need) => need.kind)).toEqual([
      "waiting-chat",
      "decision",
      "owner-action",
    ]);
    expect(now.needsYou).toBe(3);
    expect(now.working).toBe(2);
  });

  it("preserves Orca waiting-chat filters and owner-wait dot classification", () => {
    const chats: BotChatTreeChatLike[] = [
      { chatId: "home-1", title: "Home", origin: "home", live: "needs-you", closed: false },
      {
        chatId: "side-open",
        title: "Open side",
        origin: "side",
        live: "needs-you",
        liveSessionId: "side-live",
        closed: false,
      },
      {
        chatId: "side-closed",
        title: "Closed side",
        origin: "side",
        live: "needs-you",
        closed: true,
      },
      {
        chatId: "auto-run",
        title: "Run chat",
        origin: "automation",
        live: "needs-you",
        closed: false,
        run: { runId: "r1" },
      },
      {
        chatId: "auto-open",
        title: "Auto",
        origin: "automation",
        live: "needs-you",
        closed: false,
      },
    ];
    expect(botWaitingChats(chats)).toEqual([
      { sessionId: "side-open", liveSessionId: "side-live", title: "Open side" },
      { sessionId: "auto-open", title: "Auto" },
    ]);
    expect(botActivityRowWaitsOnOwner("blocked")).toBe(true);
    expect(botActivityRowWaitsOnOwner("waiting")).toBe(true);
    expect(botActivityRowWaitsOnOwner("permission")).toBe(true);
    expect(botActivityRowWaitsOnOwner("working")).toBe(false);
    expect(botActivityRowWaitsOnOwner(null)).toBe(false);
  });
});

describe("handOverFlow Thread handover rollback", () => {
  it("succeeds after move and notify without restoring", async () => {
    const events: string[] = [];
    const outcome = await handOverThread({
      currentOwner: () => "owner-a",
      move: async () => {
        events.push("move");
      },
      notify: async () => {
        events.push("notify");
        return "session-1";
      },
      restore: async () => {
        events.push("restore");
      },
    });
    expect(outcome).toEqual({ ok: true, sessionId: "session-1" });
    expect(events).toEqual(["move", "notify"]);
  });

  it("reports move failure without notifying or restoring", async () => {
    const moveError = new Error("move failed");
    const events: string[] = [];
    const outcome = await handOverThread({
      currentOwner: () => "owner-a",
      move: async () => {
        events.push("move");
        throw moveError;
      },
      notify: async () => {
        events.push("notify");
        return "session-1";
      },
      restore: async () => {
        events.push("restore");
      },
    });
    expect(outcome).toEqual({ ok: false, stage: "move", error: moveError });
    expect(events).toEqual(["move"]);
  });

  it("restores the Thread when notify fails and the owner is unchanged", async () => {
    const notifyError = new Error("bot refused");
    const events: string[] = [];
    const outcome = await handOverThread({
      currentOwner: () => "owner-a",
      move: async () => {
        events.push("move");
      },
      notify: async () => {
        events.push("notify");
        throw notifyError;
      },
      restore: async () => {
        events.push("restore");
      },
    });
    expect(outcome).toEqual({
      ok: false,
      stage: "notify",
      error: notifyError,
      placement: "restored",
    });
    expect(events).toEqual(["move", "notify", "restore"]);
  });

  it("never overwrites a concurrent owner change when notify fails", async () => {
    const notifyError = new Error("bot refused");
    const owners = ["owner-a", "owner-b"];
    const events: string[] = [];
    const outcome = await handOverThread({
      currentOwner: async () => owners.shift() ?? "owner-b",
      move: async () => {
        events.push("move");
      },
      notify: async () => {
        events.push("notify");
        throw notifyError;
      },
      restore: async () => {
        events.push("restore");
      },
    });
    expect(outcome).toEqual({
      ok: false,
      stage: "notify",
      error: notifyError,
      placement: "moved-since",
    });
    expect(events).toEqual(["move", "notify"]);
  });

  it("distinguishes a restore refused because the owner moved from a failed restore", async () => {
    const notifyError = new Error("bot refused");
    const movedOutcome = await handOverThread({
      currentOwner: () => "owner-a",
      move: async () => {},
      notify: async () => {
        throw notifyError;
      },
      restore: async () => {
        throw new Error(`${LINEAGE_PARENT_CHANGED}: thread moved by owner`);
      },
    });
    expect(movedOutcome).toEqual({
      ok: false,
      stage: "notify",
      error: notifyError,
      placement: "moved-since",
    });

    const leftOutcome = await handOverThread({
      currentOwner: () => "owner-a",
      move: async () => {},
      notify: async () => {
        throw notifyError;
      },
      restore: async () => {
        throw new Error("restore failed");
      },
    });
    expect(leftOutcome).toEqual({
      ok: false,
      stage: "notify",
      error: notifyError,
      placement: "left",
    });
    expect(movedSince(new Error(`${LINEAGE_PARENT_CHANGED}: moved`))).toBe(true);
    expect(movedSince({ code: LINEAGE_PARENT_CHANGED })).toBe(true);
    expect(movedSince(new Error("other failure"))).toBe(false);
  });
});

describe("mailRouting worker mail and side-chat close", () => {
  it("routes worker results to the owning chat while it is open", () => {
    const result = routeWorkerMail({
      ownerChat: { id: "side-1", kind: "side", open: true, sessionId: "side-session" },
      home,
    });
    expect(result).toEqual({
      ok: true,
      chatId: "side-1",
      sessionId: "side-session",
      destination: "chat",
      handedOver: false,
    });
  });

  it("falls back to Home Chat when the owning chat is closed or missing", () => {
    expect(
      routeWorkerMail({
        ownerChat: { id: "side-1", kind: "side", open: false, sessionId: null },
        home,
      }),
    ).toEqual({
      ok: true,
      chatId: "home-chat",
      sessionId: "home-session",
      destination: "home",
      handedOver: true,
    });
    expect(routeWorkerMail({ ownerChat: null, home })).toEqual({
      ok: true,
      chatId: "home-chat",
      sessionId: "home-session",
      destination: "home",
      handedOver: true,
    });
  });

  it("hands closed side-chat runs, waits and system waits over to Home Chat", () => {
    const result = handOverClosedSideChat({
      sideChatId: "side-1",
      reason: "closed",
      home,
      pendingRuns: ["run-1", "run-2", "run-1"],
      pendingWaits: ["wait-1"],
      systemWaits: ["sys-1", "sys-1"],
    });
    expect(result).toEqual({
      ok: true,
      fromChatId: "side-1",
      toChatId: "home-chat",
      toSessionId: "home-session",
      reason: "closed",
      runs: ["run-1", "run-2"],
      waits: ["wait-1"],
      systemWaits: ["sys-1"],
      handedOver: true,
    });

    const idle = handOverClosedSideChat({
      sideChatId: "side-2",
      reason: "deleted",
      home,
    });
    expect(idle).toMatchObject({ ok: true, reason: "deleted", handedOver: false });
    expect(
      handOverClosedSideChat({
        sideChatId: "side-1",
        reason: "replaced",
        home: { ...home, open: false, sessionId: null },
        pendingRuns: ["run-1"],
      }),
    ).toEqual({ ok: false, error: "target_chat_missing" });
  });

  it("refuses a deleted explicit user-named automation target instead of falling back to Home", () => {
    const chats: BotChatTarget[] = [
      { id: "named-chat", kind: "user-named", open: false, sessionId: null },
      { id: "live-chat", kind: "user-named", open: true, sessionId: "live-session" },
    ];
    expect(
      routeAutomationTarget({
        kind: "user-named",
        chatId: "named-chat",
        chats,
        home,
        allowHomeFallback: true,
      }),
    ).toEqual({ ok: false, error: "target_chat_missing", chatId: "named-chat" });
    expect(
      routeAutomationTarget({
        kind: "user-named",
        chatId: "gone-entirely",
        chats,
        home,
        allowHomeFallback: true,
      }),
    ).toEqual({ ok: false, error: "target_chat_missing", chatId: "gone-entirely" });
    expect(
      routeAutomationTarget({
        kind: "user-named",
        chatId: "live-chat",
        chats,
        home,
      }),
    ).toEqual({
      ok: true,
      chatId: "live-chat",
      sessionId: "live-session",
      destination: "chat",
    });
  });

  it("rejects a group-member target whose bot left the group", () => {
    const chats: BotChatTarget[] = [
      {
        id: "group-member-1",
        kind: "group-member",
        open: true,
        sessionId: "member-session",
        memberActive: false,
      },
      {
        id: "group-member-2",
        kind: "group-member",
        open: true,
        sessionId: "member-session-2",
        memberActive: true,
      },
    ];
    expect(
      routeAutomationTarget({
        kind: "group-member",
        chatId: "group-member-1",
        chats,
        home,
        allowHomeFallback: true,
      }),
    ).toEqual({ ok: false, error: "member_left_group", chatId: "group-member-1" });
    expect(
      routeAutomationTarget({
        kind: "group-member",
        chatId: "group-member-2",
        chats,
        home,
      }),
    ).toEqual({
      ok: true,
      chatId: "group-member-2",
      sessionId: "member-session-2",
      destination: "chat",
    });
  });

  it("lets only system waits fall back to Home Chat and routes Home directly", () => {
    expect(
      routeAutomationTarget({
        kind: "system-wait",
        chatId: "deleted-target",
        chats: [],
        home,
        allowHomeFallback: true,
      }),
    ).toEqual({
      ok: true,
      chatId: "home-chat",
      sessionId: "home-session",
      destination: "home",
    });
    expect(
      routeAutomationTarget({
        kind: "system-wait",
        chatId: "deleted-target",
        chats: [],
        home,
        allowHomeFallback: false,
      }),
    ).toEqual({ ok: false, error: "target_chat_missing", chatId: "deleted-target" });
    expect(routeAutomationTarget({ kind: "home", chats: [], home })).toEqual({
      ok: true,
      chatId: "home-chat",
      sessionId: "home-session",
      destination: "home",
    });
  });
});
