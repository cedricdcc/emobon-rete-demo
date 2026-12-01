import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  Columns,
  Filter,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchCombobox } from "@/components/ui/ui-sdk-primitives";
import {
  formatHumanClassLabel,
  type QueryGraphFilter,
  type QueryGraphState,
} from "@/lib/queryGraph";
import type { SanitizedSchema } from "@/lib/schemaSanitizer";
import { cn, shortenIri } from "@/lib/utils";
import type { QueryExecutionResult } from "@/types/rdf";

interface DataSelectionStageProps {
  graph: QueryGraphState;
  sanitized: SanitizedSchema;
  result: QueryExecutionResult | null;
  onAddFilter: (filter: QueryGraphFilter) => void;
  onUpdateFilter: (filterId: string, patch: Partial<QueryGraphFilter>) => void;
  onRemoveFilter: (filterId: string) => void;
  onToggleColumnVisible: (nodeId: string, attrId: string) => void;
  onRenameColumn: (nodeId: string, attrId: string, displayLabel: string) => void;
  onResetRowSelection: () => void;
  onKeepOnlyPinned: () => void;
  onContinueToSort: () => void;
}

export function DataSelectionStage({
  graph,
  sanitized,
  result,
  onAddFilter,
  onUpdateFilter,
  onRemoveFilter,
  onToggleColumnVisible,
  onRenameColumn,
  onResetRowSelection,
  onKeepOnlyPinned,
  onContinueToSort,
}: DataSelectionStageProps) {
  const [editingAttrId, setEditingAttrId] = useState<string | null>(null);

  const filterTargetOptions = useMemo(() => {
    const opts: { value: string; label: string; detail: string; badge: string }[] =
      [];
    for (const n of graph.nodes) {
      opts.push({
        value: `node::${n.id}`,
        label: `${formatHumanClassLabel(n.classCurie)} (Entity/Vocab)`,
        detail: n.classCurie,
        badge: "Entity",
      });
      for (const a of n.selectedAttrs) {
        opts.push({
          value: `attr::${n.id}::${a.id}`,
          label: `${formatHumanClassLabel(n.classCurie)} → ${a.displayLabel}`,
          detail: a.predicateCurie,
          badge: a.isNumeric ? "Range" : "Text",
        });
      }
    }
    return opts;
  }, [graph.nodes]);

  const handleSelectFilterTarget = (targetKey: string) => {
    const parts = targetKey.split("::");
    if (parts[0] === "node") {
      const nodeId = parts[1];
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      onAddFilter({
        id: `filter:${Date.now().toString(36)}`,
        targetType: "node",
        nodeId,
        operator: "in_iris",
        iris: [],
        labels: [],
      });
    } else if (parts[0] === "attr") {
      const nodeId = parts[1];
      const attrId = parts[2];
      const node = graph.nodes.find((n) => n.id === nodeId);
      const attr = node?.selectedAttrs.find((a) => a.id === attrId);
      if (!node || !attr) return;
      onAddFilter({
        id: `filter:${Date.now().toString(36)}`,
        targetType: "attr",
        nodeId,
        attrId,
        operator: attr.isNumeric ? "range" : "contains",
        text: "",
        min: "",
        max: "",
      });
    }
  };

  const getChoicesForNodeFilter = (nodeId: string) => {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return [];
    const cp = sanitized.classByCurie.get(node.classCurie);
    const items = new Map<string, { uri: string; label: string }>();

    for (const v of cp?.attachedVocab ?? []) {
      items.set(v.uri, { uri: v.uri, label: v.label });
    }
    const varKey = node.aliasVar.replace(/^\?/, "");
    for (const row of result?.rows ?? []) {
      const term = row[varKey];
      if (term && term.kind === "uri" && term.value.startsWith("http")) {
        if (!items.has(term.value)) {
          items.set(term.value, {
            uri: term.value,
            label: shortenIri(term.value, sanitized.prefixes),
          });
        }
      }
    }
    return Array.from(items.values()).slice(0, 60);
  };

  const totalRows = result?.rows.length ?? 0;
  const excludedCount = graph.excludedRowKeys.length;
  const pinnedCount = graph.pinnedRowKeys.length;
  const activeCount = Math.max(0, totalRows - excludedCount);

  return (
    <div className="space-y-4">
      {/* SPARQL Pushdown Filters */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Filter className="h-3.5 w-3.5 text-primary" />
            <span>SPARQL-Pushdown Filters (run against full graph)</span>
          </div>
          <div className="w-72">
            <SearchCombobox
              options={filterTargetOptions}
              clearOnSelect
              placeholder="+ Add filter on node or column..."
              onSelect={handleSelectFilterTarget}
            />
          </div>
        </div>

        {graph.filters.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
            No pushdown filters active. Use the picker above to filter by entity/vocabulary, text, or numeric range.
          </div>
        ) : (
          <div className="space-y-2">
            {graph.filters.map((f) => {
              const node = graph.nodes.find((n) => n.id === f.nodeId);
              const attr = node?.selectedAttrs.find((a) => a.id === f.attrId);
              const targetLabel = attr
                ? `${formatHumanClassLabel(node?.classCurie ?? "")} → ${attr.displayLabel}`
                : formatHumanClassLabel(node?.classCurie ?? "");
              const choices =
                f.targetType === "node" ? getChoicesForNodeFilter(f.nodeId) : [];

              return (
                <div
                  key={f.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-xs"
                >
                  <Badge variant="secondary" className="font-medium">
                    {targetLabel}
                  </Badge>

                  {f.targetType === "node" ? (
                    <div className="flex flex-1 flex-wrap items-center gap-1.5">
                      {(f.iris ?? []).map((uri, idx) => (
                        <span
                          key={uri}
                          className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium"
                        >
                          <span>
                            {f.labels?.[idx] ?? shortenIri(uri, sanitized.prefixes)}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextIris = (f.iris ?? []).filter((u) => u !== uri);
                              const nextLabels = (f.labels ?? []).filter(
                                (_, i) => i !== idx,
                              );
                              onUpdateFilter(f.id, {
                                iris: nextIris,
                                labels: nextLabels,
                              });
                            }}
                            className="hover:text-destructive cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                      <div className="w-56">
                        <SearchCombobox
                          options={choices.map((c) => ({
                            value: c.uri,
                            label: c.label,
                            detail: c.uri,
                          }))}
                          clearOnSelect
                          placeholder="Pick entity/concept..."
                          onSelect={(uri) => {
                            const match = choices.find((c) => c.uri === uri);
                            const existingUris = f.iris ?? [];
                            if (existingUris.includes(uri)) return;
                            onUpdateFilter(f.id, {
                              iris: [...existingUris, uri],
                              labels: [
                                ...(f.labels ?? []),
                                match?.label ?? uri,
                              ],
                            });
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <Select
                        value={f.operator}
                        onValueChange={(val) =>
                          onUpdateFilter(f.id, {
                            operator: val as QueryGraphFilter["operator"],
                          })
                        }
                      >
                        <SelectTrigger className="h-7 w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="contains">Contains</SelectItem>
                          <SelectItem value="equals">Equals</SelectItem>
                          <SelectItem value="range">Numeric range</SelectItem>
                        </SelectContent>
                      </Select>

                      {f.operator === "range" ? (
                        <div className="flex items-center gap-1.5">
                          <Input
                            type="number"
                            value={f.min ?? ""}
                            onChange={(e) =>
                              onUpdateFilter(f.id, { min: e.target.value })
                            }
                            placeholder="Min"
                            className="h-7 w-24 text-xs"
                          />
                          <span className="text-muted-foreground">to</span>
                          <Input
                            type="number"
                            value={f.max ?? ""}
                            onChange={(e) =>
                              onUpdateFilter(f.id, { max: e.target.value })
                            }
                            placeholder="Max"
                            className="h-7 w-24 text-xs"
                          />
                        </div>
                      ) : (
                        <Input
                          value={f.text ?? ""}
                          onChange={(e) =>
                            onUpdateFilter(f.id, { text: e.target.value })
                          }
                          placeholder="Filter text value..."
                          className="h-7 flex-1 min-w-[180px] text-xs"
                        />
                      )}
                    </div>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                    onClick={() => onRemoveFilter(f.id)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Column Selection & Display Label Editing */}
      <div className="space-y-2 border-t border-border/60 pt-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Columns className="h-3.5 w-3.5 text-primary" />
          <span>Columns (toggle visibility or click title to rename)</span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {graph.nodes.flatMap((n) =>
            n.selectedAttrs.map((a) => (
              <div
                key={a.id}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
                  a.visible
                    ? "border-primary/40 bg-primary/5"
                    : "border-border bg-muted/40 opacity-65",
                )}
              >
                <button
                  type="button"
                  onClick={() => onToggleColumnVisible(n.id, a.id)}
                  className={cn(
                    "inline-flex h-3.5 w-3.5 items-center justify-center rounded border cursor-pointer",
                    a.visible
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/40 bg-background",
                  )}
                >
                  {a.visible && <Check className="h-2.5 w-2.5" />}
                </button>
                {editingAttrId === a.id ? (
                  <Input
                    autoFocus
                    value={a.displayLabel}
                    onChange={(e) =>
                      onRenameColumn(n.id, a.id, e.target.value)
                    }
                    onBlur={() => setEditingAttrId(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === "Escape") {
                        setEditingAttrId(null);
                      }
                    }}
                    className="h-5 w-28 px-1 text-xs"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingAttrId(a.id)}
                    title="Click to rename column"
                    className="font-medium hover:underline cursor-pointer"
                  >
                    {a.displayLabel}
                  </button>
                )}
                <span className="font-mono text-[10px] text-muted-foreground">
                  {a.varName}
                </span>
              </div>
            )),
          )}
        </div>
      </div>

      {/* Local Row Selection Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline">
            {activeCount} / {totalRows} rows active
            {pinnedCount > 0 ? ` · ${pinnedCount} pinned` : ""}
          </Badge>
          {pinnedCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={onKeepOnlyPinned}
            >
              Keep only pinned
            </Button>
          )}
          {(pinnedCount > 0 || excludedCount > 0) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-[11px] gap-1"
              onClick={onResetRowSelection}
            >
              <RotateCcw className="h-3 w-3" />
              Reset row selection
            </Button>
          )}
        </div>

        <Button type="button" size="sm" onClick={onContinueToSort} className="gap-1.5">
          <span>Sort & Visualize</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
