// Best-effort Feishu/Lark app probe after QR registration: bot identity and scope state only.
import type { LarkGroupMsgStatus, LarkRegion } from "@t3tools/contracts/bots";

import { larkEndpoints } from "./LarkEndpoints.ts";

const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665]);
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012]);
const BOT_FEATURE_DISABLED_CODES = new Set([11205, 230006]);
const SEND_AS_BOT_SCOPES = new Set(["im:message:send_as_bot", "im:message", "im:message:send"]);
const DEFAULT_TIMEOUT_MS = 15_000;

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

export type LarkAccessProbeStatus = "connected" | "pending_enable" | "pending_admin" | "auth_error";

export interface LarkAccessProbeResult {
  readonly status: LarkAccessProbeStatus;
  readonly botOpenId?: string | undefined;
  readonly botName?: string | undefined;
  readonly groupMsgStatus: LarkGroupMsgStatus;
  readonly appEnabled?: boolean | undefined;
  readonly canSendReplies?: boolean | undefined;
  readonly errorCode?: number | null | undefined;
}

export interface ProbeLarkAccessOptions {
  readonly appId: string;
  readonly appSecret: string;
  readonly region: LarkRegion;
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

interface ApiResult {
  readonly httpStatus: number;
  readonly code: number | null;
  readonly body: RawRecord;
}

const apiCall = async (
  options: ProbeLarkAccessOptions,
  path: string,
  init: RequestInit,
): Promise<ApiResult | undefined> => {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = (options.apiBaseUrl ?? larkEndpoints(options.region).openApiBaseUrl).replace(
    /\/+$/,
    "",
  );
  try {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    let body: RawRecord = {};
    try {
      body = asRecord(JSON.parse(await response.text())) ?? {};
    } catch {
      body = {};
    }
    return {
      httpStatus: response.status,
      code: asNumber(body.code) ?? null,
      body,
    };
  } catch {
    return undefined;
  }
};

const classifyFailure = (result: ApiResult): LarkAccessProbeStatus | undefined => {
  if (result.httpStatus === 401) return "auth_error";
  if (result.code !== null && AUTH_ERROR_CODES.has(result.code)) return "auth_error";
  if (result.code !== null && PERMISSION_PENDING_CODES.has(result.code)) return "pending_admin";
  if (result.code !== null && BOT_FEATURE_DISABLED_CODES.has(result.code)) return "pending_enable";
  return undefined;
};

export const probeLarkAccess = async (
  options: ProbeLarkAccessOptions,
): Promise<LarkAccessProbeResult> => {
  const tokenCall = await apiCall(options, "/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: options.appId, app_secret: options.appSecret }),
  });
  if (tokenCall === undefined) {
    return { status: "connected", groupMsgStatus: "unknown" };
  }
  const tokenFailure = classifyFailure(tokenCall);
  if (tokenFailure === "auth_error" || tokenFailure === "pending_admin") {
    return {
      status: tokenFailure,
      groupMsgStatus: tokenFailure === "pending_admin" ? "pending_admin" : "unknown",
      errorCode: tokenCall.code,
    };
  }
  const token = asString(tokenCall.body.tenant_access_token);
  if (tokenCall.httpStatus >= 400 || tokenCall.code !== 0 || token === undefined || token === "") {
    return { status: "connected", groupMsgStatus: "unknown" };
  }
  const headers = { authorization: `Bearer ${token}` };
  const botCall = await apiCall(options, "/open-apis/bot/v3/info", { method: "GET", headers });
  if (botCall === undefined) {
    return { status: "connected", groupMsgStatus: "unknown" };
  }
  const botFailure = classifyFailure(botCall);
  if (botFailure !== undefined) {
    return {
      status: botFailure,
      groupMsgStatus: botFailure === "pending_admin" ? "pending_admin" : "unknown",
      errorCode: botCall.code,
    };
  }
  const bot =
    asRecord(botCall.body.bot) ?? asRecord(asRecord(botCall.body.data)?.bot) ?? botCall.body;
  const botOpenId = asString(bot.open_id);
  const botName = asString(bot.app_name);
  const activateStatus = asNumber(bot.activate_status);
  const identity = {
    ...(botOpenId === undefined || botOpenId === "" ? {} : { botOpenId }),
    ...(botName === undefined || botName === "" ? {} : { botName }),
  };
  if (activateStatus !== undefined && activateStatus !== 2) {
    return {
      status: "pending_enable",
      ...identity,
      groupMsgStatus: "pending_admin",
      appEnabled: false,
    };
  }

  const scopesCall = await apiCall(options, "/open-apis/application/v6/scopes", {
    method: "GET",
    headers,
  });
  let canSendReplies: boolean | undefined;
  let groupMsgStatus: LarkGroupMsgStatus = "unknown";
  if (scopesCall !== undefined) {
    const scopesFailure = classifyFailure(scopesCall);
    if (scopesFailure === "auth_error") {
      return { status: "auth_error", ...identity, groupMsgStatus, errorCode: scopesCall.code };
    }
    if (scopesFailure === "pending_admin") {
      return {
        status: "pending_admin",
        ...identity,
        groupMsgStatus: "pending_admin",
        appEnabled: true,
        errorCode: scopesCall.code,
      };
    }
    const scopes = asRecord(scopesCall.body.data)?.scopes;
    if (Array.isArray(scopes)) {
      const granted = new Set<string>();
      for (const raw of scopes) {
        const entry = asRecord(raw);
        const name = asString(entry?.scope_name);
        if (name !== undefined && asNumber(entry?.grant_status) === 1) granted.add(name);
      }
      canSendReplies = [...SEND_AS_BOT_SCOPES].some((scope) => granted.has(scope));
      groupMsgStatus = granted.has("im:message.group_msg") ? "active" : "missing";
    }
  }
  return {
    status: "connected",
    ...identity,
    groupMsgStatus,
    appEnabled: true,
    ...(canSendReplies === undefined ? {} : { canSendReplies }),
  };
};
