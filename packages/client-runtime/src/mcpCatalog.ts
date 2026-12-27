import { suggestMcpServerName } from "@t3tools/contracts/agentTools";
import { foldSearchText } from "@t3tools/shared/path";
import { type M, mSource, msg, type Msg } from "gt-i18n";

import { draftOf, type McpServerDraft } from "./mcpServerForm.ts";

/** Text a catalog row shows; static copy is a string, copy with values is a Msg. */
export type McpCatalogMessage = string | Msg;

export type McpCatalogCategory = "coding" | "monitoring" | "docs" | "chat" | "more";

export interface McpCatalogCategoryInfo {
  readonly id: McpCatalogCategory;
  readonly label: McpCatalogMessage;
}

/** Category order for browsing and search results. */
export const MCP_CATALOG_CATEGORIES: ReadonlyArray<McpCatalogCategoryInfo> = [
  { id: "coding", label: msg("Coding") },
  { id: "monitoring", label: msg("Monitoring") },
  { id: "docs", label: msg("Docs and projects") },
  { id: "chat", label: msg("Chat") },
  { id: "more", label: msg("More") },
];

export type McpCatalogAuth = "oauth" | "manual-oauth" | "token";

const MCP_CATALOG_AUTH_LABELS: Readonly<Record<McpCatalogAuth, McpCatalogMessage>> = {
  oauth: msg("OAuth sign-in"),
  "manual-oauth": msg("OAuth with your own client"),
  token: msg("Access token"),
};

const MCP_CATALOG_AUTH_DETAILS: Readonly<Record<McpCatalogAuth, McpCatalogMessage>> = {
  oauth: msg("Chaos registers an OAuth client and signs in after you add the server."),
  "manual-oauth": msg(
    "Register an OAuth client with the provider, then enter its client ID and secret in the server form.",
  ),
  token: msg("Enter an access token in the server form's Authorization header."),
};

export const mcpCatalogAuthLabel = (entry: Pick<McpCatalogEntry, "auth">): McpCatalogMessage =>
  MCP_CATALOG_AUTH_LABELS[entry.auth];

export const mcpCatalogAuthDetail = (entry: Pick<McpCatalogEntry, "auth">): McpCatalogMessage =>
  MCP_CATALOG_AUTH_DETAILS[entry.auth];

export interface McpCatalogUrlChoice {
  readonly value: string;
  readonly label: McpCatalogMessage;
}

/** A blank in a template URL, filled only from the provider's official choices. */
export interface McpCatalogUrlVariable {
  readonly key: string;
  readonly label: McpCatalogMessage;
  readonly defaultValue: string;
  readonly choices: ReadonlyArray<McpCatalogUrlChoice>;
}

export interface McpCatalogEntry {
  /** Suggested server name, and the catalog's stable id. */
  readonly id: string;
  readonly name: string;
  readonly line: McpCatalogMessage;
  /** Fixed https URL, or a template with `{key}` filled from `variable`'s choices. */
  readonly url: string;
  readonly variable?: McpCatalogUrlVariable;
  readonly auth: McpCatalogAuth;
  /** Setup detail shown before the server form opens. */
  readonly authNote?: McpCatalogMessage;
  /** The provider's official setup page. */
  readonly docsUrl: string;
  readonly category: McpCatalogCategory;
  /** Extra search terms, such as the vendor's product names. */
  readonly keywords: ReadonlyArray<string>;
}

/**
 * Remote MCP apps verified against their vendors' setup docs. Templates never carry credentials,
 * never accept an arbitrary host for a variable, and never install or sign in by themselves.
 */
export const MCP_CATALOG_ENTRIES: ReadonlyArray<McpCatalogEntry> = [
  {
    id: "github",
    name: "GitHub",
    line: msg("Issues, pull requests and code search"),
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    authNote: msg(
      "Create a GitHub personal access token and enter it as Bearer TOKEN in the Authorization header.",
    ),
    docsUrl:
      "https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/customize-copilot/extend-copilot-with-tools-and-context/set-up-the-github-mcp-server",
    category: "coding",
    keywords: ["github", "copilot", "pull requests", "issues", "repositories", "git"],
  },
  {
    id: "linear",
    name: "Linear",
    line: msg("Read and update issues and projects"),
    url: "https://mcp.linear.app/mcp",
    auth: "oauth",
    docsUrl: "https://linear.app/docs/mcp",
    category: "docs",
    keywords: ["linear", "issues", "projects", "tracking"],
  },
  {
    id: "sentry",
    name: "Sentry",
    line: msg("Investigate errors and events"),
    url: "https://mcp.sentry.dev/mcp",
    auth: "oauth",
    docsUrl: "https://mcp.sentry.dev/",
    category: "monitoring",
    keywords: ["sentry", "errors", "exceptions", "tracing", "performance"],
  },
  {
    id: "datadog",
    name: "Datadog",
    line: msg("Search logs, metrics and monitors"),
    url: "https://mcp.{site}/v1/mcp",
    variable: {
      key: "site",
      label: msg("Datadog site"),
      defaultValue: "datadoghq.com",
      choices: [
        { value: "datadoghq.com", label: msg("US1 · US East") },
        { value: "us3.datadoghq.com", label: msg("US3 · US West") },
        { value: "us5.datadoghq.com", label: msg("US5 · US Central") },
        { value: "datadoghq.eu", label: msg("EU1 · Europe") },
        { value: "ap1.datadoghq.com", label: msg("AP1 · Japan") },
        { value: "ap2.datadoghq.com", label: msg("AP2 · Australia") },
        { value: "uk1.datadoghq.com", label: msg("UK1 · United Kingdom") },
      ],
    },
    auth: "oauth",
    docsUrl: "https://docs.datadoghq.com/mcp_server/setup/",
    category: "monitoring",
    keywords: ["datadog", "logs", "metrics", "monitors", "observability"],
  },
  {
    id: "posthog",
    name: "PostHog",
    line: msg("Query product analytics and feature flags"),
    url: "https://mcp.posthog.com/mcp",
    auth: "oauth",
    docsUrl: "https://posthog.com/docs/model-context-protocol",
    category: "monitoring",
    keywords: ["posthog", "analytics", "feature flags", "experiments", "hogql"],
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    line: msg("Manage Workers, DNS and Cloudflare accounts"),
    url: "https://mcp.cloudflare.com/mcp",
    auth: "oauth",
    docsUrl:
      "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
    category: "coding",
    keywords: ["cloudflare", "workers", "dns", "r2", "zero trust"],
  },
  {
    id: "supabase",
    name: "Supabase",
    line: msg("Query databases and manage projects"),
    url: "https://mcp.supabase.com/mcp",
    auth: "oauth",
    docsUrl: "https://supabase.com/docs/guides/ai-tools/mcp",
    category: "coding",
    keywords: ["supabase", "postgres", "database", "sql", "auth"],
  },
  {
    id: "neon",
    name: "Neon",
    line: msg("Run SQL and manage Postgres branches"),
    url: "https://mcp.neon.tech/mcp",
    auth: "oauth",
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
    category: "coding",
    keywords: ["neon", "postgres", "database", "sql", "branches"],
  },
  {
    id: "netlify",
    name: "Netlify",
    line: msg("Deploy sites and check builds"),
    url: "https://mcp.netlify.com/mcp",
    auth: "oauth",
    docsUrl:
      "https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/",
    category: "coding",
    keywords: ["netlify", "deploy", "hosting", "builds", "sites"],
  },
  {
    id: "vercel",
    name: "Vercel",
    line: msg("Manage projects, deployments and logs"),
    url: "https://mcp.vercel.com",
    auth: "oauth",
    docsUrl: "https://vercel.com/docs/agent-resources/vercel-mcp",
    category: "coding",
    keywords: ["vercel", "deployments", "projects", "hosting", "logs", "analytics"],
  },
  {
    id: "gitlab",
    name: "GitLab",
    line: msg("Read and update issues and merge requests"),
    url: "https://gitlab.com/api/v4/mcp",
    auth: "oauth",
    authNote: msg(
      "For GitLab Self-Managed or Dedicated, replace gitlab.com in the URL with your GitLab instance host.",
    ),
    docsUrl: "https://docs.gitlab.com/user/model_context_protocol/mcp_server/",
    category: "coding",
    keywords: ["gitlab", "merge requests", "issues", "repositories", "ci"],
  },
  {
    id: "context7",
    name: "Context7",
    line: msg("Current docs and examples for code libraries"),
    url: "https://mcp.context7.com/mcp/oauth",
    auth: "oauth",
    authNote: msg("Uses Context7's OAuth endpoint. API keys use the /mcp endpoint instead."),
    docsUrl: "https://context7.com/docs/howto/oauth",
    category: "coding",
    keywords: ["context7", "documentation", "docs", "libraries", "upstash"],
  },
  {
    id: "atlassian",
    name: "Atlassian",
    line: msg("Jira issues and Confluence pages"),
    url: "https://mcp.atlassian.com/v2/mcp",
    auth: "oauth",
    docsUrl: "https://developer.atlassian.com/cloud/rovo-mcp/",
    category: "docs",
    keywords: ["atlassian", "jira", "confluence", "bitbucket", "loom"],
  },
  {
    id: "notion",
    name: "Notion",
    line: msg("Search, read and edit pages"),
    url: "https://mcp.notion.com/mcp",
    auth: "oauth",
    docsUrl: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
    category: "docs",
    keywords: ["notion", "pages", "wiki", "notes", "databases"],
  },
  {
    id: "stripe",
    name: "Stripe",
    line: msg("Look up payments, customers and subscriptions"),
    url: "https://mcp.stripe.com",
    auth: "oauth",
    docsUrl: "https://docs.stripe.com/mcp",
    category: "more",
    keywords: ["stripe", "payments", "billing", "customers", "subscriptions"],
  },
  {
    id: "clickup",
    name: "ClickUp",
    line: msg("Manage tasks, lists and docs"),
    url: "https://mcp.clickup.com/mcp",
    auth: "oauth",
    docsUrl: "https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server",
    category: "docs",
    keywords: ["clickup", "tasks", "lists", "docs", "time tracking"],
  },
  {
    id: "airtable",
    name: "Airtable",
    line: msg("Query and edit bases, tables and records"),
    url: "https://mcp.airtable.com/mcp",
    auth: "oauth",
    docsUrl: "https://airtable.com/developers/agents/mcp/getting-started",
    category: "docs",
    keywords: ["airtable", "bases", "tables", "records", "spreadsheet"],
  },
  {
    id: "todoist",
    name: "Todoist",
    line: msg("Add, sort and complete tasks"),
    url: "https://ai.todoist.net/mcp",
    auth: "oauth",
    docsUrl: "https://developer.todoist.com/api/v1/todoist-mcp.md",
    category: "docs",
    keywords: ["todoist", "tasks", "projects", "reminders"],
  },
  {
    id: "asana",
    name: "Asana",
    line: msg("Manage projects, tasks and goals"),
    url: "https://mcp.asana.com/v2/mcp",
    auth: "manual-oauth",
    authNote: msg("Requires an Asana MCP app client ID and client secret."),
    docsUrl: "https://developers.asana.com/docs/using-asanas-mcp-server",
    category: "docs",
    keywords: ["asana", "projects", "tasks", "goals", "work management"],
  },
  {
    id: "monday",
    name: "monday.com",
    line: msg("Manage boards, items and workflows"),
    url: "https://mcp.monday.com/mcp",
    auth: "oauth",
    authNote: msg("A monday.com account admin may need to approve the dynamic connector."),
    docsUrl: "https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp",
    category: "docs",
    keywords: ["monday", "boards", "items", "workflows", "work management"],
  },
  {
    id: "hubspot",
    name: "HubSpot",
    line: msg("Read and update CRM records"),
    url: "https://mcp.hubspot.com",
    auth: "manual-oauth",
    authNote: msg("Create a HubSpot MCP connector to get a client ID and client secret."),
    docsUrl:
      "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/create-a-custom-mcp-connector",
    category: "more",
    keywords: ["hubspot", "crm", "contacts", "deals", "tickets"],
  },
  {
    id: "box",
    name: "Box",
    line: msg("Search and work with files"),
    url: "https://mcp.box.com",
    auth: "manual-oauth",
    authNote: msg(
      "An admin enables MCP and creates Box integration credentials for the client ID and secret.",
    ),
    docsUrl: "https://developer.box.com/guides/box-mcp/setup",
    category: "docs",
    keywords: ["box", "files", "documents", "content", "storage"],
  },
  {
    id: "gmail",
    name: "Gmail",
    line: msg("Search, read and send email"),
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    auth: "manual-oauth",
    authNote: msg(
      "Create a Google Cloud OAuth client marked for an AI-powered agent and enter its client ID and secret.",
    ),
    docsUrl: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server",
    category: "chat",
    keywords: ["gmail", "google", "email", "mail", "threads"],
  },
  {
    id: "slack",
    name: "Slack",
    line: msg("Search channels and send messages"),
    url: "https://mcp.slack.com/mcp",
    auth: "manual-oauth",
    authNote: msg(
      "Create a Slack app with the MCP server feature and enter its client ID and client secret.",
    ),
    docsUrl: "https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/",
    category: "chat",
    keywords: ["slack", "channels", "messages", "chat", "workspace"],
  },
  {
    id: "canva",
    name: "Canva",
    line: msg("Create, search and edit designs"),
    url: "https://mcp.canva.com/mcp",
    auth: "manual-oauth",
    authNote: msg(
      "Create a Canva app in the Developer Portal, turn on MCP and enter its client ID and secret.",
    ),
    docsUrl: "https://www.canva.dev/docs/apps/mcp/access/",
    category: "docs",
    keywords: ["canva", "design", "presentations", "assets", "templates"],
  },
  {
    id: "intercom",
    name: "Intercom",
    line: msg("Search conversations, contacts and articles"),
    url: "https://mcp.{site}/mcp",
    variable: {
      key: "site",
      label: msg("Intercom region"),
      defaultValue: "intercom.com",
      choices: [
        { value: "intercom.com", label: msg("US · intercom.com") },
        { value: "eu.intercom.com", label: msg("EU · eu.intercom.com") },
      ],
    },
    auth: "oauth",
    authNote: msg(
      "Use the region that matches your Intercom workspace. Australia is not supported.",
    ),
    docsUrl: "https://developers.intercom.com/docs/guides/mcp",
    category: "chat",
    keywords: ["intercom", "conversations", "contacts", "articles", "support"],
  },
  {
    id: "granola",
    name: "Granola",
    line: msg("Search meeting notes and transcripts"),
    url: "https://mcp.granola.ai/mcp",
    auth: "oauth",
    docsUrl: "https://docs.granola.ai/help-center/sharing/integrations/mcp",
    category: "chat",
    keywords: ["granola", "meetings", "notes", "transcripts"],
  },
  {
    id: "zapier",
    name: "Zapier",
    line: msg("Run actions in your connected apps"),
    url: "https://mcp.zapier.com/api/v1/connect",
    auth: "token",
    authNote: msg(
      "Create a Zapier MCP server and enter its connection token as Bearer TOKEN in the Authorization header.",
    ),
    docsUrl: "https://docs.zapier.com/mcp/overview/how-connections-work",
    category: "more",
    keywords: ["zapier", "automation", "actions", "apps", "workflows"],
  },
];

export const MCP_CATALOG_CUSTOM_LABEL = msg("Custom URL");
export const MCP_CATALOG_CUSTOM_LINE = msg(
  "Enter any HTTP server address, or set up a command server.",
);
export const MCP_CATALOG_ALL_LABEL = msg("All");
export const MCP_CATALOG_NO_MATCH = msg("No MCP servers match that search.");
export const MCP_CATALOG_SETUP_GUIDE_LABEL = msg("Setup guide");
export const MCP_CATALOG_SERVER_URL_LABEL = msg("Server URL");

export const MCP_CATALOG_SHARED_GRANT_NOTE = msg(
  "Sign-ins are shared by server name and address across agents, projects and Bots on this environment. A Bot does not get its own OAuth grant.",
);

export type McpCatalogScope =
  | { readonly kind: "environment"; readonly label?: string | undefined }
  | { readonly kind: "project"; readonly label?: string | undefined };

/** Explicit scope copy for wherever a catalog is opened, including Bot connector setup. */
export function mcpCatalogScopeCopy(scope: McpCatalogScope): McpCatalogMessage {
  if (scope.kind === "project") {
    return scope.label === undefined
      ? msg("Project scope: only agents working in this project get this server.")
      : msg`Project scope: only agents working in ${{ project: scope.label }} get this server.`;
  }
  return scope.label === undefined
    ? msg("Environment scope: every agent in this environment gets this server.")
    : msg`Environment scope: every agent in ${{ environment: scope.label }} gets this server.`;
}

export interface McpCatalogPrefill {
  readonly entry: McpCatalogEntry;
  readonly variables?: Readonly<Record<string, string>> | undefined;
}

/** What a new-server form may open with: a catalog template or an already built draft. */
export type McpServerFormPrefill = McpCatalogPrefill | McpServerDraft;

/** A blank native form draft for a custom URL server. */
export const mcpCatalogCustomDraft = (): McpServerDraft =>
  draftOf("", { type: "http", url: "", headers: [] });

export interface McpCatalogDraftOptions {
  readonly takenNames?: ReadonlySet<string> | undefined;
  readonly variables?: Readonly<Record<string, string>> | undefined;
}

/**
 * The URL a template makes with the chosen official option. Unknown values fall back to the
 * default choice, so a template can never be pointed at an arbitrary host.
 */
export function mcpCatalogUrl(
  entry: Pick<McpCatalogEntry, "url" | "variable">,
  values: Readonly<Record<string, string>> = {},
): string {
  const variable = entry.variable;
  if (variable === undefined) return entry.url;
  const requested = values[variable.key];
  const choice =
    variable.choices.find((candidate) => candidate.value === requested) ??
    variable.choices.find((candidate) => candidate.value === variable.defaultValue) ??
    variable.choices[0];
  return choice === undefined ? entry.url : entry.url.replace(`{${variable.key}}`, choice.value);
}

export function mcpCatalogDefaultVariables(
  entry: Pick<McpCatalogEntry, "variable">,
): Readonly<Record<string, string>> {
  return entry.variable === undefined ? {} : { [entry.variable.key]: entry.variable.defaultValue };
}

/** A native form draft for a catalog template. It only prefills; the user still reviews and saves. */
export function mcpCatalogDraft(
  entry: McpCatalogEntry,
  options: McpCatalogDraftOptions = {},
): McpServerDraft {
  const name = suggestMcpServerName(entry.id, options.takenNames ?? new Set());
  const url = mcpCatalogUrl(entry, options.variables);
  const draft = draftOf(name, {
    type: "http",
    url,
    headers: entry.auth === "token" ? [{ name: "Authorization", value: "", sensitive: true }] : [],
  });
  return entry.auth === "manual-oauth"
    ? { ...draft, oauth: { ...draft.oauth, manual: true } }
    : draft;
}

export function mcpCatalogCustomMatches(query: string, resolve: M = mSource): boolean {
  const needle = foldSearchText(query.trim());
  if (needle === "") return true;
  const text = [
    resolve(MCP_CATALOG_CUSTOM_LABEL),
    resolve(MCP_CATALOG_CUSTOM_LINE),
    "custom url server manual http command",
  ].join(" ");
  return foldSearchText(text).includes(needle);
}

export interface McpCatalogFilterOptions {
  readonly query?: string | undefined;
  readonly category?: McpCatalogCategory | "all" | undefined;
  readonly resolve?: M | undefined;
}

/** Entries in category order, optionally filtered by category and a search query. */
export function filterMcpCatalog({
  query = "",
  category = "all",
  resolve = mSource,
}: McpCatalogFilterOptions = {}): ReadonlyArray<McpCatalogEntry> {
  const needle = foldSearchText(query.trim());
  return MCP_CATALOG_CATEGORIES.flatMap((categoryInfo) =>
    category !== "all" && categoryInfo.id !== category
      ? []
      : MCP_CATALOG_ENTRIES.filter((entry) => {
          if (entry.category !== categoryInfo.id) return false;
          if (needle === "") return true;
          const text = [
            entry.id,
            entry.name,
            resolve(entry.line),
            resolve(mcpCatalogAuthLabel(entry)),
            resolve(categoryInfo.label),
            ...entry.keywords,
          ].join(" ");
          return foldSearchText(text).includes(needle);
        }),
  );
}
