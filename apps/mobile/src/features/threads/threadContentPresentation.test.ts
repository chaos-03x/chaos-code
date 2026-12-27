import { describe, expect, it } from "@effect/vitest";

import {
  projectThreadContentPresentation,
  visibleThreadFeedEntries,
} from "./threadContentPresentation";

describe("thread content presentation", () => {
  it("hides synthetic Bot greeting turns while preserving real agent prompts", () => {
    const kickoff = "Chaos: you were just created. Start your first-run setup.";
    const entry = (
      id: string,
      text: string,
      createdBy: "agent" | "user",
      creationSource: "server" | "mcp",
    ) =>
      ({
        type: "message",
        id,
        message: {
          id,
          role: "user",
          text,
          createdBy,
          creationSource,
          attachments: [],
        },
      }) as unknown as Parameters<typeof visibleThreadFeedEntries>[0][number];
    const entries = [
      entry("greeting", kickoff, "agent", "server"),
      entry("real", "Review the open pull request.", "agent", "server"),
      entry("mcp", kickoff, "agent", "mcp"),
      entry("user", kickoff, "user", "server"),
    ];
    expect(visibleThreadFeedEntries(entries).map((item) => item.id)).toEqual([
      "real",
      "mcp",
      "user",
    ]);
  });

  it("renders cached detail while its environment reconnects", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: true,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "ready" });
  });

  it("explains uncached detail while disconnected instead of loading forever", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "error",
      }),
    ).toEqual({
      kind: "unavailable",
      title: "Messages not cached",
      detail: "Reconnect this environment to load the conversation.",
    });
  });
});
