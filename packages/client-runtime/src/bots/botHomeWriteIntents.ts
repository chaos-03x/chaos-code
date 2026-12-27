/**
 * Home write intents shared by web and mobile: the three bot RPC calls, the filters that split
 * open rows from closed audit rows, and the owner-facing copy for retry, conflict, abandonment
 * and closed history.
 */
import type { BotId } from "@t3tools/contracts/botMcp";
import {
  WS_METHODS,
  type BotHomeWriteIntentView,
  type BotWsRpcGroup,
} from "@t3tools/contracts/rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import { mSource, msg, type M } from "gt-i18n";

/** The pooled bot client shape both clients already build from `BotWsRpcGroup`. */
export type BotHomeWriteIntentRpcClient = RpcClient.FromGroup<
  typeof BotWsRpcGroup,
  RpcClientError.RpcClientError
>;

export interface BotHomeWriteIntentsListInput {
  readonly botId: BotId;
  readonly limit?: number;
  readonly includeClosed?: boolean;
}

export interface BotHomeWriteIntentRetryInput {
  readonly botId: BotId;
  readonly intentId: string;
}

export interface BotHomeWriteIntentAbandonInput {
  readonly botId: BotId;
  readonly intentId: string;
  readonly note?: string;
}

/** `bots.homeWriteIntents.list`: open rows by default; `includeClosed` adds closed audit rows. */
export const botHomeWriteIntentsList = (
  client: BotHomeWriteIntentRpcClient,
  input: BotHomeWriteIntentsListInput,
) =>
  client[WS_METHODS.botHomeWriteIntentsList]({
    botId: input.botId,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.includeClosed === undefined ? {} : { includeClosed: input.includeClosed }),
  });

/** `bots.homeWriteIntent.retry`: resends the same `clientRequestId` against the current Home. */
export const botHomeWriteIntentRetry = (
  client: BotHomeWriteIntentRpcClient,
  input: BotHomeWriteIntentRetryInput,
) =>
  client[WS_METHODS.botHomeWriteIntentRetry]({
    botId: input.botId,
    intentId: input.intentId.trim(),
  });

/** `bots.homeWriteIntent.abandon`: stops retries; it never touches Home revisions. */
export const botHomeWriteIntentAbandon = (
  client: BotHomeWriteIntentRpcClient,
  input: BotHomeWriteIntentAbandonInput,
) =>
  client[WS_METHODS.botHomeWriteIntentAbandon]({
    botId: input.botId,
    intentId: input.intentId.trim(),
    ...(input.note === undefined ? {} : { note: input.note }),
  });

/** The server already filters to open rows; keep the client view safe from stale rows too. */
export function openBotHomeWriteIntents(
  intents: ReadonlyArray<BotHomeWriteIntentView>,
): ReadonlyArray<BotHomeWriteIntentView> {
  return intents.filter((intent) => intent.status === "pending" || intent.status === "conflict");
}

/** Closed rows (`committed` or `rejected`) for the read-only recent history view. */
export function closedBotHomeWriteIntents(
  intents: ReadonlyArray<BotHomeWriteIntentView>,
): ReadonlyArray<BotHomeWriteIntentView> {
  return intents.filter((intent) => intent.status === "committed" || intent.status === "rejected");
}

export function botHomeWriteIntentStatusLabel(
  status: BotHomeWriteIntentView["status"] | string | null | undefined,
  resolve: M = mSource,
): string {
  switch (status) {
    case "pending":
      return resolve(msg("Waiting to retry"));
    case "committed":
      return resolve(msg("Committed to Home"));
    case "conflict":
      return resolve(msg("Conflict, not written"));
    case "rejected":
      return resolve(msg("Stopped"));
    default:
      return resolve(msg("Status unavailable"));
  }
}

export function botHomeWriteIntentSourceLabel(
  source: BotHomeWriteIntentView["source"] | string | null | undefined,
  resolve: M = mSource,
): string {
  switch (source) {
    case "mcp":
      return resolve(msg("Bot tool call"));
    case "switch":
      return resolve(msg("Home move"));
    case "local":
      return resolve(msg("On-device write"));
    default:
      return resolve(msg("Unknown source"));
  }
}

/**
 * What a refused Home write means: Home was not overwritten and both versions are kept, so the
 * owner has to read the current file and make a new intent instead of forcing this one through.
 */
export function botHomeWriteIntentConflictReasonBody(
  conflictReason: string | null | undefined,
  resolve: M = mSource,
): string {
  const reason = conflictReason?.trim() ?? "";
  const base = resolve(
    msg(
      "Home was not overwritten; both versions are kept. Reload the file and write a new change.",
    ),
  );
  return reason.length === 0 ? base : `${base} ${reason}`;
}

/** The server's own error text for the failed attempt, or null when there is none. */
export function botHomeWriteIntentLastErrorBody(
  lastError: string | null | undefined,
): string | null {
  const text = lastError?.trim() ?? "";
  return text.length > 0 ? text : null;
}

/** Abandonment that could not verify the commit status must say so, not read as settled. */
export function isBotHomeWriteIntentCommitUnverified(text: string | null | undefined): boolean {
  if (text === null || text === undefined) return false;
  return /commit status could not be verified|提交状态未能核实/i.test(text);
}

/** Owner abandonment is recorded with this prefix, so a closed row still reads as a choice. */
export function isBotHomeWriteIntentAbandonedByOwner(text: string | null | undefined): boolean {
  if (text === null || text === undefined) return false;
  return /^\s*abandoned_by_owner:/i.test(text);
}

/** Explains an owner abandonment in plain words; null when the row was not abandoned. */
export function botHomeWriteIntentAbandonReasonNotice(
  lastError: string | null | undefined,
  resolve: M = mSource,
): string | null {
  if (!isBotHomeWriteIntentAbandonedByOwner(lastError)) return null;
  return resolve(
    msg(
      "You stopped retrying this write. Abandoning only stops retries; it cannot change or undo a Home revision already committed.",
    ),
  );
}

/** Revision a committed write landed at, or null while no revision is recorded. */
export function botHomeWriteIntentCommittedRevisionLabel(
  revision: number | null | undefined,
  resolve: M = mSource,
): string | null {
  if (revision === null || revision === undefined) return null;
  return resolve(msg`Committed to Home at revision ${{ revision: String(revision) }}.`);
}

/** Explicit warning when a row or abandonment says the commit status could not be verified. */
export function botHomeWriteIntentUnverifiedCommitNotice(
  text: string | null | undefined,
  resolve: M = mSource,
): string | null {
  if (!isBotHomeWriteIntentCommitUnverified(text)) return null;
  return resolve(
    msg(
      "Commit status could not be verified. Check Home before writing again; this change may already be there.",
    ),
  );
}

/** The rule shown beside the abandon control: stopping retries never undoes a Home revision. */
export function botHomeWriteIntentAbandonCopy(resolve: M = mSource): string {
  return resolve(
    msg(
      "Abandoning only stops retries; it cannot change or undo a Home revision already committed.",
    ),
  );
}

export function botHomeWriteIntentAbandonLabel(resolve: M = mSource): string {
  return resolve(msg("Abandon change"));
}

export function botHomeWriteIntentRetryLabel(resolve: M = mSource): string {
  return resolve(msg("Retry"));
}

/** What a retry attempt concluded, with the same conflict rule the list shows. */
export function botHomeWriteIntentRetryNotice(
  intent: Pick<BotHomeWriteIntentView, "status" | "committedRevision" | "conflictReason">,
  resolve: M = mSource,
): string {
  switch (intent.status) {
    case "committed": {
      const committed = botHomeWriteIntentCommittedRevisionLabel(intent.committedRevision, resolve);
      return committed ?? resolve(msg("Committed to Home."));
    }
    case "pending":
      return resolve(msg("Still waiting to retry. Home was not reached; you can try again."));
    case "conflict":
      return botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve);
    case "rejected":
      return resolve(msg("This change was already stopped. Nothing was written."));
  }
}

/** What stopping retries did, and an explicit warning if the commit status stayed unknown. */
export function botHomeWriteIntentAbandonNotice(
  intent: Pick<BotHomeWriteIntentView, "lastError">,
  resolve: M = mSource,
): string {
  const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
  if (unverified !== null) return unverified;
  return resolve(msg("Retries stopped. Home memory was not changed."));
}
