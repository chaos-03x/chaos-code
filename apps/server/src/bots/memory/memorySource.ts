// Source: stablyai/orca @ fd496e64a (MIT), Copyright (c) 2026 Lovecast Inc.
// Ported to Chaos Code: turn-end memory source labels, owner words and write authors.

const MAX_LABEL_LENGTH = 200;
const MAX_URL_LENGTH = 300;
const SEPARATORS = /[\u00b7<>\s]+/g;

const CONNECTOR_NAMES: Readonly<Record<string, string>> = {
  slack: "Slack",
  telegram: "Telegram",
  lark: "Lark",
  discord: "Discord",
  webhook: "Webhook",
  email: "Email",
  github: "GitHub",
};

/** One line, nothing that reads as Chaos's own marks. */
export function cleanBotMemoryLabel(text: string): string {
  return text.replace(SEPARATORS, " ").trim().slice(0, MAX_LABEL_LENGTH);
}

function withBotMemoryLink(label: string, url: string | undefined): string {
  return url !== undefined && url.length <= MAX_URL_LENGTH && /^https:\/\/[^\s<>]+$/.test(url)
    ? `${label} <${url}>`
    : label;
}

export interface BotMemoryTurnAsker {
  readonly source: string;
  readonly name?: string | null | undefined;
  readonly userId?: string | null | undefined;
  readonly placeId?: string | null | undefined;
  readonly url?: string | null | undefined;
}

export interface BotMemoryTurnMessage {
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly text: string;
  readonly origin?: string | null | undefined;
  readonly sourceLabel?: string | null | undefined;
  readonly asker?: BotMemoryTurnAsker | null | undefined;
  readonly automationName?: string | null | undefined;
  readonly memorySource?: string | null | undefined;
}

export type BotMemoryWriteSourceKind =
  | "owner_manual"
  | "agent"
  | "connector"
  | "automation"
  | "worker"
  | "system"
  | "undo"
  | "tidy_up";

export interface BotMemoryWriteSource {
  readonly kind: BotMemoryWriteSourceKind;
  readonly sessionId?: string | undefined;
  readonly automationName?: string | null | undefined;
  readonly label?: string | null | undefined;
}

const outsideOrigin = (origin: string | null | undefined): boolean =>
  origin !== undefined &&
  origin !== null &&
  origin !== "owner" &&
  origin !== "home" &&
  origin !== "chat" &&
  origin !== "user";

const ownerMessage = (message: BotMemoryTurnMessage): boolean =>
  message.role === "user" &&
  !outsideOrigin(message.origin) &&
  (message.asker === undefined || message.asker === null) &&
  (message.memorySource === undefined ||
    message.memorySource === null ||
    message.memorySource.trim().length === 0);

function askerSource(asker: BotMemoryTurnAsker): string {
  const app = CONNECTOR_NAMES[asker.source.toLowerCase()] ?? cleanBotMemoryLabel(asker.source);
  const place = asker.placeId?.trim();
  const who = asker.name?.trim() || asker.userId?.trim();
  const label = place !== undefined && place.length > 0 ? `${app} ${place}` : app;
  return who !== undefined && who.length > 0 ? `${label}, ${who}` : label;
}

function outsideLabel(message: BotMemoryTurnMessage): string | null {
  if (message.role !== "user") {
    return null;
  }
  if (message.memorySource !== undefined && message.memorySource !== null) {
    const source = cleanBotMemoryLabel(message.memorySource);
    return source.length > 0 ? source : null;
  }
  if (message.sourceLabel !== undefined && message.sourceLabel !== null) {
    const source = cleanBotMemoryLabel(message.sourceLabel);
    return source.length > 0 ? source : null;
  }
  if (message.asker !== undefined && message.asker !== null) {
    return withBotMemoryLink(
      cleanBotMemoryLabel(askerSource(message.asker)),
      message.asker.url ?? undefined,
    );
  }
  if (message.automationName !== undefined && message.automationName !== null) {
    const name = cleanBotMemoryLabel(message.automationName);
    return `Automation${name.length > 0 ? ` ${name}` : ""}`;
  }
  switch (message.origin) {
    case "connector":
      return "a connector message";
    case "automation":
      return "Automation";
    case "worker":
      return "Worker report";
    case "group":
      return "Group chat";
    case "tidy_up":
      return "Tidy-up";
    case "look_around":
      return "Look around";
    case "other":
      return "another agent";
    default:
      return null;
  }
}

/** The label for facts written in a turn window: null when only the owner spoke. */
export function botMemorySourceLabel(
  messages: ReadonlyArray<BotMemoryTurnMessage>,
  source?: BotMemoryWriteSource | undefined,
): string | null {
  if (source?.kind === "owner_manual") {
    return null;
  }
  if (source?.label !== undefined && source.label !== null) {
    const explicit = cleanBotMemoryLabel(source.label);
    if (explicit.length > 0) return explicit;
  }
  if (source?.kind === "automation") {
    const name = cleanBotMemoryLabel(source.automationName ?? "");
    return `Automation${name.length > 0 ? ` ${name}` : ""}`;
  }
  const labels: string[] = [];
  for (const message of messages) {
    const label = outsideLabel(message);
    if (label !== null && !labels.includes(label)) {
      labels.push(label);
    }
  }
  if (labels.length === 0) {
    return source?.kind === "connector"
      ? "a connector message"
      : source?.kind === "worker"
        ? "Worker report"
        : source?.kind === "system"
          ? "System"
          : null;
  }
  const joined = labels.join("; ");
  return joined.length <= 200 ? joined : joined.slice(0, 200);
}

/** The owner's own user-turn words, lowercased; outside senders never count as owner words. */
export function ownerWordsFromMessages(messages: ReadonlyArray<BotMemoryTurnMessage>): string {
  return messages
    .filter(ownerMessage)
    .map((message) => message.text.trim())
    .filter((text) => text.length > 0)
    .join("\n")
    .toLowerCase();
}
