// oxlint-disable effecttsgo/global-date -- callback throttling accepts an injected clock and falls back to wall time.
// oxlint-disable effecttsgo/global-random -- jitter spreads reconnect attempts without cryptographic intent.
// oxlint-disable effecttsgo/global-timers -- the long-connection protocol owns its unref'd ping, handshake and reconnect timers.
// Minimal Feishu/Lark WebSocket long-connection client (no self-hosted relay).
// Reference protocol model: Orca lark-ws-client.ts and @larksuiteoapi/node-sdk at commit fd496e64a (MIT).
import {
  applyLarkWsConfig,
  defaultLarkWsConfig,
  encodeLarkPingFrame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type LarkWsEventHandlers,
} from "./LarkPbbp2.ts";
import { pullLarkWsEndpoint } from "./LarkWsEndpoint.ts";

export type { LarkWsEventHandlers } from "./LarkPbbp2.ts";

export type LarkWsErrorInfo = {
  readonly code?: number;
  readonly authRejected: boolean;
};

export interface LarkSocketEvent {
  readonly data?: unknown;
}

export interface LarkWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: LarkSocketEvent) => void): void;
  removeEventListener(type: string, listener: (event: LarkSocketEvent) => void): void;
}

export type LarkWsClientOptions = {
  readonly appId: string;
  readonly appSecret: string;
  readonly domain: string;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly createSocket?: ((url: string) => LarkWebSocketLike) | undefined;
  readonly now?: (() => number) | undefined;
  readonly warn?: ((message: string, errorName: string) => void) | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly pingTimeoutSec?: number | undefined;
  readonly onReady?: (() => void) | undefined;
  readonly onReconnecting?: (() => void) | undefined;
  readonly onReconnected?: (() => void) | undefined;
  readonly onError?: ((error: Error, info: LarkWsErrorInfo) => void) | undefined;
};

type TimerKey = "ping" | "reconnect" | "liveness";

const WS_OPEN = 1;
const NOOP = (): void => undefined;

const defaultCreateSocket = (url: string): LarkWebSocketLike => {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  return socket as unknown as LarkWebSocketLike;
};

export class LarkWsClient {
  private readonly cfg = defaultLarkWsConfig();
  private readonly fragments: LarkFragmentMap = new Map();
  private readonly timers: Partial<Record<TimerKey, ReturnType<typeof setTimeout> | undefined>> =
    {};
  private readonly now: () => number;
  private readonly createSocket: (url: string) => LarkWebSocketLike;
  private readonly opts: LarkWsClientOptions;
  private handlers: LarkWsEventHandlers = {};
  private serviceId = 0;
  private socket: LarkWebSocketLike | null = null;
  private detachOwnListeners: (() => void) | null = null;
  private cancelPendingHandshake: (() => void) | null = null;
  private generation = 0;
  private closed = false;
  private hasEverConnected = false;
  private lastWarnAt = Number.NEGATIVE_INFINITY;

  constructor(opts: LarkWsClientOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.createSocket = opts.createSocket ?? defaultCreateSocket;
  }

  private warn(msg: string, err?: unknown): void {
    const now = this.now();
    if (now - this.lastWarnAt >= 30_000) {
      this.lastWarnAt = now;
      // Log the error name only so JSON.parse SyntaxError messages never leak payload snippets.
      this.opts.warn?.(msg, err instanceof Error ? err.name : "");
    }
  }

  private safeCall<T extends ReadonlyArray<unknown>>(
    fn: ((...args: T) => void) | undefined,
    ...args: T
  ): void {
    try {
      fn?.(...args);
    } catch (err) {
      this.warn("[lark-ws] lifecycle callback failed", err);
    }
  }

  start(handlers: LarkWsEventHandlers): void {
    this.closed = false;
    this.handlers = handlers;
    void this.connectLoop(++this.generation, true);
  }

  close(): void {
    this.closed = true;
    this.generation += 1;
    this.clearTimers();
    this.fragments.clear();
    this.cancelPendingHandshake?.();
    this.dropSocket();
  }

  private dropSocket(): void {
    this.detachOwnListeners?.();
    this.detachOwnListeners = null;
    if (this.socket) {
      this.terminateSafe(this.socket);
      this.socket = null;
    }
  }

  private terminateSafe(socket: LarkWebSocketLike): void {
    socket.addEventListener("error", NOOP);
    try {
      socket.close();
    } catch {
      // Best-effort close on a socket that may still be connecting.
    }
  }

  private armTimer(key: TimerKey, ms: number, fn: () => void): void {
    clearTimeout(this.timers[key]);
    const timer = setTimeout(() => {
      this.timers[key] = undefined;
      fn();
    }, ms);
    timer.unref?.();
    this.timers[key] = timer;
  }

  private clearTimers(): void {
    for (const timer of Object.values(this.timers)) {
      if (timer !== undefined) clearTimeout(timer);
    }
    this.timers.ping = undefined;
    this.timers.reconnect = undefined;
    this.timers.liveness = undefined;
  }

  private isActive(socket: LarkWebSocketLike, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket;
  }

  private openSocket(url: string, gen: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let socket: LarkWebSocketLike;
      try {
        socket = this.createSocket(url);
      } catch {
        resolve(false);
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        clearTimeout(timer);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("error", onFail);
        socket.removeEventListener("close", onFail);
      };
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.cancelPendingHandshake === onFail) {
          this.cancelPendingHandshake = null;
        }
        if (!ok) this.terminateSafe(socket);
        resolve(ok);
      };
      const onOpen = (): void => {
        if (this.closed || gen !== this.generation) {
          finish(false);
          return;
        }
        this.socket = socket;
        this.attachHandlers(socket, gen);
        this.pingLoop(socket, gen);
        finish(true);
      };
      const onFail = (): void => finish(false);
      this.cancelPendingHandshake = onFail;
      const handshakeTimeoutMs = this.opts.handshakeTimeoutMs ?? 0;
      if (handshakeTimeoutMs > 0) {
        timer = setTimeout(onFail, handshakeTimeoutMs);
        timer.unref?.();
      }
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onFail);
      socket.addEventListener("close", onFail);
    });
  }

  private async connectLoop(gen: number, isStart: boolean): Promise<void> {
    this.clearTimers();
    this.dropSocket();
    if (!isStart && this.hasEverConnected) {
      this.safeCall(this.opts.onReconnecting);
    }
    let maxRetries: number | null = isStart ? null : this.cfg.reconnectCount;
    for (let attempt = 0; !this.closed && gen === this.generation; attempt += 1) {
      if (!isStart || attempt > 0) {
        const delayMs =
          attempt === 0 || (isStart && attempt === 1)
            ? this.cfg.nonceMs * Math.random()
            : this.cfg.intervalMs;
        const keepGoing = await new Promise<boolean>((resolve) =>
          this.armTimer("reconnect", delayMs, () =>
            resolve(!this.closed && gen === this.generation),
          ),
        );
        if (!keepGoing) return;
      }
      const pull = await pullLarkWsEndpoint({
        domain: this.opts.domain,
        appId: this.opts.appId,
        appSecret: this.opts.appSecret,
        ...(this.opts.fetchImpl === undefined ? {} : { fetchImpl: this.opts.fetchImpl }),
      });
      if (this.closed || gen !== this.generation) return;
      if (!pull.ok && !pull.retryable) {
        this.hasEverConnected = false;
        this.safeCall(this.opts.onError, new Error(pull.error), {
          code: pull.code,
          authRejected: pull.authRejected,
        });
        return;
      }
      if (pull.ok) {
        this.serviceId = pull.serviceId;
        applyLarkWsConfig(this.cfg, pull.rawConfig);
        if (await this.openSocket(pull.url, gen)) {
          const wasConnected = this.hasEverConnected;
          this.hasEverConnected = true;
          this.safeCall(wasConnected ? this.opts.onReconnected : this.opts.onReady);
          return;
        }
      }
      if (this.closed || gen !== this.generation) return;
      maxRetries ??= this.cfg.reconnectCount;
      const retries = isStart ? attempt : attempt + 1;
      if (retries > 0 && maxRetries >= 0 && retries >= maxRetries) {
        this.safeCall(
          this.opts.onError,
          new Error(`WebSocket reconnect exhausted after ${retries} attempts`),
          { authRejected: false },
        );
        return;
      }
      if (isStart && attempt === 0) {
        this.safeCall(this.opts.onReconnecting);
      }
    }
  }

  private pingLoop(socket: LarkWebSocketLike, gen: number): void {
    if (!this.isActive(socket, gen)) return;
    if (socket.readyState === WS_OPEN) {
      socket.send(encodeLarkPingFrame(this.serviceId));
      const timeoutMs = (this.opts.pingTimeoutSec ?? 0) * 1000;
      // Keep the first unanswered ping's deadline so frequent pings cannot postpone liveness.
      if (timeoutMs > 0 && this.timers.liveness === undefined) {
        this.armTimer("liveness", timeoutMs, () => {
          if (!this.isActive(socket, gen)) return;
          this.fragments.clear();
          this.detachOwnListeners?.();
          this.detachOwnListeners = null;
          this.socket = null;
          this.terminateSafe(socket);
          void this.connectLoop(++this.generation, false);
        });
      }
    }
    this.armTimer("ping", this.cfg.pingMs, () => this.pingLoop(socket, gen));
  }

  private attachHandlers(socket: LarkWebSocketLike, gen: number): void {
    const onMessage = (event: LarkSocketEvent): void => {
      if (!this.isActive(socket, gen)) return;
      clearTimeout(this.timers.liveness);
      this.timers.liveness = undefined;
      void processLarkWsFrame(
        event.data as Buffer | ArrayBuffer | ArrayBufferView | Array<Buffer>,
        this.cfg,
        this.fragments,
        this.handlers,
        (message, error) => this.warn(message, error),
      )
        .then((ack) => {
          if (ack && this.isActive(socket, gen) && socket.readyState === WS_OPEN) {
            socket.send(ack);
          }
        })
        .catch((error: unknown) => this.warn("[lark-ws] failed to handle inbound frame", error));
    };
    const onClose = (): void => {
      if (!this.isActive(socket, gen)) return;
      this.fragments.clear();
      this.detachOwnListeners?.();
      this.detachOwnListeners = null;
      this.socket = null;
      void this.connectLoop(++this.generation, false);
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("error", NOOP);
    socket.addEventListener("close", onClose);
    this.detachOwnListeners = () => {
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("error", NOOP);
      socket.removeEventListener("close", onClose);
    };
  }
}
