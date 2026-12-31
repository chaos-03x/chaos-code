/* oxlint-disable t3code/no-untranslated-copy -- shared English status vocabulary; UI callers localize at their boundary. */
import type { BotWebhookReachability, BotWebhookView } from "@t3tools/contracts/bots";

/** The copyable webhook URL: the relay URL when available, otherwise the local API path. */
export function botWebhookCopyValue(
  view: Pick<BotWebhookView, "url" | "localPath"> | null | undefined,
): string {
  if (view === null || view === undefined) return "";
  return view.url ?? view.localPath;
}

/** Short label for where external services can reach this webhook. */
export function botWebhookReachabilityLabel(
  reachability: BotWebhookReachability | string | null | undefined,
): string {
  return reachability === "relay" ? "Reachable through relay" : "Local network only";
}

/**
 * Why the webhook URL looks the way it does. Uses the server's explanation when present so the
 * card never claims an unreachable host is externally usable.
 */
export function botWebhookReachabilityNote(
  view: Pick<BotWebhookView, "reachability" | "reachabilityNote"> | null | undefined,
): string {
  if (view === null || view === undefined) return "";
  const note = view.reachabilityNote.trim();
  if (note.length > 0) return note;
  return view.reachability === "relay"
    ? "External services can deliver to the relay URL."
    : "Only callers that can reach this machine locally can deliver to this webhook.";
}

/** Whether the webhook has an external address rather than only its local path. */
export function hasReachableBotWebhookUrl(
  view: Pick<BotWebhookView, "url" | "reachability"> | null | undefined,
): boolean {
  return view !== null && view !== undefined && view.reachability === "relay" && view.url !== null;
}

/** Label for the optional body signature check. HMAC secrets themselves are never echoed by reads. */
export function botWebhookSignatureLabel(hmacEnabled: boolean): string {
  return hmacEnabled ? "HMAC-SHA256 signing enabled" : "No signature check";
}

/** Format the HTTP signature header value for a caller that wants to sign deliveries. */
export function formatBotWebhookSignature(hexDigest: string): string {
  const digest = hexDigest
    .trim()
    .toLowerCase()
    .replace(/^sha256=/i, "");
  return `sha256=${digest}`;
}
