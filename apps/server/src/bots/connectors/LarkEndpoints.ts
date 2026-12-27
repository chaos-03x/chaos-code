import type { LarkRegion } from "@t3tools/contracts/bots";

export interface LarkEndpoints {
  readonly region: LarkRegion;
  readonly openApiBaseUrl: string;
  readonly accountsBaseUrl: string;
}

const LARK_ENDPOINTS: Readonly<Record<LarkRegion, LarkEndpoints>> = {
  feishu: {
    region: "feishu",
    openApiBaseUrl: "https://open.feishu.cn",
    accountsBaseUrl: "https://accounts.feishu.cn",
  },
  lark: {
    region: "lark",
    openApiBaseUrl: "https://open.larksuite.com",
    accountsBaseUrl: "https://accounts.larksuite.com",
  },
};

export const larkEndpoints = (region: LarkRegion): LarkEndpoints => LARK_ENDPOINTS[region];

export const LARK_GROUP_MSG_SCOPE = "im:message.group_msg" as const;

const LARK_BASE_TENANT_SCOPES = [
  "im:message:send_as_bot",
  "im:message:update",
  "im:message.p2p_msg:readonly",
  "im:message.group_at_msg:readonly",
  "im:message:readonly",
  "im:message.reactions:write_only",
  "im:resource",
  "im:chat:read",
  "im:chat.members:read",
  "im:chat.members:bot_access",
] as const;

export const LARK_SETUP_TENANT_SCOPES = [...LARK_BASE_TENANT_SCOPES, LARK_GROUP_MSG_SCOPE] as const;

export const LARK_TENANT_EVENTS = [
  "im.message.receive_v1",
  "im.chat.member.bot.added_v1",
  "im.chat.member.bot.deleted_v1",
] as const;

export const LARK_CALLBACKS = ["card.action.trigger"] as const;

export const larkPermissionsImportJson = (): string =>
  JSON.stringify(
    {
      scopes: {
        tenant: [...LARK_SETUP_TENANT_SCOPES],
        user: [],
      },
    },
    null,
    2,
  );
