import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  ProgressiveAccordion,
  type ProgressiveAccordionStep,
} from "@/components/ui/ui-sdk-primitives";
import {
  addBranchToQueryGraph,
  applyAlternativeBridgePath,
  autoBridgeClasses,
  compileQueryGraphToSparql,
  formatHumanClassLabel,
  removeNodeFromQueryGraph,
  toggleNodeAttribute,
  type CompiledColumnMeta,
  type QueryGraphAggregate,
  type QueryGraphEdge,
  type QueryGraphFilter,
  type QueryGraphSort,
  type QueryGraphState,
  type SuggestedClassItem,
  type SuggestedEntityItem,
} from "@/lib/queryGraph";
import type { ReteWorkerClient } from "@/lib/reteClient";
import { sanitizeSchemaContext } from "@/lib/schemaSanitizer";
import type { LiveBridgeEdge, PlannedGraphPath } from "@/lib/vectorGrounding";
import type { QueryExecutionResult, SchemaContext } from "@/types/rdf";
import { ClassDiscoveryStage } from "./ClassDiscoveryStage";
import { DataSelectionStage } from "./DataSelectionStage";
import { RelationMapperStage } from "./RelationMapperStage";
import { SortVisualizeStage } from "./SortVisualizeStage";

export type DiscoveryStageId = "discover" | "gather" | "select" | "sort";

interface DiscoveryNotebookProps {
  schema: SchemaContext | null;
  reteClient: ReteWorkerClient | null;
  unionDefault: boolean;
  reason: boolean;
  graph: QueryGraphState;
  onGraphChange: (next: QueryGraphState, shouldRunLive?: boolean) => void;
  openStageIds: DiscoveryStageId[];
  onOpenStageIdsChange: (next: DiscoveryStageId[]) => void;
  suggestedClasses: SuggestedClassItem[];
  suggestedEntities: SuggestedEntityItem[];
  bridgedVia: string[];
  alternativePaths: PlannedGraphPath[];
  onBridgingMetaChange?: (
    bridgedVia: string[],
    alternativePaths: PlannedGraphPath[],
  ) => void;
  complexityReason?: string | null;
  liveBridges: LiveBridgeEdge[];
  result: QueryExecutionResult | null;
  onLiveExecutionResult: (params: {
    sparql: string;
    columns: CompiledColumnMeta[];
    result: QueryExecutionResult;
  }) => void;
  onLiveCompiledSparql: (sparql: string, columns: CompiledColumnMeta[]) => void;
  onExecutionError: (msg: string | null) => void;
  liveTriggerNonce: number;
  customSparqlActive?: boolean;
  onExitCustomSparql?: () => void;
}

export function DiscoveryNotebook({
  schema,
  reteClient,
  unionDefault,
  reason,
  graph,
  onGraphChange,
  openStageIds,
  onOpenStageIdsChange,
  suggestedClasses,
  suggestedEntities,
  bridgedVia,
  alternativePaths,
  onBridgingMetaChange,
  complexityReason,
  liveBridges,
  result,
  onLiveExecutionResult,
  onLiveCompiledSparql,
  onExecutionError,
  liveTriggerNonce,
  customSparqlActive,
  onExitCustomSparql,
}: DiscoveryNotebookProps) {
  const sanitized = useMemo(
    () => (schema ? sanitizeSchemaContext(schema) : null),
    [schema],
  );

  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(
    graph.nodes[0]?.id ?? null,
  );
  const [liveStatus, setLiveStatus] = useState<{
    isRunning: boolean;
    rowCount: number | null;
    elapsedMs: number | null;
    rangeReqs?: number | null;
  }>({
    isRunning: false,
    rowCount: result?.rows.length ?? null,
    elapsedMs: result?.elapsedMs ?? null,
    rangeReqs: result?.deltaStats?.requests ?? null,
  });

  useEffect(() => {
    if (result) {
      setLiveStatus((prev) => ({
        ...prev,
        isRunning: false,
        rowCount: result.rows.length,
        elapsedMs: result.elapsedMs,
        rangeReqs: result.deltaStats?.requests ?? prev.rangeReqs,
      }));
    }
  }, [result]);

  useEffect(() => {
    if (
      graph.nodes.length > 0 &&
      (!focusedNodeId || !graph.nodes.some((n) => n.id === focusedNodeId))
    ) {
      setFocusedNodeId(graph.nodes[0].id);
    }
  }, [graph.nodes, focusedNodeId]);

  const compiled = useMemo(() => {
    if (!sanitized || graph.nodes.length === 0) return null;
    return compileQueryGraphToSparql(graph, sanitized);
  }, [graph, sanitized]);

  // Debounced live execution (~500ms) whenever interactive edits bump liveTriggerNonce
  const reqIdRef = useRef(0);
  const mountedNonceRef = useRef(liveTriggerNonce);

  useEffect(() => {
    if (!compiled) return;
    onLiveCompiledSparql(compiled.sparql, compiled.columns);
  }, [compiled, onLiveCompiledSparql]);

  const handleCancelLiveQuery = useCallback(() => {
    reqIdRef.current += 1;
    setLiveStatus((prev) => ({ ...prev, isRunning: false }));
    if (reteClient) {
      void reteClient.cancelAndReset("Live preview cancelled.");
    }
    onExecutionError(
      "Live preview cancelled. You can adjust classes, switch an edge to Optional, or remove a link before running again.",
    );
  }, [reteClient, onExecutionError]);

  useEffect(() => {
    if (liveTriggerNonce === mountedNonceRef.current) return;
    mountedNonceRef.current = liveTriggerNonce;
    if (!compiled || !reteClient || graph.nodes.length === 0) return;

    const myReqId = ++reqIdRef.current;
    setLiveStatus((prev) => ({ ...prev, isRunning: true }));
    onExecutionError(null);

    let timeoutHandle: number | undefined;
    const timer = window.setTimeout(async () => {
      timeoutHandle = window.setTimeout(() => {
        if (myReqId !== reqIdRef.current) return;
        reqIdRef.current += 1;
        setLiveStatus((prev) => ({ ...prev, isRunning: false }));
        void reteClient.cancelAndReset(
          "Live preview timed out after 12s.",
        );
        onExecutionError(
          "Live preview timed out after 12s because this multi-hop join scanned too many triples. Try removing an intermediate link, toggling an edge to Optional, or adding a selective filter.",
        );
      }, 12_000);

      try {
        const res = await reteClient.query(compiled.sparql, {
          unionDefault,
          reason,
        });
        window.clearTimeout(timeoutHandle);
        if (myReqId !== reqIdRef.current) return;
        setLiveStatus({
          isRunning: false,
          rowCount: res.rows.length,
          elapsedMs: res.elapsedMs,
          rangeReqs: res.deltaStats?.requests ?? null,
        });
        onLiveExecutionResult({
          sparql: compiled.sparql,
          columns: compiled.columns,
          result: res,
        });
      } catch (err) {
        window.clearTimeout(timeoutHandle);
        if (myReqId !== reqIdRef.current) return;
        setLiveStatus((prev) => ({ ...prev, isRunning: false }));
        const isCancelled =
          err &&
          typeof err === "object" &&
          "isCancelled" in err &&
          Boolean((err as { isCancelled?: boolean }).isCancelled);
        if (!isCancelled) {
          onExecutionError(err instanceof Error ? err.message : String(err));
        }
      }
    }, 500);

    return () => {
      window.clearTimeout(timer);
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, [
    liveTriggerNonce,
    compiled,
    reteClient,
    unionDefault,
    reason,
    graph.nodes.length,
    onLiveExecutionResult,
    onExecutionError,
  ]);

  const selectedClasses = useMemo(
    () => graph.nodes.filter((n) => n.role === "selected").map((n) => n.classCurie),
    [graph.nodes],
  );

  const pinnedEntityUris = useMemo(() => {
    const out: string[] = [];
    for (const f of graph.filters) {
      if (f.operator === "in_iris" && f.iris) {
        out.push(...f.iris);
      }
    }
    return out;
  }, [graph.filters]);

  const handleToggleClass = useCallback(
    (classCurie: string) => {
      if (!sanitized) return;
      const canon = sanitized.aliasToCanonical.get(classCurie) ?? classCurie;
      const exists = selectedClasses.includes(canon);
      const nextSelected = exists
        ? selectedClasses.filter((c) => c !== canon)
        : [...selectedClasses, canon];

      const bridged = autoBridgeClasses(
        nextSelected,
        sanitized,
        graph,
        liveBridges,
      );
      onBridgingMetaChange?.(bridged.bridgedVia, bridged.alternativePaths);
      onGraphChange(bridged.graph, nextSelected.length > 0);
      if (bridged.graph.nodes[0]) {
        setFocusedNodeId(
          bridged.graph.nodes.find((n) => n.classCurie === canon)?.id ??
            bridged.graph.nodes[0].id,
        );
      }
    },
    [sanitized, selectedClasses, graph, liveBridges, onBridgingMetaChange, onGraphChange],
  );

  const handleSelectAlternativePath = useCallback(
    (path: PlannedGraphPath) => {
      if (!sanitized) return;
      const next = applyAlternativeBridgePath(graph, path, sanitized, liveBridges);
      const nextBridges = next.nodes
        .filter((n) => n.role === "bridge")
        .map((n) => n.classCurie);
      onBridgingMetaChange?.(nextBridges, alternativePaths);
      onGraphChange(next, true);
    },
    [sanitized, graph, liveBridges, alternativePaths, onBridgingMetaChange, onGraphChange],
  );

  const handleToggleEntityPin = useCallback(
    (entity: SuggestedEntityItem) => {
      if (!sanitized) return;
      const targetClass = entity.classCurie
        ? sanitized.aliasToCanonical.get(entity.classCurie) ?? entity.classCurie
        : graph.nodes[0]?.classCurie;

      let nextGraph = graph;
      if (
        targetClass &&
        !nextGraph.nodes.some((n) => n.classCurie === targetClass)
      ) {
        const bridged = autoBridgeClasses(
          [...selectedClasses, targetClass],
          sanitized,
          nextGraph,
          liveBridges,
        );
        nextGraph = bridged.graph;
        onBridgingMetaChange?.(bridged.bridgedVia, bridged.alternativePaths);
      }

      const targetNode =
        nextGraph.nodes.find((n) => n.classCurie === targetClass) ??
        nextGraph.nodes[0];
      if (!targetNode) return;

      const existingIdx = nextGraph.filters.findIndex(
        (f) =>
          f.nodeId === targetNode.id &&
          f.targetType === "node" &&
          f.operator === "in_iris",
      );
      let nextFilters = [...nextGraph.filters];
      if (existingIdx >= 0) {
        const cur = nextFilters[existingIdx];
        const hasUri = (cur.iris ?? []).includes(entity.uri);
        const nextUris = hasUri
          ? (cur.iris ?? []).filter((u) => u !== entity.uri)
          : [...(cur.iris ?? []), entity.uri];
        const nextLabels = hasUri
          ? (cur.labels ?? []).filter((_, idx) => (cur.iris ?? [])[idx] !== entity.uri)
          : [...(cur.labels ?? []), entity.label];
        if (nextUris.length === 0) {
          nextFilters = nextFilters.filter((_, idx) => idx !== existingIdx);
        } else {
          nextFilters[existingIdx] = {
            ...cur,
            iris: nextUris,
            labels: nextLabels,
          };
        }
      } else {
        nextFilters.push({
          id: `filter:ent:${targetNode.id}`,
          targetType: "node",
          nodeId: targetNode.id,
          operator: "in_iris",
          iris: [entity.uri],
          labels: [entity.label],
        });
      }

      onGraphChange({ ...nextGraph, filters: nextFilters }, true);
    },
    [sanitized, graph, selectedClasses, liveBridges, onBridgingMetaChange, onGraphChange],
  );

  const openStageExclusive = (id: DiscoveryStageId) => {
    onOpenStageIdsChange([id]);
  };

  if (!sanitized) return null;

  const totalVisibleCols = compiled?.columns.length ?? 0;

  const steps: ProgressiveAccordionStep[] = [
    {
      id: "discover",
      stepNumber: 1,
      title: "Discover Classes",
      completed: selectedClasses.length > 0,
      summary:
        selectedClasses.length > 0 ? (
          <span>
            {selectedClasses.map(formatHumanClassLabel).join(" + ")}
            {bridgedVia.length > 0
              ? ` (bridged via ${bridgedVia.map(formatHumanClassLabel).join(" → ")})`
              : ""}
          </span>
        ) : (
          "Pick one or more classes from the schema to explore"
        ),
      badge:
        selectedClasses.length > 0 ? (
          <Badge variant="outline" className="text-[10px] hidden sm:inline-flex">
            {selectedClasses.length} class{selectedClasses.length === 1 ? "" : "es"}
          </Badge>
        ) : undefined,
      content: (
        <ClassDiscoveryStage
          sanitized={sanitized}
          selectedClasses={selectedClasses}
          suggestedClasses={suggestedClasses}
          suggestedEntities={suggestedEntities}
          pinnedEntityUris={pinnedEntityUris}
          bridgedVia={bridgedVia}
          alternativePaths={alternativePaths}
          complexityReason={complexityReason}
          onToggleClass={handleToggleClass}
          onSelectAlternativePath={handleSelectAlternativePath}
          onToggleEntityPin={handleToggleEntityPin}
          onContinueToRelations={() => openStageExclusive("gather")}
        />
      ),
    },
    {
      id: "gather",
      stepNumber: 2,
      title: "Map Relations & Gather Data",
      completed: graph.nodes.length > 0 && totalVisibleCols > 0,
      disabled: graph.nodes.length === 0,
      summary:
        graph.nodes.length > 0 ? (
          <span>
            {graph.nodes.length} node{graph.nodes.length === 1 ? "" : "s"} ·{" "}
            {graph.edges.length} link{graph.edges.length === 1 ? "" : "s"} ·{" "}
            {totalVisibleCols} column{totalVisibleCols === 1 ? "" : "s"}
            {liveStatus.rowCount !== null
              ? ` (${liveStatus.rowCount} rows · ${liveStatus.elapsedMs ?? 0}ms)`
              : ""}
          </span>
        ) : (
          "Select classes in Step 1 first"
        ),
      badge: liveStatus.isRunning ? (
        <Badge variant="accent" className="text-[10px] gap-1">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          Live
        </Badge>
      ) : undefined,
      content: (
        <RelationMapperStage
          graph={graph}
          sanitized={sanitized}
          focusedNodeId={focusedNodeId}
          onFocusNode={setFocusedNodeId}
          onAddBranch={(fromNodeId, link) => {
            const next = addBranchToQueryGraph(
              graph,
              fromNodeId,
              link,
              sanitized,
              liveBridges,
            );
            const newest = next.nodes[next.nodes.length - 1];
            if (newest) setFocusedNodeId(newest.id);
            onGraphChange(next, true);
          }}
          onToggleAttr={(nodeId, predCurie) => {
            onGraphChange(
              toggleNodeAttribute(graph, nodeId, predCurie, sanitized),
              true,
            );
          }}
          onRemoveNode={(nodeId) => {
            const next = removeNodeFromQueryGraph(graph, nodeId);
            onGraphChange(next, next.nodes.length > 0);
          }}
          onUpdateEdge={(edgeId, patch) => {
            onGraphChange(
              {
                ...graph,
                edges: graph.edges.map((e) =>
                  e.id === edgeId ? { ...e, ...patch } : e,
                ),
              },
              true,
            );
          }}
          onRemoveEdge={(edgeId) => {
            onGraphChange(
              {
                ...graph,
                edges: graph.edges.filter((e) => e.id !== edgeId),
              },
              true,
            );
          }}
          onContinueToSelection={() => openStageExclusive("select")}
          onCancelLiveQuery={handleCancelLiveQuery}
          liveStatus={liveStatus}
        />
      ),
    },
    {
      id: "select",
      stepNumber: 3,
      title: "Select & Filter",
      completed: graph.nodes.length > 0 && (graph.filters.length > 0 || graph.pinnedRowKeys.length > 0),
      disabled: graph.nodes.length === 0,
      summary: (
        <span>
          {graph.filters.length} pushdown filter{graph.filters.length === 1 ? "" : "s"} ·{" "}
          {totalVisibleCols} visible column{totalVisibleCols === 1 ? "" : "s"}
          {graph.pinnedRowKeys.length > 0
            ? ` · ${graph.pinnedRowKeys.length} pinned`
            : ""}
        </span>
      ),
      badge:
        graph.filters.length > 0 ? (
          <Badge variant="accent" className="text-[10px] hidden sm:inline-flex">
            {graph.filters.length} active
          </Badge>
        ) : undefined,
      content: (
        <DataSelectionStage
          graph={graph}
          sanitized={sanitized}
          result={result}
          onAddFilter={(filter) =>
            onGraphChange(
              { ...graph, filters: [...graph.filters, filter] },
              true,
            )
          }
          onUpdateFilter={(filterId, patch) =>
            onGraphChange(
              {
                ...graph,
                filters: graph.filters.map((f) =>
                  f.id === filterId ? { ...f, ...patch } : f,
                ),
              },
              true,
            )
          }
          onRemoveFilter={(filterId) =>
            onGraphChange(
              {
                ...graph,
                filters: graph.filters.filter((f) => f.id !== filterId),
              },
              true,
            )
          }
          onToggleColumnVisible={(nodeId, attrId) =>
            onGraphChange(
              {
                ...graph,
                nodes: graph.nodes.map((n) =>
                  n.id === nodeId
                    ? {
                        ...n,
                        selectedAttrs: n.selectedAttrs.map((a) =>
                          a.id === attrId ? { ...a, visible: !a.visible } : a,
                        ),
                      }
                    : n,
                ),
              },
              true,
            )
          }
          onRenameColumn={(nodeId, attrId, displayLabel) =>
            onGraphChange(
              {
                ...graph,
                nodes: graph.nodes.map((n) =>
                  n.id === nodeId
                    ? {
                        ...n,
                        selectedAttrs: n.selectedAttrs.map((a) =>
                          a.id === attrId ? { ...a, displayLabel } : a,
                        ),
                      }
                    : n,
                ),
              },
              false,
            )
          }
          onResetRowSelection={() =>
            onGraphChange(
              { ...graph, pinnedRowKeys: [], excludedRowKeys: [] },
              false,
            )
          }
          onKeepOnlyPinned={() => {
            if (!result) return;
            const pinnedSet = new Set(graph.pinnedRowKeys);
            const allExcluded: string[] = [];
            result.rows.forEach((r, idx) => {
              const key = makeRowKey(r, result.vars, idx);
              if (!pinnedSet.has(key)) allExcluded.push(key);
            });
            onGraphChange({ ...graph, excludedRowKeys: allExcluded }, false);
          }}
          onContinueToSort={() => openStageExclusive("sort")}
        />
      ),
    },
    {
      id: "sort",
      stepNumber: 4,
      title: "Sort, Aggregate & Visualize",
      completed: graph.sorts.length > 0 || Boolean(graph.groupByVar),
      disabled: graph.nodes.length === 0,
      summary: (
        <span>
          {graph.groupByVar ? `GROUP BY ${graph.groupByVar} · ` : ""}
          {graph.sorts.length > 0
            ? `ORDER BY ${graph.sorts.map((s) => `${s.varName} ${s.direction}`).join(", ")}`
            : "Default order"}{" "}
          · LIMIT {graph.limit}
        </span>
      ),
      content: (
        <SortVisualizeStage
          graph={graph}
          onUpdateSorts={(sorts) => onGraphChange({ ...graph, sorts }, true)}
          onUpdateGrouping={(groupByVar, aggregates) =>
            onGraphChange({ ...graph, groupByVar, aggregates }, true)
          }
          onUpdateLimit={(limit) => onGraphChange({ ...graph, limit }, true)}
        />
      ),
    },
  ];

  return (
    <div className="space-y-2">
      {customSparqlActive && onExitCustomSparql && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            Custom SPARQL query executed from Workbench (visual graph preserved).
          </span>
          <button
            type="button"
            onClick={onExitCustomSparql}
            className="font-semibold text-primary hover:underline cursor-pointer"
          >
            Sync results back to Visual Builder
          </button>
        </div>
      )}

      <ProgressiveAccordion
        steps={steps}
        openIds={openStageIds}
        onOpenIdsChange={(next) =>
          onOpenStageIdsChange(next as DiscoveryStageId[])
        }
      />
    </div>
  );
}

export function makeRowKey(
  row: Record<string, { value: string } | null>,
  vars: string[],
  fallbackIdx: number,
): string {
  const firstVal = vars.map((v) => row[v]?.value ?? "").find(Boolean);
  return firstVal ? `${fallbackIdx}:${firstVal}` : `row:${fallbackIdx}`;
}
