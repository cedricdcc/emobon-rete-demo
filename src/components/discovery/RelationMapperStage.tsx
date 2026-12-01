import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  GitBranch,
  Layers,
  Loader2,
  Network,
  Plus,
  Search,
  Trash2,
  Trees,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActionPopover, AnimatedTabs } from "@/components/ui/ui-sdk-primitives";
import {
  formatHumanClassLabel,
  formatHumanPredicate,
  type QueryGraphEdge,
  type QueryGraphNode,
  type QueryGraphState,
} from "@/lib/queryGraph";
import type { SanitizedSchema } from "@/lib/schemaSanitizer";
import { cn } from "@/lib/utils";

interface RelationMapperStageProps {
  graph: QueryGraphState;
  sanitized: SanitizedSchema;
  focusedNodeId: string | null;
  onFocusNode: (nodeId: string) => void;
  onAddBranch: (
    fromNodeId: string,
    link: { predicate: string; targetClass: string; reverse: boolean },
  ) => void;
  onToggleAttr: (nodeId: string, predicateCurie: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onUpdateEdge: (
    edgeId: string,
    patch: Partial<Pick<QueryGraphEdge, "joinType" | "predicateCurie">>,
  ) => void;
  onRemoveEdge: (edgeId: string) => void;
  onContinueToSelection: () => void;
  onCancelLiveQuery?: () => void;
  liveStatus: {
    isRunning: boolean;
    rowCount: number | null;
    elapsedMs: number | null;
    rangeReqs?: number | null;
  };
}

interface PositionedNode {
  node: QueryGraphNode;
  layer: number;
  row: number;
  x: number;
  y: number;
}

const NODE_W = 228;
const NODE_H = 108;
const COL_GAP = 128;
const ROW_GAP = 32;
const PAD_X = 24;
const PAD_Y = 24;

function layoutQueryGraph(
  nodes: QueryGraphNode[],
  edges: QueryGraphEdge[],
): {
  positioned: PositionedNode[];
  posById: Map<string, PositionedNode>;
  width: number;
  height: number;
} {
  if (nodes.length === 0) {
    return { positioned: [], posById: new Map(), width: 400, height: 180 };
  }

  const outMap = new Map<string, string[]>();
  const inCount = new Map<string, number>();
  for (const n of nodes) {
    outMap.set(n.id, []);
    inCount.set(n.id, 0);
  }
  for (const e of edges) {
    outMap.get(e.fromNodeId)?.push(e.toNodeId);
    inCount.set(e.toNodeId, (inCount.get(e.toNodeId) ?? 0) + 1);
  }

  // BFS topological layering from root nodes (lowest in-degree)
  const layerById = new Map<string, number>();
  const roots = nodes
    .filter((n) => (inCount.get(n.id) ?? 0) === 0)
    .map((n) => n.id);
  const queue = [...(roots.length > 0 ? roots : [nodes[0].id])];
  for (const r of queue) layerById.set(r, 0);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLayer = layerById.get(cur) ?? 0;
    for (const nxt of outMap.get(cur) ?? []) {
      if (!layerById.has(nxt)) {
        layerById.set(nxt, curLayer + 1);
        queue.push(nxt);
      }
    }
  }
  // Ensure disconnected nodes get placed cleanly
  for (const n of nodes) {
    if (!layerById.has(n.id)) layerById.set(n.id, 0);
  }

  const layers = new Map<number, QueryGraphNode[]>();
  for (const n of nodes) {
    const l = layerById.get(n.id) ?? 0;
    const arr = layers.get(l) ?? [];
    arr.push(n);
    layers.set(l, arr);
  }

  const maxLayer = Math.max(...Array.from(layers.keys()), 0);
  const maxRows = Math.max(
    ...Array.from(layers.values()).map((arr) => arr.length),
    1,
  );

  const positioned: PositionedNode[] = [];
  const posById = new Map<string, PositionedNode>();

  for (let l = 0; l <= maxLayer; l++) {
    const colNodes = layers.get(l) ?? [];
    const totalColHeight =
      colNodes.length * NODE_H + Math.max(0, colNodes.length - 1) * ROW_GAP;
    const maxCanvasH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
    const startY = PAD_Y + Math.max(0, (maxCanvasH - totalColHeight) / 2);

    colNodes.forEach((node, rIdx) => {
      const p: PositionedNode = {
        node,
        layer: l,
        row: rIdx,
        x: PAD_X + l * (NODE_W + COL_GAP),
        y: startY + rIdx * (NODE_H + ROW_GAP),
      };
      positioned.push(p);
      posById.set(node.id, p);
    });
  }

  const width = Math.max(
    640,
    PAD_X * 2 + (maxLayer + 1) * NODE_W + maxLayer * COL_GAP,
  );
  const height = Math.max(
    220,
    PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP,
  );

  return { positioned, posById, width, height };
}

export function RelationMapperStage({
  graph,
  sanitized,
  focusedNodeId,
  onFocusNode,
  onAddBranch,
  onToggleAttr,
  onRemoveNode,
  onUpdateEdge,
  onRemoveEdge,
  onContinueToSelection,
  onCancelLiveQuery,
  liveStatus,
}: RelationMapperStageProps) {
  const [viewMode, setViewMode] = useState<"canvas" | "tree">("canvas");
  const [relFilter, setRelFilter] = useState("");
  const [attrFilter, setAttrFilter] = useState("");

  const activeNode =
    graph.nodes.find((n) => n.id === focusedNodeId) ?? graph.nodes[0] ?? null;
  const activeProfile = activeNode
    ? sanitized.classByCurie.get(activeNode.classCurie)
    : undefined;

  const { positioned, posById, width, height } = useMemo(
    () => layoutQueryGraph(graph.nodes, graph.edges),
    [graph.nodes, graph.edges],
  );

  // Build relation candidates (outgoing & incoming) for the focused node
  const relationOptions = useMemo(() => {
    if (!activeProfile) return { outgoing: [], incoming: [] };
    const q = relFilter.trim().toLowerCase();

    const outgoing = activeProfile.outgoingLinks
      .filter((l) => !l.isLiteral)
      .filter((l) => {
        if (!q) return true;
        return (
          formatHumanPredicate(l.predicate).toLowerCase().includes(q) ||
          formatHumanClassLabel(l.objectClass).toLowerCase().includes(q) ||
          l.objectClass.toLowerCase().includes(q)
        );
      })
      .slice(0, 24);

    const incoming = activeProfile.incomingLinks
      .filter((l) => !l.isLiteral)
      .filter((l) => {
        if (!q) return true;
        return (
          formatHumanPredicate(l.predicate).toLowerCase().includes(q) ||
          formatHumanClassLabel(l.subjectClass).toLowerCase().includes(q) ||
          l.subjectClass.toLowerCase().includes(q)
        );
      })
      .slice(0, 24);

    return { outgoing, incoming };
  }, [activeProfile, relFilter]);

  const attrOptions = useMemo(() => {
    if (!activeProfile) return [];
    const q = attrFilter.trim().toLowerCase();
    const checkedSet = new Set(
      activeNode?.selectedAttrs.map((a) => a.predicateCurie) ?? [],
    );

    return activeProfile.predicates
      .filter((p) => {
        if (!q) return true;
        return (
          formatHumanPredicate(p.curie).toLowerCase().includes(q) ||
          p.curie.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aChk = checkedSet.has(a.curie) ? 1 : 0;
        const bChk = checkedSet.has(b.curie) ? 1 : 0;
        if (aChk !== bChk) return bChk - aChk;
        const aDisp = activeProfile.displayPredicates.includes(a.curie) ? 1 : 0;
        const bDisp = activeProfile.displayPredicates.includes(b.curie) ? 1 : 0;
        if (aDisp !== bDisp) return bDisp - aDisp;
        return b.count - a.count;
      });
  }, [activeProfile, activeNode, attrFilter]);

  // Precompute sample value lookup per predicate on focused class
  const sampleValByPred = useMemo(() => {
    const map = new Map<string, string>();
    if (!activeProfile) return map;
    for (const t of activeProfile.sampleTriples) {
      if (!map.has(t.p) && t.o && !t.o.startsWith("_:")) {
        map.set(t.p, t.o);
      }
    }
    for (const p of sanitized.predicates) {
      if (!map.has(p.curie)) {
        const clean = p.sampleValues.find(
          (v) => v && !v.startsWith("_:") && !v.startsWith("file://"),
        );
        if (clean) map.set(p.curie, clean);
      }
    }
    return map;
  }, [activeProfile, sanitized.predicates]);

  const renderGraphCanvas = () => (
    <div className="relative overflow-x-auto rounded-xl border border-border bg-muted/25">
      <div className="relative" style={{ width, height }}>
        <svg
          width={width}
          height={height}
          className="pointer-events-none absolute inset-0"
        >
          <defs>
            <marker
              id="qg-arrow"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <path d="M0,1 L7,4 L0,7 Z" className="fill-primary/70" />
            </marker>
            <marker
              id="qg-arrow-opt"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <path d="M0,1 L7,4 L0,7 Z" className="fill-muted-foreground/70" />
            </marker>
          </defs>
          {graph.edges.map((edge, idx) => {
            const fromP = posById.get(edge.fromNodeId);
            const toP = posById.get(edge.toNodeId);
            if (!fromP || !toP) return null;

            const sameCol = fromP.layer === toP.layer;
            const forward = toP.x >= fromP.x;
            const x1 = sameCol
              ? fromP.x + NODE_W / 2
              : forward
                ? fromP.x + NODE_W
                : fromP.x;
            const y1 = sameCol
              ? fromP.y + NODE_H
              : fromP.y + NODE_H / 2 + (idx % 3 - 1) * 8;
            const x2 = sameCol
              ? toP.x + NODE_W / 2
              : forward
                ? toP.x
                : toP.x + NODE_W;
            const y2 = sameCol
              ? toP.y
              : toP.y + NODE_H / 2;

            const dx = Math.max(44, Math.abs(x2 - x1) * 0.45);
            const d = sameCol
              ? `M ${x1} ${y1} C ${x1 + 40} ${(y1 + y2) / 2}, ${x2 + 40} ${(y1 + y2) / 2}, ${x2} ${y2}`
              : `M ${x1} ${y1} C ${forward ? x1 + dx : x1 - dx} ${y1}, ${forward ? x2 - dx : x2 + dx} ${y2}, ${x2} ${y2}`;

            return (
              <path
                key={edge.id}
                d={d}
                fill="none"
                strokeWidth={2}
                strokeDasharray={edge.joinType === "optional" ? "5 4" : undefined}
                className={
                  edge.joinType === "optional"
                    ? "stroke-muted-foreground/65"
                    : "stroke-primary/65"
                }
                markerEnd={
                  edge.joinType === "optional"
                    ? "url(#qg-arrow-opt)"
                    : "url(#qg-arrow)"
                }
              />
            );
          })}
        </svg>

        {/* Interactive Edge Predicate Badges */}
        {graph.edges.map((edge, idx) => {
          const fromP = posById.get(edge.fromNodeId);
          const toP = posById.get(edge.toNodeId);
          if (!fromP || !toP) return null;
          const midX = (fromP.x + toP.x + NODE_W) / 2;
          const midY =
            (fromP.y + toP.y + NODE_H) / 2 +
            (idx % 2 === 0 ? -12 : 12);

          return (
            <div
              key={`${edge.id}-pill`}
              className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
              style={{ left: midX, top: midY }}
            >
              <ActionPopover
                title={formatHumanPredicate(edge.predicateCurie)}
                description={`${edge.predicateCurie} (${edge.reverse ? "incoming link" : "outgoing link"})`}
                trigger={
                  <button
                    type="button"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium shadow-xs transition-colors cursor-pointer",
                      edge.joinType === "optional"
                        ? "border-dashed border-muted-foreground/60 bg-background text-muted-foreground hover:border-primary"
                        : "border-primary/40 bg-background text-foreground hover:border-primary hover:bg-accent",
                    )}
                    title="Click to configure relation"
                  >
                    <span>{edge.reverse ? "←" : "→"}</span>
                    <span className="max-w-[130px] truncate">
                      {formatHumanPredicate(edge.predicateCurie)}
                    </span>
                    {edge.joinType === "optional" && (
                      <span className="text-[9px] uppercase opacity-75">opt</span>
                    )}
                  </button>
                }
              >
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Join mode</span>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant={edge.joinType === "inner" ? "default" : "outline"}
                        className="h-6 px-2 text-[11px]"
                        onClick={() => onUpdateEdge(edge.id, { joinType: "inner" })}
                      >
                        Required
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={edge.joinType === "optional" ? "default" : "outline"}
                        className="h-6 px-2 text-[11px]"
                        onClick={() => onUpdateEdge(edge.id, { joinType: "optional" })}
                      >
                        Optional
                      </Button>
                    </div>
                  </div>

                  {edge.candidatePredicates &&
                    edge.candidatePredicates.length > 1 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          Swap predicate
                        </div>
                        <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                          {edge.candidatePredicates.map((cand) => (
                            <button
                              key={cand}
                              type="button"
                              onClick={() =>
                                onUpdateEdge(edge.id, { predicateCurie: cand })
                              }
                              className={cn(
                                "flex items-center justify-between rounded px-2 py-1 text-left text-[11px] cursor-pointer",
                                cand === edge.predicateCurie
                                  ? "bg-primary/10 text-primary font-medium"
                                  : "hover:bg-muted",
                              )}
                            >
                              <span>{formatHumanPredicate(cand)}</span>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {cand}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="w-full h-7 text-xs gap-1"
                    onClick={() => onRemoveEdge(edge.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove link
                  </Button>
                </div>
              </ActionPopover>
            </div>
          );
        })}

        {/* Positioned Node Cards */}
        {positioned.map(({ node, x, y }) => {
          const isFocused = activeNode?.id === node.id;
          const cp = sanitized.classByCurie.get(node.classCurie);
          return (
            <div
              key={node.id}
              role="button"
              tabIndex={0}
              onClick={() => onFocusNode(node.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onFocusNode(node.id);
                }
              }}
              style={{ left: x, top: y, width: NODE_W, minHeight: NODE_H }}
              className={cn(
                "absolute z-10 flex flex-col justify-between rounded-xl border bg-card p-2.5 shadow-sm transition-all cursor-pointer",
                isFocused
                  ? "border-primary ring-2 ring-primary/25 shadow-md"
                  : "border-border hover:border-primary/45",
              )}
            >
              <div>
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold truncate">
                        {formatHumanClassLabel(node.classCurie)}
                      </span>
                      <Badge
                        variant={node.role === "bridge" ? "outline" : "accent"}
                        className="text-[9px] px-1 py-0"
                      >
                        {node.role === "bridge" ? "bridge" : node.aliasVar}
                      </Badge>
                    </div>
                    <div className="font-mono text-[10px] text-muted-foreground truncate">
                      {node.classCurie} · {(cp?.count ?? 0).toLocaleString()}
                    </div>
                  </div>
                  {graph.nodes.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveNode(node.id);
                      }}
                      title="Remove node"
                      className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {/* Selected Attribute Chips on Card */}
                <div className="mt-2 flex flex-wrap gap-1">
                  {node.selectedAttrs.length === 0 ? (
                    <span className="text-[10px] italic text-muted-foreground">
                      Click to add columns or branch
                    </span>
                  ) : (
                    node.selectedAttrs.slice(0, 3).map((attr) => (
                      <span
                        key={attr.id}
                        className="inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground"
                      >
                        <span className="max-w-[90px] truncate">
                          {attr.displayLabel}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleAttr(node.id, attr.predicateCurie);
                          }}
                          className="opacity-60 hover:opacity-100 cursor-pointer"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))
                  )}
                  {node.selectedAttrs.length > 3 && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      +{node.selectedAttrs.length - 3}
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-1.5 flex items-center justify-between text-[10px] text-primary font-medium">
                <span>{isFocused ? "Inspecting below" : "Click to edit"}</span>
                <span className="inline-flex items-center gap-0.5">
                  <Plus className="h-2.5 w-2.5" /> Branch
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderRelationTree = () => {
    const outgoingEdges = new Map<string, QueryGraphEdge[]>();
    const hasParent = new Set<string>();
    for (const e of graph.edges) {
      const list = outgoingEdges.get(e.fromNodeId) ?? [];
      list.push(e);
      outgoingEdges.set(e.fromNodeId, list);
      hasParent.add(e.toNodeId);
    }
    const roots = graph.nodes.filter((n) => !hasParent.has(n.id));
    const startNodes = roots.length > 0 ? roots : graph.nodes.slice(0, 1);
    const visited = new Set<string>();

    const renderBranch = (
      node: QueryGraphNode,
      viaEdge: QueryGraphEdge | null,
      depth: number,
    ): React.ReactNode => {
      const cycle = visited.has(node.id);
      visited.add(node.id);
      const children = cycle ? [] : outgoingEdges.get(node.id) ?? [];
      const isFocused = activeNode?.id === node.id;

      return (
        <div key={`${node.id}-${viaEdge?.id ?? "root"}`} style={{ marginLeft: depth * 20 }} className="space-y-1.5">
          <div
            onClick={() => onFocusNode(node.id)}
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer transition-colors",
              isFocused
                ? "border-primary bg-primary/5"
                : "border-border bg-card hover:border-primary/40",
            )}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {viaEdge && (
                <Badge
                  variant={viaEdge.joinType === "optional" ? "outline" : "secondary"}
                  className="text-[10px]"
                >
                  {viaEdge.reverse ? "←" : "→"}{" "}
                  {formatHumanPredicate(viaEdge.predicateCurie)}
                  {viaEdge.joinType === "optional" ? " (optional)" : ""}
                </Badge>
              )}
              <span className="font-semibold">
                {formatHumanClassLabel(node.classCurie)}
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                ({node.aliasVar})
              </span>
              {node.selectedAttrs.map((a) => (
                <Badge key={a.id} variant="outline" className="text-[10px] font-normal">
                  {a.displayLabel}
                </Badge>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {viaEdge && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[10px]"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateEdge(viaEdge.id, {
                      joinType:
                        viaEdge.joinType === "inner" ? "optional" : "inner",
                    });
                  }}
                >
                  {viaEdge.joinType === "inner" ? "Make Optional" : "Make Required"}
                </Button>
              )}
              {graph.nodes.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-destructive hover:text-destructive"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveNode(node.id);
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
          </div>

          {children.map((edge) => {
            const target = graph.nodes.find((n) => n.id === edge.toNodeId);
            return target ? renderBranch(target, edge, depth + 1) : null;
          })}
        </div>
      );
    };

    return (
      <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
        {startNodes.map((r) => renderBranch(r, null, 0))}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <AnimatedTabs
        value={viewMode}
        onValueChange={setViewMode}
        items={[
          {
            value: "canvas",
            label: "Graph Map",
            icon: <Network className="h-3.5 w-3.5" />,
            content: renderGraphCanvas(),
          },
          {
            value: "tree",
            label: "Relation Tree",
            icon: <Trees className="h-3.5 w-3.5" />,
            content: renderRelationTree(),
          },
        ]}
        rightSlot={
          <div className="flex items-center gap-2 text-xs">
            <Badge variant={liveStatus.isRunning ? "accent" : "secondary"} className="gap-1.5">
              {liveStatus.isRunning ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Gathering live preview...</span>
                  {onCancelLiveQuery && (
                    <button
                      type="button"
                      onClick={onCancelLiveQuery}
                      className="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-background/80 text-foreground hover:bg-destructive hover:text-destructive-foreground transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                </>
              ) : liveStatus.rowCount !== null ? (
                <span>
                  Live preview: {liveStatus.rowCount} rows · {liveStatus.elapsedMs ?? 0} ms
                  {liveStatus.rangeReqs ? ` · ${liveStatus.rangeReqs} Range reqs` : ""}
                </span>
              ) : (
                <span>Ready to gather</span>
              )}
            </Badge>
          </div>
        }
      />

      {/* Inline Node Inspector: Branch Relations & Attributes */}
      {activeNode && activeProfile && (
        <div className="rounded-xl border border-primary/25 bg-card p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold">
                Explore from {formatHumanClassLabel(activeNode.classCurie)}
              </span>
              <Badge variant="outline" className="font-mono text-[10px]">
                {activeNode.classCurie}
              </Badge>
            </div>
            <span className="text-[11px] text-muted-foreground">
              Click any relation to expand the graph, or check attributes to add table columns
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Left: Connected Classes & Entities */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-semibold">
                  <GitBranch className="h-3.5 w-3.5 text-primary" />
                  Connect to related classes
                </span>
                <div className="relative w-44">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={relFilter}
                    onChange={(e) => setRelFilter(e.target.value)}
                    placeholder="Filter relations..."
                    className="h-7 pl-6 text-[11px]"
                  />
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                {relationOptions.outgoing.length === 0 &&
                  relationOptions.incoming.length === 0 && (
                    <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                      No matching class-to-class links on this node.
                    </div>
                  )}

                {relationOptions.outgoing.map((link) => (
                  <button
                    key={`out-${link.predicate}-${link.objectClass}`}
                    type="button"
                    onClick={() =>
                      onAddBranch(activeNode.id, {
                        predicate: link.predicate,
                        targetClass: link.objectClass,
                        reverse: false,
                      })
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-left text-xs hover:border-primary hover:bg-accent/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary" />
                      <span className="font-medium text-muted-foreground truncate">
                        {formatHumanPredicate(link.predicate)}
                      </span>
                      <span className="font-semibold text-foreground truncate">
                        {formatHumanClassLabel(link.objectClass)}
                      </span>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {link.count.toLocaleString()}
                    </Badge>
                  </button>
                ))}

                {relationOptions.incoming.map((link) => (
                  <button
                    key={`in-${link.predicate}-${link.subjectClass}`}
                    type="button"
                    onClick={() =>
                      onAddBranch(activeNode.id, {
                        predicate: link.predicate,
                        targetClass: link.subjectClass,
                        reverse: true,
                      })
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-left text-xs hover:border-primary hover:bg-accent/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span className="font-semibold text-foreground truncate">
                        {formatHumanClassLabel(link.subjectClass)}
                      </span>
                      <span className="font-medium text-muted-foreground truncate">
                        via {formatHumanPredicate(link.predicate)}
                      </span>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {link.count.toLocaleString()}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>

            {/* Right: Attributes / Columns on Focused Node */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  Attributes on {formatHumanClassLabel(activeNode.classCurie)} (
                  {activeNode.selectedAttrs.length} checked)
                </span>
                <div className="relative w-44">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={attrFilter}
                    onChange={(e) => setAttrFilter(e.target.value)}
                    placeholder="Filter attributes..."
                    className="h-7 pl-6 text-[11px]"
                  />
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                {attrOptions.map((pred) => {
                  const isChecked = activeNode.selectedAttrs.some(
                    (a) => a.predicateCurie === pred.curie,
                  );
                  const sampleVal = sampleValByPred.get(pred.curie);
                  const isNum = activeProfile.numericPredicates.includes(pred.curie);
                  return (
                    <button
                      key={pred.curie}
                      type="button"
                      onClick={() => onToggleAttr(activeNode.id, pred.curie)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                        isChecked
                          ? "border-primary/50 bg-primary/5"
                          : "border-border/70 bg-background hover:border-primary/35",
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className={cn(
                            "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px]",
                            isChecked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-muted-foreground/40 bg-background",
                          )}
                        >
                          {isChecked && <Check className="h-3 w-3" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium truncate">
                              {formatHumanPredicate(pred.curie)}
                            </span>
                            {isNum && (
                              <Badge variant="outline" className="text-[9px] px-1 py-0">
                                123
                              </Badge>
                            )}
                          </div>
                          {sampleVal && (
                            <div className="text-[10px] text-muted-foreground truncate">
                              e.g. {sampleVal}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                        {pred.curie}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between border-t border-border/60 pt-3">
        <span className="text-xs text-muted-foreground">
          {graph.nodes.length} node{graph.nodes.length === 1 ? "" : "s"} ·{" "}
          {graph.edges.length} relation{graph.edges.length === 1 ? "" : "s"}
        </span>
        <Button type="button" size="sm" onClick={onContinueToSelection} className="gap-1.5">
          <span>Continue to Select & Filter</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
