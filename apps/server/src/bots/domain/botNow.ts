/**
 * Pure Bot "needs you" aggregation.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/shared/bots/bot-now.ts.
 */

export type BotNeedKind =
  | "decision"
  | "approval"
  | "owner-action"
  | "waiting-chat"
  | "connector-sign-in";

export type BotConnectorNeed = {
  key: string;
  rootLoginKey?: string | undefined;
  title?: string | undefined;
};

export type BotConnectorNeedInput<Connector extends BotConnectorNeed = BotConnectorNeed> =
  Connector & {
    /** Automation runs a sign-in stopped for this connector; merged under the root login cause. */
    failureKeys?: readonly string[] | undefined;
  };

export type BotNeed<Connector extends BotConnectorNeed = BotConnectorNeed> =
  | { kind: "decision"; key: string; title?: string | undefined; chatId?: string | undefined }
  | {
      kind: "approval";
      key: string;
      title?: string | undefined;
      chatId?: string | undefined;
      tool?: string | undefined;
    }
  | { kind: "owner-action"; key: string; title?: string | undefined; chatId?: string | undefined }
  | {
      kind: "waiting-chat";
      key: string;
      sessionId: string;
      liveSessionId?: string | undefined;
      title: string;
    }
  | {
      kind: "connector-sign-in";
      key: string;
      connector: Connector;
      failureKeys?: readonly string[] | undefined;
    };

/** A passive external wait (CI, timeout, external event) stays visible but never lands on the badge. */
export type BotExternalWait = {
  key: string;
  label: string;
  reason?: string | undefined;
  chatId?: string | undefined;
};

export type BotSignInFailure = {
  key: string;
  connectorKey: string;
  rootCause: string;
  automationId?: string | undefined;
  runId?: string | undefined;
  title?: string | undefined;
};

export type BotLoginFailureGroup = {
  rootCause: string;
  connectorKey: string;
  keys: string[];
  count: number;
};

export type BotWaitingChat = {
  sessionId: string;
  /** The session running it now, when a /clear moved it past `sessionId`. */
  liveSessionId?: string | undefined;
  title: string;
};

export type BotItemNeedInput = {
  key: string;
  /** `waiting` is a passive external wait, never a needs-you ask. */
  status: "needs_you" | "waiting";
  ask?: "decision" | "approval" | "owner-action" | undefined;
  title?: string | undefined;
  chatId?: string | undefined;
};

export type BotActivityDot = "blocked" | "waiting" | "permission" | "working" | null;

export type BotActivityRowInput = {
  key: string;
  kind?: "worker" | "thread" | "run" | "session" | undefined;
  sessionId?: string | undefined;
  dot: BotActivityDot;
};

export type BotAutomationRowInput = {
  key: string;
  needsSignIn?: boolean | undefined;
};

export type BotActivityInput = {
  workers?: readonly BotActivityRowInput[] | undefined;
  inProgress?: readonly BotActivityRowInput[] | undefined;
  automations?: readonly BotAutomationRowInput[] | undefined;
};

export type BotChatState = "blocked" | "waiting" | "working" | "idle" | null;

export type BotNowInput<Connector extends BotConnectorNeed = BotConnectorNeed> = {
  activity?: BotActivityInput | undefined;
  /** The Home chat's own status; Activity lists only the work around it. */
  chatState?: BotChatState | undefined;
  /** Explicit chat asks/items without a chat tree row. */
  asks?: readonly BotNeed<Connector>[] | undefined;
  items?: readonly BotItemNeedInput[] | undefined;
  /** Connectors whose sign-in or setup needs the owner. */
  connectors?: readonly BotConnectorNeedInput<Connector>[] | undefined;
  /** Runs a sign-in stopped; grouped by root login cause and listed only with a connector need. */
  signInFailures?: readonly BotSignInFailure[] | undefined;
  /** Side and automation run chats waiting on the owner (`botWaitingChats`). */
  waitingChats?: readonly BotWaitingChat[] | undefined;
  /** Passive external waits such as waiting on CI, excluded from `needsYou`. */
  externalWaits?: readonly BotExternalWait[] | undefined;
  homeChatId?: string | undefined;
};

export type BotNow<Connector extends BotConnectorNeed = BotConnectorNeed> = {
  /** Every actionable need, in the order its source produced it. */
  needs: BotNeed<Connector>[];
  /** Its reader's own needs (`botNowForReader`), which `needsYou` counts. */
  ownNeeds: BotNeed<Connector>[];
  /** Visible waits that never count toward the Needs you badge. */
  passiveWaits: BotExternalWait[];
  /** Automations stopped for a sign-in, listed as context beside the consolidated connector need. */
  stoppedForSignIn: BotSignInFailure[];
  /** Duplicate failures sharing one root login cause, consolidated for display. */
  loginFailureGroups: BotLoginFailureGroup[];
  needsYou: number;
  /** Still open and not waiting on the owner. */
  working: number;
};

export type BotChatTreeChatLike = {
  chatId: string;
  title: string;
  origin: string;
  live: string;
  liveSessionId?: string | undefined;
  closed: boolean;
  run?: unknown;
};

/** The tree's side and automation run chats waiting on the owner, as the phone lists them. */
export function botWaitingChats(chats: readonly BotChatTreeChatLike[]): BotWaitingChat[] {
  return chats.flatMap((chat) =>
    (chat.origin === "side" || chat.origin === "automation") &&
    chat.live === "needs-you" &&
    !chat.closed &&
    !chat.run
      ? [
          {
            sessionId: chat.chatId,
            ...(chat.liveSessionId !== undefined ? { liveSessionId: chat.liveSessionId } : {}),
            title: chat.title,
          },
        ]
      : [],
  );
}

/** Whether an activity row's dot means it waits on the owner rather than working. */
export function botActivityRowWaitsOnOwner(dot: BotActivityDot): boolean {
  return dot === "blocked" || dot === "waiting" || dot === "permission";
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/**
 * Aggregates decision, approval, owner-action, waiting-chat and connector sign-in needs.
 * Passive external waits stay listed in `passiveWaits` and never enter `needsYou`.
 * Duplicate failures sharing a root login cause collapse into one connector-sign-in need.
 */
export function botNow<Connector extends BotConnectorNeed = BotConnectorNeed>(
  input: BotNowInput<Connector> = {},
): BotNow<Connector> {
  const activity = input.activity ?? {};
  const needs: BotNeed<Connector>[] = [];
  const seenKeys = new Set<string>();
  const pushNeed = (need: BotNeed<Connector>): void => {
    if (seenKeys.has(need.key)) {
      return;
    }
    seenKeys.add(need.key);
    needs.push(need);
  };

  const passiveWaits: BotExternalWait[] = [...(input.externalWaits ?? [])];
  let working = 0;

  for (const need of input.asks ?? []) {
    pushNeed(need);
  }

  for (const item of input.items ?? []) {
    if (item.status === "waiting") {
      passiveWaits.push({
        key: `wait:${item.key}`,
        label: item.title ?? item.key,
        ...(item.chatId !== undefined ? { chatId: item.chatId } : {}),
      });
      continue;
    }
    const ask = item.ask ?? "decision";
    pushNeed({
      kind: ask,
      key: `item:${item.key}`,
      ...(item.title !== undefined ? { title: item.title } : {}),
      ...(item.chatId !== undefined ? { chatId: item.chatId } : {}),
    });
  }

  if (input.chatState === "blocked" || input.chatState === "waiting") {
    pushNeed({
      kind: "waiting-chat",
      key: "chat",
      sessionId: input.homeChatId ?? "home",
      title: "Home Chat",
    });
  } else if (input.chatState === "working") {
    working += 1;
  }

  const live = [...(activity.workers ?? []), ...(activity.inProgress ?? [])];
  // A waiting run or thread row already stands for its chat, so that chat is counted once there.
  const askingSessions = new Set(
    live.flatMap((row) =>
      row.kind !== "worker" && row.sessionId && botActivityRowWaitsOnOwner(row.dot)
        ? [row.sessionId]
        : [],
    ),
  );
  for (const chat of input.waitingChats ?? []) {
    if (
      askingSessions.has(chat.sessionId) ||
      (chat.liveSessionId !== undefined && askingSessions.has(chat.liveSessionId))
    ) {
      continue;
    }
    pushNeed({
      kind: "waiting-chat",
      key: `waiting-chat:${chat.sessionId}`,
      sessionId: chat.sessionId,
      ...(chat.liveSessionId !== undefined ? { liveSessionId: chat.liveSessionId } : {}),
      title: chat.title,
    });
  }
  for (const row of live) {
    if (!botActivityRowWaitsOnOwner(row.dot)) {
      working += 1;
      continue;
    }
    if (row.dot === "permission") {
      pushNeed({ kind: "approval", key: row.key });
    } else if (row.dot === "blocked") {
      pushNeed({ kind: "decision", key: row.key });
    } else {
      pushNeed({ kind: "owner-action", key: row.key });
    }
  }

  const connectors = input.connectors ?? [];
  const failures = input.signInFailures ?? [];
  const failureGroups: BotLoginFailureGroup[] = [];
  const failureGroupByCause = new Map<string, BotLoginFailureGroup>();
  const stoppedForSignIn: BotSignInFailure[] = [];
  const seenFailures = new Set<string>();
  if (connectors.length > 0) {
    for (const failure of failures) {
      if (seenFailures.has(failure.key)) {
        continue;
      }
      seenFailures.add(failure.key);
      stoppedForSignIn.push(failure);
      const rootCause = failure.rootCause || failure.connectorKey;
      const group = failureGroupByCause.get(rootCause);
      if (group) {
        group.keys.push(failure.key);
        group.count = group.keys.length;
      } else {
        const created: BotLoginFailureGroup = {
          rootCause,
          connectorKey: failure.connectorKey,
          keys: [failure.key],
          count: 1,
        };
        failureGroupByCause.set(rootCause, created);
        failureGroups.push(created);
      }
    }
  }

  const connectorByRoot = new Map<string, BotConnectorNeedInput<Connector>[]>();
  for (const connector of connectors) {
    const root = connector.rootLoginKey ?? connector.key;
    const existing = connectorByRoot.get(root);
    if (existing) {
      existing.push(connector);
    } else {
      connectorByRoot.set(root, [connector]);
    }
  }
  for (const [root, group] of connectorByRoot) {
    const first = group[0];
    if (!first) {
      continue;
    }
    const memberKeys = new Set(
      group.flatMap((connector) => [connector.key, connector.rootLoginKey ?? connector.key]),
    );
    const failureKeys = dedupe([
      ...group.flatMap((connector) => connector.failureKeys ?? []),
      ...failures.flatMap((failure) =>
        memberKeys.has(failure.connectorKey) || failure.rootCause === root
          ? [failure.runId ?? failure.key]
          : [],
      ),
    ]);
    pushNeed({
      kind: "connector-sign-in",
      key: `connector:${root}`,
      connector: first,
      ...(failureKeys.length > 0 ? { failureKeys } : {}),
    });
  }

  return {
    needs,
    ownNeeds: needs,
    passiveWaits,
    stoppedForSignIn,
    loginFailureGroups: failureGroups,
    needsYou: needs.length,
    working,
  };
}

/** The one Needs you count: asks plus Needs you items; passive waits are already excluded. */
export function botNeedsYouCount(asks: ReadonlyArray<BotNeed> | number, items: number): number {
  return (typeof asks === "number" ? asks : asks.length) + items;
}
