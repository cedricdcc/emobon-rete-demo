import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  FileSearch,
  Play,
  Sparkles,
  Table as TableIcon,
} from "lucide-react";
import type { A2UIMessage } from "@/a2ui/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { AgentTraceStep } from "@/lib/assistant";
import { formatBytes, isHttpUrl, shortenIri } from "@/lib/utils";
import type { QueryExecutionResult } from "@/types/rdf";

interface WorkbenchProps {
  sparql: string;
  onSparqlChange: (val: string) => void;
  onRunSparql: () => void;
  onGenerateA2UI?: () => void;
  hasApiKey: boolean;
  isBusy: boolean;
  result: QueryExecutionResult | null;
  a2uiMessages: A2UIMessage[];
  trace: AgentTraceStep[];
  prefixes?: Record<string, string>;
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

export function Workbench({
  sparql,
  onSparqlChange,
  onRunSparql,
  onGenerateA2UI,
  hasApiKey,
  isBusy,
  result,
  a2uiMessages,
  trace,
  prefixes,
}: WorkbenchProps) {
  const [expanded, setExpanded] = useState(false);
  const [tableFilter, setTableFilter] = useState("");
  const [copiedA2UI, setCopiedA2UI] = useState(false);

  const filteredRows = useMemo(() => {
    if (!result) return [];
    const q = tableFilter.trim().toLowerCase();
    if (!q) return result.rows;
    return result.rows.filter((row) =>
      result.vars.some((v) =>
        (row[v]?.value ?? "").toLowerCase().includes(q),
      ),
    );
  }, [result, tableFilter]);

  const a2uiJson = useMemo(
    () => JSON.stringify(a2uiMessages, null, 2),
    [a2uiMessages],
  );

  const handleExportCsv = () => {
    if (!result) return;
    const esc = (val: string) =>
      /[",\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
    const header = result.vars.map(esc).join(",");
    const body = filteredRows.map((row) =>
      result.vars.map((v) => esc(row[v]?.value ?? "")).join(","),
    );
    downloadFile("emobon-results.csv", [header, ...body].join("\n"), "text/csv");
  };

  const handleExportJson = () => {
    if (!result) return;
    downloadFile(
      "emobon-results.json",
      JSON.stringify(filteredRows, null, 2),
      "application/json",
    );
  };

  const handleCopyA2UI = async () => {
    await navigator.clipboard.writeText(a2uiJson);
    setCopiedA2UI(true);
    setTimeout(() => setCopiedA2UI(false), 1500);
  };

  return (
    <Card>
      <CardHeader
        className="cursor-pointer select-none py-3.5"
        onClick={() => setExpanded((e) => !e)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold">
              SPARQL Workbench & Raw Inspector
            </span>
            {result && (
              <>
                <Badge variant="secondary">
                  {result.rows.length}{" "}
                  {result.rows.length === 1 ? "row" : "rows"}
                </Badge>
                <Badge variant="outline">{result.elapsedMs} ms</Badge>
                {result.deltaStats && (
                  <Badge variant="outline" className="hidden sm:inline-flex">
                    +{result.deltaStats.requests} reqs · +
                    {formatBytes(result.deltaStats.bytes)}
                  </Badge>
                )}
              </>
            )}
          </div>
          <Button variant="ghost" size="sm" type="button">
            {expanded ? (
              <>
                <ChevronUp className="h-4 w-4" />
                <span>Hide</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-4 w-4" />
                <span>Inspect SPARQL / Table / Prompts / A2UI</span>
              </>
            )}
          </Button>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="border-t border-border pt-4">
          <Tabs defaultValue="sparql">
            <TabsList className="flex-wrap h-auto">
              <TabsTrigger value="sparql">
                <Code2 className="h-3.5 w-3.5" />
                SPARQL Editor
              </TabsTrigger>
              <TabsTrigger value="table">
                <TableIcon className="h-3.5 w-3.5" />
                Raw Table ({result?.rows.length ?? 0})
              </TabsTrigger>
              <TabsTrigger value="prompts">
                <FileSearch className="h-3.5 w-3.5" />
                Prompt & Trace ({trace.length})
              </TabsTrigger>
              <TabsTrigger value="a2ui">
                <Sparkles className="h-3.5 w-3.5" />
                A2UI JSON
              </TabsTrigger>
            </TabsList>

            <TabsContent value="sparql" className="space-y-3">
              <Textarea
                value={sparql}
                onChange={(e) => onSparqlChange(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    onRunSparql();
                  }
                }}
                rows={Math.max(10, Math.min(28, sparql.split("\n").length + 2))}
                className="font-mono text-xs leading-relaxed"
                spellCheck={false}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  Tip: Press Ctrl+Enter (Cmd+Enter on Mac) to execute locally in
                  WASM.
                </span>
                <div className="flex items-center gap-2">
                  {hasApiKey && result && onGenerateA2UI && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={onGenerateA2UI}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                      Generate A2UI Cards
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={isBusy || !sparql.trim()}
                    onClick={onRunSparql}
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run SPARQL
                  </Button>
                </div>
              </div>

              {result && result.warnings.length > 0 && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>
                    SPARQL Engine Warnings ({result.warnings.length})
                  </AlertTitle>
                  <AlertDescription className="space-y-1">
                    {result.warnings.map((w, idx) => (
                      <div key={idx}>
                        <span className="font-medium">{w.function}:</span>{" "}
                        {w.message}
                      </div>
                    ))}
                  </AlertDescription>
                </Alert>
              )}
            </TabsContent>

            <TabsContent value="table" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Input
                  value={tableFilter}
                  onChange={(e) => setTableFilter(e.target.value)}
                  placeholder="Filter rows..."
                  className="max-w-xs"
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!result || filteredRows.length === 0}
                    onClick={handleExportCsv}
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!result || filteredRows.length === 0}
                    onClick={handleExportJson}
                  >
                    <Download className="h-3.5 w-3.5" />
                    JSON
                  </Button>
                </div>
              </div>

              {result && filteredRows.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {result.vars.map((v) => (
                        <TableHead key={v}>?{v}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRows.slice(0, 200).map((row, idx) => (
                      <TableRow key={idx}>
                        {result.vars.map((v) => {
                          const term = row[v];
                          if (!term) {
                            return (
                              <TableCell
                                key={v}
                                className="text-xs text-muted-foreground italic"
                              >
                                —
                              </TableCell>
                            );
                          }
                          return (
                            <TableCell key={v} className="max-w-sm text-xs">
                              {term.kind === "iri" && isHttpUrl(term.value) ? (
                                <a
                                  href={term.value}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-primary hover:underline break-all"
                                >
                                  <span>
                                    {shortenIri(term.value, prefixes)}
                                  </span>
                                  <ArrowUpRight className="h-3 w-3 shrink-0" />
                                </a>
                              ) : (
                                <span className="break-words">
                                  {term.value}
                                </span>
                              )}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  No rows to display.
                </div>
              )}
            </TabsContent>

            <TabsContent value="prompts" className="space-y-3">
              {trace.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  Ask a natural-language question with WebGPU or an API key to inspect the exact prompts, few-shot retrieval, and raw model outputs.
                </div>
              ) : (
                <div className="space-y-3">
                  {trace.map((step) => (
                    <div
                      key={step.id}
                      className="rounded-lg border border-border p-3 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">{step.label}</span>
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline">{step.status}</Badge>
                          {step.durationMs != null && (
                            <Badge variant="secondary" className="font-mono">
                              {step.durationMs} ms
                            </Badge>
                          )}
                        </div>
                      </div>
                      {step.summary && (
                        <p className="text-muted-foreground">{step.summary}</p>
                      )}
                      {step.detail && (
                        <pre className="whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-[11px]">
                          {step.detail}
                        </pre>
                      )}
                      {step.promptMessages && step.promptMessages.length > 0 && (
                        <details className="rounded border border-border/70 bg-muted/30 p-2">
                          <summary className="cursor-pointer font-medium">
                            Exact Prompt Messages ({step.promptMessages.length})
                          </summary>
                          <div className="mt-2 space-y-2">
                            {step.promptMessages.map((m, idx) => (
                              <div key={idx} className="space-y-1">
                                <Badge variant="secondary" className="text-[10px]">
                                  {m.role}
                                </Badge>
                                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-background p-2 font-mono text-[11px]">
                                  {m.content}
                                </pre>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                      {step.rawOutput && (
                        <details className="rounded border border-border/70 bg-muted/30 p-2">
                          <summary className="cursor-pointer font-medium">
                            Raw Model Output
                          </summary>
                          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded bg-background p-2 font-mono text-[11px]">
                            {step.rawOutput}
                          </pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="a2ui" className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  Live A2UI v0.9 JSON payload rendered by the shadcn/ui surface
                  above
                </span>
                <Button variant="outline" size="sm" onClick={handleCopyA2UI}>
                  <Copy className="h-3.5 w-3.5" />
                  {copiedA2UI ? "Copied" : "Copy JSON"}
                </Button>
              </div>
              <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs">
                {a2uiJson}
              </pre>
            </TabsContent>
          </Tabs>
        </CardContent>
      )}
    </Card>
  );
}
