import { describe, expect, it } from "vite-plus/test";

import {
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
  meaningfulBotGroupMemberHandle,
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
  });
});
