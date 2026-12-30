import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import {
  filterMcpCatalog,
  MCP_CATALOG_ALL_LABEL,
  MCP_CATALOG_CATEGORIES,
  MCP_CATALOG_CUSTOM_LABEL,
  MCP_CATALOG_CUSTOM_LINE,
  MCP_CATALOG_NO_MATCH,
  MCP_CATALOG_SERVER_URL_LABEL,
  MCP_CATALOG_SETUP_GUIDE_LABEL,
  MCP_CATALOG_SHARED_GRANT_NOTE,
  mcpCatalogAuthDetail,
  mcpCatalogAuthLabel,
  mcpCatalogCustomMatches,
  mcpCatalogDefaultVariables,
  mcpCatalogScopeCopy,
  mcpCatalogUrl,
  type McpCatalogCategory,
  type McpCatalogEntry,
  type McpCatalogScope,
} from "@t3tools/client-runtime/mcp-catalog";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { SearchField } from "../../../components/ui/SearchField";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { BOT_CONNECTORS_CATEGORY, BOT_CONNECTORS_CATEGORY_LABEL, filterBotApps } from "../botApps";
import { botConnectorAccountPresentation, type BotConnectorAccountSummary } from "../botLogic";

type CatalogCategory = "all" | typeof BOT_CONNECTORS_CATEGORY | McpCatalogCategory;

/** The Bot's single Add app catalog: local chat connectors, shared remote MCP apps and Custom URL. */
export function BotAppCatalog(props: {
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly scope: McpCatalogScope;
  readonly mcpEnabled: boolean;
  readonly onOpenConnector: (platform: BotConnectorPlatform) => void;
  readonly onAddCatalog: (
    entry: McpCatalogEntry,
    variables: Readonly<Record<string, string>>,
  ) => void;
  readonly onAddCustomUrl: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchRef = useRef<TextInputInstance | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CatalogCategory>("all");
  const [picked, setPicked] = useState<{
    readonly entry: McpCatalogEntry;
    readonly values: Readonly<Record<string, string>>;
  } | null>(null);
  const connectorApps =
    category === "all" || category === BOT_CONNECTORS_CATEGORY ? filterBotApps(query, m) : [];
  const remoteEntries =
    category === BOT_CONNECTORS_CATEGORY
      ? []
      : filterMcpCatalog({
          query,
          category: category === "all" ? "all" : category,
          resolve: m,
        });
  const showChatConnectors = category === "all" || category === BOT_CONNECTORS_CATEGORY;
  const showCustom =
    category === "all" && (query.trim() === "" || mcpCatalogCustomMatches(query, m));
  const groups = MCP_CATALOG_CATEGORIES.map((info) => ({
    info,
    entries: remoteEntries.filter((entry) => entry.category === info.id),
  })).filter(({ entries }) => entries.length > 0);
  const noMatch = connectorApps.length === 0 && remoteEntries.length === 0 && !showCustom;

  if (picked !== null && picked.entry.variable !== undefined) {
    const variable = picked.entry.variable;
    const selectedValue = picked.values[variable.key] ?? variable.defaultValue;
    const updateChoice = (key: string, value: string) =>
      setPicked((current) =>
        current === null ? current : { ...current, values: { ...current.values, [key]: value } },
      );
    return (
      <View className="gap-4" testID="bot-app-variable-setup">
        <ListSection separated>
          <ListActionRow icon="chevron.left" label={gt`All apps`} onPress={() => setPicked(null)} />
        </ListSection>
        <ListSection
          title={picked.entry.name}
          footer={gt`${{ auth: m(mcpCatalogAuthDetail(picked.entry)) }} · ${{ shared: m(MCP_CATALOG_SHARED_GRANT_NOTE) }}`}
        >
          <Text className="px-4 py-3 text-sm text-foreground-muted">{m(picked.entry.line)}</Text>
        </ListSection>
        <ListSection title={m(variable.label)} separated>
          {variable.choices.map((choice) => (
            <ListChoiceRow
              key={choice.value}
              label={m(choice.label)}
              selected={selectedValue === choice.value}
              onPress={() => updateChoice(variable.key, choice.value)}
            />
          ))}
        </ListSection>
        <ListSection
          title={m(MCP_CATALOG_SERVER_URL_LABEL)}
          footer={gt`${{ scope: m(mcpCatalogScopeCopy(props.scope)) }} · ${{ shared: m(MCP_CATALOG_SHARED_GRANT_NOTE) }}`}
        >
          <Text selectable className="px-4 py-3 text-xs text-foreground">
            {mcpCatalogUrl(picked.entry, picked.values)}
          </Text>
          {picked.entry.authNote === undefined ? null : (
            <Text className="px-4 pb-3 text-xs text-foreground-muted">
              {m(picked.entry.authNote)}
            </Text>
          )}
        </ListSection>
        <ListSection>
          <ListActionRow
            icon="globe"
            label={m(MCP_CATALOG_SETUP_GUIDE_LABEL)}
            onPress={() => void tryOpenExternalUrl(picked.entry.docsUrl, "external-link")}
          />
        </ListSection>
        <Button
          label={gt`Continue`}
          tone="primary"
          fullWidth
          disabled={!props.mcpEnabled}
          onPress={() => {
            const current = picked;
            setPicked(null);
            props.onAddCatalog(current.entry, current.values);
          }}
        />
      </View>
    );
  }

  return (
    <View className="gap-3" testID="bot-app-catalog">
      <SearchField
        inputRef={searchRef}
        autoFocus={false}
        accessibilityLabel={gt`Search apps`}
        clearAccessibilityLabel={gt`Clear search`}
        placeholder={gt`Search apps`}
        value={query}
        onChangeText={setQuery}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingHorizontal: 0 }}
      >
        <Chip
          label={m(MCP_CATALOG_ALL_LABEL)}
          selected={category === "all"}
          onPress={() => setCategory("all")}
        />
        <Chip
          label={m(BOT_CONNECTORS_CATEGORY_LABEL)}
          selected={category === BOT_CONNECTORS_CATEGORY}
          onPress={() => setCategory(BOT_CONNECTORS_CATEGORY)}
        />
        {MCP_CATALOG_CATEGORIES.map((info) => (
          <Chip
            key={info.id}
            label={m(info.label)}
            selected={category === info.id}
            onPress={() => setCategory(info.id)}
          />
        ))}
      </ScrollView>
      {!props.mcpEnabled ? (
        <Text className="px-1 text-xs text-foreground-muted">
          {gt`Connect an environment to add MCP apps.`}
        </Text>
      ) : null}
      {showChatConnectors && connectorApps.length > 0 ? (
        <ListSection title={m(BOT_CONNECTORS_CATEGORY_LABEL)} separated>
          {connectorApps.map((app) => {
            const accounts = props.accounts.filter(
              (account) => account.platform === app.connectorPlatform,
            );
            const connectedCount = accounts.filter(
              (account) => botConnectorAccountPresentation(account, m).connected,
            ).length;
            return (
              <ListRow
                key={app.id}
                icon="bubble.left"
                label={app.name}
                description={m(app.description)}
                detail={
                  connectedCount > 0
                    ? gt`${{ count: String(connectedCount) }} connected`
                    : gt`Not connected`
                }
                onPress={() => props.onOpenConnector(app.connectorPlatform)}
              />
            );
          })}
        </ListSection>
      ) : null}
      {groups.length > 0 ? (
        <ListSection title={gt`MCP apps`} separated>
          {groups.flatMap(({ entries }) =>
            entries.map((entry) => (
              <ListRow
                key={entry.id}
                icon="globe"
                label={entry.name}
                description={`${m(entry.line)} · ${m(mcpCatalogAuthLabel(entry))}`}
                disabled={!props.mcpEnabled}
                onPress={() => {
                  if (entry.variable === undefined) {
                    props.onAddCatalog(entry, {});
                    return;
                  }
                  setPicked({ entry, values: mcpCatalogDefaultVariables(entry) });
                }}
              />
            )),
          )}
        </ListSection>
      ) : null}
      {showCustom ? (
        <ListSection title={gt`Custom`}>
          <ListRow
            icon="plus"
            label={m(MCP_CATALOG_CUSTOM_LABEL)}
            description={m(MCP_CATALOG_CUSTOM_LINE)}
            disabled={!props.mcpEnabled}
            onPress={props.onAddCustomUrl}
          />
        </ListSection>
      ) : null}
      {noMatch ? (
        <View className="items-center py-6">
          <Text className="text-sm text-foreground-muted">{m(MCP_CATALOG_NO_MATCH)}</Text>
        </View>
      ) : null}
      <Text className="px-1 text-xs text-foreground-muted">
        {m(mcpCatalogScopeCopy(props.scope))}
      </Text>
      <Text className="px-1 text-xs text-foreground-muted">{m(MCP_CATALOG_SHARED_GRANT_NOTE)}</Text>
    </View>
  );
}
