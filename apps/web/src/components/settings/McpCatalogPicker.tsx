import {
  filterMcpCatalog,
  MCP_CATALOG_ALL_LABEL,
  MCP_CATALOG_CATEGORIES,
  MCP_CATALOG_CUSTOM_LABEL,
  MCP_CATALOG_CUSTOM_LINE,
  MCP_CATALOG_NO_MATCH,
  MCP_CATALOG_SHARED_GRANT_NOTE,
  mcpCatalogAuthDetail,
  mcpCatalogAuthLabel,
  mcpCatalogCustomMatches,
  mcpCatalogScopeCopy,
  mcpCatalogUrl,
  type McpCatalogCategory,
  type McpCatalogEntry,
  type McpCatalogScope,
} from "@t3tools/client-runtime/mcp-catalog";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GlobeIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

/**
 * Searchable MCP app catalog. Picking a template only opens the native server form prefilled, so
 * the user still reviews the URL and auth and saves it themselves.
 */
export function McpCatalogPicker({
  open,
  onOpenChange,
  scope,
  onPick,
  onCustom,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly scope: McpCatalogScope;
  readonly onPick: (entry: McpCatalogEntry, variables: Readonly<Record<string, string>>) => void;
  readonly onCustom: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<McpCatalogCategory | "all">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>({});
  const entries = filterMcpCatalog({ query, category, resolve: m });
  const showCustom = query.trim() === "" || mcpCatalogCustomMatches(query, m);
  const setChoice = (id: string, value: string) =>
    setChoices((current) => ({ ...current, [id]: value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-h-[85dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Add an MCP server</T>
          </DialogTitle>
          <DialogDescription>
            <span className="block">{m(mcpCatalogScopeCopy(scope))}</span>
            <span className="block">{m(MCP_CATALOG_SHARED_GRANT_NOTE)}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              size="lg"
              value={query}
              aria-label={gt`Search MCP servers`}
              placeholder={gt`Search MCP servers`}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </InputGroup>
          <ToggleGroup
            aria-label={gt`Category`}
            value={[category]}
            className="flex flex-wrap"
            onValueChange={(values) => {
              const next = values[0];
              if (next === "all") {
                setCategory("all");
                return;
              }
              const found = MCP_CATALOG_CATEGORIES.find(({ id }) => id === next);
              if (found !== undefined) setCategory(found.id);
            }}
          >
            <ToggleGroupItem value="all">{m(MCP_CATALOG_ALL_LABEL)}</ToggleGroupItem>
            {MCP_CATALOG_CATEGORIES.map((info) => (
              <ToggleGroupItem key={info.id} value={info.id}>
                {m(info.label)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {showCustom ? (
            <div className="flex items-start gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              >
                <GlobeIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block font-medium text-sm">{m(MCP_CATALOG_CUSTOM_LABEL)}</span>
                <span className="block text-xs text-muted-foreground">
                  {m(MCP_CATALOG_CUSTOM_LINE)}
                </span>
              </div>
              <Button size="sm" variant="outline" onClick={onCustom}>
                <T>Set up</T>
              </Button>
            </div>
          ) : null}

          {entries.length === 0 && !showCustom ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {m(MCP_CATALOG_NO_MATCH)}
            </p>
          ) : entries.length === 0 ? null : (
            <div className="space-y-4">
              {MCP_CATALOG_CATEGORIES.map((info) => {
                const inCategory = entries.filter((entry) => entry.category === info.id);
                if (inCategory.length === 0) return null;
                return (
                  <section key={info.id} aria-label={m(info.label)} className="space-y-2">
                    <h3 className="px-1 text-xs font-medium text-muted-foreground">
                      {m(info.label)}
                    </h3>
                    <div className="space-y-2">
                      {inCategory.map((entry) => {
                        const variable = entry.variable;
                        const expanded = variable !== undefined && expandedId === entry.id;
                        const selectedValue =
                          variable === undefined
                            ? undefined
                            : (choices[entry.id] ??
                              variable.defaultValue ??
                              variable.choices[0]?.value ??
                              "");
                        const selectedChoice =
                          variable?.choices.find(({ value }) => value === selectedValue) ??
                          variable?.choices[0];
                        return (
                          <div
                            key={entry.id}
                            className="rounded-lg border border-border/60 bg-background/40"
                          >
                            <div className="flex items-start gap-3 p-3">
                              <span
                                aria-hidden
                                className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                              >
                                <GlobeIcon className="size-4" />
                              </span>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-sm">{entry.name}</span>
                                  <Badge size="sm" variant="secondary">
                                    {m(mcpCatalogAuthLabel(entry))}
                                  </Badge>
                                </div>
                                <p className="text-xs text-muted-foreground">{m(entry.line)}</p>
                                {entry.authNote === undefined ? null : (
                                  <p className="text-xs text-muted-foreground">
                                    {m(entry.authNote)}
                                  </p>
                                )}
                                <a
                                  href={entry.docsUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-primary text-xs underline-offset-2 hover:underline"
                                >
                                  <T>Setup guide</T>
                                  <ExternalLinkIcon aria-hidden className="size-3" />
                                </a>
                              </div>
                              {variable === undefined ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onPick(entry, {})}
                                >
                                  <T>Add</T>
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  aria-expanded={expanded}
                                  onClick={() =>
                                    setExpandedId((current) =>
                                      current === entry.id ? null : entry.id,
                                    )
                                  }
                                >
                                  {expanded ? <T>Close</T> : <T>Set up</T>}
                                </Button>
                              )}
                            </div>
                            {expanded && variable !== undefined ? (
                              <div className="space-y-3 border-border/60 border-t px-3 py-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Label render={<span />} className="text-xs">
                                    {m(variable.label)}
                                  </Label>
                                  <Select
                                    value={selectedValue}
                                    onValueChange={(value) => {
                                      if (typeof value === "string") {
                                        setChoice(entry.id, value);
                                      }
                                    }}
                                  >
                                    <SelectTrigger
                                      size="sm"
                                      aria-label={m(variable.label)}
                                      className="min-w-48"
                                    >
                                      <SelectValue>
                                        {selectedChoice === undefined
                                          ? selectedValue
                                          : m(selectedChoice.label)}
                                      </SelectValue>
                                    </SelectTrigger>
                                    <SelectPopup>
                                      {variable.choices.map((choice) => (
                                        <SelectItem key={choice.value} value={choice.value}>
                                          {m(choice.label)}
                                        </SelectItem>
                                      ))}
                                    </SelectPopup>
                                  </Select>
                                </div>
                                <p
                                  dir="ltr"
                                  className="break-all font-mono text-muted-foreground text-xs"
                                >
                                  {mcpCatalogUrl(entry, {
                                    [variable.key]: selectedValue ?? variable.defaultValue,
                                  })}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {m(mcpCatalogAuthDetail(entry))}
                                </p>
                                <div className="flex justify-end">
                                  <Button
                                    size="sm"
                                    onClick={() =>
                                      onPick(entry, {
                                        [variable.key]: selectedValue ?? variable.defaultValue,
                                      })
                                    }
                                  >
                                    <T>Continue</T>
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
