/**
 * Discord Gateway lifecycle for one local connector account.
 *
 * Implements Hello/heartbeat scheduling, Identify/Resume, invalid-session handling, close-code
 * classification, bounded reconnect backoff, and clean shutdown. Events are normalized through
 * DiscordConnectorAdapter before reaching the host handler.
 */
import * as DateTime from "effect/DateTime";

import {
  isDiscordTransportError,
  normalizeDiscordGatewayUrl,
  normalizeDiscordMessageCreate,
  DISCORD_CONNECTOR_INTENTS,
  type DiscordConnectorInboundEvent,
  type DiscordConnectorTransport,
  type DiscordNormalizationOptions,
  type DiscordSocketConnection,
} from "./DiscordConnectorAdapter.ts";

export interface DiscordConnectorTimerHandle {
  readonly cancel: () => void;
}

export interface DiscordConnectorLifecycleRuntime {
  readonly now: () => string;
  readonly random: () => number;
  readonly setTimeout: (
    callback: () => void | Promise<void>,
    delayMs: number,
  ) => DiscordConnectorTimerHandle;
}

const defaultDiscordLifecycleRuntime: DiscordConnectorLifecycleRuntime = {
  now: () => DateTime.formatIso(DateTime.nowUnsafe()),
  // oxlint-disable-next-line effecttsgo/global-random -- reconnect jitter only; tests inject a deterministic runtime.
  random: () => Math.random(),
  setTimeout: (callback, delayMs) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- live Gateway sockets use wall-clock timers outside an Effect runtime.
    const timer = setTimeout(() => {
      void callback();
    }, delayMs);
    return {
      cancel: () => clearTimeout(timer),
    };
  },
};

export type DiscordConnectorLifecycleState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "stopped";

export interface DiscordConnectorLifecycleStatus {
  readonly accountId: string;
  readonly platform: "discord";
  readonly state: DiscordConnectorLifecycleState;
  readonly reconnectAttempts: number;
  readonly nextRetryDelayMs?: number | undefined;
  readonly hasSession: boolean;
  readonly resumeAvailable: boolean;
  readonly botUserId?: string | undefined;
  readonly lastConnectedAt?: string | undefined;
  readonly lastEventAt?: string | undefined;
  readonly lastError?: string | undefined;
}

export interface DiscordConnectorLifecyclePort {
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly status: () => DiscordConnectorLifecycleStatus;
}

export interface DiscordConnectorReconnectOptions {
  readonly baseDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly jitterFactor?: number | undefined;
}

export interface DiscordConnectorEventMeta {
  readonly pairingCodeMatched: boolean;
}

export interface DiscordConnectorGatewayOptions {
  readonly accountId: string;
  readonly transport: DiscordConnectorTransport;
  readonly normalization?: Omit<DiscordNormalizationOptions, "accountId"> | undefined;
  /** Resolve only after the event is durably accepted by the host. */
  readonly onEvent: (
    event: DiscordConnectorInboundEvent,
    meta: DiscordConnectorEventMeta,
  ) => Promise<unknown> | unknown;
  readonly intents?: number | undefined;
  readonly reconnect?: DiscordConnectorReconnectOptions | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly runtime?: DiscordConnectorLifecycleRuntime | undefined;
  readonly onStatusChange?: ((status: DiscordConnectorLifecycleStatus) => void) | undefined;
}

export type DiscordCloseDisposition = "terminal" | "reconnect_identify" | "reconnect_resume";

const TERMINAL_DISCORD_CLOSE_CODES: ReadonlySet<number> = new Set([
  4004, 4010, 4011, 4012, 4013, 4014,
]);
const IDENTIFY_DISCORD_CLOSE_CODES: ReadonlySet<number> = new Set([1000, 1001, 4003, 4007, 4009]);

export const classifyDiscordCloseCode = (code: number): DiscordCloseDisposition => {
  if (TERMINAL_DISCORD_CLOSE_CODES.has(code)) return "terminal";
  if (IDENTIFY_DISCORD_CLOSE_CODES.has(code)) return "reconnect_identify";
  return "reconnect_resume";
};

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
const DEFAULT_RECONNECT_MAX_ATTEMPTS = 8;
const DEFAULT_RECONNECT_JITTER_FACTOR = 0.2;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const INVALID_SESSION_MIN_DELAY_MS = 1_000;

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

const parseNonNegativeMs = (value: number | undefined, fallback: number): number => {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
};

const parseJsonRecord = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
};

class DiscordConnectorGatewayLifecycle implements DiscordConnectorLifecyclePort {
  private readonly accountId: string;
  private readonly transport: DiscordConnectorTransport;
  private readonly normalization: Omit<DiscordNormalizationOptions, "accountId">;
  private readonly onEvent: DiscordConnectorGatewayOptions["onEvent"];
  private readonly intents: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly reconnectMaxAttempts: number;
  private readonly reconnectJitterFactor: number;
  private readonly handshakeTimeoutMs: number;
  private readonly runtime: DiscordConnectorLifecycleRuntime;
  private readonly onStatusChange: DiscordConnectorGatewayOptions["onStatusChange"];

  private state: DiscordConnectorLifecycleState = "idle";
  private started = false;
  private stopped = false;
  private socket: DiscordSocketConnection | undefined;
  private socketGeneration = 0;
  private connectionMode: "identify" | "resume" | undefined;
  private reconnectTimer: DiscordConnectorTimerHandle | undefined;
  private handshakeTimer: DiscordConnectorTimerHandle | undefined;
  private heartbeatTimer: DiscordConnectorTimerHandle | undefined;
  private reconnectAttempts = 0;
  private nextRetryDelayMs: number | undefined;
  private gatewayUrl: string | undefined;
  private resumeGatewayUrl: string | undefined;
  private sessionId: string | undefined;
  private lastSequence: number | null = null;
  private heartbeatIntervalMs: number | undefined;
  private awaitingHeartbeatAck = false;
  private botUserId: string | undefined;
  private lastConnectedAt: string | undefined;
  private lastEventAt: string | undefined;
  private lastError: string | undefined;

  constructor(options: DiscordConnectorGatewayOptions) {
    this.accountId = options.accountId.trim();
    if (this.accountId.length === 0) throw new Error("Discord connector accountId is required.");
    this.transport = options.transport;
    this.normalization = options.normalization ?? {};
    this.onEvent = options.onEvent;
    this.intents =
      options.intents !== undefined && Number.isFinite(options.intents)
        ? options.intents
        : DISCORD_CONNECTOR_INTENTS;
    this.reconnectBaseDelayMs = parseNonNegativeMs(
      options.reconnect?.baseDelayMs,
      DEFAULT_RECONNECT_BASE_DELAY_MS,
    );
    this.reconnectMaxDelayMs = parseNonNegativeMs(
      options.reconnect?.maxDelayMs,
      DEFAULT_RECONNECT_MAX_DELAY_MS,
    );
    this.reconnectMaxAttempts = parseNonNegativeMs(
      options.reconnect?.maxAttempts,
      DEFAULT_RECONNECT_MAX_ATTEMPTS,
    );
    const jitter = options.reconnect?.jitterFactor;
    this.reconnectJitterFactor =
      jitter !== undefined && Number.isFinite(jitter)
        ? Math.min(1, Math.max(0, jitter))
        : DEFAULT_RECONNECT_JITTER_FACTOR;
    this.handshakeTimeoutMs = parseNonNegativeMs(
      options.handshakeTimeoutMs,
      DEFAULT_HANDSHAKE_TIMEOUT_MS,
    );
    this.runtime = options.runtime ?? defaultDiscordLifecycleRuntime;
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
    this.clearHeartbeatTimer();
    const socket = this.socket;
    this.socket = undefined;
    this.socketGeneration += 1;
    this.connectionMode = undefined;
    this.heartbeatIntervalMs = undefined;
    this.awaitingHeartbeatAck = false;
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

  status(): DiscordConnectorLifecycleStatus {
    return {
      accountId: this.accountId,
      platform: "discord",
      state: this.state,
      reconnectAttempts: this.reconnectAttempts,
      ...(this.nextRetryDelayMs !== undefined ? { nextRetryDelayMs: this.nextRetryDelayMs } : {}),
      hasSession: this.sessionId !== undefined,
      resumeAvailable: this.canResume(),
      ...(this.botUserId !== undefined ? { botUserId: this.botUserId } : {}),
      ...(this.lastConnectedAt !== undefined ? { lastConnectedAt: this.lastConnectedAt } : {}),
      ...(this.lastEventAt !== undefined ? { lastEventAt: this.lastEventAt } : {}),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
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

  private setState(state: DiscordConnectorLifecycleState): void {
    this.state = state;
    this.notify();
  }

  private recordFailure(cause: unknown, fallback: string): void {
    if (isDiscordTransportError(cause)) {
      const detail = cause.detail
        .replace(/[\u0000-\u001F\u007F]/gu, "")
        .slice(0, 200)
        .trim();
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

  private clearHeartbeatTimer(): void {
    const timer = this.heartbeatTimer;
    this.heartbeatTimer = undefined;
    timer?.cancel();
  }

  private canResume(): boolean {
    return (
      this.sessionId !== undefined &&
      this.resumeGatewayUrl !== undefined &&
      this.lastSequence !== null
    );
  }

  private clearSession(): void {
    this.sessionId = undefined;
    this.resumeGatewayUrl = undefined;
    this.lastSequence = null;
  }

  private isCurrent(generation: number): boolean {
    return !this.stopped && this.socket !== undefined && generation === this.socketGeneration;
  }

  private dropSocket(closeCode?: number, reason?: string): void {
    const socket = this.socket;
    this.socket = undefined;
    this.socketGeneration += 1;
    this.connectionMode = undefined;
    this.clearHandshakeTimer();
    this.clearHeartbeatTimer();
    this.heartbeatIntervalMs = undefined;
    this.awaitingHeartbeatAck = false;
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
      this.dropSocket(4000, "handshake_timeout");
      this.scheduleReconnect();
    }, this.handshakeTimeoutMs);
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.nextRetryDelayMs = undefined;
    this.setState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");
    try {
      const resuming = this.canResume();
      let baseUrl: string;
      if (resuming) {
        baseUrl = this.resumeGatewayUrl!;
      } else {
        if (this.gatewayUrl === undefined) {
          const info = await this.transport.getGateway();
          if (this.stopped) return;
          this.gatewayUrl = normalizeDiscordGatewayUrl(info.url);
        }
        baseUrl = this.gatewayUrl;
      }
      if (this.stopped) return;
      const url = normalizeDiscordGatewayUrl(baseUrl);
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
      this.connectionMode = resuming ? "resume" : "identify";
      this.heartbeatIntervalMs = undefined;
      this.awaitingHeartbeatAck = false;
      this.attachSocket(socket, generation);
      this.armHandshakeTimer(generation);
    } catch (cause) {
      if (this.stopped) return;
      this.recordFailure(cause, "connection_failed");
      this.scheduleReconnect();
    }
  }

  private attachSocket(socket: DiscordSocketConnection, generation: number): void {
    socket.onOpen(() => {
      // The Gateway sends Hello immediately after the socket opens.
    });
    socket.onMessage((data) => {
      if (!this.isCurrent(generation)) return;
      this.handleRawMessage(data, generation);
    });
    socket.onClose((code, _reason) => {
      if (!this.isCurrent(generation)) return;
      this.dropSocket();
      this.handleSocketClosed(code);
    });
    socket.onError((error) => {
      if (!this.isCurrent(generation)) return;
      this.recordFailure(error, "socket_error");
      this.dropSocket(4000, "socket_error");
      this.scheduleReconnect();
    });
  }

  private handleSocketClosed(code: number): void {
    if (this.stopped) return;
    const disposition = classifyDiscordCloseCode(code);
    if (disposition === "terminal") {
      this.clearSession();
      this.lastError = `gateway_closed_${code}`;
      this.setState("failed");
      return;
    }
    if (disposition === "reconnect_identify") {
      this.clearSession();
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(minDelayMs = 0): void {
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
    const delay = Math.min(this.reconnectMaxDelayMs, Math.max(0, minDelayMs, Math.round(jittered)));
    this.nextRetryDelayMs = delay;
    this.setState("reconnecting");
    this.reconnectTimer = this.runtime.setTimeout(() => {
      this.reconnectTimer = undefined;
      return this.connectOnce();
    }, delay);
  }

  private handleRawMessage(data: string, generation: number): void {
    const root = parseJsonRecord(data);
    if (root === undefined) return;
    const op = asNumber(root.op);
    if (op === undefined) return;
    if (op === 10) {
      this.handleHello(root, generation);
      return;
    }
    if (op === 11) {
      this.awaitingHeartbeatAck = false;
      return;
    }
    if (op === 1) {
      this.sendHeartbeat();
      return;
    }
    if (op === 7) {
      this.lastError = "reconnect_requested";
      this.dropSocket(4000, "reconnect_requested");
      this.scheduleReconnect();
      return;
    }
    if (op === 9) {
      const resumable = root.d === true;
      this.lastError = resumable ? "invalid_session_resumable" : "invalid_session";
      if (!resumable) this.clearSession();
      this.dropSocket(4000, "invalid_session");
      this.scheduleReconnect(INVALID_SESSION_MIN_DELAY_MS);
      return;
    }
    if (op !== 0) return;
    const seq = asNumber(root.s);
    if (seq !== undefined) this.lastSequence = seq;
    const eventName = asString(root.t);
    if (eventName === "READY") {
      this.handleReady(root.d, generation);
    } else if (eventName === "RESUMED") {
      if (this.isCurrent(generation)) this.markConnected();
    } else if (eventName === "MESSAGE_CREATE") {
      void this.handleMessageCreate(root.d, generation);
    }
  }

  private handleHello(root: Readonly<Record<string, unknown>>, generation: number): void {
    if (!this.isCurrent(generation)) return;
    const data = asRecord(root.d);
    const interval = asNumber(data?.heartbeat_interval);
    if (interval === undefined || interval <= 0) {
      this.lastError = "invalid_heartbeat_interval";
      this.dropSocket(4000, "invalid_heartbeat_interval");
      this.scheduleReconnect();
      return;
    }
    this.heartbeatIntervalMs = interval;
    this.awaitingHeartbeatAck = false;
    const jitter = clamp01(this.runtime.random());
    this.scheduleHeartbeat(interval * jitter);
    if (this.connectionMode === "resume" && this.canResume() && this.sessionId !== undefined) {
      this.sendPayload({
        op: 6,
        d: this.transport.resumeData(this.sessionId, this.lastSequence),
      });
      return;
    }
    this.connectionMode = "identify";
    this.sendPayload({ op: 2, d: this.transport.identifyData(this.intents) });
  }

  private handleReady(rawData: unknown, generation: number): void {
    if (!this.isCurrent(generation)) return;
    const data = asRecord(rawData);
    const sessionId = asString(data?.session_id)?.trim();
    const rawResumeUrl = asString(data?.resume_gateway_url)?.trim();
    const user = asRecord(data?.user);
    const botUserId = asString(user?.id)?.trim();
    if (sessionId !== undefined && sessionId.length > 0) this.sessionId = sessionId;
    if (rawResumeUrl !== undefined && rawResumeUrl.length > 0) {
      try {
        this.resumeGatewayUrl = normalizeDiscordGatewayUrl(rawResumeUrl);
      } catch {
        this.resumeGatewayUrl = undefined;
      }
    }
    if (botUserId !== undefined && botUserId.length > 0) this.botUserId = botUserId;
    this.markConnected();
  }

  private markConnected(): void {
    this.clearHandshakeTimer();
    this.reconnectAttempts = 0;
    this.nextRetryDelayMs = undefined;
    this.lastError = undefined;
    this.lastConnectedAt = this.runtime.now();
    this.setState("connected");
  }

  private async handleMessageCreate(rawData: unknown, generation: number): Promise<void> {
    if (!this.isCurrent(generation)) return;
    const normalized = normalizeDiscordMessageCreate(rawData, {
      ...this.normalization,
      accountId: this.accountId,
      ...(this.botUserId !== undefined ? { botUserId: this.botUserId } : {}),
    });
    if (normalized === undefined || normalized.event === undefined) return;
    this.lastEventAt = this.runtime.now();
    this.notify();
    try {
      await this.onEvent(normalized.event, {
        pairingCodeMatched: normalized.pairingCodeMatched,
      });
      if (this.lastError === "event_handler_failed") {
        this.lastError = undefined;
        this.notify();
      }
    } catch {
      this.lastError = "event_handler_failed";
      this.notify();
    }
  }

  private sendPayload(payload: unknown): boolean {
    if (this.stopped || this.socket === undefined) return false;
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch (cause) {
      this.recordFailure(cause, "send_failed");
      this.dropSocket(4000, "send_failed");
      this.scheduleReconnect();
      return false;
    }
  }

  private sendHeartbeat(): void {
    if (this.stopped || this.socket === undefined) return;
    this.awaitingHeartbeatAck = true;
    this.sendPayload({ op: 1, d: this.lastSequence });
  }

  private scheduleHeartbeat(delayMs: number): void {
    this.clearHeartbeatTimer();
    if (this.stopped) return;
    this.heartbeatTimer = this.runtime.setTimeout(
      () => {
        this.heartbeatTimer = undefined;
        this.onHeartbeatTimer();
      },
      Math.max(0, Math.round(delayMs)),
    );
  }

  private onHeartbeatTimer(): void {
    if (this.stopped || this.socket === undefined || this.heartbeatIntervalMs === undefined) {
      return;
    }
    if (this.awaitingHeartbeatAck) {
      this.lastError = "heartbeat_ack_timeout";
      this.dropSocket(4000, "heartbeat_ack_timeout");
      this.scheduleReconnect();
      return;
    }
    this.sendHeartbeat();
    if (this.socket !== undefined && this.heartbeatIntervalMs !== undefined) {
      this.scheduleHeartbeat(this.heartbeatIntervalMs);
    }
  }
}

export const createDiscordConnectorGateway = (
  options: DiscordConnectorGatewayOptions,
): DiscordConnectorLifecyclePort => new DiscordConnectorGatewayLifecycle(options);
