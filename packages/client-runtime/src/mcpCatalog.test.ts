import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  filterMcpCatalog,
  MCP_CATALOG_CATEGORIES,
  MCP_CATALOG_CUSTOM_LABEL,
  MCP_CATALOG_ENTRIES,
  MCP_CATALOG_SHARED_GRANT_NOTE,
  mcpCatalogAuthLabel,
  mcpCatalogCustomDraft,
  mcpCatalogCustomMatches,
  mcpCatalogDefaultVariables,
  mcpCatalogDraft,
  mcpCatalogScopeCopy,
  mcpCatalogUrl,
} from "./mcpCatalog.ts";
import { draftConfig, draftProblem } from "./mcpServerForm.ts";

const entry = (id: string) => {
  const found = MCP_CATALOG_ENTRIES.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing catalog entry ${id}`);
  return found;
};

describe("MCP catalog", () => {
  it("lists at least 20 sourced apps with unique ids, official https URLs and every category", () => {
    expect(MCP_CATALOG_ENTRIES.length).toBeGreaterThanOrEqual(20);
    expect(new Set(MCP_CATALOG_ENTRIES.map(({ id }) => id)).size).toBe(MCP_CATALOG_ENTRIES.length);
    expect(new Set(MCP_CATALOG_ENTRIES.map(({ name }) => name)).size).toBe(
      MCP_CATALOG_ENTRIES.length,
    );
    for (const category of MCP_CATALOG_CATEGORIES) {
      expect(MCP_CATALOG_ENTRIES.some((candidate) => candidate.category === category.id)).toBe(
        true,
      );
    }
    for (const candidate of MCP_CATALOG_ENTRIES) {
      expect(candidate.id).toMatch(/^[a-z][a-z0-9_-]*$/);
      expect(candidate.url.startsWith("https://")).toBe(true);
      expect(candidate.docsUrl.startsWith("https://")).toBe(true);
      expect(candidate.keywords.length).toBeGreaterThan(0);
      const resolved = mcpCatalogUrl(candidate, mcpCatalogDefaultVariables(candidate));
      expect(resolved.startsWith("https://")).toBe(true);
      expect(resolved).not.toMatch(/[{}]/u);
      if (candidate.variable !== undefined) {
        const { variable } = candidate;
        expect(candidate.url).toContain(`{${variable.key}}`);
        expect(variable.choices.some(({ value }) => value === variable.defaultValue)).toBe(true);
        expect(new Set(variable.choices.map(({ value }) => value)).size).toBe(
          variable.choices.length,
        );
        for (const choice of variable.choices) {
          expect(choice.value).toMatch(/^[a-z0-9.-]+$/u);
          expect(mcpCatalogUrl(candidate, { [variable.key]: choice.value })).toContain(
            choice.value,
          );
        }
      }
    }
  });

  it("includes Vercel's official OAuth MCP endpoint", () => {
    const vercel = entry("vercel");
    expect(vercel.url).toBe("https://mcp.vercel.com");
    expect(vercel.auth).toBe("oauth");
    expect(vercel.docsUrl).toBe("https://vercel.com/docs/agent-resources/vercel-mcp");
  });

  it("never lets a URL variable point a template at an arbitrary host", () => {
    const datadog = entry("datadog");
    expect(mcpCatalogUrl(datadog, { site: "datadoghq.eu" })).toBe(
      "https://mcp.datadoghq.eu/v1/mcp",
    );
    expect(mcpCatalogUrl(datadog, { site: "evil.example" })).toBe(
      "https://mcp.datadoghq.com/v1/mcp",
    );
    expect(mcpCatalogUrl(datadog, { site: "evil.example/path" })).toBe(
      "https://mcp.datadoghq.com/v1/mcp",
    );

    const intercom = entry("intercom");
    expect(mcpCatalogUrl(intercom, { site: "eu.intercom.com" })).toBe(
      "https://mcp.eu.intercom.com/mcp",
    );
    expect(mcpCatalogUrl(intercom, { site: "intercom.com.evil.example" })).toBe(
      "https://mcp.intercom.com/mcp",
    );
  });

  it("browses by category and searches names, descriptions, keywords and categories", () => {
    const all = filterMcpCatalog();
    expect(all.map(({ id }) => id)).toEqual(
      MCP_CATALOG_CATEGORIES.flatMap(({ id: category }) =>
        MCP_CATALOG_ENTRIES.filter((candidate) => candidate.category === category).map(
          ({ id }) => id,
        ),
      ),
    );
    expect(filterMcpCatalog({ category: "monitoring" }).map(({ id }) => id)).toEqual([
      "sentry",
      "datadog",
      "posthog",
    ]);
    expect(filterMcpCatalog({ query: "  POSTHOG " }).map(({ id }) => id)).toEqual(["posthog"]);
    expect(filterMcpCatalog({ query: "feature flags" }).map(({ id }) => id)).toEqual(["posthog"]);
    expect(filterMcpCatalog({ query: "monitoring" }).map(({ id }) => id)).toEqual([
      "sentry",
      "datadog",
      "posthog",
    ]);
    expect(filterMcpCatalog({ query: "monitoring", category: "coding" })).toEqual([]);
    expect(mcpCatalogCustomMatches("custom url")).toBe(true);
    expect(mcpCatalogCustomMatches("command server")).toBe(true);
    expect(mcpCatalogCustomMatches("sentry")).toBe(false);
    expect(mSource(MCP_CATALOG_CUSTOM_LABEL)).toBe("Custom URL");
  });

  it("prefills the native form with gateway OAuth, manual OAuth or a secret token header", () => {
    const linear = mcpCatalogDraft(entry("linear"));
    expect(linear).toMatchObject({
      name: "linear",
      kind: "http",
      url: "https://mcp.linear.app/mcp",
      variables: [],
      oauth: { manual: false },
    });
    expect(draftProblem(linear, new Set())).toBeUndefined();
    expect(mcpCatalogDraft(entry("linear"), { takenNames: new Set(["linear"]) }).name).toBe(
      "linear-2",
    );
    expect(draftProblem(mcpCatalogDraft(entry("linear")), new Set(["linear"]))).toMatchObject({
      field: "name",
      reason: "taken",
    });

    const asana = mcpCatalogDraft(entry("asana"));
    expect(asana.oauth.manual).toBe(true);
    expect(draftProblem(asana, new Set())).toMatchObject({
      field: "clientId",
      reason: "missing",
    });
    expect(
      draftProblem({ ...asana, oauth: { ...asana.oauth, clientId: "asana-client" } }, new Set()),
    ).toBeUndefined();

    const github = mcpCatalogDraft(entry("github"));
    expect(github.variables).toHaveLength(1);
    expect(github.variables[0]).toMatchObject({
      name: "Authorization",
      value: "",
      sensitive: true,
    });
    expect(draftProblem(github, new Set())).toMatchObject({
      field: "variable",
      reason: "value",
    });
    const withToken = {
      ...github,
      variables: github.variables.map((variable) => ({ ...variable, value: "Bearer ghp_test" })),
    };
    expect(draftProblem(withToken, new Set())).toBeUndefined();
    expect(draftConfig(withToken).transport).toEqual({
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: [{ name: "Authorization", value: "Bearer ghp_test", sensitive: true }],
    });

    const custom = mcpCatalogCustomDraft();
    expect(custom).toMatchObject({ name: "", kind: "http", url: "", variables: [] });
    expect(draftProblem({ ...custom, name: "custom" }, new Set())).toMatchObject({
      field: "url",
      reason: "missing",
    });
  });

  it("applies official URL choices in the draft and validates every entry after setup", () => {
    expect(mcpCatalogDraft(entry("datadog")).url).toBe("https://mcp.datadoghq.com/v1/mcp");
    expect(mcpCatalogDraft(entry("datadog"), { variables: { site: "datadoghq.eu" } }).url).toBe(
      "https://mcp.datadoghq.eu/v1/mcp",
    );
    expect(mcpCatalogDraft(entry("datadog"), { variables: { site: "evil.example" } }).url).toBe(
      "https://mcp.datadoghq.com/v1/mcp",
    );
    expect(mcpCatalogDraft(entry("intercom"), { variables: { site: "eu.intercom.com" } }).url).toBe(
      "https://mcp.eu.intercom.com/mcp",
    );

    for (const candidate of MCP_CATALOG_ENTRIES) {
      const draft = mcpCatalogDraft(candidate);
      const ready =
        candidate.auth === "manual-oauth"
          ? { ...draft, oauth: { ...draft.oauth, clientId: "client-id" } }
          : candidate.auth === "token"
            ? {
                ...draft,
                variables: draft.variables.map((variable) => ({
                  ...variable,
                  value: "Bearer token",
                })),
              }
            : draft;
      expect(draftProblem(ready, new Set())).toBeUndefined();
    }
  });

  it("labels explicit scope and shared grants instead of per-Bot OAuth isolation", () => {
    expect(mSource(mcpCatalogScopeCopy({ kind: "environment", label: "Laptop" }))).toContain(
      "every agent in Laptop gets this server",
    );
    expect(mSource(mcpCatalogScopeCopy({ kind: "environment" }))).toContain(
      "every agent in this environment gets this server",
    );
    expect(mSource(mcpCatalogScopeCopy({ kind: "project", label: "Chaos" }))).toContain(
      "only agents working in Chaos get this server",
    );
    expect(mSource(mcpCatalogScopeCopy({ kind: "project" }))).toContain(
      "only agents working in this project get this server",
    );
    const grants = mSource(MCP_CATALOG_SHARED_GRANT_NOTE);
    expect(grants).toContain("shared by server name and address");
    expect(grants).toContain("does not get its own OAuth grant");
    expect(mSource(mcpCatalogAuthLabel(entry("linear")))).toBe("OAuth sign-in");
    expect(mSource(mcpCatalogAuthLabel(entry("asana")))).toBe("OAuth with your own client");
    expect(mSource(mcpCatalogAuthLabel(entry("github")))).toBe("Access token");
  });
});
