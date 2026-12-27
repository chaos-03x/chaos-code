import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { LarkRegion } from "@t3tools/contracts/bots";
import type {
  BotConnectorsLarkCancelQrInput,
  BotConnectorsLarkCancelQrResult,
  BotConnectorsLarkPollQrInput,
  BotConnectorsLarkPollQrResult,
  BotConnectorsLarkStartQrInput,
  BotConnectorsLarkStartQrResult,
} from "@t3tools/contracts/rpc";

export type LarkQrResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message: string } };

export interface LarkQrSetupCallbacks {
  readonly startQr: (
    input: BotConnectorsLarkStartQrInput,
  ) => Promise<LarkQrResult<BotConnectorsLarkStartQrResult>>;
  readonly pollQr: (
    input: BotConnectorsLarkPollQrInput,
  ) => Promise<LarkQrResult<BotConnectorsLarkPollQrResult>>;
  readonly cancelQr: (
    input: BotConnectorsLarkCancelQrInput,
  ) => Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>>;
}

export type LarkQrSettledStatus = "connected" | "pending_enable" | "pending_admin";

export type LarkQrAccountView = Extract<
  BotConnectorsLarkPollQrResult,
  { readonly status: LarkQrSettledStatus }
>["account"];

export type LarkQrAccountResolved = (
  account: LarkQrAccountView,
  status: LarkQrSettledStatus,
) => void;

export interface LarkQrSetupHandlers extends LarkQrSetupCallbacks {
  readonly onAccountResolved?: LarkQrAccountResolved | undefined;
}

export interface LarkQrScheduler {
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export type LarkQrSetupPhase =
  | "idle"
  | "starting"
  | "waiting"
  | "connected"
  | "pending_enable"
  | "pending_admin"
  | "expired"
  | "denied"
  | "error";

export interface LarkQrSetupSnapshot {
  readonly phase: LarkQrSetupPhase;
  readonly region: LarkRegion;
  readonly qrUrl: string | null;
  readonly expiresAtMs: number | null;
  readonly remainingSec: number;
  readonly intervalSec: number | null;
  readonly account: LarkQrAccountView | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly domainSwitched: boolean;
  readonly pollFailures: number;
  readonly lastPollError: string | null;
  readonly scopeKey: string;
}

export interface LarkQrSetupControllerOptions extends LarkQrSetupHandlers {
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly initialRegion?: LarkRegion | undefined;
  readonly accountId?: string | undefined;
  readonly displayName?: string | null | undefined;
  readonly botName?: string | undefined;
  readonly botDesc?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly scheduler?: LarkQrScheduler | undefined;
}

export interface LarkQrSetupController {
  readonly getSnapshot: () => LarkQrSetupSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setHandlers: (handlers: LarkQrSetupHandlers) => void;
  readonly setRegion: (region: LarkRegion) => void;
  readonly start: (region?: LarkRegion) => Promise<void>;
  readonly cancel: () => void;
  readonly stop: () => void;
}

const LARK_QR_OFFICIAL_HOSTS: Readonly<Record<LarkRegion, ReadonlyArray<string>>> = {
  feishu: ["accounts.feishu.cn", "open.feishu.cn"],
  lark: ["accounts.larksuite.com", "open.larksuite.com"],
};

export const LARK_QR_MAX_POLL_FAILURES = 3;

const MIN_POLL_INTERVAL_SEC = 1;
const MAX_POLL_INTERVAL_SEC = 86_400;
const MAX_RETRY_DELAY_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const defaultScheduler: LarkQrScheduler = {
  // oxlint-disable-next-line effecttsgo/global-timers -- React-free QR poll driver runs outside an Effect runtime.
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function isOfficialLarkQrUrl(rawUrl: string, region: LarkRegion): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const hosts = LARK_QR_OFFICIAL_HOSTS[region];
  if (hosts === undefined) return false;
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  return hosts.includes(url.hostname.toLowerCase());
}

export function formatLarkQrCountdown(remainingSec: number): string {
  const totalSec = Math.max(0, Math.floor(remainingSec));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function larkQrAccountLabel(account: LarkQrAccountView): string {
  return account.displayName?.trim() || account.lark?.botName?.trim() || account.externalAccountId;
}

export function larkQrAccountOrganization(account: LarkQrAccountView): string | null {
  return account.lark?.tenantName?.trim() || account.lark?.ownerName?.trim() || null;
}

const normalizeIntervalSec = (value: number): number => {
  const integer = Number.isFinite(value) ? Math.floor(value) : MIN_POLL_INTERVAL_SEC;
  return Math.min(MAX_POLL_INTERVAL_SEC, Math.max(MIN_POLL_INTERVAL_SEC, integer));
};

const intervalDelayMs = (intervalSec: number): number => {
  const delayMs = normalizeIntervalSec(intervalSec) * 1_000;
  return Math.min(MAX_TIMER_DELAY_MS, delayMs);
};

const errorMessageOf = (error: unknown): string | null => {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return null;
};

const emptyQrPatch = {
  qrUrl: null,
  expiresAtMs: null,
  remainingSec: 0,
  intervalSec: null,
  account: null,
  errorCode: null,
  errorMessage: null,
  pollFailures: 0,
  lastPollError: null,
} satisfies Partial<LarkQrSetupSnapshot>;

export function createLarkQrSetupController(
  options: LarkQrSetupControllerOptions,
): LarkQrSetupController {
  const scheduler = options.scheduler ?? defaultScheduler;
  const now = options.now ?? Date.now;
  const scopeKey = `${String(options.botId)}:${String(options.environmentId ?? "")}`;
  const initialRegion = options.initialRegion ?? "feishu";
  const accountId = options.accountId?.trim();
  const displayName =
    options.displayName === undefined
      ? undefined
      : options.displayName === null
        ? null
        : options.displayName.trim();
  const botName = options.botName?.trim();
  const botDesc = options.botDesc?.trim();

  let handlers: LarkQrSetupHandlers = {
    startQr: options.startQr,
    pollQr: options.pollQr,
    cancelQr: options.cancelQr,
    ...(options.onAccountResolved === undefined
      ? {}
      : { onAccountResolved: options.onAccountResolved }),
  };
  const listeners = new Set<() => void>();
  let snapshot: LarkQrSetupSnapshot = {
    phase: "idle",
    region: initialRegion,
    qrUrl: null,
    expiresAtMs: null,
    remainingSec: 0,
    intervalSec: null,
    account: null,
    errorCode: null,
    errorMessage: null,
    domainSwitched: false,
    pollFailures: 0,
    lastPollError: null,
    scopeKey,
  };
  let generation = 0;
  let activeSessionId: string | null = null;
  let pollTimer: unknown = null;
  let expiryTimer: unknown = null;
  let tickTimer: unknown = null;

  const emit = (patch: Partial<LarkQrSetupSnapshot>): void => {
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof LarkQrSetupSnapshot>) {
      if (!Object.is(snapshot[key], patch[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of Array.from(listeners)) listener();
  };

  const clearTimer = (handle: unknown): null => {
    if (handle !== null) scheduler.clearTimeout(handle);
    return null;
  };

  const clearTimers = (): void => {
    pollTimer = clearTimer(pollTimer);
    expiryTimer = clearTimer(expiryTimer);
    tickTimer = clearTimer(tickTimer);
  };

  const cancelRemote = (sessionId: string | null): void => {
    if (sessionId === null || sessionId.length === 0) return;
    try {
      void handlers.cancelQr({ sessionId }).catch(() => undefined);
    } catch {
      // Cancel is best-effort cleanup for a session that may already be gone.
    }
  };

  const schedulePoll = (myGeneration: number, delayMs: number): void => {
    if (myGeneration !== generation) return;
    pollTimer = clearTimer(pollTimer);
    pollTimer = scheduler.setTimeout(
      () => {
        pollTimer = null;
        void pollOnce(myGeneration);
      },
      Math.max(0, Math.min(MAX_TIMER_DELAY_MS, delayMs)),
    );
  };

  const scheduleTick = (myGeneration: number): void => {
    if (myGeneration !== generation) return;
    tickTimer = clearTimer(tickTimer);
    tickTimer = scheduler.setTimeout(() => {
      tickTimer = null;
      if (myGeneration !== generation || snapshot.phase !== "waiting") return;
      const expiresAtMs = snapshot.expiresAtMs;
      if (expiresAtMs === null) return;
      const remainingMs = expiresAtMs - now();
      if (remainingMs <= 0) {
        finishExpired(myGeneration);
        return;
      }
      emit({ remainingSec: Math.ceil(remainingMs / 1_000) });
      scheduleTick(myGeneration);
    }, 1_000);
  };

  const scheduleExpiry = (myGeneration: number, delayMs: number): void => {
    if (myGeneration !== generation) return;
    expiryTimer = clearTimer(expiryTimer);
    expiryTimer = scheduler.setTimeout(
      () => {
        expiryTimer = null;
        if (myGeneration !== generation || snapshot.phase !== "waiting") return;
        finishExpired(myGeneration);
      },
      Math.max(0, Math.min(MAX_TIMER_DELAY_MS, delayMs)),
    );
  };

  const finishExpired = (myGeneration: number): void => {
    if (myGeneration !== generation || snapshot.phase !== "waiting") return;
    clearTimers();
    activeSessionId = null;
    generation += 1;
    const region = snapshot.region;
    emit({
      ...emptyQrPatch,
      phase: "expired",
      region,
      domainSwitched: snapshot.domainSwitched,
    });
  };

  const finishWithAccount = (status: LarkQrSettledStatus, account: LarkQrAccountView): void => {
    clearTimers();
    activeSessionId = null;
    generation += 1;
    emit({
      ...emptyQrPatch,
      phase: status,
      region: account.lark?.region ?? snapshot.region,
      account,
      domainSwitched: snapshot.domainSwitched,
    });
    try {
      handlers.onAccountResolved?.(account, status);
    } catch {
      // Host refresh callbacks must not break the QR state update.
    }
  };

  const finishWithFailure = (
    phase: "expired" | "denied" | "error",
    errorCode: string | null,
    errorMessage: string | null,
    cancelSession: boolean,
  ): void => {
    clearTimers();
    const sessionId = activeSessionId;
    activeSessionId = null;
    generation += 1;
    if (cancelSession) cancelRemote(sessionId);
    emit({
      ...emptyQrPatch,
      phase,
      errorCode,
      errorMessage,
      domainSwitched: snapshot.domainSwitched,
    });
  };

  const pollOnce = async (myGeneration: number): Promise<void> => {
    if (myGeneration !== generation || snapshot.phase !== "waiting") return;
    const sessionId = activeSessionId;
    if (sessionId === null) return;
    let result: LarkQrResult<BotConnectorsLarkPollQrResult>;
    try {
      result = await handlers.pollQr({ sessionId });
    } catch (error) {
      result = { ok: false, error: { message: errorMessageOf(error) ?? "" } };
    }
    if (
      myGeneration !== generation ||
      activeSessionId !== sessionId ||
      snapshot.phase !== "waiting"
    ) {
      return;
    }
    if (!result.ok) {
      const failures = snapshot.pollFailures + 1;
      if (failures >= LARK_QR_MAX_POLL_FAILURES) {
        finishWithFailure("error", "poll_failed", result.error.message || null, true);
        return;
      }
      if (snapshot.expiresAtMs !== null && now() >= snapshot.expiresAtMs) {
        finishExpired(myGeneration);
        return;
      }
      const retryDelayMs = Math.min(
        MAX_RETRY_DELAY_MS,
        intervalDelayMs(snapshot.intervalSec ?? MIN_POLL_INTERVAL_SEC) * 2 ** failures,
      );
      emit({ pollFailures: failures, lastPollError: result.error.message || null });
      schedulePoll(myGeneration, retryDelayMs);
      return;
    }
    const polled = result.value;
    if (polled.status === "pending" || polled.status === "domain_switched") {
      if (snapshot.expiresAtMs !== null && now() >= snapshot.expiresAtMs) {
        finishExpired(myGeneration);
        return;
      }
      const nextIntervalSec = normalizeIntervalSec(polled.nextIntervalSec);
      const remainingMs =
        snapshot.expiresAtMs === null ? 0 : Math.max(0, snapshot.expiresAtMs - now());
      const switched = polled.status === "domain_switched";
      emit({
        phase: "waiting",
        region: polled.region,
        remainingSec: Math.ceil(remainingMs / 1_000),
        intervalSec: nextIntervalSec,
        domainSwitched: snapshot.domainSwitched || switched,
        pollFailures: 0,
        lastPollError: null,
      });
      schedulePoll(myGeneration, intervalDelayMs(nextIntervalSec));
      return;
    }
    if (
      polled.status === "connected" ||
      polled.status === "pending_enable" ||
      polled.status === "pending_admin"
    ) {
      finishWithAccount(polled.status, polled.account);
      return;
    }
    if (polled.status === "expired") {
      finishWithFailure("expired", null, null, false);
      return;
    }
    if (polled.status === "denied") {
      finishWithFailure("denied", "denied", polled.message ?? null, false);
      return;
    }
    finishWithFailure("error", polled.error, polled.message ?? null, false);
  };

  const stop = (): void => {
    generation += 1;
    clearTimers();
    const sessionId = activeSessionId;
    activeSessionId = null;
    cancelRemote(sessionId);
    snapshot = {
      ...snapshot,
      ...emptyQrPatch,
      phase: "idle",
      domainSwitched: false,
    };
  };

  const cancel = (): void => {
    const region = snapshot.region;
    generation += 1;
    clearTimers();
    const sessionId = activeSessionId;
    activeSessionId = null;
    cancelRemote(sessionId);
    emit({
      ...emptyQrPatch,
      phase: "idle",
      region,
      domainSwitched: false,
    });
  };

  const setRegion = (region: LarkRegion): void => {
    if (region === snapshot.region && snapshot.phase === "idle") return;
    generation += 1;
    clearTimers();
    const sessionId = activeSessionId;
    activeSessionId = null;
    cancelRemote(sessionId);
    emit({
      ...emptyQrPatch,
      phase: "idle",
      region,
      domainSwitched: false,
    });
  };

  const start = async (regionArg?: LarkRegion): Promise<void> => {
    const region = regionArg ?? snapshot.region;
    const myGeneration = ++generation;
    clearTimers();
    const previousSession = activeSessionId;
    activeSessionId = null;
    cancelRemote(previousSession);
    emit({
      ...emptyQrPatch,
      phase: "starting",
      region,
      domainSwitched: false,
    });
    const input: BotConnectorsLarkStartQrInput = {
      botId: options.botId,
      region,
      ...(accountId === undefined || accountId.length === 0 ? {} : { accountId }),
      ...(displayName === undefined ? {} : { displayName }),
      ...(botName === undefined || botName.length === 0 ? {} : { botName }),
      ...(botDesc === undefined || botDesc.length === 0 ? {} : { botDesc }),
    };
    let result: LarkQrResult<BotConnectorsLarkStartQrResult>;
    try {
      result = await handlers.startQr(input);
    } catch (error) {
      result = { ok: false, error: { message: errorMessageOf(error) ?? "" } };
    }
    if (myGeneration !== generation) {
      if (result.ok) cancelRemote(result.value.sessionId);
      return;
    }
    if (!result.ok) {
      emit({
        phase: "error",
        errorCode: "start_failed",
        errorMessage: result.error.message || null,
      });
      return;
    }
    const started = result.value;
    const verificationUrl = started.verificationUriComplete.trim();
    if (!isOfficialLarkQrUrl(verificationUrl, started.region)) {
      cancelRemote(started.sessionId);
      emit({
        phase: "error",
        errorCode: "invalid_link",
        errorMessage: null,
      });
      return;
    }
    const startedAt = now();
    const expiresAtMs =
      started.expiresInSec > 0
        ? startedAt + started.expiresInSec * 1_000
        : started.expiresAt > startedAt
          ? started.expiresAt
          : startedAt;
    const remainingMs = Math.max(0, expiresAtMs - startedAt);
    if (remainingMs <= 0) {
      emit({
        ...emptyQrPatch,
        phase: "expired",
        region: started.region,
      });
      return;
    }
    activeSessionId = started.sessionId;
    const intervalSec = normalizeIntervalSec(started.intervalSec);
    emit({
      phase: "waiting",
      region: started.region,
      qrUrl: verificationUrl,
      expiresAtMs,
      remainingSec: Math.ceil(remainingMs / 1_000),
      intervalSec,
      account: null,
      errorCode: null,
      errorMessage: null,
      domainSwitched: false,
      pollFailures: 0,
      lastPollError: null,
    });
    scheduleExpiry(myGeneration, remainingMs);
    scheduleTick(myGeneration);
    schedulePoll(myGeneration, intervalDelayMs(intervalSec));
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const setHandlers = (next: LarkQrSetupHandlers): void => {
    handlers = next;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe,
    setHandlers,
    setRegion,
    start,
    cancel,
    stop,
  };
}
