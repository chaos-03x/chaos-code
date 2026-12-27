// Endpoint discovery for Feishu/Lark WebSocket long connections (`POST /callback/ws/endpoint`).
// Reference model: Orca lark-ws-endpoint.ts at commit fd496e64a (MIT).
import { sanitizeLarkDetail } from "./ConnectorSetupValidation.ts";

const ENDPOINT_HEADERS = {
  "Content-Type": "application/json",
  locale: "zh",
  "User-Agent": "chaos-code-lark-ws/1.0",
};
const WS_ENDPOINT_RETRYABLE_CODE = 1000040343;
// Live `/callback/ws/endpoint` rejects bad AppID/AppSecret with this code rather than REST codes.
const WS_ENDPOINT_INVALID_CREDENTIALS_CODE = 1000040345;
const LARK_AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665]);
const DEFAULT_TIMEOUT_MS = 15_000;

export type LarkWsEndpointResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly serviceId: number;
      readonly rawConfig: unknown;
    }
  | { readonly ok: false; readonly retryable: true }
  | {
      readonly ok: false;
      readonly retryable: false;
      readonly code: number;
      readonly authRejected: boolean;
      readonly error: string;
    };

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

const redact = (value: string, secret: string): string =>
  secret.length === 0
    ? value
    : value.split(secret).join("[redacted]").split(encodeURIComponent(secret)).join("[redacted]");

export interface PullLarkWsEndpointOptions {
  readonly domain: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

export const pullLarkWsEndpoint = async (
  opts: PullLarkWsEndpointOptions,
): Promise<LarkWsEndpointResult> => {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${opts.domain.replace(/\/+$/, "")}/callback/ws/endpoint`, {
      method: "POST",
      headers: ENDPOINT_HEADERS,
      body: JSON.stringify({ AppID: opts.appId, AppSecret: opts.appSecret }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, retryable: true };
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    return { ok: false, retryable: true };
  }
  let body: Readonly<Record<string, unknown>> | undefined;
  try {
    body = asRecord(await response.json());
  } catch {
    return { ok: false, retryable: true };
  }
  const code = asNumber(body?.code);
  if (code === undefined || code === WS_ENDPOINT_RETRYABLE_CODE) {
    return { ok: false, retryable: true };
  }
  if (code !== 0) {
    const msg =
      code === 1
        ? "system busy"
        : redact(sanitizeLarkDetail(asString(body?.msg) ?? ""), opts.appSecret);
    return {
      ok: false,
      retryable: false,
      code,
      authRejected:
        code === WS_ENDPOINT_INVALID_CREDENTIALS_CODE || LARK_AUTH_ERROR_CODES.has(code),
      error: `pullConnectConfig failed: code=${code}, msg=${msg}`,
    };
  }
  const data = asRecord(body?.data);
  const url = asString(data?.URL);
  if (!url) {
    return { ok: false, retryable: true };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, retryable: true };
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return {
      ok: false,
      retryable: false,
      code,
      authRejected: false,
      error: "pullConnectConfig returned a non-WebSocket URL",
    };
  }
  const sid = Number(parsed.searchParams.get("service_id") ?? "");
  return {
    ok: true,
    url,
    serviceId: Number.isInteger(sid) ? sid : 0,
    rawConfig: data?.ClientConfig,
  };
};
