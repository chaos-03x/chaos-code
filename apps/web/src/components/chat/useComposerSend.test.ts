import { describe, expect, it } from "vite-plus/test";

import { shouldInheritBotModelSelection } from "./useComposerSend";

describe("Bot conversation model selection inheritance", () => {
  it("inherits the Bot default when the composer selection was only initialized", () => {
    expect(
      shouldInheritBotModelSelection({
        isBotConversationThread: true,
        modelSelectionExplicit: false,
      }),
    ).toBe(true);
  });

  it("keeps a deliberate owner selection pinned to the conversation", () => {
    expect(
      shouldInheritBotModelSelection({
        isBotConversationThread: true,
        modelSelectionExplicit: true,
      }),
    ).toBe(false);
  });

  it("leaves ordinary Chaos thread selection behavior unchanged", () => {
    expect(
      shouldInheritBotModelSelection({
        isBotConversationThread: false,
        modelSelectionExplicit: false,
      }),
    ).toBe(false);
  });
});
