/**
 * One plain-language status vocabulary shared by Desktop and Mobile so both clients render the
 * same bot, worker, action, connector and wait states without raw wire tokens.
 */
/* oxlint-disable t3code/no-untranslated-copy -- shared English status vocabulary; UI callers localize at their boundary. */

import { BotId } from "@t3tools/contracts/botMcp";

const STATUS_UNAVAILABLE = "Status unavailable";

const normalizedKind = (kind: string | null | undefined): string =>
  kind === null || kind === undefined ? "" : kind.trim().toLowerCase();

/** Native worker run states that mean the worker owns an in-flight run. */
export function isBotWorkerActiveRunStatus(status: string | null | undefined): boolean {
  return status === "running" || status === "waiting";
}

export function botItemStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "open":
      return "Open";
    case "planned":
      return "Queued";
    case "in_progress":
    case "running":
    case "working":
      return "Working";
    case "waiting":
      return "Waiting";
    case "needs_you":
      return "Needs you";
    case "done":
    case "completed":
      return "Done";
    case "cancelled":
    case "canceled":
      return "Canceled";
    case "failed":
      return "Failed";
    default:
      return STATUS_UNAVAILABLE;
  }
}

export function botWorkerRunStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "running":
      return "Working";
    case "waiting":
      return "Waiting";
    case "idle":
      return "Idle";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "unknown":
    default:
      return STATUS_UNAVAILABLE;
  }
}

export function botConnectorStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "configured":
    case "paired":
      return "Connected";
    case "disconnected":
      return "Disconnected";
    case "revoked":
      return "Removed";
    case "error":
      return "Needs attention";
    default:
      return STATUS_UNAVAILABLE;
  }
}

export function botActionStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "claimed":
      return "Claimed";
    case "dispatched_unknown":
      return "Dispatch unconfirmed";
    case "accepted":
      return "Accepted";
    case "frozen_unknown":
      return "Frozen, unknown";
    case "completed":
      return "Completed";
    case "cancelled":
    case "canceled":
      return "Canceled";
    case "rejected":
      return "Rejected";
    default:
      return STATUS_UNAVAILABLE;
  }
}

export function botWaitKindLabel(kind: string | null | undefined): string {
  switch (normalizedKind(kind)) {
    case "approval":
    case "permission":
    case "native_approval":
    case "native-approval":
      return "Approval";
    case "waiting_chat":
    case "waiting-chat":
      return "Waiting on event";
    case "connector_sign_in":
    case "connector-sign-in":
      return "Sign in";
    case "owner_action":
    case "owner-action":
    case "decision":
    default:
      return "Question for you";
  }
}

/** Same bound as the server's peer id pattern, so an unusable id never reaches the wire. */
const BOT_MACHINE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export type BotHomeAuthorityRebindDraftFailure =
  | "missing_expected"
  | "missing_home"
  | "unchanged"
  | "unsafe";

export interface BotHomeAuthorityRebindDraft {
  readonly botId: BotId;
  readonly expectedHomeMachineId: string;
  readonly homeMachineId: string;
}

/**
 * The explicit re-bind input. Both ids are required: the recorded one proves the caller replaces
 * the stale value it saw, so a re-bind can never guess which Home it overwrites.
 */
export function buildBotHomeAuthorityRebindDraft(input: {
  readonly botId: string;
  readonly expectedHomeMachineId: string;
  readonly homeMachineId: string;
}):
  | { readonly ok: true; readonly value: BotHomeAuthorityRebindDraft }
  | { readonly ok: false; readonly reason: BotHomeAuthorityRebindDraftFailure } {
  const botId = input.botId.trim();
  const expectedHomeMachineId = input.expectedHomeMachineId.trim();
  const homeMachineId = input.homeMachineId.trim();
  if (botId.length === 0 || expectedHomeMachineId.length === 0) {
    return { ok: false, reason: "missing_expected" };
  }
  if (homeMachineId.length === 0) return { ok: false, reason: "missing_home" };
  if (
    !BOT_MACHINE_ID_PATTERN.test(expectedHomeMachineId) ||
    !BOT_MACHINE_ID_PATTERN.test(homeMachineId)
  ) {
    return { ok: false, reason: "unsafe" };
  }
  if (expectedHomeMachineId === homeMachineId) return { ok: false, reason: "unchanged" };
  return { ok: true, value: { botId: BotId.make(botId), expectedHomeMachineId, homeMachineId } };
}

/** Why a re-bind draft is refused, in the owner's terms; the wire never sees an unusable id. */
export function botHomeAuthorityRebindFailureMessage(
  reason: BotHomeAuthorityRebindDraftFailure,
): string {
  switch (reason) {
    case "missing_expected":
      return "Enter the recorded Home this bot names today.";
    case "missing_home":
      return "Choose the machine that should own this bot's Home.";
    case "unchanged":
      return "That machine is already the recorded Home.";
    case "unsafe":
      return "A machine id may only use letters, digits, dots, colons, underscores and dashes.";
  }
}

/** The recorded Home a refusal names, so the re-bind form can prefill the value it replaces. */
export function recordedHomeMachineIdFromText(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const match = /(?:\bhomed on |recorded Home authority is )([A-Za-z0-9._:-]{1,200})/i.exec(text);
  return match?.[1] ?? null;
}

/** Whether a failure text means this machine may no longer write the bot's Home. */
export function isBotHomeAuthorityMismatchText(text: string | null | undefined): boolean {
  if (text === null || text === undefined) return false;
  return /home_authority_mismatch|not_home_writer|\bhomed on\b/i.test(text);
}

/** What a finished run concluded, shown beside a result whose delivery never confirmed. */
export function botUndeliveredResultStateLabel(state: string | null | undefined): string {
  switch (state) {
    case "success":
      return "Finished";
    case "quiet":
      return "Finished quietly";
    case "failed":
      return "Failed";
    case "interrupted":
      return "Interrupted";
    default:
      return STATUS_UNAVAILABLE;
  }
}

/** `owed` still retries; `waiting_for_review` gave up and only a person can decide. */
export function botUndeliveredDeliveryLabel(state: string | null | undefined): string {
  switch (state) {
    case "owed":
      return "Still owed to its chat";
    case "waiting_for_review":
      return "Automatic delivery gave up; a review is needed";
    default:
      return STATUS_UNAVAILABLE;
  }
}

/** The result's own words when it has them, else the error that stopped it. */
export function botUndeliveredResultBody(result: {
  readonly finalText: string | null;
  readonly errorMessage: string | null;
}): string | null {
  const text = result.finalText?.trim() ?? "";
  if (text.length > 0) return text;
  const error = result.errorMessage?.trim() ?? "";
  return error.length > 0 ? error : null;
}

/** Approval waits branch the owner UI into Approve/Reject instead of Answer/Open. */
export function botIsApprovalWaitKind(kind: string | null | undefined): boolean {
  const normalized = normalizedKind(kind);
  return (
    normalized === "approval" ||
    normalized === "permission" ||
    normalized === "native_approval" ||
    normalized === "native-approval"
  );
}
