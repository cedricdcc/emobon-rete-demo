import React, { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  Check,
  Copy,
  Download,
  LayoutDashboard,
  LayoutGrid,
  Search,
  Sparkles,
  Table as TableIcon,
} from "lucide-react";
import { A2UISurface } from "@/a2ui/A2UISurface";
import type { A2UIAction, A2UIMessage } from "@/a2ui/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AnimatedTabs } from "@/components/ui/ui-sdk-primitives";
import type { CompiledColumnMeta, QueryGraphSort } from "@/lib/queryGraph";
import { cn, isHttpUrl, shortenIri } from "@/lib/utils";
import type { QueryExecutionResult, SerializedTerm } from "@/types/rdf";
import { makeRowKey } from "./DiscoveryNotebook";

interface InteractiveDataViewProps {
  question: string;
  sparql: string;
  result: QueryExecutionResult | null;
  a2uiMessages: A2UIMessage[];
  prefixes?: Record<string, string>;
  columnsMeta?: CompiledColumnMeta[];
  sorts: QueryGraphSort[];
  pinnedRowKeys: string[];
  excludedRowKeys: string[];
  onToggleHeaderSort: (varName: string) => void;
  onToggleRowPinned: (rowKey: string) => void;
  onToggleRowExcluded: (rowKey: string) => void;
  onA2UIAction: (action: A2UIAction) => void;
  onEnhanceA2UI?: () => void;
  canEnhanceA2UI?: boolean;
  isBusy?: boolean;
}

function isBlankTerm(term: SerializedTerm | null | undefined): boolean {
  return Boolean(term && (term.kind === "bnode" || term.value.startsWith("_:")));
}

function isNumericTerm(term: SerializedTerm | null | undefined): boolean {
  if (!term || term.kind !== "literal") return false;
  if (
    term.datatype &&
    /(integer|int|long|decimal|double|float|nonNegativeInteger|positiveInteger)$/i.test(
      term.datatype,
    )
  ) {
    return true;
  }
  return /^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(term.value.trim());
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function InteractiveDataView({
  question,
  sparql,
  result,
  a2uiMessages,
  prefixes,
  columnsMeta,
  sorts,
  pinnedRowKeys,
  excludedRowKeys,
  onToggleHeaderSort,
  onToggleRowPinned,
  onToggleRowExcluded,
  onA2UIAction,
  onEnhanceA2UI,
  canEnhanceA2UI,
  isBusy,
}: InteractiveDataViewProps) {
  const [activeView, setActiveView] = useState<
    "dashboard" | "table" | "chart" | "cards"
  >("dashboard");
  const [quickFilter, setQuickFilter] = useState("");
  const [copiedSql, setCopiedSql] = useState(false);
  const [chartCategoryVar, setChartCategoryVar] = useState<string>("");
  const [chartValueVar, setChartValueVar] = useState<string>("__count__");
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);

  const labelByVar = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of columnsMeta ?? []) {
      map.set(c.varName, c.displayLabel);
    }
    return map;
  }, [columnsMeta]);

  const displayVars = useMemo(() => {
    if (!result) return [];
    const nonBlank = result.vars.filter((v) =>
      result.rows.some((r) => {
        const t = r[v];
        return t && !isBlankTerm(t) && t.value.trim().length > 0;
      }),
    );
    return nonBlank.length > 0 ? nonBlank : result.vars;
  }, [result]);

  const numericVars = useMemo(() => {
    if (!result) return [];
    return displayVars.filter((v) => {
      const hits = result.rows.filter((r) => isNumericTerm(r[v])).length;
      return result.rows.length > 0 && hits / result.rows.length >= 0.4;
    });
  }, [result, displayVars]);

  const categoryVars = useMemo(() => {
    return displayVars.filter((v) => !numericVars.includes(v));
  }, [displayVars, numericVars]);

  const effectiveCatVar =
    (chartCategoryVar && displayVars.includes(chartCategoryVar)
      ? chartCategoryVar
      : categoryVars.find((v) => /label|title|name|site|format/i.test(v)) ??
        categoryVars[0] ??
        displayVars[0]) ?? "";

  const effectiveValVar =
    chartValueVar === "__count__" || displayVars.includes(chartValueVar)
      ? chartValueVar
      : numericVars[0] ?? "__count__";

  const pinnedSet = useMemo(() => new Set(pinnedRowKeys), [pinnedRowKeys]);
  const excludedSet = useMemo(() => new Set(excludedRowKeys), [excludedRowKeys]);

  const indexedRows = useMemo(() => {
    if (!result) return [];
    const q = quickFilter.trim().toLowerCase();
    return result.rows
      .map((row, idx) => ({
        row,
        idx,
        key: makeRowKey(row, result.vars, idx),
      }))
      .filter(({ row }) => {
        if (!q) return true;
        return displayVars.some((v) => {
          const t = row[v];
          return t && !isBlankTerm(t) && t.value.toLowerCase().includes(q);
        });
      });
  }, [result, quickFilter, displayVars]);

  // Active (non-excluded) rows feed charts and exports
  const activeRows = useMemo(
    () => indexedRows.filter((item) => !excludedSet.has(item.key)),
    [indexedRows, excludedSet],
  );

  // Build chart series (aggregated or top values)
  const chartData = useMemo(() => {
    if (!effectiveCatVar || activeRows.length === 0) return [];
    const buckets = new Map<string, { sum: number; count: number }>();

    for (const { row } of activeRows) {
      const catTerm = row[effectiveCatVar];
      if (!catTerm || isBlankTerm(catTerm)) continue;
      const rawLabel = isHttpUrl(catTerm.value)
        ? shortenIri(catTerm.value, prefixes)
        : catTerm.value;
      const label = rawLabel.trim() || "(empty)";
      const entry = buckets.get(label) ?? { sum: 0, count: 0 };
      entry.count += 1;

      if (effectiveValVar !== "__count__") {
        const valTerm = row[effectiveValVar];
        const num = valTerm && isNumericTerm(valTerm) ? Number(valTerm.value) : NaN;
        if (Number.isFinite(num)) entry.sum += num;
      }
      buckets.set(label, entry);
    }

    return Array.from(buckets.entries())
      .map(([label, st]) => ({
        label,
        value: effectiveValVar === "__count__" ? st.count : st.sum / Math.max(1, st.count),
        count: st.count,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 14);
  }, [activeRows, effectiveCatVar, effectiveValVar, prefixes]);

  const kpiStats = useMemo(() => {
    const primaryNum = numericVars[0];
    let maxVal: number | null = null;
    let avgVal: number | null = null;
    if (primaryNum) {
      const nums = activeRows
        .map(({ row }) => Number(row[primaryNum]?.value))
        .filter((n) => Number.isFinite(n));
      if (nums.length > 0) {
        maxVal = Math.max(...nums);
        avgVal = nums.reduce((a, b) => a + b, 0) / nums.length;
      }
    }
    const uniqueCats = effectiveCatVar
      ? new Set(
          activeRows
            .map(({ row }) => row[effectiveCatVar]?.value)
            .filter(Boolean),
        ).size
      : 0;
    return { primaryNum, maxVal, avgVal, uniqueCats };
  }, [activeRows, numericVars, effectiveCatVar]);

  const handleExportCsv = () => {
    if (!result) return;
    const esc = (val: string) =>
      /[",\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
    const header = displayVars.map(esc).join(",");
    const body = activeRows.map(({ row }) =>
      displayVars
        .map((v) => {
          const t = row[v];
          return esc(t && !isBlankTerm(t) ? t.value : "");
        })
        .join(","),
    );
    downloadFile("emobon-discovery.csv", [header, ...body].join("\n"), "text/csv");
  };

  const handleExportJson = () => {
    if (!result) return;
    const clean = activeRows.map(({ row }) => {
      const obj: Record<string, string> = {};
      for (const v of displayVars) {
        const t = row[v];
        if (t && !isBlankTerm(t)) obj[v] = t.value;
      }
      return obj;
    });
    downloadFile(
      "emobon-discovery.json",
      JSON.stringify(clean, null, 2),
      "application/json",
    );
  };

  const handleCopySparql = async () => {
    await navigator.clipboard.writeText(sparql);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 1500);
  };

  const renderCell = (term: SerializedTerm | null | undefined) => {
    if (!term || isBlankTerm(term) || !term.value.trim()) {
      return <span className="text-muted-foreground italic">—</span>;
    }
    if (isHttpUrl(term.value)) {
      return (
        <a
          href={term.value}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-primary hover:underline break-all"
        >
          <span>{shortenIri(term.value, prefixes)}</span>
          <ArrowUpRight className="h-3 w-3 shrink-0 opacity-75" />
        </a>
      );
    }
    if (isNumericTerm(term)) {
      const n = Number(term.value);
      return (
        <span className="font-mono tabular-nums">
          {Number.isFinite(n)
            ? Math.abs(n) >= 1000 || (Math.abs(n) > 0 && Math.abs(n) < 0.01)
              ? n.toLocaleString(undefined, { maximumSignificantDigits: 4 })
              : Number(n.toFixed(4)).toString()
            : term.value}
        </span>
      );
    }
    return <span className="break-words">{term.value}</span>;
  };

  const renderDataTable = (compact = false) => {
    const visibleRows = compact ? indexedRows.slice(0, 12) : indexedRows;
    return (
      <div className="space-y-2.5">
        {!compact && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={quickFilter}
                onChange={(e) => setQuickFilter(e.target.value)}
                placeholder="Filter rows in view..."
                className="h-8 pl-8 text-xs"
              />
            </div>
            <span className="text-xs text-muted-foreground">
              Showing {visibleRows.length} rows · {activeRows.length} selected for charts/export
            </span>
          </div>
        )}

        <div className="rounded-lg border border-border overflow-x-auto bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 text-center text-[11px]">
                  Include
                </TableHead>
                {displayVars.map((v) => {
                  const fullVar = `?${v}`;
                  const activeSort = sorts.find((s) => s.varName === fullVar);
                  return (
                    <TableHead key={v} className="whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onToggleHeaderSort(fullVar)}
                        className="inline-flex items-center gap-1 font-semibold hover:text-primary cursor-pointer"
                        title={`Sort by ${v} in SPARQL`}
                      >
                        <span>{labelByVar.get(v) ?? v}</span>
                        {activeSort ? (
                          activeSort.direction === "ASC" ? (
                            <ArrowUp className="h-3 w-3 text-primary" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-primary" />
                          )
                        ) : null}
                      </button>
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.map(({ row, key }) => {
                const isExcluded = excludedSet.has(key);
                const isPinned = pinnedSet.has(key);
                return (
                  <TableRow
                    key={key}
                    className={cn(
                      isExcluded && "opacity-45",
                      isPinned && "bg-primary/5",
                    )}
                  >
                    <TableCell className="text-center">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleRowExcluded(key)}
                          title={isExcluded ? "Include row" : "Exclude row"}
                          className={cn(
                            "inline-flex h-4 w-4 items-center justify-center rounded border cursor-pointer",
                            !isExcluded
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-muted-foreground/40 bg-background",
                          )}
                        >
                          {!isExcluded && <Check className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleRowPinned(key)}
                          title={isPinned ? "Unpin row" : "Pin row"}
                          className={cn(
                            "text-[11px] cursor-pointer transition-opacity",
                            isPinned
                              ? "text-amber-500 opacity-100"
                              : "text-muted-foreground opacity-45 hover:opacity-100",
                          )}
                        >
                          ★
                        </button>
                      </div>
                    </TableCell>
                    {displayVars.map((v) => (
                      <TableCell key={v} className="max-w-[320px] align-top text-xs">
                        {renderCell(row[v])}
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
              {visibleRows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={Math.max(1, displayVars.length + 1)}
                    className="h-24 text-center text-xs text-muted-foreground"
                  >
                    No rows match your current filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    );
  };

  const renderInteractiveChart = (compact = false) => {
    if (chartData.length === 0) {
      return (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
          Not enough categorical/numeric rows to render a chart yet.
        </div>
      );
    }
    const maxVal = Math.max(...chartData.map((d) => d.value), 1e-9);

    return (
      <div className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold">
              {effectiveValVar === "__count__"
                ? `Distribution by ${labelByVar.get(effectiveCatVar) ?? effectiveCatVar}`
                : `${labelByVar.get(effectiveValVar) ?? effectiveValVar} by ${labelByVar.get(effectiveCatVar) ?? effectiveCatVar}`}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Hover bars for exact values · Computed from {activeRows.length} active rows
            </div>
          </div>

          {!compact && displayVars.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={effectiveCatVar}
                onValueChange={setChartCategoryVar}
              >
                <SelectTrigger className="h-7 w-40 text-xs">
                  <SelectValue placeholder="Category" />
                </SelectTrigger>
                <SelectContent>
                  {displayVars.map((v) => (
                    <SelectItem key={v} value={v}>
                      Group: {labelByVar.get(v) ?? v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={effectiveValVar} onValueChange={setChartValueVar}>
                <SelectTrigger className="h-7 w-40 text-xs">
                  <SelectValue placeholder="Metric" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__count__">Row Count</SelectItem>
                  {numericVars.map((v) => (
                    <SelectItem key={v} value={v}>
                      Metric: {labelByVar.get(v) ?? v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="space-y-2">
          {chartData.slice(0, compact ? 8 : 14).map((item, idx) => {
            const pct = Math.max(2, Math.min(100, (item.value / maxVal) * 100));
            const isHovered = hoveredBarIdx === idx;
            const valStr =
              effectiveValVar === "__count__"
                ? `${item.value}`
                : Math.abs(item.value) >= 1000
                  ? item.value.toLocaleString(undefined, { maximumSignificantDigits: 4 })
                  : Number(item.value.toFixed(3)).toString();
            return (
              <div
                key={item.label}
                onMouseEnter={() => setHoveredBarIdx(idx)}
                onMouseLeave={() => setHoveredBarIdx(null)}
                className="group space-y-0.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="max-w-[68%] truncate font-medium">
                    {item.label}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {valStr}
                    {isHovered && effectiveValVar !== "__count__"
                      ? ` (${item.count} rows)`
                      : ""}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-200",
                      isHovered ? "bg-primary" : "bg-primary/80",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderEntityCards = () => (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {activeRows.slice(0, 18).map(({ row, key }) => {
        const titleVar =
          displayVars.find((v) => /label|title|name|site/i.test(v)) ??
          displayVars[0];
        const titleTerm = titleVar ? row[titleVar] : null;
        const titleStr =
          titleTerm && !isBlankTerm(titleTerm)
            ? isHttpUrl(titleTerm.value)
              ? shortenIri(titleTerm.value, prefixes)
              : titleTerm.value
            : key;

        return (
          <Card key={key} className="border-border/80">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm leading-snug break-words">
                {titleStr}
              </CardTitle>
              <CardDescription className="text-[11px]">
                {titleVar ? labelByVar.get(titleVar) ?? titleVar : "Record"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              {displayVars
                .filter((v) => v !== titleVar)
                .map((v) => {
                  const t = row[v];
                  if (!t || isBlankTerm(t) || !t.value.trim()) return null;
                  return (
                    <div
                      key={v}
                      className="flex flex-col border-t border-border/40 pt-1.5"
                    >
                      <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                        {labelByVar.get(v) ?? v}
                      </span>
                      <div className="mt-0.5 text-xs">{renderCell(t)}</div>
                    </div>
                  );
                })}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );

  return (
    <Card className="border-border shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle className="text-base truncate">
              {question || "Live Graph Discovery Results"}
            </CardTitle>
            <CardDescription className="mt-1 flex flex-wrap items-center gap-2 text-xs">
              {result && (
                <>
                  <Badge variant="accent">
                    {activeRows.length} / {result.rows.length} rows
                  </Badge>
                  <Badge variant="secondary">{result.elapsedMs} ms</Badge>
                  {result.deltaStats && (
                    <Badge variant="outline">
                      +{result.deltaStats.requests} HTTP Range reqs (
                      {Math.round(result.deltaStats.bytes / 1024)} KiB)
                    </Badge>
                  )}
                </>
              )}
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onEnhanceA2UI && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy || !result || !canEnhanceA2UI}
                onClick={onEnhanceA2UI}
                title={
                  canEnhanceA2UI
                    ? "Generate custom A2UI narrative & cards using configured AI"
                    : "Enable WebGPU or API LLM in TopBar to generate AI A2UI"
                }
                className="h-7 text-xs gap-1"
              >
                <Sparkles className="h-3 w-3 text-primary" />
                <span>Enhance with AI A2UI</span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!result}
              onClick={handleExportCsv}
              className="h-7 text-xs gap-1"
            >
              <Download className="h-3 w-3" />
              CSV
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!result}
              onClick={handleExportJson}
              className="h-7 text-xs gap-1"
            >
              <Download className="h-3 w-3" />
              JSON
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!sparql.trim()}
              onClick={() => void handleCopySparql()}
              className="h-7 text-xs gap-1"
            >
              {copiedSql ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedSql ? "Copied" : "SPARQL"}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <AnimatedTabs
          value={activeView}
          onValueChange={setActiveView}
          items={[
            {
              value: "dashboard",
              label: "Dashboard",
              icon: <LayoutDashboard className="h-3.5 w-3.5" />,
              content: (
                <div className="space-y-4">
                  {/* KPI Row */}
                  {result && (
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                      <div className="rounded-lg border border-border bg-muted/25 p-3">
                        <div className="text-[11px] text-muted-foreground">
                          Active Rows
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                          {activeRows.length}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/25 p-3">
                        <div className="text-[11px] text-muted-foreground">
                          Columns
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                          {displayVars.length}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/25 p-3">
                        <div className="text-[11px] text-muted-foreground">
                          {kpiStats.maxVal !== null && kpiStats.primaryNum
                            ? `Max ${labelByVar.get(kpiStats.primaryNum) ?? kpiStats.primaryNum}`
                            : effectiveCatVar
                              ? `Distinct ${labelByVar.get(effectiveCatVar) ?? effectiveCatVar}`
                              : "Query Latency"}
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                          {kpiStats.maxVal !== null
                            ? Number(kpiStats.maxVal.toFixed(3)).toLocaleString()
                            : effectiveCatVar
                              ? kpiStats.uniqueCats
                              : `${result.elapsedMs}ms`}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted/25 p-3">
                        <div className="text-[11px] text-muted-foreground">
                          {kpiStats.avgVal !== null
                            ? "Mean Value"
                            : "Execution Speed"}
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                          {kpiStats.avgVal !== null
                            ? Number(kpiStats.avgVal.toFixed(3)).toLocaleString()
                            : `${result.elapsedMs} ms`}
                        </div>
                      </div>
                    </div>
                  )}

                  {activeRows.length <= 4 && displayVars.length >= 3 ? (
                    renderEntityCards()
                  ) : (
                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                      {chartData.length > 1 && (
                        <div className="xl:col-span-5">
                          {renderInteractiveChart(true)}
                        </div>
                      )}
                      <div
                        className={
                          chartData.length > 1 ? "xl:col-span-7" : "xl:col-span-12"
                        }
                      >
                        {renderDataTable(true)}
                      </div>
                    </div>
                  )}

                  {a2uiMessages.length > 0 && (
                    <div className="border-t border-border/60 pt-4">
                      <A2UISurface
                        messages={a2uiMessages}
                        prefixes={prefixes}
                        onAction={onA2UIAction}
                      />
                    </div>
                  )}
                </div>
              ),
            },
            {
              value: "table",
              label: "Table",
              icon: <TableIcon className="h-3.5 w-3.5" />,
              badge: result ? (
                <span className="rounded bg-muted px-1 text-[10px] font-mono">
                  {activeRows.length}
                </span>
              ) : undefined,
              content: renderDataTable(false),
            },
            {
              value: "chart",
              label: "Chart",
              icon: <BarChart3 className="h-3.5 w-3.5" />,
              content: renderInteractiveChart(false),
            },
            {
              value: "cards",
              label: "Cards",
              icon: <LayoutGrid className="h-3.5 w-3.5" />,
              content: renderEntityCards(),
            },
          ]}
        />
      </CardContent>
    </Card>
  );
}
