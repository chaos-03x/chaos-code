import { describe, expect, it } from "vite-plus/test";

import {
  isBotOfferActivity,
  splitBotOfferActivities,
  type BotOfferActivityLike,
} from "./BotOfferCard.logic";

const activity = (
  id: string,
  item: BotOfferActivityLike["projectedItem"]["item"],
): BotOfferActivityLike & { readonly id: string } => ({
  id,
  projectedItem: { item },
});

describe("Bot offer work-log rows", () => {
  it("pulls a typed Bot offer notice out of provider tool groups and keeps legacy notices regular", () => {
    const activities = [
      activity("command", { type: "command_execution" }),
      activity("offer", {
        type: "system_notice",
        botOffer: { offerId: "bot-offer:offer-1" },
      }),
      activity("legacy", {
        type: "system_notice",
        message: "Triage Bot suggests a new Bot, Helper: sorts mail.",
      }),
      activity("other-notice", { type: "system_notice", botOffer: { offerId: "  " } }),
    ];
    expect(isBotOfferActivity(activities[1]!)).toBe(true);
    expect(isBotOfferActivity(activities[2]!)).toBe(false);
    const split = splitBotOfferActivities(activities);
    expect(split.botOffers.map((row) => row.id)).toEqual(["offer"]);
    expect(split.regular.map((row) => row.id)).toEqual(["command", "legacy", "other-notice"]);
  });
});
