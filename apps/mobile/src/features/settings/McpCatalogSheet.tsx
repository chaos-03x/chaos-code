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
  mcpCatalogCustomDraft,
  mcpCatalogCustomMatches,
  mcpCatalogDefaultVariables,
  mcpCatalogScopeCopy,
  mcpCatalogUrl,
  type McpCatalogCategory,
  type McpCatalogEntry,
  type McpCatalogScope,
  type McpServerFormPrefill,
} from "@t3tools/client-runtime/mcp-catalog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { McpServerIcon } from "../../components/McpServerIcon";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { type McpServerForm, McpServerSheet } from "./McpServerSheet";

/**
 * Searchable MCP app catalog as a sheet. Picking a template only opens the native server form
 * prefilled; the user reviews the URL and auth and saves it there.
 */
export function McpCatalogSheet(props: {
  readonly open?: boolean;
  readonly scope: McpCatalogScope;
  readonly onPick: (entry: McpCatalogEntry, variables: Readonly<Record<string, string>>) => void;
  readonly onCustom: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<McpCatalogCategory | "all">("all");
  const [picked, setPicked] = useState<{
    readonly entry: McpCatalogEntry;
    readonly values: Readonly<Record<string, string>>;
  } | null>(null);
  const entries = filterMcpCatalog({ query, category, resolve: m });
  const showCustom = query.trim() === "" || mcpCatalogCustomMatches(query, m);
  const groups = MCP_CATALOG_CATEGORIES.map((info) => ({
    info,
    entries: entries.filter((entry) => entry.category === info.id),
  })).filter(({ entries: rows }) => rows.length > 0);
  const pick = (entry: McpCatalogEntry) => {
    if (entry.variable === undefined) {
      props.onPick(entry, {});
      return;
    }
    setPicked({ entry, values: mcpCatalogDefaultVariables(entry) });
  };
  const updateChoice = (key: string, value: string) =>
    setPicked((current) =>
      current === null ? current : { ...current, values: { ...current.values, [key]: value } },
    );

  const variable = picked?.entry.variable;
  const selectedValue =
    picked === null || variable === undefined
      ? ""
      : (picked.values[variable.key] ?? variable.defaultValue);
  const pages =
    picked === null || variable === undefined
      ? []
      : [
          {
            key: `catalog:${picked.entry.id}`,
            title: picked.entry.name,
            onBack: () => setPicked(null),
            confirm: {
              label: gt`Continue`,
              forward: true,
              onPress: () => {
                const current = picked;
                props.onPick(current.entry, current.values);
              },
            },
            children: (
              <SheetFormScrollView>
                <ListSection
                  title={m(variable.label)}
                  separated
                  footer={[
                    m(mcpCatalogAuthDetail(picked.entry)),
                    ...(picked.entry.authNote === undefined ? [] : [m(picked.entry.authNote)]),
                  ].join("\n")}
                >
                  {variable.choices.map((choice) => (
                    <ListChoiceRow
                      key={choice.value}
                      label={m(choice.label)}
                      selected={selectedValue === choice.value}
                      onPress={() => updateChoice(variable.key, choice.value)}
                    />
                  ))}
                </ListSection>
                <ListSection title={m(MCP_CATALOG_SERVER_URL_LABEL)}>
                  <View className="px-4 py-3">
                    <Text textRole="footnote" className="text-foreground-muted" selectable>
                      {mcpCatalogUrl(picked.entry, picked.values)}
                    </Text>
                  </View>
                </ListSection>
                <View className="gap-1 px-1">
                  <Text textRole="footnote" className="text-foreground-muted">
                    {m(mcpCatalogScopeCopy(props.scope))}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {m(MCP_CATALOG_SHARED_GRANT_NOTE)}
                  </Text>
                </View>
                <ListSection>
                  <ListActionRow
                    icon="globe"
                    label={m(MCP_CATALOG_SETUP_GUIDE_LABEL)}
                    onPress={() => void tryOpenExternalUrl(picked.entry.docsUrl, "external-link")}
                  />
                </ListSection>
              </SheetFormScrollView>
            ),
          },
        ];

  return (
    <Sheet
      title={gt`Add an MCP server`}
      open={props.open}
      fullHeight
      pages={pages}
      onClose={props.onClose}
    >
      <SheetFormScrollView>
        <ListSection>
          <View className="px-4 py-2">
            <AppTextInput
              accessibilityLabel={gt`Search MCP servers`}
              placeholder={gt`Search MCP servers`}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              clearButtonMode="while-editing"
              className="min-h-10 rounded-xl py-2"
            />
          </View>
        </ListSection>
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
          {MCP_CATALOG_CATEGORIES.map((info) => (
            <Chip
              key={info.id}
              label={m(info.label)}
              selected={category === info.id}
              onPress={() => setCategory(info.id)}
            />
          ))}
        </ScrollView>
        <View className="gap-1 px-1">
          <Text textRole="footnote" className="text-foreground-muted">
            {m(mcpCatalogScopeCopy(props.scope))}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {m(MCP_CATALOG_SHARED_GRANT_NOTE)}
          </Text>
        </View>
        {showCustom ? (
          <ListSection separated>
            <ListActionRow
              icon="plus"
              label={m(MCP_CATALOG_CUSTOM_LABEL)}
              description={m(MCP_CATALOG_CUSTOM_LINE)}
              onPress={props.onCustom}
            />
          </ListSection>
        ) : null}
        {groups.map(({ info, entries: rows }) => (
          <ListSection key={info.id} title={m(info.label)} separated>
            {rows.map((entry) => (
              <ListRow
                key={entry.id}
                leading={<McpServerIcon icon={undefined} command={false} />}
                label={entry.name}
                description={
                  entry.authNote === undefined
                    ? m(entry.line)
                    : `${m(entry.line)}\n${m(entry.authNote)}`
                }
                detail={m(mcpCatalogAuthLabel(entry))}
                onPress={() => pick(entry)}
              />
            ))}
          </ListSection>
        ))}
        {entries.length === 0 && !showCustom ? (
          <ListSection>
            <View className="px-4 py-3">
              <Text textRole="body" className="text-foreground-muted">
                {m(MCP_CATALOG_NO_MATCH)}
              </Text>
            </View>
          </ListSection>
        ) : null}
      </SheetFormScrollView>
    </Sheet>
  );
}

/**
 * The catalog sheet plus the native server form sheet for one environment scope. Bot connector
 * setup can render `sheet` and call `openCatalog()` to browse, or `openForm(prefill)` to open the
 * native form for one template directly.
 */
export function useMcpServerCatalogSheet(options: {
  readonly scope: McpCatalogScope;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly onAdded: (name: string, environmentIds: ReadonlyArray<EnvironmentId>) => void;
  readonly onFormOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [form, setForm] = useState<McpServerForm | null>(null);
  const [catalogState, setCatalogState] = useState<"closed" | "open" | "closing">("closed");
  const [pendingForm, setPendingForm] = useState<McpServerForm | null>(null);
  const openForm = (next: McpServerForm) => {
    if (catalogState !== "closed") {
      setPendingForm(next);
      setCatalogState("closing");
      return;
    }
    setForm(next);
    options.onFormOpenChange?.(true);
  };
  const sheet = (
    <>
      {catalogState === "closed" ? null : (
        <McpCatalogSheet
          open={catalogState === "open"}
          scope={options.scope}
          onPick={(entry, variables) =>
            openForm({
              mode: { kind: "add" },
              environmentIds: options.environmentIds,
              prefill: { entry, variables },
            })
          }
          onCustom={() =>
            openForm({
              mode: { kind: "add" },
              environmentIds: options.environmentIds,
              prefill: mcpCatalogCustomDraft(),
            })
          }
          onClose={() => {
            setCatalogState("closed");
            if (pendingForm !== null) {
              setForm(pendingForm);
              setPendingForm(null);
              options.onFormOpenChange?.(true);
            }
          }}
        />
      )}
      {form === null ? null : (
        <McpServerSheet
          form={form}
          onAdded={options.onAdded}
          onClose={() => {
            setForm(null);
            options.onFormOpenChange?.(false);
          }}
        />
      )}
    </>
  );
  return {
    openCatalog: () => setCatalogState("open"),
    openForm: (prefill?: McpServerFormPrefill) =>
      openForm({
        mode: { kind: "add" },
        environmentIds: options.environmentIds,
        ...(prefill === undefined ? {} : { prefill }),
      }),
    openCustomUrl: () =>
      openForm({
        mode: { kind: "add" },
        environmentIds: options.environmentIds,
        prefill: mcpCatalogCustomDraft(),
      }),
    sheet,
  };
}
