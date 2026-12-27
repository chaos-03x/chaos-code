import type { LarkConnectionMode, LarkRegion } from "@t3tools/contracts/bots";

const LARK_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/;

export const isLarkRegion = (value: unknown): value is LarkRegion =>
  value === "feishu" || value === "lark";

const isLarkConnectionMode = (value: unknown): value is LarkConnectionMode =>
  value === "webhook" || value === "long_connection";

export const isLarkAppId = (value: string): boolean => LARK_APP_ID_PATTERN.test(value);

export type LarkSetupValidation =
  | {
      readonly ok: true;
      readonly region: LarkRegion;
      readonly connectionMode: LarkConnectionMode;
    }
  | {
      readonly ok: false;
      readonly field: "region" | "connectionMode" | "verificationToken" | "appId" | "appSecret";
      readonly message: string;
    };

export interface LarkSetupValidationInput {
  readonly region?: unknown;
  readonly connectionMode?: unknown;
  readonly verificationToken?: string | undefined;
  readonly appId?: string | undefined;
  readonly appSecret?: string | undefined;
}

const trimmed = (value: string | undefined): string => (value ?? "").trim();

/**
 * Validates the two Lark delivery modes. Legacy webhook connects keep their exact
 * verification-token contract; long connections need an app id and secret instead.
 */
export const validateLarkSetup = (input: LarkSetupValidationInput): LarkSetupValidation => {
  const regionValue = input.region;
  if (regionValue !== undefined && regionValue !== "" && !isLarkRegion(regionValue)) {
    return {
      ok: false,
      field: "region",
      message: "Lark region must be feishu or lark.",
    };
  }
  const region: LarkRegion = isLarkRegion(regionValue) ? regionValue : "feishu";

  const modeValue = input.connectionMode;
  if (modeValue !== undefined && modeValue !== "" && !isLarkConnectionMode(modeValue)) {
    return {
      ok: false,
      field: "connectionMode",
      message: "Lark connectionMode must be webhook or long_connection.",
    };
  }
  const connectionMode: LarkConnectionMode = isLarkConnectionMode(modeValue)
    ? modeValue
    : "webhook";

  if (connectionMode === "webhook") {
    if (trimmed(input.verificationToken).length === 0) {
      return {
        ok: false,
        field: "verificationToken",
        message: "Lark connectors require a non-empty verificationToken.",
      };
    }
    return { ok: true, region, connectionMode };
  }

  if (trimmed(input.appId).length === 0 || trimmed(input.appSecret).length === 0) {
    return {
      ok: false,
      field: trimmed(input.appId).length === 0 ? "appId" : "appSecret",
      message: "Lark long connection requires a non-empty appId and appSecret.",
    };
  }
  return { ok: true, region, connectionMode };
};

const LARK_FAILURE_DETAIL_LIMIT = 200;

export const sanitizeLarkDetail = (value: string): string =>
  value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LARK_FAILURE_DETAIL_LIMIT);
