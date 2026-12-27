/**
 * Slack Socket Mode lifecycle for one local connector account.
 *
 * ACKs an events_api envelope only after the host handler has durably accepted it; ignored
 * envelopes are ACKed immediately so Slack does not retry them. Reconnect delays/attempts are
 * bounded, and stop() cancels timers and closes the active socket.
 */
import * as DateTime from "effect/DateTime";

import { sanitizeExternalText } from "./LocalConnectorContracts.ts";
import {
  isSlackTransportError,
  normalizeSlackEnvelope,
  type SlackConnectorInboundEvent,
  type SlackConnectorTransport,
  type SlackNormalizationOptions,
  type SlackSocketConnection,
} from "./SlackConnectorAdapter.ts";

export interface SlackConnectorTimerHandle {
  readonly cancel: () => void;
}

export interface SlackConnectorLifecycleRuntime {
  readonly now: () => string;
  readonly random: () => number;
  readonly setTimeout: (
    callback: () => void | Promise<void>,
    delayMs: number,
  ) => SlackConnectorTimerHandle;
}

const defaultSlackLifecycleRuntime: SlackConnectorLifecycleRuntime = {
  now: () => DateTime.formatIso(DateTime.nowUnsafe()),
  // oxlint-disable-next-line effecttsgo/global-random -- reconnect jitter only; tests inject a deterministic runtime.
  random: () => Math.random(),
  setTimeout: (callback, delayMs) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- live Socket Mode reconnects use wall-clock timers outside an Effect runtime.
    const timer = setTimeout(() => {
      void callback();
    }, delayMs);
    return {
      cancel: () => clearTimeout(timer),
    };
  },
};

export type SlackConnectorLifecycleState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "stopped";

export interface SlackConnectorConnectionInfo {
  readonly appId?: string | undefined;
  readonly numConnections?: number | undefined;
  readonly approximateConnectionTimeSeconds?: number | undefined;
}

export interface SlackConnectorLifecycleStatus {
  readonly accountId: string;
  readonly platform: "slack";
  readonly state: SlackConnectorLifecycleState;
  readonly reconnectAttempts: number;
  readonly nextRetryDelayMs?: number | undefined;
  readonly lastConnectedAt?: string | undefined;
  readonly lastEventAt?: string | undefined;
  readonly lastError?: string | undefined;
  readonly lastDisconnectReason?: string | undefined;
  readonly connection?: SlackConnectorConnectionInfo | undefined;
}

export interface SlackConnectorLifecyclePort {
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly status: () => SlackConnectorLifecycleStatus;
}

export interface SlackConnectorReconnectOptions {
  readonly baseDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly jitterFactor?: number | undefined;
}

export interface SlackConnectorEventMeta {
  readonly envelopeId: string;
  readonly pairingCodeMatched: boolean;
}

export interface SlackConnectorSocketModeOptions {
  readonly accountId: string;
  readonly transport: SlackConnectorTransport;
  readonly normalization?: Omit<SlackNormalizationOptions, "accountId"> | undefined;
  /** Resolve only after the event is durably accepted; reject to withhold the envelope ACK. */
  readonly onEvent: (
    event: SlackConnectorInboundEvent,
    meta: SlackConnectorEventMeta,
  ) => Promise<unknown> | unknown;
  readonly reconnect?: SlackConnectorReconnectOptions | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly runtime?: SlackConnectorLifecycleRuntime | undefined;
  readonly onStatusChange?: ((status: SlackConnectorLifecycleStatus) => void) | undefined;
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
const DEFAULT_RECONNECT_MAX_ATTEMPTS = 8;
const DEFAULT_RECONNECT_JITTER_FACTOR = 0.2;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const STATUS_ERROR_LIMIT = 200;

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const asString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
};

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

const isValidSlackSocketUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    if (url.username.length > 0 || url.password.length > 0) return false;
    if (url.protocol === "wss:") return true;
    return url.protocol === "ws:" && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
};

const parseJsonRecord = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
};

const parsePositiveMs = (value: number | undefined, fallback: number): number => {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
};

class SlackConnectorSocketModeLifecycle implements SlackConnectorLifecyclePort {
  private readonly accountId: string;
  private readonly transport: SlackConnectorTransport;
  private readonly normalization: Omit<SlackNormalizationOptions, "accountId">;
  private readonly onEvent: SlackConnectorSocketModeOptions["onEvent"];
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly reconnectMaxAttempts: number;
  private readonly reconnectJitterFactor: number;
  private readonly handshakeTimeoutMs: number;
  private readonly runtime: SlackConnectorLifecycleRuntime;
  private readonly onStatusChange: SlackConnectorSocketModeOptions["onStatusChange"];

  private state: SlackConnectorLifecycleState = "idle";
  private started = false;
  private stopped = false;
  private socket: SlackSocketConnection | undefined;
  private socketGeneration = 0;
  private reconnectTimer: SlackConnectorTimerHandle | undefined;
  private handshakeTimer: SlackConnectorTimerHandle | undefined;
  private reconnectAttempts = 0;
  private nextRetryDelayMs: number | undefined;
  private lastConnectedAt: string | undefined;
  private lastEventAt: string | undefined;
  private lastError: string | undefined;
  private lastDisconnectReason: string | undefined;
  private connection: SlackConnectorConnectionInfo | undefined;

  constructor(options: SlackConnectorSocketModeOptions) {
    this.accountId = options.accountId.trim();
    if (this.accountId.length === 0) throw new Error("Slack connector accountId is required.");
    this.transport = options.transport;
    this.normalization = options.normalization ?? {};
    this.onEvent = options.onEvent;
    this.reconnectBaseDelayMs = parsePositiveMs(
      options.reconnect?.baseDelayMs,
      DEFAULT_RECONNECT_BASE_DELAY_MS,
    );
    this.reconnectMaxDelayMs = parsePositiveMs(
      options.reconnect?.maxDelayMs,
      DEFAULT_RECONNECT_MAX_DELAY_MS,
    );
    this.reconnectMaxAttempts = parsePositiveMs(
      options.reconnect?.maxAttempts,
      DEFAULT_RECONNECT_MAX_ATTEMPTS,
    );
    const jitter = options.reconnect?.jitterFactor;
    this.reconnectJitterFactor =
      jitter !== undefined && Number.isFinite(jitter)
        ? Math.min(1, Math.max(0, jitter))
        : DEFAULT_RECONNECT_JITTER_FACTOR;
    this.handshakeTimeoutMs = parsePositiveMs(
      options.handshakeTimeoutMs,
      DEFAULT_HANDSHAKE_TIMEOUT_MS,
    );
    this.runtime = options.runtime ?? defaultSlackLifecycleRuntime;
    this.onStatusChange = options.onStatusChange;
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    await this.connectOnce();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.clearReconnectTimer();
    this.clearHandshakeTimer();
    const socket = this.socket;
    this.socket = undefined;
    this.socketGeneration += 1;
    this.nextRetryDelayMs = undefined;
    this.state = "stopped";
    if (socket !== undefined) {
      try {
        socket.close(1000, "connector_stopped");
      } catch {
        // Already closed.
      }
    }
    this.notify();
  }

  status(): SlackConnectorLifecycleStatus {
    return {
      accountId: this.accountId,
      platform: "slack",
      state: this.state,
      reconnectAttempts: this.reconnectAttempts,
      ...(this.nextRetryDelayMs !== undefined ? { nextRetryDelayMs: this.nextRetryDelayMs } : {}),
      ...(this.lastConnectedAt !== undefined ? { lastConnectedAt: this.lastConnectedAt } : {}),
      ...(this.lastEventAt !== undefined ? { lastEventAt: this.lastEventAt } : {}),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
      ...(this.lastDisconnectReason !== undefined
        ? { lastDisconnectReason: this.lastDisconnectReason }
        : {}),
      ...(this.connection !== undefined ? { connection: { ...this.connection } } : {}),
    };
  }

  private notify(): void {
    if (this.onStatusChange === undefined) return;
    try {
      this.onStatusChange(this.status());
    } catch {
      // Status observers must not break connector lifecycle.
    }
  }

  private setState(state: SlackConnectorLifecycleState): void {
    this.state = state;
    this.notify();
  }

  private recordFailure(cause: unknown, fallback: string): void {
    if (isSlackTransportError(cause)) {
      const detail = sanitizeExternalText(cause.detail).slice(0, STATUS_ERROR_LIMIT).trim();
      this.lastError =
        detail.length === 0 ? `${cause.operation}_failed` : `${cause.operation}_failed: ${detail}`;
    } else {
      this.lastError = fallback;
    }
    this.notify();
  }

  private clearReconnectTimer(): void {
    const timer = this.reconnectTimer;
    this.reconnectTimer = undefined;
    timer?.cancel();
  }

  private clearHandshakeTimer(): void {
    const timer = this.handshakeTimer;
    this.handshakeTimer = undefined;
    timer?.cancel();
  }

  private isCurrent(generation: number): boolean {
    return !this.stopped && this.socket !== undefined && generation === this.socketGeneration;
  }

  private dropSocket(closeCode?: number, reason?: string): void {
    const socket = this.socket;
    this.socket = undefined;
    this.socketGeneration += 1;
    this.clearHandshakeTimer();
    if (socket !== undefined && closeCode !== undefined) {
      try {
        socket.close(closeCode, reason);
      } catch {
        // Already closed.
      }
    }
  }

  private armHandshakeTimer(generation: number): void {
    this.clearHandshakeTimer();
    if (this.handshakeTimeoutMs <= 0) return;
    this.handshakeTimer = this.runtime.setTimeout(() => {
      this.handshakeTimer = undefined;
      if (!this.isCurrent(generation) || this.state === "connected") return;
      this.lastError = "handshake_timeout";
      this.dropSocket(1000, "handshake_timeout");
      this.scheduleReconnect();
    }, this.handshakeTimeoutMs);
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.nextRetryDelayMs = undefined;
    this.setState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");
    try {
      const url = await this.transport.openSocketUrl();
      if (this.stopped) return;
      if (!isValidSlackSocketUrl(url)) {
        throw new Error("Slack returned an invalid Socket Mode URL.");
      }
      const socket = this.transport.connectSocket(url);
      if (this.stopped) {
        try {
          socket.close(1000, "connector_stopped");
        } catch {
          // Already closed.
        }
        return;
      }
      const generation = this.socketGeneration + 1;
      this.socketGeneration = generation;
      this.socket = socket;
      this.attachSocket(socket, generation);
      this.armHandshakeTimer(generation);
    } catch (cause) {
      if (this.stopped) return;
      this.recordFailure(cause, "connection_failed");
      this.scheduleReconnect();
    }
  }

  private attachSocket(socket: SlackSocketConnection, generation: number): void {
    socket.onOpen(() => {
      // Slack sends hello as the first message; connected state waits for it.
    });
    socket.onMessage((data) => {
      if (!this.isCurrent(generation)) return;
      this.handleRawMessage(data, socket, generation);
    });
    socket.onClose((_code, _reason) => {
      if (!this.isCurrent(generation)) return;
      this.dropSocket();
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    });
    socket.onError((error) => {
      if (!this.isCurrent(generation)) return;
      this.recordFailure(error, "socket_error");
      this.dropSocket(1000, "socket_error");
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return;
    if (this.reconnectAttempts >= this.reconnectMaxAttempts) {
      this.nextRetryDelayMs = undefined;
      this.setState("failed");
      return;
    }
    this.reconnectAttempts += 1;
    const raw = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * 2 ** (this.reconnectAttempts - 1),
    );
    const random = clamp01(this.runtime.random());
    const jittered =
      raw * (1 - this.reconnectJitterFactor + this.reconnectJitterFactor * 2 * random);
    const delay = Math.min(this.reconnectMaxDelayMs, Math.max(0, Math.round(jittered)));
    this.nextRetryDelayMs = delay;
    this.setState("reconnecting");
    this.reconnectTimer = this.runtime.setTimeout(() => {
      this.reconnectTimer = undefined;
      return this.connectOnce();
    }, delay);
  }

  private handleRawMessage(data: string, socket: SlackSocketConnection, generation: number): void {
    const root = parseJsonRecord(data);
    if (root === undefined) return;
    const type = asString(root.type);
    if (type === "hello") {
      this.handleHello(root, generation);
      return;
    }
    if (type === "disconnect") {
      this.handleDisconnect(root);
      return;
    }
    const envelopeId = asString(root.envelope_id);
    if (envelopeId === undefined || envelopeId.length === 0) return;
    if (type !== "events_api") {
      this.sendAck(socket, generation, envelopeId);
      return;
    }
    const normalized = normalizeSlackEnvelope(root, {
      ...this.normalization,
      accountId: this.accountId,
    });
    if (normalized === undefined || normalized.event === undefined) {
      this.sendAck(socket, generation, envelopeId);
      return;
    }
    void this.deliverEvent(
      normalized.event,
      normalized.pairingCodeMatched,
      socket,
      generation,
      envelopeId,
    );
  }

  private handleHello(root: Readonly<Record<string, unknown>>, generation: number): void {
    if (!this.isCurrent(generation)) return;
    this.clearHandshakeTimer();
    const connectionInfo = asRecord(root.connection_info);
    const debugInfo = asRecord(root.debug_info);
    const appId = asString(connectionInfo?.app_id);
    const numConnections = asNumber(root.num_connections);
    const approximateConnectionTimeSeconds = asNumber(debugInfo?.approximate_connection_time);
    this.connection = {
      ...(appId !== undefined && appId.length > 0 ? { appId } : {}),
      ...(numConnections !== undefined ? { numConnections } : {}),
      ...(approximateConnectionTimeSeconds !== undefined
        ? { approximateConnectionTimeSeconds }
        : {}),
    };
    this.reconnectAttempts = 0;
    this.nextRetryDelayMs = undefined;
    this.lastError = undefined;
    this.lastConnectedAt = this.runtime.now();
    this.setState("connected");
  }

  private handleDisconnect(root: Readonly<Record<string, unknown>>): void {
    const rawReason = asString(root.reason) ?? "unknown";
    const reason = sanitizeExternalText(rawReason).slice(0, 64);
    this.lastDisconnectReason = reason;
    if (reason === "warning") {
      this.notify();
      return;
    }
    this.dropSocket(1000, "slack_disconnect");
    this.scheduleReconnect();
  }

  private async deliverEvent(
    event: SlackConnectorInboundEvent,
    pairingCodeMatched: boolean,
    socket: SlackSocketConnection,
    generation: number,
    envelopeId: string,
  ): Promise<void> {
    if (!this.isCurrent(generation)) return;
    this.lastEventAt = this.runtime.now();
    this.notify();
    try {
      await this.onEvent(event, { envelopeId, pairingCodeMatched });
    } catch {
      this.lastError = "event_handler_failed";
      this.notify();
      return;
    }
    if (this.lastError === "event_handler_failed") {
      this.lastError = undefined;
      this.notify();
    }
    if (!this.isCurrent(generation) || this.socket !== socket) return;
    this.sendAck(socket, generation, envelopeId);
  }

  private sendAck(socket: SlackSocketConnection, generation: number, envelopeId: string): void {
    if (!this.isCurrent(generation) || this.socket !== socket) return;
    try {
      socket.send(JSON.stringify({ envelope_id: envelopeId }));
    } catch (cause) {
      this.recordFailure(cause, "ack_send_failed");
      this.dropSocket(1000, "ack_send_failed");
      this.scheduleReconnect();
    }
  }
}

export const createSlackConnectorSocketMode = (
  options: SlackConnectorSocketModeOptions,
): SlackConnectorLifecyclePort => new SlackConnectorSocketModeLifecycle(options);
