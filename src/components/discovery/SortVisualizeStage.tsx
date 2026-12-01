import React, { useMemo } from "react";
import { ArrowDown, ArrowUp, BarChart3, Plus, SortAsc, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  QueryGraphAggregate,
  QueryGraphSort,
  QueryGraphState,
} from "@/lib/queryGraph";

interface SortVisualizeStageProps {
  graph: QueryGraphState;
  onUpdateSorts: (sorts: QueryGraphSort[]) => void;
  onUpdateGrouping: (
    groupByVar: string | null,
    aggregates: QueryGraphAggregate[],
  ) => void;
  onUpdateLimit: (limit: number) => void;
}

export function SortVisualizeStage({
  graph,
  onUpdateSorts,
  onUpdateGrouping,
  onUpdateLimit,
}: SortVisualizeStageProps) {
  const availableColumns = useMemo(() => {
    const cols: { varName: string; label: string; isNumeric: boolean }[] = [];
    for (const n of graph.nodes) {
      if (n.role === "selected") {
        cols.push({
          varName: n.aliasVar,
          label: `${n.aliasVar} (${n.classCurie.split(":")[1] ?? n.classCurie})`,
          isNumeric: false,
        });
      }
      for (const a of n.selectedAttrs) {
        if (!a.visible) continue;
        cols.push({
          varName: a.varName,
          label: `${a.displayLabel} (${a.varName})`,
          isNumeric: Boolean(a.isNumeric),
        });
      }
    }
    return cols;
  }, [graph.nodes]);

  const numericColumns = useMemo(
    () => availableColumns.filter((c) => c.isNumeric),
    [availableColumns],
  );

  const sortableColumns = useMemo(() => {
    if (graph.groupByVar && graph.aggregates.length > 0) {
      return [
        ...availableColumns.filter((c) => c.varName === graph.groupByVar),
        ...graph.aggregates.map((ag) => ({
          varName: ag.alias,
          label: `${ag.fn}(${ag.varName}) AS ${ag.alias}`,
          isNumeric: true,
        })),
      ];
    }
    return availableColumns;
  }, [availableColumns, graph.groupByVar, graph.aggregates]);

  const handleToggleGroupBy = (nextGroupVar: string) => {
    if (nextGroupVar === "__none__") {
      onUpdateGrouping(null, []);
      return;
    }
    const defaultMetric =
      numericColumns.find((c) => c.varName !== nextGroupVar)?.varName ??
      graph.nodes[0]?.aliasVar ??
      nextGroupVar;
    const defaultFn: QueryGraphAggregate["fn"] = numericColumns.some(
      (c) => c.varName === defaultMetric,
    )
      ? "AVG"
      : "COUNT";
    const alias = `?${defaultFn.toLowerCase()}_${defaultMetric.replace(/^\?/, "")}`;
    onUpdateGrouping(nextGroupVar, [
      {
        id: "agg-primary",
        varName: defaultMetric,
        fn: defaultFn,
        alias,
      },
    ]);
  };

  const activeAgg = graph.aggregates[0] ?? null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Multi-column Sort */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <SortAsc className="h-3.5 w-3.5 text-primary" />
              Sort Order (SPARQL ORDER BY)
            </span>
            {sortableColumns.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[11px] gap-1"
                onClick={() => {
                  const unused =
                    sortableColumns.find(
                      (c) => !graph.sorts.some((s) => s.varName === c.varName),
                    ) ?? sortableColumns[0];
                  if (!unused) return;
                  onUpdateSorts([
                    ...graph.sorts,
                    { varName: unused.varName, direction: "DESC" },
                  ]);
                }}
              >
                <Plus className="h-3 w-3" />
                Add
              </Button>
            )}
          </div>

          {graph.sorts.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Click column headers in the table below or click Add to sort in SPARQL.
            </p>
          ) : (
            <div className="space-y-1.5">
              {graph.sorts.map((sort, idx) => (
                <div key={`${sort.varName}-${idx}`} className="flex items-center gap-1.5">
                  <Select
                    value={sort.varName}
                    onValueChange={(v) => {
                      const next = [...graph.sorts];
                      next[idx] = { ...next[idx], varName: v };
                      onUpdateSorts(next);
                    }}
                  >
                    <SelectTrigger className="h-7 flex-1 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {sortableColumns.map((c) => (
                        <SelectItem key={c.varName} value={c.varName}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px] gap-1"
                    onClick={() => {
                      const next = [...graph.sorts];
                      next[idx] = {
                        ...next[idx],
                        direction: next[idx].direction === "ASC" ? "DESC" : "ASC",
                      };
                      onUpdateSorts(next);
                    }}
                  >
                    {sort.direction === "ASC" ? (
                      <ArrowUp className="h-3 w-3" />
                    ) : (
                      <ArrowDown className="h-3 w-3" />
                    )}
                    {sort.direction}
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                    onClick={() =>
                      onUpdateSorts(graph.sorts.filter((_, i) => i !== idx))
                    }
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Group By & Aggregate */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <BarChart3 className="h-3.5 w-3.5 text-primary" />
            <span>Group By & Aggregate</span>
          </div>

          <Select
            value={graph.groupByVar ?? "__none__"}
            onValueChange={handleToggleGroupBy}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue placeholder="No grouping (detail rows)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No grouping (detail rows)</SelectItem>
              {availableColumns.map((c) => (
                <SelectItem key={c.varName} value={c.varName}>
                  Group by {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {graph.groupByVar && activeAgg && (
            <div className="flex items-center gap-1.5 pt-1">
              <Select
                value={activeAgg.fn}
                onValueChange={(fn) => {
                  const nextFn = fn as QueryGraphAggregate["fn"];
                  const alias = `?${nextFn.toLowerCase()}_${activeAgg.varName.replace(/^\?/, "")}`;
                  onUpdateGrouping(graph.groupByVar, [
                    { ...activeAgg, fn: nextFn, alias },
                  ]);
                }}
              >
                <SelectTrigger className="h-7 w-24 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="COUNT">COUNT</SelectItem>
                  <SelectItem value="AVG">AVG</SelectItem>
                  <SelectItem value="MIN">MIN</SelectItem>
                  <SelectItem value="MAX">MAX</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={activeAgg.varName}
                onValueChange={(targetVar) => {
                  const alias = `?${activeAgg.fn.toLowerCase()}_${targetVar.replace(/^\?/, "")}`;
                  onUpdateGrouping(graph.groupByVar, [
                    { ...activeAgg, varName: targetVar, alias },
                  ]);
                }}
              >
                <SelectTrigger className="h-7 flex-1 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableColumns.map((c) => (
                    <SelectItem key={c.varName} value={c.varName}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {/* Result Limit */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Result Limit</span>
            <Badge variant="outline" className="text-[10px]">
              LIMIT {graph.limit}
            </Badge>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {[25, 50, 100, 250].map((lim) => (
              <Button
                key={lim}
                type="button"
                size="sm"
                variant={graph.limit === lim ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => onUpdateLimit(lim)}
              >
                {lim} rows
              </Button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Visualizations & table below update automatically from the compiled SPARQL query.
          </p>
        </div>
      </div>
    </div>
  );
}
