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
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import {
  BOT_CONNECTORS_CATEGORY,
  BOT_CONNECTORS_CATEGORY_LABEL,
  filterBotApps,
  type BotAppDefinition,
} from "../botApps";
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

  if (picked !== null) {
    const variable = picked.entry.variable;
    if (variable !== undefined) {
      const selectedValue = picked.values[variable.key] ?? variable.defaultValue;
      const updateChoice = (key: string, value: string) =>
        setPicked((current) =>
          current === null ? current : { ...current, values: { ...current.values, [key]: value } },
        );
      return (
        <View className="gap-4" testID="bot-app-variable-setup">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`All apps`}
            onPress={() => setPicked(null)}
            className="min-h-11 flex-row items-center gap-1.5 self-start active:opacity-70"
          >
            <SymbolView
              name="chevron.left"
              size={13}
              tintColorClassName="accent-chevron"
              type="monochrome"
            />
            <Text className="text-sm font-t3-medium text-foreground">{gt`All apps`}</Text>
          </Pressable>
          <View className="gap-1">
            <Text className="text-base font-t3-bold text-foreground">{picked.entry.name}</Text>
            <Text className="text-sm text-foreground-muted">{m(picked.entry.line)}</Text>
            <Text className="text-xs text-foreground-muted">
              {m(mcpCatalogAuthLabel(picked.entry))}
            </Text>
          </View>
          <View className="gap-2">
            <Text className="px-1 text-xs font-t3-bold uppercase text-foreground-muted">
              {m(variable.label)}
            </Text>
            <View className="overflow-hidden rounded-xl border border-border-subtle bg-card">
              {variable.choices.map((choice, index) => {
                const selected = selectedValue === choice.value;
                return (
                  <Pressable
                    key={choice.value}
                    accessibilityRole="radio"
                    accessibilityLabel={m(choice.label)}
                    accessibilityState={{ selected }}
                    onPress={() => updateChoice(variable.key, choice.value)}
                    className={
                      index > 0
                        ? "min-h-11 flex-row items-center gap-3 border-border-subtle border-t px-3 py-2.5 active:opacity-75"
                        : "min-h-11 flex-row items-center gap-3 px-3 py-2.5 active:opacity-75"
                    }
                  >
                    <View className="size-5 items-center justify-center">
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={16}
                          tintColorClassName="accent-primary-text"
                          type="monochrome"
                        />
                      ) : null}
                    </View>
                    <Text className="flex-1 text-sm text-foreground">{m(choice.label)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <View className="gap-1 rounded-xl border border-border-subtle bg-card p-3">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              {m(MCP_CATALOG_SERVER_URL_LABEL)}
            </Text>
            <Text selectable className="text-xs text-foreground">
              {mcpCatalogUrl(picked.entry, picked.values)}
            </Text>
          </View>
          <View className="gap-1">
            <Text className="text-xs text-foreground-muted">
              {m(mcpCatalogAuthDetail(picked.entry))}
            </Text>
            {picked.entry.authNote === undefined ? null : (
              <Text className="text-xs text-foreground-muted">{m(picked.entry.authNote)}</Text>
            )}
            <Text className="text-xs text-foreground-muted">
              {m(mcpCatalogScopeCopy(props.scope))}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {m(MCP_CATALOG_SHARED_GRANT_NOTE)}
            </Text>
          </View>
          <Button
            label={m(MCP_CATALOG_SETUP_GUIDE_LABEL)}
            icon="globe"
            tone="secondary"
            onPress={() => void tryOpenExternalUrl(picked.entry.docsUrl, "external-link")}
            fullWidth
          />
          <Button
            label={gt`Continue`}
            disabled={!props.mcpEnabled}
            onPress={() => {
              const current = picked;
              setPicked(null);
              props.onAddCatalog(current.entry, current.values);
            }}
            fullWidth
          />
        </View>
      );
    }
  }

  return (
    <View className="gap-3" testID="bot-app-catalog">
      <View className="gap-1">
        <Text className="text-base font-t3-bold text-foreground">{gt`Add app`}</Text>
        <Text className="px-1 text-xs text-foreground-muted">
          {m(mcpCatalogScopeCopy(props.scope))}
        </Text>
        <Text className="px-1 text-xs text-foreground-muted">
          {m(MCP_CATALOG_SHARED_GRANT_NOTE)}
        </Text>
      </View>
      <AppTextInput
        accessibilityLabel={gt`Search apps`}
        placeholder={gt`Search apps`}
        value={query}
        onChangeText={setQuery}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        clearButtonMode="while-editing"
        className="min-h-10 rounded-xl py-2"
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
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
      <View className="gap-4">
        {showChatConnectors && connectorApps.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-xs font-t3-bold uppercase text-foreground-muted">
              {m(BOT_CONNECTORS_CATEGORY_LABEL)}
            </Text>
            {connectorApps.map((app) => (
              <LocalConnectorCard
                key={app.id}
                app={app}
                accounts={props.accounts.filter(
                  (account) => account.platform === app.connectorPlatform,
                )}
                onPress={() => props.onOpenConnector(app.connectorPlatform)}
              />
            ))}
          </View>
        ) : null}
        {showCustom ? (
          <BotAppCard
            testID="bot-app-custom-url"
            icon="plus"
            label={m(MCP_CATALOG_CUSTOM_LABEL)}
            description={m(MCP_CATALOG_CUSTOM_LINE)}
            disabled={!props.mcpEnabled}
            onPress={props.onAddCustomUrl}
          />
        ) : null}
        {groups.map(({ info, entries }) => (
          <View key={info.id} className="gap-2">
            <Text className="px-1 text-xs font-t3-bold uppercase text-foreground-muted">
              {m(info.label)}
            </Text>
            {entries.map((entry) => (
              <BotAppCard
                key={entry.id}
                testID={`bot-app-${entry.id}`}
                icon="globe"
                label={entry.name}
                description={m(entry.line)}
                detail={m(mcpCatalogAuthLabel(entry))}
                disabled={!props.mcpEnabled}
                onPress={() => {
                  if (entry.variable === undefined) {
                    props.onAddCatalog(entry, {});
                    return;
                  }
                  setPicked({ entry, values: mcpCatalogDefaultVariables(entry) });
                }}
              />
            ))}
          </View>
        ))}
        {noMatch ? (
          <Text className="py-6 text-center text-sm text-foreground-muted">
            {m(MCP_CATALOG_NO_MATCH)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function LocalConnectorCard(props: {
  readonly app: BotAppDefinition;
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const presented = props.accounts.map((account) => ({
    account,
    presentation: botConnectorAccountPresentation(account, m),
  }));
  const connectedCount = presented.filter(({ presentation }) => presentation.connected).length;
  return (
    <BotAppCard
      testID={`bot-connector-app-${props.app.connectorPlatform}`}
      icon="bubble.left"
      label={props.app.name}
      description={m(props.app.description)}
      detail={
        connectedCount > 0 ? gt`${{ count: String(connectedCount) }} connected` : gt`Not connected`
      }
      onPress={props.onPress}
    >
      {presented.map(({ account, presentation }) => (
        <View key={account.accountId} className="gap-0.5">
          <Text className="text-xs text-foreground-muted">
            {`${account.displayName} · ${presentation.label}`}
          </Text>
          {presentation.details.length === 0 ? null : (
            <Text className="text-xs text-foreground-muted">
              {presentation.details.join(" · ")}
            </Text>
          )}
        </View>
      ))}
    </BotAppCard>
  );
}

function BotAppCard(props: {
  readonly testID?: string;
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly description: string;
  readonly detail?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={
        props.disabled
          ? "min-h-14 flex-row items-center gap-3 rounded-xl border border-border-subtle bg-card px-3 py-3 opacity-45"
          : "min-h-14 flex-row items-center gap-3 rounded-xl border border-border-subtle bg-card px-3 py-3 active:opacity-75"
      }
    >
      <View className="size-9 items-center justify-center rounded-lg bg-subtle">
        <SymbolView
          name={props.icon}
          size={17}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={1} className="shrink text-sm font-t3-medium text-foreground">
            {props.label}
          </Text>
          {props.detail === undefined ? null : (
            <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
              {props.detail}
            </Text>
          )}
        </View>
        <Text numberOfLines={2} className="text-xs text-foreground-muted">
          {props.description}
        </Text>
        {props.children}
      </View>
      <SymbolView
        name="chevron.right"
        size={13}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}
