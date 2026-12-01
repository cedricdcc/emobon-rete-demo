import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Compass,
  Cpu,
  Loader2,
  Send,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import { buildSmartA2UISurface } from "@/a2ui/smartSurface";
import type { A2UIAction, A2UIMessage } from "@/a2ui/types";
import { AgentTracePanel } from "@/components/AgentTracePanel";
import { DatasetCardSheet } from "@/components/DatasetCardSheet";
import {
  DiscoveryNotebook,
  type DiscoveryStageId,
} from "@/components/discovery/DiscoveryNotebook";
import { InteractiveDataView } from "@/components/discovery/InteractiveDataView";
import { DropOverlay } from "@/components/DropOverlay";
import { TopBar } from "@/components/TopBar";
import { Workbench } from "@/components/Workbench";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMOBON_STARTERS, type StarterQuery } from "@/data/starters";
import {
  generateA2UIForResults,
  groundQuestionForDiscovery,
  runNaturalLanguageQuery,
  type AgentTraceStep,
} from "@/lib/assistant";
import {
  createDefaultLLMConfig,
  PROVIDER_PRESETS,
  type LLMConfig,
} from "@/lib/llm";
import {
  getEmbedClient,
  getEmbedModelPreset,
  type EmbedModelState,
} from "@/lib/embedClient";
import {
  buildQueryGraphFromGrounding,
  buildQueryGraphFromStarter,
  createEmptyQueryGraph,
  type CompiledColumnMeta,
  type QueryGraphState,
  type SuggestedClassItem,
  type SuggestedEntityItem,
} from "@/lib/queryGraph";
import { ReteWorkerClient } from "@/lib/reteClient";
import { buildMultiEntityConnectionSparql } from "@/lib/schemaTools";
import type { LiveBridgeEdge, PlannedGraphPath } from "@/lib/vectorGrounding";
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

  // 4-Stage Progressive SPARQL Discovery state
  const [pauseAtStep1, setPauseAtStep1] = useState(false);
  const [queryGraph, setQueryGraph] = useState<QueryGraphState>(
    createEmptyQueryGraph,
  );
  const [openStageIds, setOpenStageIds] = useState<DiscoveryStageId[]>([]);
  const [suggestedClasses, setSuggestedClasses] = useState<SuggestedClassItem[]>(
    [],
  );
  const [suggestedEntities, setSuggestedEntities] = useState<
    SuggestedEntityItem[]
  >([]);
  const [bridgedVia, setBridgedVia] = useState<string[]>([]);
  const [alternativePaths, setAlternativePaths] = useState<PlannedGraphPath[]>(
    [],
  );
  const [complexityReason, setComplexityReason] = useState<string | null>(null);
  const [liveBridges, setLiveBridges] = useState<LiveBridgeEdge[]>([]);
  const [compiledColumns, setCompiledColumns] = useState<CompiledColumnMeta[]>(
    [],
  );
  const [liveTriggerNonce, setLiveTriggerNonce] = useState(0);
  const [customSparqlActive, setCustomSparqlActive] = useState(false);

  const schemaRef = useRef<SchemaContext | null>(null);
  useEffect(() => {
    schemaRef.current = schema;
  }, [schema]);

  const handleGraphChange = useCallback(
    (next: QueryGraphState, shouldRunLive = false) => {
      setQueryGraph(next);
      setCustomSparqlActive(false);
      if (shouldRunLive) {
        setLiveTriggerNonce((n) => n + 1);
      }
    },
    [],
  );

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
      opts?: { unionDefault?: boolean; reason?: boolean; schemaOverride?: SchemaContext | null },
    ) => {
      const client = clientOverride ?? clientRef.current;
      if (!client) return;
      setError(null);
      setNotice(null);
      setCustomSparqlActive(false);
      setActiveStarterId(starter.id);
      setQuestion(starter.question);
      setSparql(starter.sparql);
      const activeSchema = opts?.schemaOverride ?? schemaRef.current;
      if (activeSchema) {
        const starterGraph = buildQueryGraphFromStarter(starter.id, activeSchema);
        if (starterGraph) {
          setQueryGraph(starterGraph);
          setSuggestedClasses(
            starterGraph.nodes.map((n) => ({
              classCurie: n.classCurie,
              score: 1,
              role: "endgoal",
            })),
          );
          setSuggestedEntities([]);
          setBridgedVia([]);
          setAlternativePaths([]);
          setComplexityReason(null);
          setOpenStageIds([]);
        }
      }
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
      let loadedSchema: SchemaContext | null = null;
      if (schemaRes) {
        const mergedLinksMap = new Map<string, (typeof meta.classLinks)[number]>();
        for (const l of schemaRes.classLinks ?? []) {
          mergedLinksMap.set(`${l.subjectClass}|${l.predicate}|${l.objectClass}`, l);
        }
        for (const l of meta.classLinks ?? []) {
          const key = `${l.subjectClass}|${l.predicate}|${l.objectClass}`;
          if (!mergedLinksMap.has(key)) mergedLinksMap.set(key, l);
        }
        loadedSchema = {
          ...schemaRes,
          classLinks: Array.from(mergedLinksMap.values()),
        };
        setSchema(loadedSchema);
      }
      if (meta.info.namedGraphs > 0) {
        setUnionDefault(true);
      }
      await runStarter(EMOBON_STARTERS[0], client, {
        unionDefault: meta.info.namedGraphs > 0,
        reason: false,
        schemaOverride: loadedSchema,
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
        setQueryGraph(createEmptyQueryGraph());
        setSuggestedClasses([]);
        setSuggestedEntities([]);
        setBridgedVia([]);
        setAlternativePaths([]);
        setComplexityReason(
          `Browsing ${introspected.classes.length} introspected classes from "${file.name}" — pick classes below to explore.`,
        );
        setOpenStageIds(["discover"]);
        setCustomSparqlActive(false);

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
      setCustomSparqlActive(true);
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

  const handleBrowseClasses = useCallback(() => {
    setError(null);
    setNotice(null);
    setCustomSparqlActive(false);
    setSuggestedClasses([]);
    setSuggestedEntities([]);
    setBridgedVia([]);
    setAlternativePaths([]);
    setComplexityReason(
      "Browse any class in the schema, select one or more to auto-bridge relations, and gather live rows.",
    );
    setOpenStageIds(["discover"]);
  }, []);

  const handleLiveCompiledSparql = useCallback(
    (nextSparql: string, cols: CompiledColumnMeta[]) => {
      setCompiledColumns(cols);
      if (!customSparqlActive) {
        setSparql(nextSparql);
      }
    },
    [customSparqlActive],
  );

  const handleLiveExecutionResult = useCallback(
    (payload: {
      sparql: string;
      columns: CompiledColumnMeta[];
      result: QueryExecutionResult;
    }) => {
      setCustomSparqlActive(false);
      setSparql(payload.sparql);
      setCompiledColumns(payload.columns);
      setResult(payload.result);
      setLiveStats(payload.result.stats);
      setLastDelta(payload.result.deltaStats);
      const smart = buildSmartA2UISurface({
        question: question || "Visual Graph Discovery",
        sparql: payload.sparql,
        result: payload.result,
        prefixes: schema?.prefixes,
      });
      setA2UIMessages(smart.messages);
    },
    [question, schema?.prefixes],
  );

  const handleToggleHeaderSort = useCallback(
    (varName: string) => {
      const existing = queryGraph.sorts.find((s) => s.varName === varName);
      const nextSorts = existing
        ? [
            {
              varName,
              direction:
                existing.direction === "ASC" ? ("DESC" as const) : ("ASC" as const),
            },
          ]
        : [{ varName, direction: "DESC" as const }];
      handleGraphChange({ ...queryGraph, sorts: nextSorts }, true);
    },
    [queryGraph, handleGraphChange],
  );

  const handleToggleRowPinned = useCallback(
    (rowKey: string) => {
      const has = queryGraph.pinnedRowKeys.includes(rowKey);
      const pinnedRowKeys = has
        ? queryGraph.pinnedRowKeys.filter((k) => k !== rowKey)
        : [...queryGraph.pinnedRowKeys, rowKey];
      setQueryGraph((prev) => ({ ...prev, pinnedRowKeys }));
    },
    [queryGraph.pinnedRowKeys],
  );

  const handleToggleRowExcluded = useCallback(
    (rowKey: string) => {
      const has = queryGraph.excludedRowKeys.includes(rowKey);
      const excludedRowKeys = has
        ? queryGraph.excludedRowKeys.filter((k) => k !== rowKey)
        : [...queryGraph.excludedRowKeys, rowKey];
      setQueryGraph((prev) => ({ ...prev, excludedRowKeys }));
    },
    [queryGraph.excludedRowKeys],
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
      setCustomSparqlActive(false);
      setActiveStarterId(null);
      setQuestion(q);
      setIsRunningAgent(true);

      try {
        if (pauseAtStep1) {
          setBusyPhase("Discovering matching classes & concepts...");
          const { grounding, liveBridges: discovered } =
            await groundQuestionForDiscovery({
              question: q,
              schema,
              reteClient: client,
              config: llmConfig,
            });
          const boot = buildQueryGraphFromGrounding(grounding, schema, discovered);
          setQueryGraph(boot.graph);
          setSuggestedClasses(boot.suggestedClasses);
          setSuggestedEntities(boot.suggestedEntities);
          setBridgedVia(boot.bridgedVia);
          setAlternativePaths(boot.alternativePaths);
          setComplexityReason(
            "Paused at Step 1: review matched classes below, adjust or bridge multiple classes, then click through Stages 2–4.",
          );
          setLiveBridges(discovered);
          setOpenStageIds(["discover"]);
          return;
        }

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

        if (outcome.vectorGrounding) {
          const bridges = outcome.liveBridges ?? [];
          const boot = buildQueryGraphFromGrounding(
            outcome.vectorGrounding,
            schema,
            bridges,
          );
          setQueryGraph(boot.graph);
          setSuggestedClasses(boot.suggestedClasses);
          setSuggestedEntities(boot.suggestedEntities);
          setBridgedVia(boot.bridgedVia);
          setAlternativePaths(boot.alternativePaths);
          setComplexityReason(boot.complexityReason);
          setLiveBridges(bridges);

          if (
            boot.complexity === "complex" ||
            outcome.result.rows.length === 0
          ) {
            setOpenStageIds(["discover"]);
          } else {
            setOpenStageIds([]);
          }
        }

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
    [question, canUseAI, llmConfig, schema, unionDefault, reason, pauseAtStep1],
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

  const activeEmbedPreset = getEmbedModelPreset(llmConfig.model);
  const loadingText = isEmbedLoading
    ? (() => {
        const pct =
          embedState.progress?.progress != null
            ? `${Math.round(embedState.progress.progress)}%`
            : "";
        const file = embedState.progress?.file
          ? ` (${embedState.progress.file})`
          : "";
        return `Downloading ${activeEmbedPreset.label} (${activeEmbedPreset.sizeHint}) ${pct}${file}...`;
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
          onLoadEmbed={() => void getEmbedClient().ensureLoaded(llmConfig.model)}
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
                className="flex flex-col gap-2 sm:flex-row sm:items-center"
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
                <div className="flex flex-wrap items-center gap-2">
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
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 px-3.5 gap-1.5"
                    disabled={isLoadingGraph || !schema}
                    onClick={handleBrowseClasses}
                    title="Browse graph classes directly without typing a question"
                  >
                    <Compass className="h-4 w-4 text-primary" />
                    <span>Browse Classes</span>
                  </Button>
                  <label
                    className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-muted/35 px-3 text-xs font-medium cursor-pointer select-none"
                    title="When enabled, every question pauses at Step 1 (Class Discovery) before running SPARQL"
                  >
                    <Switch
                      checked={pauseAtStep1}
                      onCheckedChange={setPauseAtStep1}
                    />
                    <span className="whitespace-nowrap">Pause at Step 1</span>
                  </label>
                </div>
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
                      ? `Vector Engine · ${getEmbedModelPreset(embedState.modelId).label} (${embedState.indexedDocs} vectors)`
                      : embedState.status === "fallback"
                        ? "Vector Engine · IDF Lexical Cosine (offline)"
                        : `Vector Engine · ${activeEmbedPreset.label} · Zero Key`}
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
            </CardContent>
          </Card>

          <DiscoveryNotebook
            schema={schema}
            reteClient={clientRef.current}
            unionDefault={unionDefault}
            reason={reason}
            graph={queryGraph}
            onGraphChange={handleGraphChange}
            openStageIds={openStageIds}
            onOpenStageIdsChange={setOpenStageIds}
            suggestedClasses={suggestedClasses}
            suggestedEntities={suggestedEntities}
            bridgedVia={bridgedVia}
            alternativePaths={alternativePaths}
            onBridgingMetaChange={(via, alts) => {
              setBridgedVia(via);
              setAlternativePaths(alts);
            }}
            complexityReason={complexityReason}
            liveBridges={liveBridges}
            result={result}
            onLiveExecutionResult={handleLiveExecutionResult}
            onLiveCompiledSparql={handleLiveCompiledSparql}
            onExecutionError={setError}
            liveTriggerNonce={liveTriggerNonce}
            customSparqlActive={customSparqlActive}
            onExitCustomSparql={() => {
              setCustomSparqlActive(false);
              setLiveTriggerNonce((n) => n + 1);
            }}
          />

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
            <InteractiveDataView
              question={question}
              sparql={sparql}
              result={result}
              a2uiMessages={a2uiMessages}
              prefixes={schema?.prefixes}
              columnsMeta={compiledColumns}
              sorts={queryGraph.sorts}
              pinnedRowKeys={queryGraph.pinnedRowKeys}
              excludedRowKeys={queryGraph.excludedRowKeys}
              onToggleHeaderSort={handleToggleHeaderSort}
              onToggleRowPinned={handleToggleRowPinned}
              onToggleRowExcluded={handleToggleRowExcluded}
              onA2UIAction={handleA2UIAction}
              canEnhanceA2UI={
                isWebGPU
                  ? webgpuState.status === "ready"
                  : !isVector && canUseAI
              }
              onEnhanceA2UI={() => {
                if (!result) return;
                setBusyPhase("Generating A2UI cards...");
                void generateA2UIForResults(
                  llmConfig,
                  question || "Visual Graph Discovery",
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
              isBusy={isBusy}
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
