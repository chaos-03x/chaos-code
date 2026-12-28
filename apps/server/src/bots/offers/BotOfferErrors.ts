import * as Schema from "effect/Schema";

export class BotOfferNotFoundError extends Schema.TaggedError<BotOfferNotFoundError>()(
  "BotOfferNotFoundError",
  {
    offerId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot offer ${this.offerId} was not found.`;
  }
}

export class BotOfferConflictError extends Schema.TaggedError<BotOfferConflictError>()(
  "BotOfferConflictError",
  {
    offerId: Schema.String,
    code: Schema.String,
    destinationEnvironmentId: Schema.optionalKey(Schema.String),
    localEnvironmentId: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.code) {
      case "destination_unavailable":
        return this.destinationEnvironmentId !== undefined && this.localEnvironmentId !== undefined
          ? `This offer was made on environment ${this.destinationEnvironmentId}, but this server is ${this.localEnvironmentId}.`
          : `Bot offer ${this.offerId} cannot be confirmed on this server.`;
      case "offer_dismissed":
        return "This Bot offer was dismissed and can no longer be confirmed.";
      case "offer_changed_concurrently":
        return `Bot offer ${this.offerId} changed while it was being resolved; retry the current state.`;
      case "preview_stale":
        return "This offer preview changed since it was prepared; review the latest preview before confirming.";
      case "notice_unavailable":
        return `Bot offer ${this.offerId} was saved, but its card could not be added to the originating chat. Retry bot_offer_create with the same clientRequestId to show the card without creating another offer.`;
      default:
        return `Bot offer ${this.offerId} conflicts: ${this.code}.`;
    }
  }
}

export class BotOfferValidationError extends Schema.TaggedError<BotOfferValidationError>()(
  "BotOfferValidationError",
  {
    field: Schema.optionalKey(Schema.String),
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.field === undefined
      ? `Invalid Bot offer: ${this.reason}.`
      : `Invalid ${this.field}: ${this.reason}.`;
  }
}
