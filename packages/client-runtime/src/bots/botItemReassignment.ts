/* oxlint-disable t3code/no-untranslated-copy -- shared English status vocabulary; UI callers localize at their boundary. */
import type { BotItemHandoffStatus, BotItemLegacyAlias } from "@t3tools/contracts/bots";
import { WS_METHODS } from "@t3tools/contracts/rpc";

/** Pure labels for the reassignment notification state shown on an item. */
export function botItemHandoffStatusLabel(
  status: BotItemHandoffStatus | string | null | undefined,
): string {
  switch (status) {
    case "waiting_to_notify":
      return "Waiting to notify";
    case "notified":
      return "Notified";
    case "pending_delivery":
      return "Pending delivery";
    case "none":
    default:
      return "No handoff";
  }
}

/** Formats a legacy `Bot#number` item alias from another Bot. */
export function formatBotItemLegacyAlias(
  alias: Pick<BotItemLegacyAlias, "botId" | "number" | "botName"> | null | undefined,
): string {
  if (alias === null || alias === undefined) return "";
  const name =
    typeof alias.botName === "string" && alias.botName.trim().length > 0
      ? alias.botName.trim()
      : alias.botId;
  return `${name}#${alias.number}`;
}

type BotItemRpcCaller = Readonly<
  Record<string, ((input: unknown) => Promise<unknown>) | undefined>
>;

/** Invokes `bots.items.get` on an RPC client (itemId or botId+number). */
export function getBotItem<TResult = unknown>(
  client: BotItemRpcCaller,
  input: { readonly itemId: string } | { readonly botId: string; readonly number: number },
): Promise<TResult> {
  const call = client[WS_METHODS.botItemGet];
  if (call === undefined) {
    return Promise.reject(new Error("Bot RPC client does not expose bots.items.get."));
  }
  return call(input) as Promise<TResult>;
}

/** Invokes `bots.items.reassign` on an RPC client. */
export function reassignBotItem<TResult = unknown>(
  client: BotItemRpcCaller,
  input: {
    readonly itemId: string;
    readonly expectedVersion: number;
    readonly target:
      | { readonly kind: "owner" }
      | {
          readonly kind: "bot";
          readonly botId: string;
          readonly chatId?: string | null | undefined;
        };
    readonly note?: string | null | undefined;
    readonly clientRequestId?: string | undefined;
  },
): Promise<TResult> {
  const call = client[WS_METHODS.botItemReassign];
  if (call === undefined) {
    return Promise.reject(new Error("Bot RPC client does not expose bots.items.reassign."));
  }
  return call(input) as Promise<TResult>;
}
