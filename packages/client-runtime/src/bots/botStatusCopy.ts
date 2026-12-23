/**
 * One plain-language status vocabulary shared by Desktop and Mobile so both clients render the
 * same bot, worker, action, connector and wait states without raw wire tokens.
 */
/* oxlint-disable t3code/no-untranslated-copy -- shared English status vocabulary; UI callers localize at their boundary. */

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
