import {
  botGroupMemberIdentity as sharedBotGroupMemberIdentity,
  resolveBotGroupMemberLabels as sharedResolveBotGroupMemberLabels,
} from "@t3tools/shared/botGroupMentions";
import { describe, expect, it } from "vite-plus/test";

import {
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
  botGroupMessageIntentKey,
  botGroupNamedBotMembers,
  botGroupThreadHasActiveReplies,
  newBotGroupCreationId,
  resolveBotGroupActiveThread,
  resolveBotGroupInitialThread,
  sameBotGroupScope,
  meaningfulBotGroupMemberHandle,
  resolveBotGroupMemberLabels,
  botGroupMemberIdentity,
  botGroupMemberStableKey,
  isBotGroupTopicNotFoundFailure,
  planBotGroupThreadDelete,
  resolveBotGroupTopicsPhase,
} from "./botGroups.ts";

const LEGACY_BOT_ID = "0b0f5a2e-6a1d-4a6e-9f5f-2f6a8f0c9d11";
const bots = [{ id: LEGACY_BOT_ID, name: "Alpha" }];
const machines = [
  { environmentId: "environment:local", label: "Studio Mac" },
  { environmentId: "environment:remote", label: "Build Box" },
];

describe("botGroupMemberDisplay", () => {
  it("prefers an explicit meaningful nickname over the listed bot name", () => {
    const display = botGroupMemberDisplay({
      member: {
        botId: LEGACY_BOT_ID,
        machineId: "environment:local",
        handle: " Captain ",
        mentionKey: LEGACY_BOT_ID,
      },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(display.displayName).toBe("Captain");
    expect(display.labelKind).toBe("nickname");
    expect(display.machineLabel).toBe("Studio Mac");
    expect(display.bot?.name).toBe("Alpha");
  });

  it("falls back to the scoped bot name when a legacy handle is the bot id", () => {
    const display = botGroupMemberDisplay({
      member: {
        botId: LEGACY_BOT_ID,
        machineId: "local",
        handle: LEGACY_BOT_ID,
        mentionKey: LEGACY_BOT_ID,
      },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(display.displayName).toBe("Alpha");
    expect(display.labelKind).toBe("bot");
    expect(display.machineLabel).toBe("Studio Mac");
    expect(botGroupMemberMentionKey({ handle: LEGACY_BOT_ID, mentionKey: LEGACY_BOT_ID })).toBe(
      `@${LEGACY_BOT_ID}`,
    );
  });

  it("never borrows a local bot name for a member on another machine", () => {
    const display = botGroupMemberDisplay({
      member: {
        botId: LEGACY_BOT_ID,
        machineId: "environment:remote",
        handle: LEGACY_BOT_ID,
        mentionKey: `remote:environment:remote:${LEGACY_BOT_ID}`,
      },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(display.bot).toBeNull();
    expect(display.displayName).toBe("Bot");
    expect(display.labelKind).toBe("fallback");
    expect(display.machineLabel).toBe("Build Box");
  });

  it("keeps a meaningful nickname on a remote member without resolving a local bot", () => {
    const display = botGroupMemberDisplay({
      member: {
        botId: LEGACY_BOT_ID,
        machineId: "environment:remote",
        handle: "Beta",
        mentionKey: `remote:environment:remote:${LEGACY_BOT_ID}`,
      },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(display.bot).toBeNull();
    expect(display.displayName).toBe("Beta");
    expect(display.machineLabel).toBe("Build Box");
  });

  it("uses one fallback machine label for unknown or empty machine ids", () => {
    const unknown = botGroupMemberDisplay({
      member: {
        botId: LEGACY_BOT_ID,
        machineId: "unrecognized-host-id",
        handle: "Alpha",
      },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(unknown.machineLabel).toBe("Unknown machine");
    expect(unknown.machineLabel).not.toContain("unrecognized-host-id");

    const empty = botGroupMemberDisplay({
      member: { botId: LEGACY_BOT_ID, machineId: "", handle: "Alpha" },
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
    });
    expect(empty.machineLabel).toBe("Unknown machine");
  });

  it("uses the local fallback when the local environment label is unavailable", () => {
    const display = botGroupMemberDisplay({
      member: { botId: LEGACY_BOT_ID, machineId: "local", handle: "Alpha" },
      bots: [],
      machines: [],
      currentEnvironmentId: "environment:missing",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
      localMachineLabel: "This machine",
    });
    expect(display.machineLabel).toBe("This machine");
    expect(display.displayName).toBe("Alpha");
  });
});

describe("bot group mention helpers", () => {
  it("keeps the authoritative mention text and separates it from the readable chip label", () => {
    const member = {
      botId: LEGACY_BOT_ID,
      machineId: "local",
      handle: LEGACY_BOT_ID,
      mentionKey: LEGACY_BOT_ID,
    };
    expect(botGroupMemberMentionKey(member)).toBe(`@${LEGACY_BOT_ID}`);
    expect(botGroupMemberMentionKey({ handle: "Alpha", mentionKey: "@alpha" })).toBe("@alpha");
    expect(botGroupMemberMentionKey({ handle: "Alpha" })).toBe("@Alpha");

    const display = botGroupMemberDisplay({
      member,
      bots,
      machines,
      currentEnvironmentId: "environment:local",
      fallbackBotLabel: "Bot",
      fallbackMachineLabel: "Unknown machine",
    });
    expect(botGroupMemberMentionLabel(display, member)).toBe("@Alpha");
  });

  it("recognizes raw legacy handles without rejecting readable nicknames", () => {
    expect(
      meaningfulBotGroupMemberHandle({
        botId: LEGACY_BOT_ID,
        machineId: "local",
        handle: LEGACY_BOT_ID,
      }),
    ).toBeNull();
    expect(
      meaningfulBotGroupMemberHandle({
        botId: LEGACY_BOT_ID,
        machineId: "local",
        handle: "Alpha",
        mentionKey: "@alpha",
      }),
    ).toBe("Alpha");
    expect(
      meaningfulBotGroupMemberHandle({
        botId: LEGACY_BOT_ID,
        machineId: "local",
        handle: "   ",
      }),
    ).toBeNull();
    expect(botGroupMemberMentionKey({ handle: "@Alpha", mentionKey: LEGACY_BOT_ID })).toBe(
      "@Alpha",
    );
  });
});

describe("shared group member label policy", () => {
  it("re-exports the shared pure mention and identity policy", () => {
    expect(resolveBotGroupMemberLabels).toBe(sharedResolveBotGroupMemberLabels);
    expect(botGroupMemberIdentity).toBe(sharedBotGroupMemberIdentity);
  });

  it("resolves legacy UUID handles through the verified Bot catalog while keeping UUID aliases", () => {
    const labels = resolveBotGroupMemberLabels({
      members: [
        {
          botId: LEGACY_BOT_ID,
          machineId: "local",
          handle: LEGACY_BOT_ID,
          mentionKey: LEGACY_BOT_ID,
          active: true,
        },
      ],
      bots: [{ botId: LEGACY_BOT_ID, name: "Alpha" }],
    });
    expect(labels[0]?.canonicalHandle).toBe("Alpha");
    expect(labels[0]?.canonicalMention).toBe("@Alpha");
    expect(labels[0]?.aliases).toEqual(["Alpha", LEGACY_BOT_ID]);
    expect(labels[0]?.identity).toBe(`local\u0000${LEGACY_BOT_ID}`);
    expect(labels[0]?.stableKey).toBe(LEGACY_BOT_ID);
  });

  it("prefers a custom handle, accepts a renamed Bot catalog name, and keeps aliases", () => {
    const labels = resolveBotGroupMemberLabels({
      members: [
        { botId: "bot-a", machineId: "local", handle: "Captain", mentionKey: "bot-a" },
        { botId: "bot-b", machineId: "local", handle: "bot-b", mentionKey: "bot-b" },
      ],
      bots: [{ botId: "bot-b", name: "Renamed" }],
    });
    expect(labels.map((label) => label.canonicalHandle)).toEqual(["Captain", "Renamed"]);
    expect(labels[0]?.aliases).toContain("Captain");
    expect(labels[0]?.aliases).toContain("bot-a");
    expect(labels[1]?.aliases).toContain("Renamed");
    expect(labels[1]?.aliases).toContain("bot-b");
  });

  it("disambiguates duplicate names by machine and keeps shorthand ambiguous", () => {
    const members = [
      {
        botId: "bot-a",
        machineId: "machine-a",
        handle: "bot-a",
        mentionKey: "remote:machine-a:bot-a",
      },
      {
        botId: "bot-b",
        machineId: "machine-b",
        handle: "bot-b",
        mentionKey: "remote:machine-b:bot-b",
      },
    ];
    const labels = resolveBotGroupMemberLabels({
      members,
      bots: [
        { botId: "bot-a", name: "Alice" },
        { botId: "bot-b", name: "Alice" },
      ],
    });
    expect(labels.map((label) => label.canonicalMention)).toEqual([
      "@Alice (machine-a)",
      "@Alice (machine-b)",
    ]);
    expect(labels[0]?.aliases.filter((alias) => alias === "Alice")).toHaveLength(1);
    expect(labels[1]?.aliases.filter((alias) => alias === "Alice")).toHaveLength(1);
    expect(botGroupMemberIdentity(members[0]!)).not.toBe(botGroupMemberIdentity(members[1]!));
    expect(botGroupMemberStableKey(members[0]!)).toBe("remote:machine-a:bot-a");
  });

  it("disambiguates equal names on the same machine deterministically by bot id", () => {
    const labels = resolveBotGroupMemberLabels({
      members: [
        { botId: "bot-2", machineId: "local", handle: "bot-2", mentionKey: "bot-2" },
        { botId: "bot-1", machineId: "local", handle: "bot-1", mentionKey: "bot-1" },
      ],
      bots: [
        { botId: "bot-1", name: "Alice" },
        { botId: "bot-2", name: "Alice" },
      ],
    });
    expect(labels.map((label) => label.canonicalMention)).toEqual([
      "@Alice (local bot2)",
      "@Alice (local bot1)",
    ]);
  });

  it("keeps legacy mentions and custom handles working when two machines share one bot id", () => {
    const labels = resolveBotGroupMemberLabels({
      members: [
        {
          botId: "bot-shared",
          machineId: "machine-a",
          handle: "alpha",
          mentionKey: "remote:machine-a:bot-shared",
        },
        {
          botId: "bot-shared",
          machineId: "machine-b",
          handle: "beta",
          mentionKey: "remote:machine-b:bot-shared",
        },
      ],
    });
    expect(labels.map((label) => label.canonicalHandle)).toEqual(["alpha", "beta"]);
    expect(labels[0]?.aliases).toContain("alpha");
    expect(labels[0]?.aliases).toContain("bot-shared");
    expect(labels[1]?.aliases).toContain("beta");
    expect(labels[1]?.aliases).toContain("bot-shared");
  });
});

describe("bot group room selection and scope identity", () => {
  it("maps named Bots from the host and remote environments to the existing member payload", () => {
    expect(
      botGroupNamedBotMembers({
        hostEnvironmentId: "environment:host",
        bots: [
          { environmentId: "environment:host", botId: "bot-local", name: "Host Bot" },
          { environmentId: "environment:remote", botId: "bot-remote", name: "Remote Bot" },
          { environmentId: "environment:remote", botId: "bot-remote", name: "Duplicate" },
          { environmentId: "environment:remote", botId: " ", name: "Missing" },
        ],
      }),
    ).toEqual([
      { botId: "bot-local", machineId: "local", handle: "Host Bot" },
      { botId: "bot-remote", machineId: "environment:remote", handle: "Remote Bot" },
    ]);
  });

  it("matches exact environment, room and topic scopes", () => {
    const scope = { environmentId: "env-1", groupId: "group-1", threadId: "topic-1" };
    expect(sameBotGroupScope(scope, { ...scope })).toBe(true);
    expect(sameBotGroupScope(scope, { ...scope, environmentId: "env-2" })).toBe(false);
    expect(sameBotGroupScope(scope, { ...scope, groupId: "group-2" })).toBe(false);
    expect(sameBotGroupScope(scope, { ...scope, threadId: "topic-2" })).toBe(false);
    expect(
      sameBotGroupScope(scope, { ...scope, threadId: "topic-2" }, { includeThread: false }),
    ).toBe(true);
  });

  it("resolves requested topics without silently borrowing another topic", () => {
    const threads = [{ id: "general" }, { id: "release" }];
    expect(resolveBotGroupActiveThread(threads, null)).toEqual({
      thread: threads[0],
      missingRequested: false,
    });
    expect(resolveBotGroupActiveThread(threads, "release")).toEqual({
      thread: threads[1],
      missingRequested: false,
    });
    expect(resolveBotGroupActiveThread(threads, "deleted")).toEqual({
      thread: null,
      missingRequested: true,
    });
  });
});

describe("bot group message intent keys", () => {
  it("scopes identical drafts to their environment without delimiter collisions", () => {
    const draft = {
      environmentId: "env|1",
      groupId: "group|1",
      threadId: "thread|1",
      text: "hello|world",
    };
    const key = botGroupMessageIntentKey(draft);
    expect(key).toBe(JSON.stringify(["env|1", "group|1", "thread|1", "hello|world"]));
    expect(botGroupMessageIntentKey({ ...draft })).toBe(key);
    expect(botGroupMessageIntentKey({ ...draft, environmentId: "env|2" })).not.toBe(key);
    expect(botGroupMessageIntentKey({ ...draft, groupId: "group|1|thread|1" })).not.toBe(key);
    expect(
      botGroupMessageIntentKey({
        environmentId: "a|b",
        groupId: "c",
        threadId: "d",
        text: "e",
      }),
    ).not.toBe(
      botGroupMessageIntentKey({
        environmentId: "a",
        groupId: "b|c",
        threadId: "d",
        text: "e",
      }),
    );
  });
});

describe("bot group creation intent and initial thread", () => {
  it("mints a stable room id for a create retry and reuses it only on replay", () => {
    const first = newBotGroupCreationId();
    expect(first.length).toBeGreaterThan(0);
    expect(newBotGroupCreationId()).not.toBe(first);
  });

  it("opens the returned initial thread without a legacy fallback", async () => {
    const calls: Array<string> = [];
    const thread = { id: "topic-general", title: "General" };
    const resolved = await resolveBotGroupInitialThread({
      created: { group: { id: "room-1" }, initialThread: thread },
      createThread: async (groupId) => {
        calls.push(groupId);
        return { ok: true as const, value: { thread: { id: "unexpected", title: "General" } } };
      },
    });
    expect(resolved).toEqual({
      ok: true,
      group: { id: "room-1" },
      thread,
      usedLegacyFallback: false,
    });
    expect(calls).toEqual([]);
  });

  it("falls back once to thread.new when an older server omits the initial thread, keeping failure", async () => {
    const calls: Array<string> = [];
    const thread = { id: "topic-legacy", title: "General" };
    const resolved = await resolveBotGroupInitialThread({
      created: { group: { id: "room-2" } },
      createThread: async (groupId) => {
        calls.push(groupId);
        return { ok: true as const, value: { thread } };
      },
    });
    expect(resolved).toEqual({
      ok: true,
      group: { id: "room-2" },
      thread,
      usedLegacyFallback: true,
    });
    expect(calls).toEqual(["room-2"]);

    const failed = await resolveBotGroupInitialThread({
      created: { group: { id: "room-3" } },
      createThread: async () => ({ ok: false as const, error: { message: "offline" } }),
    });
    expect(failed).toEqual({
      ok: false,
      group: { id: "room-3" },
      error: { message: "offline" },
    });
  });
});

describe("bot group reply activity", () => {
  const members = [
    { botId: "alpha", machineId: "local", mentionKey: "alpha" },
    {
      botId: "beta",
      machineId: "environment:remote",
      mentionKey: "remote:environment:remote:beta",
    },
  ];
  const message = (
    sequence: number,
    overrides: Partial<{
      senderKind: "user" | "bot";
      senderBotId: string | null;
      targets: ReadonlyArray<string>;
      turnGeneration: number;
    }> = {},
  ) => ({
    sequence,
    senderKind: "user" as const,
    senderBotId: null,
    targets: [] as ReadonlyArray<string>,
    turnGeneration: 0,
    ...overrides,
  });

  it("offers Stop only while a targeted Bot has not answered", () => {
    const user = message(1, { targets: ["alpha", "remote:environment:remote:beta"] });
    expect(botGroupThreadHasActiveReplies({ messages: [user], members })).toBe(true);
    expect(
      botGroupThreadHasActiveReplies({
        messages: [user, message(2, { senderKind: "bot", senderBotId: "alpha" })],
        members,
      }),
    ).toBe(true);
    expect(
      botGroupThreadHasActiveReplies({
        messages: [
          user,
          message(2, { senderKind: "bot", senderBotId: "alpha" }),
          message(3, { senderKind: "bot", senderBotId: "beta" }),
        ],
        members,
      }),
    ).toBe(false);
  });

  it("clears earlier targets on Stop and counts a new generation after it", () => {
    const user = message(1, { targets: ["alpha"], turnGeneration: 0 });
    expect(
      botGroupThreadHasActiveReplies({
        messages: [user],
        members,
        runStop: { groupId: "group-1", threadId: "topic-1", turnGeneration: 1 },
        groupId: "group-1",
        threadId: "topic-1",
      }),
    ).toBe(false);
    expect(
      botGroupThreadHasActiveReplies({
        messages: [user, message(2, { targets: ["alpha"], turnGeneration: 1 })],
        members,
        runStop: { groupId: "group-1", threadId: "topic-1", turnGeneration: 1 },
        groupId: "group-1",
        threadId: "topic-1",
      }),
    ).toBe(true);
  });

  it("keeps following a Bot handoff until the next Bot also answers", () => {
    const messages = [
      message(1, { targets: ["alpha"] }),
      message(2, {
        senderKind: "bot",
        senderBotId: "alpha",
        targets: ["remote:environment:remote:beta"],
      }),
    ];
    expect(botGroupThreadHasActiveReplies({ messages, members })).toBe(true);
    expect(
      botGroupThreadHasActiveReplies({
        messages: [...messages, message(3, { senderKind: "bot", senderBotId: "beta" })],
        members,
      }),
    ).toBe(false);
  });
});

describe("bot group topic list transitions", () => {
  const threads = [{ id: "t1" }, { id: "t2" }];

  it("removes a deleted topic and falls back to the first remaining loaded topic", () => {
    expect(
      planBotGroupThreadDelete({
        threads,
        nextCursor: null,
        deletedThreadId: "t1",
      }),
    ).toEqual({
      kind: "remove",
      threads: [{ id: "t2" }],
      nextCursor: null,
      fallbackThreadId: "t2",
    });
    expect(
      planBotGroupThreadDelete({
        threads: [{ id: "t1" }],
        nextCursor: "next-page",
        deletedThreadId: "t1",
      }),
    ).toEqual({ kind: "refetch" });
    expect(
      planBotGroupThreadDelete({
        threads: [{ id: "t1" }],
        nextCursor: null,
        deletedThreadId: "t1",
      }),
    ).toEqual({
      kind: "remove",
      threads: [],
      nextCursor: null,
      fallbackThreadId: null,
    });
  });

  it("surfaces errors and unconfirmed empties before the empty state", () => {
    expect(
      resolveBotGroupTopicsPhase({
        loaded: true,
        threadCount: 0,
        nextCursor: null,
        error: "Could not load topics",
      }),
    ).toEqual({ kind: "error", message: "Could not load topics" });
    expect(
      resolveBotGroupTopicsPhase({
        loaded: true,
        threadCount: 0,
        nextCursor: null,
        error: null,
      }),
    ).toEqual({ kind: "empty" });
    expect(
      resolveBotGroupTopicsPhase({
        loaded: true,
        threadCount: 0,
        nextCursor: "next-page",
        error: null,
      }),
    ).toEqual({ kind: "loading" });
    expect(
      resolveBotGroupTopicsPhase({
        loaded: true,
        threadCount: 2,
        nextCursor: "next-page",
        error: null,
      }),
    ).toEqual({ kind: "topics" });
    expect(
      resolveBotGroupTopicsPhase({
        loaded: false,
        threadCount: 0,
        nextCursor: null,
        error: null,
      }),
    ).toEqual({ kind: "loading" });
  });

  it("detects topic not-found failures from both web and mobile error shapes", () => {
    expect(isBotGroupTopicNotFoundFailure({ kind: "not_found", message: "missing" })).toBe(true);
    expect(
      isBotGroupTopicNotFoundFailure({
        message: "missing",
        cause: { _tag: "BotNotFoundError", message: "missing" },
      }),
    ).toBe(true);
    expect(isBotGroupTopicNotFoundFailure({ _tag: "BotGroupThreadNotFoundError" })).toBe(true);
    expect(isBotGroupTopicNotFoundFailure({ kind: "unavailable", message: "offline" })).toBe(false);
    expect(isBotGroupTopicNotFoundFailure(null)).toBe(false);
  });
});
