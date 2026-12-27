// oxlint-disable effecttsgo/global-date -- connection history accepts an injected clock and falls back to wall time.
// oxlint-disable effecttsgo/global-timers -- failed connections retry on an unref'd timer owned by the manager.
// Manages one outbound Feishu/Lark WebSocket long connection per connector account.
// Reference model: Orca lark-ws-manager.ts at commit fd496e64a (MIT).
import type {
  LarkRegion,
  LarkWsConnectionState,
  LarkWsFailureReason,
} from "@t3tools/contracts/bots";

import { isLarkAppId, sanitizeLarkDetail } from "./ConnectorSetupValidation.ts";
import { larkEndpoints } from "./LarkEndpoints.ts";
import { LarkWsClient, type LarkWebSocketLike } from "./LarkWsClient.ts";

const MAX_HISTORY_ENTRIES = 20;
// A stuck upgrade must not block reconnect forever.
const HANDSHAKE_TIMEOUT_MS = 15_000;
const PING_TIMEOUT_SEC = 30;
// The SDK gives up for good after a non-retryable endpoint error; retry later.
const FAILED_RESTART_DELAY_MS = 120_000;

export type LarkWsHistoryEntry = {
  readonly at: number;
  readonly state: LarkWsConnectionState;
  readonly detail?: string;
};

export type LarkWsAppConfig = {
  readonly accountId: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly region: LarkRegion;
  readonly domain?: string | undefined;
};

export type LarkWsHandlers = {
  readonly onMessage?: (accountId: string, rawEnvelope: unknown) => void | Promise<void>;
  readonly onStateChange?: (
    accountId: string,
    state: LarkWsConnectionState,
    detail?: string,
  ) => void;
};

export interface LarkWsManagerOptions {
  readonly handlers: LarkWsHandlers;
  readonly isEnabled?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
  readonly failedRestartDelayMs?: number | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly pingTimeoutSec?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly createSocket?: ((url: string) => LarkWebSocketLike) | undefined;
  readonly warn?: ((message: string, errorName: string) => void) | undefined;
}

type ManagedApp = {
  readonly config: LarkWsAppConfig;
  readonly client: LarkWsClient;
  state: LarkWsConnectionState;
  failureReason?: LarkWsFailureReason | undefined;
  failureDetail?: string | undefined;
  readonly history: Array<LarkWsHistoryEntry>;
};

type ConfigFailure = {
  readonly detail: string;
  readonly configKey: string;
};

const configKeyOf = (config: LarkWsAppConfig): string =>
  JSON.stringify([
    config.accountId,
    config.appId,
    config.appSecret,
    config.region,
    config.domain ?? "",
  ]);

export class LarkWsManager {
  private readonly handlers: LarkWsHandlers;
  private readonly isEnabled: () => boolean;
  private readonly now: () => number;
  private readonly failedRestartDelayMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly pingTimeoutSec: number;
  private readonly fetchImpl?: typeof fetch | undefined;
  private readonly createSocket?: ((url: string) => LarkWebSocketLike) | undefined;
  private readonly warn?: ((message: string, errorName: string) => void) | undefined;
  private readonly apps = new Map<string, ManagedApp>();
  private readonly configFailures = new Map<string, ConfigFailure>();
  private readonly historyByAccount = new Map<string, Array<LarkWsHistoryEntry>>();
  private readonly restartTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(options: LarkWsManagerOptions) {
    this.handlers = options.handlers;
    this.isEnabled = options.isEnabled ?? (() => true);
    this.now = options.now ?? (() => Date.now());
    this.failedRestartDelayMs = options.failedRestartDelayMs ?? FAILED_RESTART_DELAY_MS;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    this.pingTimeoutSec = options.pingTimeoutSec ?? PING_TIMEOUT_SEC;
    this.fetchImpl = options.fetchImpl;
    this.createSocket = options.createSocket;
    this.warn = options.warn;
  }

  reconcile(configs: ReadonlyArray<LarkWsAppConfig>): void {
    const activeIds = new Set(configs.map((config) => config.accountId));
    for (const accountId of this.apps.keys()) {
      if (!activeIds.has(accountId)) this.disconnectApp(accountId);
    }
    for (const accountId of this.configFailures.keys()) {
      if (!activeIds.has(accountId)) {
        this.configFailures.delete(accountId);
        this.handlers.onStateChange?.(accountId, "disconnected");
      }
    }
    for (const config of configs) {
      this.ensureApp(config);
    }
  }

  connectApp(config: LarkWsAppConfig): boolean {
    return this.startAppClient(config);
  }

  ensureApp(config: LarkWsAppConfig): boolean {
    if (!this.isEnabled()) return false;
    const existing = this.apps.get(config.accountId);
    if (existing !== undefined && configKeyOf(existing.config) === configKeyOf(config)) {
      return true;
    }
    const failure = this.configFailures.get(config.accountId);
    if (failure !== undefined && failure.configKey === configKeyOf(config)) {
      return false;
    }
    return this.startAppClient(config);
  }

  private startAppClient(
    config: LarkWsAppConfig,
    options: { readonly preserveFailed?: LarkWsFailureReason } = {},
  ): boolean {
    if (!this.isEnabled()) return false;
    if (!isLarkAppId(config.appId)) {
      this.recordFailure(config.accountId, "invalid_app_id", config);
      return false;
    }
    const { preserveFailed } = options;
    if (preserveFailed !== undefined) {
      const previous = this.apps.get(config.accountId);
      clearTimeout(this.restartTimers.get(config.accountId));
      this.restartTimers.delete(config.accountId);
      if (previous !== undefined) {
        try {
          previous.client.close();
        } catch {
          // Best-effort close of a replaced client.
        }
      }
    } else {
      this.disconnectApp(config.accountId);
    }

    const history = this.historyByAccount.get(config.accountId) ?? [];
    this.historyByAccount.set(config.accountId, history);
    const domain = (config.domain ?? larkEndpoints(config.region).openApiBaseUrl).replace(
      /\/+$/,
      "",
    );
    this.configFailures.delete(config.accountId);

    let client: LarkWsClient;
    const recordState = (
      next: LarkWsConnectionState,
      detail?: string,
      failureReason?: LarkWsFailureReason,
    ): void => {
      const current = this.apps.get(config.accountId);
      // A replaced client's late callback must not write to the new connection's state.
      if (current === undefined || current.client !== client) return;
      current.state = next;
      current.failureReason = next === "failed" ? failureReason : undefined;
      current.failureDetail = next === "failed" && detail !== undefined ? detail : undefined;
      history.push({
        at: this.now(),
        state: next,
        ...(detail === undefined ? {} : { detail }),
      });
      if (history.length > MAX_HISTORY_ENTRIES) history.shift();
      this.handlers.onStateChange?.(config.accountId, next, detail);
    };

    client = new LarkWsClient({
      appId: config.appId,
      appSecret: config.appSecret,
      domain,
      ...(this.fetchImpl === undefined ? {} : { fetchImpl: this.fetchImpl }),
      ...(this.createSocket === undefined ? {} : { createSocket: this.createSocket }),
      ...(this.warn === undefined ? {} : { warn: this.warn }),
      now: this.now,
      onReady: () => recordState("connected"),
      onReconnecting: () => {
        if (this.apps.get(config.accountId)?.state !== "failed") {
          recordState("reconnecting");
        }
      },
      onReconnected: () => recordState("connected", "reconnected"),
      onError: (error, info) => {
        const reason: LarkWsFailureReason = info.authRejected ? "auth_error" : "other";
        recordState("failed", sanitizeLarkDetail(error.message), reason);
        this.restartAfterFailure(config, client, reason);
      },
      handshakeTimeoutMs: this.handshakeTimeoutMs,
      pingTimeoutSec: this.pingTimeoutSec,
    });

    const managed: ManagedApp = {
      config,
      client,
      state: preserveFailed === undefined ? "connecting" : "failed",
      ...(preserveFailed === undefined ? {} : { failureReason: preserveFailed }),
      history,
    };
    this.apps.set(config.accountId, managed);
    if (preserveFailed === undefined) {
      recordState("connecting", domain);
    }

    client.start({
      "im.message.receive_v1": (raw: unknown) => this.handlers.onMessage?.(config.accountId, raw),
    });
    return true;
  }

  disconnectApp(accountId: string): void {
    this.configFailures.delete(accountId);
    const existing = this.apps.get(accountId);
    if (existing === undefined) return;
    this.apps.delete(accountId);
    clearTimeout(this.restartTimers.get(accountId));
    this.restartTimers.delete(accountId);
    existing.state = "disconnected";
    existing.failureReason = undefined;
    existing.failureDetail = undefined;
    existing.history.push({ at: this.now(), state: "disconnected" });
    if (existing.history.length > MAX_HISTORY_ENTRIES) existing.history.shift();
    try {
      existing.client.close();
    } catch {
      // Best-effort close on torn-down socket.
    }
    this.handlers.onStateChange?.(accountId, "disconnected");
  }

  disconnectAll(): void {
    for (const accountId of this.apps.keys()) {
      this.disconnectApp(accountId);
    }
    for (const accountId of this.configFailures.keys()) {
      this.configFailures.delete(accountId);
      this.handlers.onStateChange?.(accountId, "disconnected");
    }
    for (const timer of this.restartTimers.values()) clearTimeout(timer);
    this.restartTimers.clear();
  }

  getConnectionState(accountId: string): LarkWsConnectionState {
    return (
      this.apps.get(accountId)?.state ??
      (this.configFailures.has(accountId) ? "failed" : "disconnected")
    );
  }

  getFailureReason(accountId: string): LarkWsFailureReason | undefined {
    const managed = this.apps.get(accountId);
    if (managed !== undefined) {
      return managed.state === "failed" ? managed.failureReason : undefined;
    }
    return this.configFailures.has(accountId) ? "config_error" : undefined;
  }

  getFailureDetail(accountId: string): string | undefined {
    const managed = this.apps.get(accountId);
    if (managed !== undefined) {
      return managed.state === "failed" ? managed.failureDetail : undefined;
    }
    return this.configFailures.get(accountId)?.detail;
  }

  getConnectionHistory(accountId: string): Array<LarkWsHistoryEntry> {
    return [...(this.historyByAccount.get(accountId) ?? [])];
  }

  recordFailure(accountId: string, detail: string, config?: LarkWsAppConfig): void {
    const safeDetail = sanitizeLarkDetail(detail) || "lark_config_error";
    this.configFailures.set(accountId, {
      detail: safeDetail,
      configKey: config === undefined ? "" : configKeyOf(config),
    });
    const history = this.historyByAccount.get(accountId) ?? [];
    this.historyByAccount.set(accountId, history);
    history.push({ at: this.now(), state: "failed", detail: safeDetail });
    if (history.length > MAX_HISTORY_ENTRIES) history.shift();
    this.handlers.onStateChange?.(accountId, "failed", safeDetail);
  }

  connectedAppIds(): Array<string> {
    return [...this.apps.keys()];
  }

  private restartAfterFailure(
    config: LarkWsAppConfig,
    client: LarkWsClient,
    reason: LarkWsFailureReason,
  ): void {
    clearTimeout(this.restartTimers.get(config.accountId));
    const timer = setTimeout(() => {
      this.restartTimers.delete(config.accountId);
      if (this.apps.get(config.accountId)?.client === client) {
        this.startAppClient(config, { preserveFailed: reason });
      }
    }, this.failedRestartDelayMs);
    timer.unref?.();
    this.restartTimers.set(config.accountId, timer);
  }
}
