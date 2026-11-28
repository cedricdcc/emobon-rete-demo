import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Cpu,
  Loader2,
  Send,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import { A2UISurface } from "@/a2ui/A2UISurface";
import { buildSmartA2UISurface } from "@/a2ui/smartSurface";
import type { A2UIAction, A2UIMessage } from "@/a2ui/types";
import { AgentTracePanel } from "@/components/AgentTracePanel";
import { DatasetCardSheet } from "@/components/DatasetCardSheet";
import { DiscoveryStrip } from "@/components/DiscoveryStrip";
import { DropOverlay } from "@/components/DropOverlay";
import { TopBar } from "@/components/TopBar";
import { Workbench } from "@/components/Workbench";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMOBON_STARTERS, type StarterQuery } from "@/data/starters";
import {
  generateA2UIForResults,
  runNaturalLanguageQuery,
  type AgentTraceStep,
} from "@/lib/assistant";
import {
  createDefaultLLMConfig,
  PROVIDER_PRESETS,
  type LLMConfig,
} from "@/lib/llm";
import { getEmbedClient, type EmbedModelState } from "@/lib/embedClient";
import { ReteWorkerClient } from "@/lib/reteClient";
import {
  buildEntityConnectionSparql,
  buildMultiEntityConnectionSparql,
} from "@/lib/schemaTools";
import { formatBytes } from "@/lib/utils";
import { getWebGPUClient, type WebGPUModelState } from "@/lib/webgpuClient";
import type {
  GraphMetadata,
  QueryExecutionResult,
  RangeStats,
  SchemaContext,
} from "@/types/rdf";

export function App() {
  const clientRef = useRef<ReteWorkerClient | null>(null);

  const [darkMode, setDarkMode] = useState(false);
  const [metadata, setMetadata] = useState<GraphMetadata | null>(null);
  const [liveStats, setLiveStats] = useState<RangeStats | null>(null);
  const [lastDelta, setLastDelta] = useState<{
    requests: number;
    bytes: number;
  } | null>(null);
  const [schema, setSchema] = useState<SchemaContext | null>(null);

  const [unionDefault, setUnionDefault] = useState(false);
  const [reason, setReason] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);

  // Strictly in-memory transient LLM settings — never persisted anywhere.
  const [llmConfig, setLlmConfig] = useState<LLMConfig>(createDefaultLLMConfig);
  const [webgpuState, setWebgpuState] = useState<WebGPUModelState>(() =>
    getWebGPUClient().getState(),
  );
  const [embedState, setEmbedState] = useState<EmbedModelState>(() =>
    getEmbedClient().getState(),
  );

  const [question, setQuestion] = useState(EMOBON_STARTERS[0].question);
  const [activeStarterId, setActiveStarterId] = useState<string | null>(
    EMOBON_STARTERS[0].id,
  );
  const [sparql, setSparql] = useState(EMOBON_STARTERS[0].sparql);
  const [result, setResult] = useState<QueryExecutionResult | null>(null);
  const [a2uiMessages, setA2UIMessages] = useState<A2UIMessage[]>([]);
  const [trace, setTrace] = useState<AgentTraceStep[]>([]);

  const [isLoadingGraph, setIsLoadingGraph] = useState(true);
  const [busyPhase, setBusyPhase] = useState<string | null>(null);
  const [isRunningAgent, setIsRunningAgent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  useEffect(() => {
    const webgpu = getWebGPUClient();
    const unsubWebgpu = webgpu.subscribe(setWebgpuState);
    const embed = getEmbedClient();
    const unsubEmbed = embed.subscribe(setEmbedState);
    return () => {
      unsubWebgpu();
      webgpu.terminate();
      unsubEmbed();
      embed.terminate();
    };
  }, []);

  const runStarter = useCallback(
    async (
      starter: StarterQuery,
      clientOverride?: ReteWorkerClient,
      opts?: { unionDefault?: boolean; reason?: boolean },
    ) => {
      const client = clientOverride ?? clientRef.current;
      if (!client) return;
      setError(null);
      setNotice(null);
      setActiveStarterId(starter.id);
      setQuestion(starter.question);
      setSparql(starter.sparql);
      setBusyPhase("Executing SPARQL against .rete via HTTP Range...");
      try {
        const res = await client.query(starter.sparql, {
          unionDefault: opts?.unionDefault ?? unionDefault,
          reason: opts?.reason ?? reason,
        });
        setResult(res);
        setLiveStats(res.stats);
        setLastDelta(res.deltaStats);
        setA2UIMessages(starter.buildA2UI(res));
        setTrace([
          {
            id: "starter-exec",
            label: `Curated Starter: ${starter.label}`,
            status: "done",
            durationMs: res.elapsedMs,
            summary: `${res.rows.length} rows returned via local WASM`,
            metrics: res.deltaStats
              ? {
                  rangeReqs: res.deltaStats.requests,
                  rangeBytes: res.deltaStats.bytes,
                }
              : undefined,
          },
        ]);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyPhase(null);
      }
    },
    [unionDefault, reason],
  );

  const loadHostedEmobon = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    setIsLoadingGraph(true);
    setError(null);
    setNotice(null);
    try {
      const baseHref = new URL(
        import.meta.env.BASE_URL,
        window.location.origin,
      ).href;
      const reteUrl =
        import.meta.env.VITE_RETE_URL?.trim() ||
        new URL("emobon.rete", baseHref).href;
      const schemaUrl = new URL("schema-context.json", baseHref).href;

      const [meta, schemaRes] = await Promise.all([
        client.openUrl(reteUrl, "emobon.rete"),
        fetch(schemaUrl).then((r) => (r.ok ? (r.json() as Promise<SchemaContext>) : null)),
      ]);
      setMetadata(meta);
      setLiveStats(meta.stats);
      if (schemaRes) {
        setSchema({
          ...schemaRes,
          classLinks:
            meta.classLinks.length >= (schemaRes.classLinks?.length ?? 0)
              ? meta.classLinks
              : schemaRes.classLinks,
        });
      }
      if (meta.info.namedGraphs > 0) {
        setUnionDefault(true);
      }
      await runStarter(EMOBON_STARTERS[0], client, {
        unionDefault: meta.info.namedGraphs > 0,
        reason: false,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoadingGraph(false);
    }
  }, [runStarter]);

  useEffect(() => {
    const client = new ReteWorkerClient();
    clientRef.current = client;
    void loadHostedEmobon();
    return () => {
      client.terminate();
      clientRef.current = null;
    };
  }, [loadHostedEmobon]);

  const handleLoadWebGPU = useCallback(
    async (configOverride?: LLMConfig) => {
      const cfg = configOverride ?? llmConfig;
      const modelId = cfg.model.trim() || PROVIDER_PRESETS.webgpu.defaultModel;
      setError(null);
      setNotice(null);
      try {
        const loaded = await getWebGPUClient().ensureLoaded(
          modelId,
          cfg.webgpuDtype,
        );
        setNotice(
          `Loaded "${loaded.modelId}" (${loaded.dtype}) in browser WebGPU memory. Nothing is sent to a server.`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [llmConfig],
  );

  const handleEnableAndLoadLocalWebGPU = useCallback(() => {
    const nextConfig: LLMConfig = {
      ...llmConfig,
      provider: "webgpu",
      model: PROVIDER_PRESETS.webgpu.defaultModel,
      baseUrl: "",
    };
    setLlmConfig(nextConfig);
    void handleLoadWebGPU(nextConfig);
  }, [llmConfig, handleLoadWebGPU]);

  const handleLoadLocalFile = useCallback(
    async (file: File) => {
      const client = clientRef.current;
      if (!client) return;
      if (!file.name.endsWith(".rete")) {
        setError(`Expected a .rete file, got "${file.name}".`);
        return;
      }
      setIsLoadingGraph(true);
      setError(null);
      setNotice(null);
      setActiveStarterId(null);
      try {
        const buffer = await file.arrayBuffer();
        const meta = await client.openBytes(buffer, file.name);
        setMetadata(meta);
        setLiveStats(null);
        setLastDelta(null);

        const useUnion = meta.info.namedGraphs > 0;
        setUnionDefault(useUnion);

        setBusyPhase("Introspecting schema from dropped .rete file...");
        const introspected = await client.introspectSchema(file.name);
        setSchema({
          ...introspected,
          classLinks: introspected.classLinks ?? meta.classLinks,
        });

        const sampleSparql = "SELECT * WHERE { ?s ?p ?o } LIMIT 25";
        setQuestion(`Preview triples in ${file.name}`);
        setSparql(sampleSparql);
        const res = await client.query(sampleSparql, {
          unionDefault: useUnion,
          reason,
        });
        setResult(res);
        const smart = buildSmartA2UISurface({
          question: `Loaded ${file.name} in browser memory`,
          sparql: sampleSparql,
          result: res,
          prefixes: introspected.prefixes,
          summaryText: `Introspected ${introspected.classes.length} classes, ${introspected.predicates.length} predicates, and ${(introspected.classLinks ?? []).length} triple paths.`,
        });
        setA2UIMessages(smart.messages);
        setTrace([
          {
            id: "local-introspect",
            label: `Loaded ${file.name} in memory`,
            status: "done",
            durationMs: res.elapsedMs,
            summary: `${meta.info.quads.toLocaleString()} triples · ${smart.layoutLabel}`,
          },
        ]);
        setNotice(
          `Loaded "${file.name}" into browser memory (${meta.info.quads.toLocaleString()} triples) and auto-generated schema grounding.`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyPhase(null);
        setIsLoadingGraph(false);
      }
    },
    [reason],
  );

  const canUseAI =
    llmConfig.provider === "vector" ||
    llmConfig.provider === "webgpu" ||
    llmConfig.provider === "custom" ||
    llmConfig.apiKey.trim().length > 0;

  const executeManualSparql = useCallback(
    async (queryText: string, displayQuestion?: string) => {
      const client = clientRef.current;
      if (!client || !queryText.trim()) return;
      setError(null);
      setNotice(null);
      setActiveStarterId(null);
      setSparql(queryText);
      if (displayQuestion) setQuestion(displayQuestion);
      setBusyPhase("Running SPARQL query...");
      try {
        const res = await client.query(queryText, { unionDefault, reason });
        setResult(res);
        setLiveStats(res.stats);
        setLastDelta(res.deltaStats);

        const aiReady =
          llmConfig.provider === "vector"
            ? false
            : llmConfig.provider === "webgpu"
              ? webgpuState.status === "ready"
              : llmConfig.apiKey.trim().length > 0;

        if (aiReady) {
          setBusyPhase("Generating A2UI cards for query results...");
          const { messages, layoutLabel } = await generateA2UIForResults(
            llmConfig,
            displayQuestion || "Custom SPARQL Query",
            queryText,
            res,
            schema?.prefixes,
          );
          setA2UIMessages(messages);
          setTrace([
            {
              id: "manual-exec",
              label: "Manual SPARQL Execution",
              status: "done",
              durationMs: res.elapsedMs,
              summary: `${res.rows.length} rows · ${layoutLabel}`,
              metrics: res.deltaStats
                ? {
                    rangeReqs: res.deltaStats.requests,
                    rangeBytes: res.deltaStats.bytes,
                  }
                : undefined,
            },
          ]);
        } else {
          const smart = buildSmartA2UISurface({
            question: displayQuestion || "Custom SPARQL Query",
            sparql: queryText,
            result: res,
            prefixes: schema?.prefixes,
          });
          setA2UIMessages(smart.messages);
          setTrace([
            {
              id: "manual-exec",
              label: "Manual SPARQL Execution",
              status: "done",
              durationMs: res.elapsedMs,
              summary: `${res.rows.length} rows · ${smart.layoutLabel}`,
            },
          ]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyPhase(null);
      }
    },
    [unionDefault, reason, llmConfig, webgpuState.status, schema],
  );

  const handleAskQuestion = useCallback(
    async (promptText?: string) => {
      const q = (promptText ?? question).trim();
      const client = clientRef.current;
      if (!q || !client) return;

      if (!canUseAI) {
        setError(
          "Enter a transient LLM API key in the top-right 'AI Model / Key' menu, or click 'Load Gemma 3 1B (WebGPU)' to run an AI model completely inside your browser.",
        );
        return;
      }

      if (!schema) {
        setError("Schema context is still loading—please wait a moment.");
        return;
      }

      setError(null);
      setNotice(null);
      setActiveStarterId(null);
      setQuestion(q);
      setIsRunningAgent(true);

      try {
        const outcome = await runNaturalLanguageQuery({
          question: q,
          schema,
          config: llmConfig,
          reteClient: client,
          unionDefault,
          reason,
          onPhase: (phase) => {
            if (phase === "grounding")
              setBusyPhase(
                llmConfig.provider === "vector"
                  ? "Vectorizing question against graph property paths & rewriting..."
                  : "Vector-grounding entities & property paths...",
              );
            else if (phase === "loading-model")
              setBusyPhase("Loading WebGPU model in browser memory...");
            else if (phase === "generating-sparql")
              setBusyPhase("Streaming SPARQL query from model...");
            else if (phase === "executing")
              setBusyPhase("Running SPARQL locally on .rete...");
            else if (phase === "retrying")
              setBusyPhase("Diagnosing & repairing SPARQL query...");
            else setBusyPhase("Generating summary & shadcn/ui A2UI cards...");
          },
          onTrace: (steps) => setTrace(steps),
          onSparql: (generated) => setSparql(generated),
        });

        setSparql(outcome.sparql);
        setResult(outcome.result);
        setLiveStats(outcome.result.stats);
        setLastDelta(outcome.result.deltaStats);
        setA2UIMessages(outcome.a2uiMessages);
        setTrace(outcome.trace);

        if (outcome.retried) {
          setNotice("SPARQL was automatically repaired once and re-executed.");
        } else if (outcome.usedFallbackUI) {
          setNotice("Rendered deterministic shape-aware shadcn/ui cards.");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsRunningAgent(false);
        setBusyPhase(null);
      }
    },
    [question, canUseAI, llmConfig, schema, unionDefault, reason],
  );

  const handleA2UIAction = useCallback(
    (action: A2UIAction) => {
      if (action.name === "run_multi_concept_sparql") {
        const selectedUris = Array.isArray(action.context?.selectedUris)
          ? (action.context.selectedUris as string[])
          : [];
        const selectedLabels = Array.isArray(action.context?.selectedLabels)
          ? (action.context.selectedLabels as string[])
          : [];
        if (selectedUris.length > 0 && schema) {
          const query = buildMultiEntityConnectionSparql(
            selectedUris,
            schema.prefixes,
          );
          void executeManualSparql(
            query,
            `Resources linked to: ${selectedLabels.join(", ") || "selected concepts"}`,
          );
        }
        return;
      }
      if (action.name === "run_sparql" && action.sparql) {
        void executeManualSparql(action.sparql, action.prompt || action.label);
        return;
      }
      if (action.name === "open_url" && action.url) {
        window.open(action.url, "_blank", "noopener,noreferrer");
        return;
      }
      if (action.prompt) {
        setQuestion(action.prompt);
        void handleAskQuestion(action.prompt);
      }
    },
    [executeManualSparql, handleAskQuestion, schema],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAskQuestion();
  };

  const isVector = llmConfig.provider === "vector";
  const isWebGPU = llmConfig.provider === "webgpu";
  const isModelLoading = isWebGPU && webgpuState.status === "loading";
  const isEmbedLoading = isVector && embedState.status === "loading";
  const isBusy =
    isLoadingGraph ||
    busyPhase !== null ||
    isModelLoading ||
    isEmbedLoading ||
    isRunningAgent;

  const loadingText = isEmbedLoading
    ? (() => {
        const pct =
          embedState.progress?.progress != null
            ? `${Math.round(embedState.progress.progress)}%`
            : "";
        const file = embedState.progress?.file
          ? ` (${embedState.progress.file})`
          : "";
        return `Downloading 23 MB MiniLM vector encoder ${pct}${file}...`;
      })()
    : isModelLoading
      ? (() => {
          const pct =
            webgpuState.progress?.progress != null
              ? `${Math.round(webgpuState.progress.progress)}%`
              : "";
          const file = webgpuState.progress?.file
            ? ` (${webgpuState.progress.file})`
            : "";
          const bytes =
            webgpuState.progress?.loaded != null &&
            webgpuState.progress?.total != null
              ? ` · ${formatBytes(webgpuState.progress.loaded)} / ${formatBytes(webgpuState.progress.total)}`
              : "";
          return `Downloading & compiling WebGPU model in browser ${pct}${file}${bytes}...`;
        })()
      : busyPhase;

  const askButtonLabel = isVector
    ? "Ask (Vector Search)"
    : isWebGPU
      ? webgpuState.status === "ready"
        ? "Ask Local AI"
        : "Load & Ask (WebGPU)"
      : canUseAI
        ? "Ask Assistant"
        : "Ask (Needs AI)";

  return (
    <TooltipProvider delayDuration={200}>
      <div className="min-h-screen flex flex-col">
        <DropOverlay onDropReteFile={handleLoadLocalFile} />

        <TopBar
          metadata={metadata}
          liveStats={liveStats}
          lastDelta={lastDelta}
          isLoadingGraph={isLoadingGraph}
          unionDefault={unionDefault}
          onUnionDefaultChange={setUnionDefault}
          reason={reason}
          onReasonChange={setReason}
          onOpenCard={() => setCardOpen(true)}
          onLoadLocalFile={handleLoadLocalFile}
          onResetToEmobon={loadHostedEmobon}
          llmConfig={llmConfig}
          onLLMConfigChange={setLlmConfig}
          embedState={embedState}
          onLoadEmbed={() => void getEmbedClient().ensureLoaded()}
          onUnloadEmbed={() => void getEmbedClient().unload()}
          webgpuState={webgpuState}
          onLoadWebGPU={() => void handleLoadWebGPU()}
          onUnloadWebGPU={() => void getWebGPUClient().unload()}
          onCheckWebGPU={() => void getWebGPUClient().checkWebGPU()}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
        />

        <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 px-4 py-6 sm:px-6">
          <Card className="border-primary/20 bg-card/95 shadow-sm">
            <CardContent className="p-4 sm:p-5 space-y-3.5">
              <form
                onSubmit={handleSubmit}
                className="flex flex-col gap-2 sm:flex-row"
              >
                <div className="relative flex-1">
                  <Sparkles className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
                  <Input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="Ask anything about EMO-BON observatories, MetaGOflow crates, formats, or variables..."
                    className="h-10 pl-9 pr-3 text-sm"
                    disabled={isLoadingGraph}
                  />
                </div>
                <Button
                  type="submit"
                  className="h-10 px-5"
                  disabled={isBusy || !question.trim()}
                >
                  {busyPhase || isModelLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span>{askButtonLabel}</span>
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground mr-1">
                  Zero-key live starters:
                </span>
                {EMOBON_STARTERS.map((s) => (
                  <Button
                    key={s.id}
                    type="button"
                    size="sm"
                    variant={activeStarterId === s.id ? "default" : "outline"}
                    className="h-7 rounded-full text-xs"
                    disabled={isBusy}
                    onClick={() => void runStarter(s)}
                  >
                    {s.label}
                  </Button>
                ))}
                {!canUseAI && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="ml-auto h-7 rounded-full text-xs gap-1.5"
                    disabled={isBusy}
                    onClick={handleEnableAndLoadLocalWebGPU}
                  >
                    <Cpu className="h-3.5 w-3.5 text-primary" />
                    Load Qwen 2.5 Coder 1.5B (WebGPU)
                  </Button>
                )}
                {isVector && (
                  <Badge variant="accent" className="ml-auto text-[11px]">
                    <Sparkles className="h-3 w-3" />
                    {embedState.status === "ready"
                      ? `Vector Engine · 23 MB MiniLM (${embedState.indexedDocs} vectors)`
                      : embedState.status === "fallback"
                        ? "Vector Engine · Lexical Cosine (offline)"
                        : "Vector Engine · 23 MB MiniLM · Zero Key"}
                  </Badge>
                )}
                {isWebGPU && webgpuState.status === "ready" && (
                  <Badge variant="accent" className="ml-auto text-[11px]">
                    <Cpu className="h-3 w-3" />
                    {webgpuState.modelId} ({webgpuState.dtype}) · 100% local
                  </Badge>
                )}
                {!isVector && !isWebGPU && !canUseAI && (
                  <Badge
                    variant="outline"
                    className="hidden lg:inline-flex text-[11px]"
                  >
                    <TerminalSquare className="h-3 w-3" />
                    No key needed for starters
                  </Badge>
                )}
              </div>

              {loadingText && (
                <div className="flex items-center gap-2 text-xs text-primary font-medium">
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  <span className="truncate">{loadingText}</span>
                </div>
              )}

              <DiscoveryStrip
                question={question}
                schema={schema}
                disabled={isBusy}
                onExploreEntity={(entry) => {
                  const prefixes = schema?.prefixes ?? {};
                  const query = buildEntityConnectionSparql(entry.uri, prefixes);
                  void executeManualSparql(
                    query,
                    `Resources connected to "${entry.label}" (${entry.classCurie})`,
                  );
                }}
                onExplorePredicate={(curie, iri) => {
                  const query = `SELECT DISTINCT ?subject ?value WHERE {\n  ?subject <${iri}> ?value .\n} LIMIT 25`;
                  void executeManualSparql(
                    query,
                    `Sample triples using ${curie}`,
                  );
                }}
              />
            </CardContent>
          </Card>

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Action needed</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {notice && !error && (
            <Alert variant="info">
              <Sparkles className="h-4 w-4" />
              <AlertTitle>Info</AlertTitle>
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}

          <AgentTracePanel steps={trace} isRunning={isRunningAgent} />

          {isLoadingGraph && a2uiMessages.length === 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-64 w-full md:col-span-3" />
            </div>
          ) : (
            <A2UISurface
              messages={a2uiMessages}
              prefixes={schema?.prefixes}
              onAction={handleA2UIAction}
            />
          )}

          <Workbench
            sparql={sparql}
            onSparqlChange={setSparql}
            onRunSparql={() => void executeManualSparql(sparql)}
            onGenerateA2UI={() => {
              if (!result) return;
              setBusyPhase("Generating A2UI cards...");
              void generateA2UIForResults(
                llmConfig,
                question || "Manual SPARQL Query",
                sparql,
                result,
                schema?.prefixes,
              )
                .then(({ messages }) => setA2UIMessages(messages))
                .catch((err) =>
                  setError(err instanceof Error ? err.message : String(err)),
                )
                .finally(() => setBusyPhase(null));
            }}
            hasApiKey={
              isVector
                ? true
                : isWebGPU
                  ? webgpuState.status === "ready"
                  : canUseAI
            }
            isBusy={isBusy}
            result={result}
            a2uiMessages={a2uiMessages}
            trace={trace}
            prefixes={schema?.prefixes}
          />
        </main>

        <DatasetCardSheet
          open={cardOpen}
          onOpenChange={setCardOpen}
          metadata={metadata}
          schema={schema}
        />
      </div>
    </TooltipProvider>
  );
}

export default App;
