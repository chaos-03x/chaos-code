import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botMcp";
import type {
  BotConnectorsLarkCancelQrInput,
  BotConnectorsLarkCancelQrResult,
  BotConnectorsLarkPollQrInput,
  BotConnectorsLarkPollQrResult,
  BotConnectorsLarkStartQrInput,
  BotConnectorsLarkStartQrResult,
} from "@t3tools/contracts/rpc";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createLarkQrSetupController,
  formatLarkQrCountdown,
  isOfficialLarkQrUrl,
  LARK_QR_MAX_POLL_FAILURES,
  larkQrAccountLabel,
  larkQrAccountOrganization,
  type LarkQrAccountResolved,
  type LarkQrAccountView,
  type LarkQrResult,
  type LarkQrScheduler,
  type LarkQrSetupSnapshot,
} from "./larkQrSetup.ts";

const BOT_ID = BotId.make("bot-1");
const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const START_TIME = 1_700_000_000_000;

const FEISHU_START: BotConnectorsLarkStartQrResult = {
  sessionId: "session-feishu-1",
  verificationUriComplete:
    "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD-EFGH&from=sdk",
  intervalSec: 5,
  expiresAt: START_TIME + 60_000,
  expiresInSec: 60,
  region: "feishu",
};

const LARK_START: BotConnectorsLarkStartQrResult = {
  sessionId: "session-lark-1",
  verificationUriComplete: "https://open.larksuite.com/page/launcher?user_code=LARK-1234",
  intervalSec: 4,
  expiresAt: START_TIME + 60_000,
  expiresInSec: 60,
  region: "lark",
};

function accountFixture(overrides: Partial<LarkQrAccountView> = {}): LarkQrAccountView {
  return {
    accountId: "lark-acct-1",
    botId: BOT_ID,
    platform: "lark",
    externalAccountId: "cli_lark_1",
    displayName: "Support Bot",
    status: "paired",
    config: {},
    lark: {
      region: "feishu",
      connectionMode: "long_connection",
      wsState: "connected",
      botName: "Support Bot",
      tenantName: "Acme",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    revokedAt: null,
    ...overrides,
  };
}

const ok = <T>(value: T): LarkQrResult<T> => ({ ok: true, value });

type PollHandler = (
  input: BotConnectorsLarkPollQrInput,
) => Promise<LarkQrResult<BotConnectorsLarkPollQrResult>>;

function setup(
  overrides: {
    readonly initialRegion?: "feishu" | "lark";
    readonly start?: (
      input: BotConnectorsLarkStartQrInput,
    ) => Promise<LarkQrResult<BotConnectorsLarkStartQrResult>>;
    readonly poll?: PollHandler;
    readonly cancel?: (
      input: BotConnectorsLarkCancelQrInput,
    ) => Promise<LarkQrResult<BotConnectorsLarkCancelQrResult>>;
    readonly onAccountResolved?: LarkQrAccountResolved;
  } = {},
) {
  let nowMs = START_TIME;
  let nextTimerId = 1;
  const timers = new Map<number, { readonly at: number; readonly callback: () => void }>();
  const scheduler: LarkQrScheduler = {
    setTimeout: (callback, delayMs) => {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { at: nowMs + delayMs, callback });
      return id;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
  };
  const advance = (ms: number): void => {
    const target = nowMs + ms;
    for (;;) {
      let nextId: number | null = null;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of timers) {
        if (
          timer.at <= target &&
          (nextId === null || timer.at < nextAt || (timer.at === nextAt && id < nextId))
        ) {
          nextId = id;
          nextAt = timer.at;
        }
      }
      if (nextId === null) break;
      const timer = timers.get(nextId);
      timers.delete(nextId);
      if (timer === undefined) continue;
      nowMs = timer.at;
      timer.callback();
    }
    nowMs = target;
  };
  const starts: Array<BotConnectorsLarkStartQrInput> = [];
  const polls: Array<BotConnectorsLarkPollQrInput> = [];
  const cancels: Array<BotConnectorsLarkCancelQrInput> = [];
  const startHandler =
    overrides.start ??
    (async () => ok(overrides.initialRegion === "lark" ? LARK_START : FEISHU_START));
  const pollHandler: PollHandler =
    overrides.poll ?? (async () => ok({ status: "pending", region: "feishu", nextIntervalSec: 5 }));
  const cancelHandler = overrides.cancel ?? (async () => ok({ cancelled: true }));
  const controller = createLarkQrSetupController({
    botId: BOT_ID,
    environmentId: ENVIRONMENT_ID,
    ...(overrides.initialRegion === undefined ? {} : { initialRegion: overrides.initialRegion }),
    botName: " Alpha ",
    startQr: (input) => {
      starts.push(input);
      return startHandler(input);
    },
    pollQr: (input) => {
      polls.push(input);
      return pollHandler(input);
    },
    cancelQr: (input) => {
      cancels.push(input);
      return cancelHandler(input);
    },
    ...(overrides.onAccountResolved === undefined
      ? {}
      : { onAccountResolved: overrides.onAccountResolved }),
    now: () => nowMs,
    scheduler,
  });
  return { controller, advance, starts, polls, cancels, nowMs: () => nowMs };
}

const drain = async (): Promise<void> => {
  for (let hop = 0; hop < 16; hop += 1) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function snapshotOf(controller: ReturnType<typeof setup>["controller"]): LarkQrSetupSnapshot {
  return controller.getSnapshot();
}

describe("Lark QR setup logic", () => {
  it("accepts only official HTTPS links for the selected Feishu or Lark region", () => {
    const valid = [
      "https://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD",
      "https://open.feishu.cn/page/launcher?user_code=ABCD",
    ] as const;
    const validLark = [
      "https://accounts.larksuite.com/qr/dev_l2f",
      "https://open.larksuite.com/page/launcher?user_code=ABCD",
    ] as const;
    for (const url of valid) expect(isOfficialLarkQrUrl(url, "feishu")).toBe(true);
    for (const url of validLark) expect(isOfficialLarkQrUrl(url, "lark")).toBe(true);

    const invalid = [
      "http://accounts.feishu.cn/oauth/v1/app/registration?user_code=ABCD",
      "javascript:alert(1)",
      "data:text/plain,hello",
      "https://accounts.larksuite.com/qr/dev_l2f",
      "https://accounts.feishu.cn.evil.example/qr",
      "https://accounts.feishu.cn@evil.example/qr",
      "https://accounts.feishu.cn:8443/qr",
      "https://user:pass@accounts.feishu.cn/qr",
      "not a url",
    ] as const;
    for (const url of invalid) expect(isOfficialLarkQrUrl(url, "feishu")).toBe(false);
    expect(isOfficialLarkQrUrl(valid[0], "lark")).toBe(false);
    expect(isOfficialLarkQrUrl(validLark[0], "feishu")).toBe(false);
  });

  it("formats countdown values and account labels", () => {
    expect(formatLarkQrCountdown(0)).toBe("0:00");
    expect(formatLarkQrCountdown(5)).toBe("0:05");
    expect(formatLarkQrCountdown(65)).toBe("1:05");
    expect(formatLarkQrCountdown(600)).toBe("10:00");
    const account = accountFixture({ displayName: "  " });
    expect(larkQrAccountLabel(account)).toBe("Support Bot");
    expect(larkQrAccountOrganization(account)).toBe("Acme");
    expect(
      larkQrAccountLabel(
        accountFixture({
          displayName: null,
          lark: {
            region: "lark",
            connectionMode: "long_connection",
            wsState: "connected",
            botName: " ",
          },
        }),
      ),
    ).toBe("cli_lark_1");
  });

  it("starts with metadata only, validates the server link, and honors nextIntervalSec backoff", async () => {
    const intervals: Array<number | null> = [];
    const { controller, advance, starts, polls, cancels, nowMs } = setup({
      poll: async () => ok({ status: "pending", region: "feishu", nextIntervalSec: 8 }),
    });
    controller.subscribe(() => {
      intervals.push(snapshotOf(controller).intervalSec);
    });
    await controller.start("feishu");

    expect(starts).toEqual([{ botId: BOT_ID, region: "feishu", botName: "Alpha" }]);
    expect(starts[0]).not.toHaveProperty("credentials");
    expect(starts[0]).not.toHaveProperty("appSecret");
    expect(starts[0]).not.toHaveProperty("verificationToken");
    expect(starts[0]).not.toHaveProperty("botToken");
    const waiting = snapshotOf(controller);
    expect(waiting).toMatchObject({
      phase: "waiting",
      region: "feishu",
      qrUrl: FEISHU_START.verificationUriComplete,
      remainingSec: 60,
      intervalSec: 5,
      pollFailures: 0,
      scopeKey: `${String(BOT_ID)}:${String(ENVIRONMENT_ID)}`,
    });

    advance(4_999);
    expect(polls).toEqual([]);
    advance(1);
    await drain();
    expect(polls).toEqual([{ sessionId: FEISHU_START.sessionId }]);
    expect(snapshotOf(controller).intervalSec).toBe(8);
    expect(snapshotOf(controller).remainingSec).toBe(55);
    expect(intervals).toContain(8);

    advance(7_999);
    expect(polls).toHaveLength(1);
    advance(1);
    await drain();
    expect(polls).toHaveLength(2);
    expect(cancels).toEqual([]);
    expect(nowMs()).toBe(START_TIME + 13_000);
  });

  it("continues polling at the server interval across a domain switch and settles connected", async () => {
    const account = accountFixture({
      lark: {
        region: "lark",
        connectionMode: "long_connection",
        wsState: "connected",
        botName: "Support Bot",
      },
    });
    const onAccountResolved = vi.fn();
    let pollIndex = 0;
    const { controller, advance, polls, cancels } = setup({
      initialRegion: "lark",
      onAccountResolved,
      poll: async () => {
        pollIndex += 1;
        if (pollIndex === 1) {
          return ok({ status: "domain_switched", region: "feishu", nextIntervalSec: 3 });
        }
        return ok({ status: "connected", account });
      },
    });
    controller.subscribe(() => undefined);
    await controller.start("lark");
    expect(snapshotOf(controller).region).toBe("lark");
    expect(snapshotOf(controller).qrUrl).toBe(LARK_START.verificationUriComplete);

    advance(4_000);
    await drain();
    expect(polls).toHaveLength(1);
    const switched = snapshotOf(controller);
    expect(switched.phase).toBe("waiting");
    expect(switched.region).toBe("feishu");
    expect(switched.domainSwitched).toBe(true);
    expect(switched.qrUrl).toBe(LARK_START.verificationUriComplete);
    expect(switched.intervalSec).toBe(3);

    advance(2_999);
    expect(polls).toHaveLength(1);
    advance(1);
    await drain();
    expect(polls).toHaveLength(2);
    const connected = snapshotOf(controller);
    expect(connected.phase).toBe("connected");
    expect(connected.region).toBe("lark");
    expect(connected.qrUrl).toBeNull();
    expect(connected.account).toEqual(account);
    expect(connected.intervalSec).toBeNull();
    expect(onAccountResolved).toHaveBeenCalledTimes(1);
    expect(onAccountResolved).toHaveBeenCalledWith(account, "connected");

    advance(20_000);
    await drain();
    expect(polls).toHaveLength(2);
    expect(cancels).toEqual([]);
    controller.stop();
    expect(cancels).toEqual([]);
  });

  it("distinguishes pending enable and pending admin results from connected", async () => {
    const pendingEnableAccount = accountFixture({
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "disconnected",
        appEnabled: false,
        groupMsgStatus: "pending_admin",
      },
    });
    const pendingAdminAccount = accountFixture({
      lark: {
        region: "feishu",
        connectionMode: "long_connection",
        wsState: "failed",
        wsFailureReason: "auth_error",
        appEnabled: true,
        groupMsgStatus: "pending_admin",
      },
    });
    const pendingEnable = setup({
      poll: async () => ok({ status: "pending_enable", account: pendingEnableAccount }),
    });
    await pendingEnable.controller.start("feishu");
    pendingEnable.advance(5_000);
    await drain();
    expect(snapshotOf(pendingEnable.controller)).toMatchObject({
      phase: "pending_enable",
      account: pendingEnableAccount,
      qrUrl: null,
      intervalSec: null,
    });
    expect(pendingEnable.cancels).toEqual([]);

    const pendingAdmin = setup({
      poll: async () => ok({ status: "pending_admin", account: pendingAdminAccount }),
    });
    await pendingAdmin.controller.start("feishu");
    pendingAdmin.advance(5_000);
    await drain();
    expect(snapshotOf(pendingAdmin.controller)).toMatchObject({
      phase: "pending_admin",
      account: pendingAdminAccount,
      qrUrl: null,
      intervalSec: null,
    });
    expect(pendingAdmin.cancels).toEqual([]);
  });

  it("expires on the server deadline, stops polling, and ignores later poll results", async () => {
    const onAccountResolved = vi.fn();
    const { controller, advance, polls, cancels } = setup({
      onAccountResolved,
      start: async () =>
        ok({
          ...FEISHU_START,
          expiresInSec: 10,
          expiresAt: START_TIME + 10_000,
        }),
      poll: async () => ok({ status: "pending", region: "feishu", nextIntervalSec: 5 }),
    });
    controller.subscribe(() => undefined);
    await controller.start("feishu");
    advance(5_000);
    await drain();
    expect(polls).toHaveLength(1);
    expect(snapshotOf(controller).remainingSec).toBe(5);

    advance(5_000);
    await drain();
    expect(snapshotOf(controller)).toMatchObject({
      phase: "expired",
      qrUrl: null,
      remainingSec: 0,
      intervalSec: null,
    });
    advance(20_000);
    await drain();
    expect(polls).toHaveLength(1);
    expect(cancels).toEqual([]);
    controller.cancel();
    expect(cancels).toEqual([]);
  });

  it("treats server expired, denied, and error answers as terminal without cancelling again", async () => {
    for (const response of [
      { status: "expired" },
      { status: "denied", message: "access_denied" },
      { status: "error", error: "registration_failed", message: "provider refused" },
    ] as const) {
      const { controller, advance, polls, cancels } = setup({
        poll: async () => ok(response),
      });
      await controller.start("feishu");
      advance(5_000);
      await drain();
      const snapshot = snapshotOf(controller);
      expect(polls).toHaveLength(1);
      expect(snapshot.qrUrl).toBeNull();
      expect(snapshot.intervalSec).toBeNull();
      if (response.status === "expired") {
        expect(snapshot.phase).toBe("expired");
      } else if (response.status === "denied") {
        expect(snapshot).toMatchObject({
          phase: "denied",
          errorCode: "denied",
          errorMessage: "access_denied",
        });
      } else {
        expect(snapshot).toMatchObject({
          phase: "error",
          errorCode: "registration_failed",
          errorMessage: "provider refused",
        });
      }
      advance(30_000);
      await drain();
      expect(polls).toHaveLength(1);
      expect(cancels).toEqual([]);
    }
  });

  it("backs off failed polls exponentially and cancels the server session after three failures", async () => {
    const failure = {
      ok: false as const,
      error: { message: "network offline" },
    };
    const { controller, advance, polls, cancels } = setup({
      poll: async () => failure,
    });
    controller.subscribe(() => undefined);
    await controller.start("feishu");
    expect(LARK_QR_MAX_POLL_FAILURES).toBe(3);

    advance(5_000);
    await drain();
    expect(polls).toHaveLength(1);
    expect(snapshotOf(controller)).toMatchObject({
      phase: "waiting",
      pollFailures: 1,
      lastPollError: "network offline",
    });
    // Base interval 5s doubled after the first failure.
    advance(9_999);
    expect(polls).toHaveLength(1);
    advance(1);
    await drain();
    expect(polls).toHaveLength(2);
    expect(snapshotOf(controller).pollFailures).toBe(2);
    // Second failure waits 4x (20s) before the final attempt.
    advance(19_999);
    expect(polls).toHaveLength(2);
    advance(1);
    await drain();
    expect(polls).toHaveLength(3);
    expect(snapshotOf(controller)).toMatchObject({
      phase: "error",
      errorCode: "poll_failed",
      errorMessage: "network offline",
      qrUrl: null,
      intervalSec: null,
    });
    expect(cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);
    advance(60_000);
    await drain();
    expect(polls).toHaveLength(3);
  });

  it("rejects non-official server links, never exposes a QR, and cancels the issued session", async () => {
    let link = "";
    const { controller, starts, cancels } = setup({
      start: async () => {
        link = "javascript:alert(1)";
        return ok({ ...FEISHU_START, verificationUriComplete: link });
      },
    });
    await controller.start("feishu");
    expect(starts).toHaveLength(1);
    expect(snapshotOf(controller)).toMatchObject({
      phase: "error",
      errorCode: "invalid_link",
      qrUrl: null,
      account: null,
    });
    expect(cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);

    const mismatched = setup({
      start: async () =>
        ok({
          ...FEISHU_START,
          region: "feishu",
          verificationUriComplete: LARK_START.verificationUriComplete,
        }),
    });
    await mismatched.controller.start("feishu");
    expect(snapshotOf(mismatched.controller)).toMatchObject({
      phase: "error",
      errorCode: "invalid_link",
      qrUrl: null,
    });
    expect(mismatched.cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);
  });

  it("cancels an active session on leave and ignores late poll results", async () => {
    const pendingPoll = deferred<LarkQrResult<BotConnectorsLarkPollQrResult>>();
    const onAccountResolved = vi.fn();
    const { controller, advance, polls, cancels } = setup({
      onAccountResolved,
      poll: () => pendingPoll.promise,
    });
    controller.subscribe(() => undefined);
    await controller.start("feishu");
    advance(5_000);
    await drain();
    expect(polls).toHaveLength(1);
    expect(snapshotOf(controller).phase).toBe("waiting");

    controller.stop();
    expect(cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);
    const stopped = snapshotOf(controller);
    expect(stopped).toMatchObject({ phase: "idle", qrUrl: null, account: null });

    pendingPoll.resolve(ok({ status: "connected", account: accountFixture() }));
    await drain();
    expect(snapshotOf(controller)).toMatchObject({
      phase: "idle",
      qrUrl: null,
      account: null,
    });
    expect(onAccountResolved).not.toHaveBeenCalled();
    advance(30_000);
    await drain();
    expect(polls).toHaveLength(1);
  });

  it("cancels a late start result instead of mutating a newer scope or session", async () => {
    const firstStart = deferred<LarkQrResult<BotConnectorsLarkStartQrResult>>();
    const secondStart = deferred<LarkQrResult<BotConnectorsLarkStartQrResult>>();
    let startIndex = 0;
    const { controller, cancels, starts } = setup({
      start: () => {
        startIndex += 1;
        return startIndex === 1 ? firstStart.promise : secondStart.promise;
      },
    });
    const firstClick = controller.start("feishu");
    const secondClick = controller.start("lark");
    expect(starts.map((input) => input.region)).toEqual(["feishu", "lark"]);
    secondStart.resolve(ok(LARK_START));
    await secondClick;
    expect(snapshotOf(controller)).toMatchObject({
      phase: "waiting",
      region: "lark",
      qrUrl: LARK_START.verificationUriComplete,
    });

    firstStart.resolve(ok(FEISHU_START));
    await firstClick;
    expect(cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);
    expect(snapshotOf(controller)).toMatchObject({
      phase: "waiting",
      region: "lark",
      qrUrl: LARK_START.verificationUriComplete,
    });
  });

  it("switching region cancels the active session and resets to idle for the new region", async () => {
    const { controller, cancels, starts } = setup({});
    controller.subscribe(() => undefined);
    await controller.start("feishu");
    controller.setRegion("lark");
    expect(cancels).toEqual([{ sessionId: FEISHU_START.sessionId }]);
    expect(snapshotOf(controller)).toMatchObject({
      phase: "idle",
      region: "lark",
      qrUrl: null,
    });
    await controller.start();
    expect(starts.at(-1)).toMatchObject({ region: "lark" });
  });
});
