import { botOfferIdFromNotice } from "@t3tools/client-runtime/bots";

export interface BotOfferActivityLike {
  readonly projectedItem: {
    readonly item: {
      readonly type: string;
      readonly message?: string | undefined;
      readonly botOffer?: { readonly offerId: string } | undefined;
    };
  };
}

export function isBotOfferActivity(row: BotOfferActivityLike): boolean {
  return botOfferIdFromNotice(row.projectedItem.item) !== null;
}

/** Pulls Bot offer notices out of provider tool groups so their cards stay standalone rows. */
export function splitBotOfferActivities<T extends BotOfferActivityLike>(
  activities: ReadonlyArray<T>,
): { readonly botOffers: ReadonlyArray<T>; readonly regular: ReadonlyArray<T> } {
  const botOffers: T[] = [];
  const regular: T[] = [];
  for (const activity of activities) {
    if (isBotOfferActivity(activity)) botOffers.push(activity);
    else regular.push(activity);
  }
  return { botOffers, regular };
}
