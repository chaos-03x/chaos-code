// RFC 8628 QR scan-to-create client for Feishu/Lark (`POST /oauth/v1/app/registration`).
// Reference model: Orca lark-register-client.ts at commit fd496e64a (MIT) and the official SDKs.
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import type { LarkRegion } from "@t3tools/contracts/bots";
import * as Schema from "effect/Schema";

import { sanitizeLarkDetail } from "./ConnectorSetupValidation.ts";
import {
  LARK_CALLBACKS,
  LARK_SETUP_TENANT_SCOPES,
  LARK_TENANT_EVENTS,
  larkEndpoints,
} from "./LarkEndpoints.ts";

const REGISTRATION_PATH = "/oauth/v1/app/registration";
const SDK_SOURCE = "node-sdk/chaos-code";
const DEFAULT_POLL_INTERVAL_SEC = 5;
const DEFAULT_EXPIRES_IN_SEC = 600;
const DEFAULT_TIMEOUT_MS = 15_000;
const gzipAsync = NodeUtil.promisify(NodeZlib.gzip);

export type LarkRegistrationSession = {
  readonly deviceCode: string;
  readonly verificationUriComplete: string;
  readonly intervalSec: number;
  readonly expiresAt: number;
  readonly region: LarkRegion;
};

export type LarkRegistrationPollResult =
  | { readonly status: "pending"; readonly region: LarkRegion; readonly nextIntervalSec: number }
  | {
      readonly status: "domain_switched";
      readonly region: LarkRegion;
      readonly nextIntervalSec: number;
    }
  | {
      readonly status: "completed";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly region: LarkRegion;
      readonly ownerOpenId?: string | undefined;
      readonly ownerName?: string | undefined;
      readonly tenantName?: string | undefined;
    }
  | { readonly status: "expired" }
  | { readonly status: "denied"; readonly message?: string | undefined }
  | { readonly status: "error"; readonly error: string; readonly message?: string | undefined };

export interface LarkRegisterOptions {
  readonly accountsBaseUrlByRegion?: Partial<Record<LarkRegion, string>> | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

type RawRecord = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): RawRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RawRecord)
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

const nowOf = (options?: LarkRegisterOptions): number => (options?.now ?? Date.now)();

export class LarkRegistrationError extends Schema.TaggedError<LarkRegistrationError>()(
  "LarkRegistrationError",
  {
    code: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const accountsBaseUrl = (region: LarkRegion, options?: LarkRegisterOptions): string =>
  (options?.accountsBaseUrlByRegion?.[region] ?? larkEndpoints(region).accountsBaseUrl).replace(
    /\/+$/,
    "",
  );

const parseTenantBrand = (raw: RawRecord): LarkRegion | null => {
  const brand = (
    asString(asRecord(raw.user_info)?.tenant_brand) ?? asString(raw.tenant_brand)
  )?.toLowerCase();
  return brand === "feishu" || brand === "lark" ? brand : null;
};

const postRegistrationForm = async (
  region: LarkRegion,
  params: Readonly<Record<string, string>>,
  options?: LarkRegisterOptions,
): Promise<{ readonly status: number; readonly body: RawRecord }> => {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const signals = [AbortSignal.timeout(options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)];
  if (options?.signal !== undefined) signals.push(options.signal);
  const response = await fetchImpl(`${accountsBaseUrl(region, options)}${REGISTRATION_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.any(signals),
  });
  let parsed: RawRecord | undefined;
  try {
    parsed = asRecord(JSON.parse(await response.text()));
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed ?? {} };
};

const encodeLarkAddons = async (): Promise<string> => {
  const compressed = await gzipAsync(
    Buffer.from(
      JSON.stringify({
        preset: false,
        scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] },
        events: { items: { tenant: [...LARK_TENANT_EVENTS] } },
        callbacks: { items: [...LARK_CALLBACKS] },
      }),
      "utf8",
    ),
  );
  return compressed.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const buildLarkRegistrationUrl = async (
  rawUrl: string,
  input: { readonly botName: string; readonly botDesc?: string | undefined },
  userCode?: string,
): Promise<string> => {
  const url = new URL(rawUrl);
  if (userCode !== undefined && userCode.length > 0) {
    url.searchParams.set("user_code", userCode);
  }
  url.searchParams.set("from", "sdk");
  url.searchParams.set("source", SDK_SOURCE);
  url.searchParams.set("tp", "sdk");
  url.searchParams.set("name", input.botName);
  url.searchParams.set("desc", input.botDesc ?? `Ask ${input.botName} from Feishu or Lark.`);
  url.searchParams.set("addons", await encodeLarkAddons());
  url.searchParams.set("createOnly", "true");
  return url.toString();
};

const providerError = (body: RawRecord, fallbackStatus: number): string => {
  const code = sanitizeLarkDetail(
    asString(body.error) ?? (fallbackStatus > 0 ? `http_${fallbackStatus}` : "registration_failed"),
  );
  return code.length === 0 ? "registration_failed" : code;
};

const providerMessage = (body: RawRecord): string | undefined => {
  const raw =
    asString(body.error_description) ?? asString(body.msg) ?? asString(body.error_message);
  if (raw === undefined) return undefined;
  const detail = sanitizeLarkDetail(raw);
  return detail.length === 0 ? undefined : detail;
};

export const beginLarkRegistration = async (
  input: {
    readonly region: LarkRegion;
    readonly botName: string;
    readonly botDesc?: string | undefined;
  },
  options?: LarkRegisterOptions,
): Promise<LarkRegistrationSession> => {
  // Best-effort init probe per RFC 8628; proceed to begin even if skipped.
  try {
    await postRegistrationForm(input.region, { action: "init" }, options);
  } catch {
    // Let begin surface any real network/platform error.
  }

  let response: { readonly status: number; readonly body: RawRecord };
  try {
    response = await postRegistrationForm(
      input.region,
      {
        action: "begin",
        archetype: "PersonalAgent",
        auth_method: "client_secret",
        request_user_info: "open_id",
      },
      options,
    );
  } catch (error) {
    if (options?.signal?.aborted === true) {
      throw new LarkRegistrationError({
        code: "aborted",
        detail: "Lark registration was cancelled.",
      });
    }
    const detail = sanitizeLarkDetail(
      error instanceof Error ? error.message : "registration network request failed",
    );
    throw new LarkRegistrationError({
      code: "network_error",
      detail: detail || "registration network request failed",
    });
  }
  const { status, body } = response;
  const deviceCode = asString(body.device_code);
  const rawVerificationUri =
    asString(body.verification_uri_complete) ?? asString(body.verification_uri);
  if (status >= 400 || deviceCode === undefined || rawVerificationUri === undefined) {
    const code = providerError(body, status);
    const desc = providerMessage(body) ?? "Registration failed";
    throw new LarkRegistrationError({
      code,
      detail: `Lark registration begin failed (${code}): ${desc}`,
    });
  }
  const userCode = asString(body.verification_uri_complete) ? undefined : asString(body.user_code);
  const verificationUriComplete = await buildLarkRegistrationUrl(
    rawVerificationUri,
    input,
    userCode,
  );
  const expiresInSec =
    asNumber(body.expires_in) ?? asNumber(body.expire_in) ?? DEFAULT_EXPIRES_IN_SEC;
  const intervalSec = asNumber(body.interval) ?? DEFAULT_POLL_INTERVAL_SEC;
  return {
    deviceCode,
    verificationUriComplete,
    intervalSec: Math.max(1, Math.floor(intervalSec)),
    expiresAt: nowOf(options) + Math.max(1, expiresInSec) * 1_000,
    region: input.region,
  };
};

export const pollLarkRegistration = async (
  session: LarkRegistrationSession,
  options?: LarkRegisterOptions,
): Promise<LarkRegistrationPollResult> => {
  if (nowOf(options) >= session.expiresAt) {
    return { status: "expired" };
  }
  let response: { readonly status: number; readonly body: RawRecord };
  try {
    response = await postRegistrationForm(
      session.region,
      { action: "poll", device_code: session.deviceCode },
      options,
    );
  } catch {
    if (options?.signal?.aborted === true) {
      return { status: "error", error: "aborted" };
    }
    return { status: "error", error: "network_error", message: "registration poll failed" };
  }
  const redactDeviceCode = (value: string): string =>
    session.deviceCode.length === 0 ? value : value.split(session.deviceCode).join("[redacted]");
  const sanitizeMessage = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined;
    const detail = sanitizeLarkDetail(redactDeviceCode(raw));
    return detail.length === 0 ? undefined : detail;
  };
  const { status, body } = response;
  const earlyError = asString(body.error);
  if (earlyError === "expired_token" || earlyError === "invalid_grant") {
    return { status: "expired" };
  }
  if (earlyError === "access_denied") {
    const message = sanitizeMessage(providerMessage(body));
    return { status: "denied", ...(message === undefined ? {} : { message }) };
  }
  const detectedBrand = parseTenantBrand(body);
  const clientId = asString(body.client_id);
  const clientSecret = asString(body.client_secret);
  const userInfo = asRecord(body.user_info);
  const ownerOpenId = asString(userInfo?.open_id);
  const ownerName = asString(userInfo?.name);
  const tenantName = asString(userInfo?.tenant_name) ?? asString(body.tenant_name);

  if (detectedBrand !== null && detectedBrand !== session.region) {
    if (clientId !== undefined && clientSecret !== undefined) {
      return {
        status: "completed",
        clientId,
        clientSecret,
        region: detectedBrand,
        ...(ownerOpenId === undefined ? {} : { ownerOpenId }),
        ...(ownerName === undefined ? {} : { ownerName }),
        ...(tenantName === undefined ? {} : { tenantName }),
      };
    }
    return {
      status: "domain_switched",
      region: detectedBrand,
      nextIntervalSec: session.intervalSec,
    };
  }

  if (status < 400 && clientId !== undefined && clientSecret !== undefined) {
    return {
      status: "completed",
      clientId,
      clientSecret,
      region: detectedBrand ?? session.region,
      ...(ownerOpenId === undefined ? {} : { ownerOpenId }),
      ...(ownerName === undefined ? {} : { ownerName }),
      ...(tenantName === undefined ? {} : { tenantName }),
    };
  }

  if (earlyError === "authorization_pending") {
    return { status: "pending", region: session.region, nextIntervalSec: session.intervalSec };
  }
  if (earlyError === "slow_down") {
    return { status: "pending", region: session.region, nextIntervalSec: session.intervalSec + 5 };
  }
  if (earlyError === undefined || earlyError.length === 0) {
    if (status < 400) {
      return { status: "pending", region: session.region, nextIntervalSec: session.intervalSec };
    }
    const httpMessage = sanitizeMessage(providerMessage(body));
    return {
      status: "error",
      error: `http_${status}`,
      ...(httpMessage === undefined ? {} : { message: httpMessage }),
    };
  }
  const message = sanitizeMessage(providerMessage(body));
  return {
    status: "error",
    error: sanitizeLarkDetail(redactDeviceCode(earlyError)) || "registration_failed",
    ...(message === undefined ? {} : { message }),
  };
};
