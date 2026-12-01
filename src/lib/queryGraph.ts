import {
  cleanSampleText,
  humanizeIdentifier,
  lightStem,
  sanitizeSchemaContext,
  splitStructuralTokens,
  type ClassProfile,
  type SanitizedSchema,
} from "./schemaSanitizer.ts";
import {
  buildDereferencedOptional,
  buildPrefixHeader,
  pickLabelPredicateForClass,
  planMultiHopPaths,
  toSparqlVarName,
  type LiveBridgeEdge,
  type PlannedGraphPath,
  type VectorGroundingResult,
} from "./vectorGrounding.ts";
import type { SchemaContext } from "../types/rdf.ts";

export interface QueryGraphAttr {
  id: string;
  predicateCurie: string;
  varName: string;
  displayLabel: string;
  visible: boolean;
  isLabel?: boolean;
  isNumeric?: boolean;
}

export interface QueryGraphNode {
  id: string;
  classCurie: string;
  aliasVar: string;
  role: "selected" | "bridge";
  selectedAttrs: QueryGraphAttr[];
}

export interface QueryGraphEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  predicateCurie: string;
  reverse: boolean;
  joinType: "inner" | "optional";
  candidatePredicates?: string[];
}

export interface QueryGraphFilter {
  id: string;
  targetType: "node" | "attr";
  nodeId: string;
  attrId?: string;
  operator: "in_iris" | "contains" | "equals" | "range";
  iris?: string[];
  labels?: string[];
  text?: string;
  min?: string;
  max?: string;
}

export interface QueryGraphAggregate {
  id: string;
  varName: string;
  fn: "COUNT" | "AVG" | "MIN" | "MAX";
  alias: string;
}

export interface QueryGraphSort {
  varName: string;
  direction: "ASC" | "DESC";
}

export interface QueryGraphState {
  nodes: QueryGraphNode[];
  edges: QueryGraphEdge[];
  filters: QueryGraphFilter[];
  groupByVar: string | null;
  aggregates: QueryGraphAggregate[];
  sorts: QueryGraphSort[];
  limit: number;
  pinnedRowKeys: string[];
  excludedRowKeys: string[];
}

export interface SuggestedClassItem {
  classCurie: string;
  score: number;
  role: "endgoal" | "anchor" | "bridge";
}

export interface SuggestedEntityItem {
  uri: string;
  label: string;
  classCurie?: string;
  score: number;
}

export interface GroundedGraphBootstrap {
  graph: QueryGraphState;
  complexity: "simple" | "complex";
  complexityReason: string;
  suggestedClasses: SuggestedClassItem[];
  suggestedEntities: SuggestedEntityItem[];
  bridgedVia: string[];
  alternativePaths: PlannedGraphPath[];
}

export interface CompiledColumnMeta {
  varName: string;
  displayLabel: string;
  nodeId: string;
  isNumeric: boolean;
  isUri: boolean;
}

export interface CompiledSparqlResult {
  sparql: string;
  columns: CompiledColumnMeta[];
  warnings: string[];
}

function stripLeadingQ(v: string): string {
  return v.startsWith("?") ? v.slice(1) : v;
}

function collectUsedVars(
  nodes: QueryGraphNode[],
  extra: string[] = [],
): Set<string> {
  const used = new Set<string>(extra.map(stripLeadingQ));
  for (const n of nodes) {
    used.add(stripLeadingQ(n.aliasVar));
    for (const a of n.selectedAttrs) {
      used.add(stripLeadingQ(a.varName));
    }
  }
  return used;
}

function makeAttrDisplayLabel(predCurie: string, isLabel = false): string {
  if (isLabel) return "Label";
  const human = humanizeIdentifier(predCurie);
  if (!human) return predCurie;
  return human.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatHumanClassLabel(curie: string): string {
  const human = humanizeIdentifier(curie);
  if (!human) return curie;
  return human.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatHumanPredicate(curie: string): string {
  const human = humanizeIdentifier(curie);
  return human || curie;
}

export function createEmptyQueryGraph(): QueryGraphState {
  return {
    nodes: [],
    edges: [],
    filters: [],
    groupByVar: null,
    aggregates: [],
    sorts: [],
    limit: 25,
    pinnedRowKeys: [],
    excludedRowKeys: [],
  };
}

function buildDefaultAttrsForNode(
  nodeId: string,
  cp: ClassProfile | undefined,
  sanitized: SanitizedSchema,
  usedVars: Set<string>,
  liveBridges: LiveBridgeEdge[] = [],
  maxExtra = 2,
): QueryGraphAttr[] {
  if (!cp) return [];
  const attrs: QueryGraphAttr[] = [];
  const labelPred = pickLabelPredicateForClass(cp.curie, sanitized, liveBridges);

  if (labelPred) {
    const varName = toSparqlVarName(
      nodesCountHint(usedVars, cp.curie, labelPred, true),
      usedVars,
    );
    attrs.push({
      id: `${nodeId}:${labelPred}`,
      predicateCurie: labelPred,
      varName,
      displayLabel: `${formatHumanClassLabel(cp.curie)} Label`,
      visible: true,
      isLabel: true,
      isNumeric: false,
    });
  }

  const extraCandidates = cp.displayPredicates.filter((p) => p !== labelPred);
  for (const p of extraCandidates.slice(0, maxExtra)) {
    const varName = toSparqlVarName(p, usedVars);
    const isNum = cp.numericPredicates.includes(p);
    attrs.push({
      id: `${nodeId}:${p}`,
      predicateCurie: p,
      varName,
      displayLabel: makeAttrDisplayLabel(p, false),
      visible: true,
      isLabel: false,
      isNumeric: isNum,
    });
  }

  return attrs;
}

function nodesCountHint(
  usedVars: Set<string>,
  classCurie: string,
  predCurie: string,
  isLabel: boolean,
): string {
  if (isLabel && !usedVars.has("label")) return "label";
  const clsShort = classCurie.split(":")[1] ?? classCurie;
  const predShort = predCurie.split(":")[1] ?? predCurie;
  return `${clsShort}_${predShort}`;
}

export function createSingleClassQueryGraph(
  classCurie: string,
  sanitized: SanitizedSchema,
  liveBridges: LiveBridgeEdge[] = [],
): QueryGraphState {
  const canon = sanitized.aliasToCanonical.get(classCurie) ?? classCurie;
  const cp = sanitized.classByCurie.get(canon);
  const usedVars = new Set<string>();
  const aliasVar = toSparqlVarName(canon, usedVars);
  const nodeId = `node:${canon}`;
  const selectedAttrs = buildDefaultAttrsForNode(
    nodeId,
    cp,
    sanitized,
    usedVars,
    liveBridges,
    3,
  );
  return {
    nodes: [
      {
        id: nodeId,
        classCurie: canon,
        aliasVar,
        role: "selected",
        selectedAttrs,
      },
    ],
    edges: [],
    filters: [],
    groupByVar: null,
    aggregates: [],
    sorts: [],
    limit: 25,
    pinnedRowKeys: [],
    excludedRowKeys: [],
  };
}

function findCandidatePredicatesBetween(
  fromClass: string,
  toClass: string,
  reverse: boolean,
  sanitized: SanitizedSchema,
): string[] {
  const out = new Set<string>();
  for (const link of sanitized.canonicalLinks) {
    if (link.isLiteral) continue;
    if (!reverse && link.subjectClass === fromClass && link.objectClass === toClass) {
      out.add(link.predicate);
    } else if (reverse && link.subjectClass === toClass && link.objectClass === fromClass) {
      out.add(link.predicate);
    }
  }
  return Array.from(out);
}

/**
 * Connect multiple selected classes automatically using schema links and multi-hop BFS.
 * Preserves already-checked attributes and filters for classes present in `existing`.
 */
export function autoBridgeClasses(
  classCuries: string[],
  sanitized: SanitizedSchema,
  existing?: QueryGraphState,
  liveBridges: LiveBridgeEdge[] = [],
): {
  graph: QueryGraphState;
  bridgedVia: string[];
  alternativePaths: PlannedGraphPath[];
} {
  const canonicalSelected = Array.from(
    new Set(
      classCuries
        .map((c) => sanitized.aliasToCanonical.get(c) ?? c)
        .filter((c) => sanitized.classByCurie.has(c)),
    ),
  );

  if (canonicalSelected.length === 0) {
    return {
      graph: createEmptyQueryGraph(),
      bridgedVia: [],
      alternativePaths: [],
    };
  }

  const baseLimit = existing?.limit ?? 25;
  const existingByClass = new Map<string, QueryGraphNode>();
  for (const n of existing?.nodes ?? []) {
    if (!existingByClass.has(n.classCurie)) {
      existingByClass.set(n.classCurie, n);
    }
  }

  if (canonicalSelected.length === 1) {
    const c = canonicalSelected[0];
    const prev = existingByClass.get(c);
    if (prev) {
      const preservedNode: QueryGraphNode = {
        ...prev,
        role: "selected",
      };
      return {
        graph: {
          nodes: [preservedNode],
          edges: [],
          filters: (existing?.filters ?? []).filter((f) => f.nodeId === prev.id),
          groupByVar: null,
          aggregates: [],
          sorts: [],
          limit: baseLimit,
          pinnedRowKeys: [],
          excludedRowKeys: [],
        },
        bridgedVia: [],
        alternativePaths: [],
      };
    }
    return {
      graph: {
        ...createSingleClassQueryGraph(c, sanitized, liveBridges),
        limit: baseLimit,
      },
      bridgedVia: [],
      alternativePaths: [],
    };
  }

  // Start with the first selected class and connect each remaining selected class to the active component
  const nodes: QueryGraphNode[] = [];
  const nodeByClass = new Map<string, QueryGraphNode>();
  const usedVars = new Set<string>();

  const ensureNode = (
    rawClass: string,
    role: "selected" | "bridge",
    maxDefaultAttrs: number,
  ): QueryGraphNode => {
    const canon = sanitized.aliasToCanonical.get(rawClass) ?? rawClass;
    const existingNode = nodeByClass.get(canon);
    if (existingNode) {
      if (role === "selected") existingNode.role = "selected";
      return existingNode;
    }
    const prev = existingByClass.get(canon);
    if (prev) {
      usedVars.add(stripLeadingQ(prev.aliasVar));
      for (const a of prev.selectedAttrs) usedVars.add(stripLeadingQ(a.varName));
      const cloned: QueryGraphNode = {
        ...prev,
        role,
        selectedAttrs: prev.selectedAttrs.map((a) => ({ ...a })),
      };
      nodes.push(cloned);
      nodeByClass.set(canon, cloned);
      return cloned;
    }
    const cp = sanitized.classByCurie.get(canon);
    const id = `node:${canon}`;
    const aliasVar = toSparqlVarName(canon, usedVars);
    const selectedAttrs =
      role === "selected"
        ? buildDefaultAttrsForNode(id, cp, sanitized, usedVars, liveBridges, maxDefaultAttrs)
        : [];
    const created: QueryGraphNode = {
      id,
      classCurie: canon,
      aliasVar,
      role,
      selectedAttrs,
    };
    nodes.push(created);
    nodeByClass.set(canon, created);
    return created;
  };

  ensureNode(canonicalSelected[0], "selected", 2);

  const edges: QueryGraphEdge[] = [];
  const seenEdgeKey = new Set<string>();
  const bridgedViaSet = new Set<string>();
  const allAlternativePaths: PlannedGraphPath[] = [];

  for (let i = 1; i < canonicalSelected.length; i++) {
    const targetCls = canonicalSelected[i];
    if (nodeByClass.has(targetCls)) {
      nodeByClass.get(targetCls)!.role = "selected";
      continue;
    }
    const connectedSet = Array.from(nodeByClass.keys());
    // Prefer paths connecting targetCls with any already-connected class
    const forwardPlans = planMultiHopPaths({
      sanitized,
      liveBridges,
      anchors: connectedSet,
      endgoals: [targetCls],
      questionTokens: [],
      maxHops: 4,
    });
    const reversePlans = planMultiHopPaths({
      sanitized,
      liveBridges,
      anchors: [targetCls],
      endgoals: connectedSet,
      questionTokens: [],
      maxHops: 4,
    });
    const combinedPlans = [...forwardPlans, ...reversePlans].sort(
      (a, b) => b.score - a.score || a.hops - b.hops,
    );
    for (const p of combinedPlans.slice(0, 4)) {
      if (!allAlternativePaths.some((ap) => ap.id === p.id)) {
        allAlternativePaths.push(p);
      }
    }

    const bestPlan = combinedPlans[0];
    if (!bestPlan) {
      ensureNode(targetCls, "selected", 2);
      continue;
    }

    for (const step of bestPlan.steps) {
      const fromRole = canonicalSelected.includes(step.fromClass)
        ? "selected"
        : "bridge";
      const toRole = canonicalSelected.includes(step.toClass)
        ? "selected"
        : "bridge";
      const fromNode = ensureNode(step.fromClass, fromRole, 2);
      const toNode = ensureNode(step.toClass, toRole, 2);

      if (fromRole === "bridge") bridgedViaSet.add(fromNode.classCurie);
      if (toRole === "bridge") bridgedViaSet.add(toNode.classCurie);

      const edgeKey = `${fromNode.id}|${step.reverse ? "^" : ""}${step.predicate}|${toNode.id}`;
      if (!seenEdgeKey.has(edgeKey)) {
        seenEdgeKey.add(edgeKey);
        const candidates = findCandidatePredicatesBetween(
          fromNode.classCurie,
          toNode.classCurie,
          step.reverse,
          sanitized,
        );
        edges.push({
          id: `edge:${fromNode.id}:${step.predicate}:${toNode.id}:${edges.length}`,
          fromNodeId: fromNode.id,
          toNodeId: toNode.id,
          predicateCurie: step.predicate,
          reverse: step.reverse,
          joinType: "inner",
          candidatePredicates:
            candidates.length > 0 ? candidates : [step.predicate],
        });
      }
    }
  }

  const validNodeIds = new Set(nodes.map((n) => n.id));
  const preservedFilters = (existing?.filters ?? []).filter((f) =>
    validNodeIds.has(f.nodeId),
  );

  return {
    graph: {
      nodes,
      edges,
      filters: preservedFilters,
      groupByVar: null,
      aggregates: [],
      sorts: [],
      limit: baseLimit,
      pinnedRowKeys: [],
      excludedRowKeys: [],
    },
    bridgedVia: Array.from(bridgedViaSet),
    alternativePaths: allAlternativePaths,
  };
}

export function applyAlternativeBridgePath(
  graph: QueryGraphState,
  path: PlannedGraphPath,
  sanitized: SanitizedSchema,
  liveBridges: LiveBridgeEdge[] = [],
): QueryGraphState {
  const selectedClasses = graph.nodes
    .filter((n) => n.role === "selected")
    .map((n) => n.classCurie);
  const existingByClass = new Map(graph.nodes.map((n) => [n.classCurie, n]));
  const usedVars = new Set<string>();
  const nextNodes: QueryGraphNode[] = [];
  const nodeByClass = new Map<string, QueryGraphNode>();

  const getOrCreate = (raw: string, role: "selected" | "bridge") => {
    const canon = sanitized.aliasToCanonical.get(raw) ?? raw;
    if (nodeByClass.has(canon)) {
      if (role === "selected") nodeByClass.get(canon)!.role = "selected";
      return nodeByClass.get(canon)!;
    }
    const prev = existingByClass.get(canon);
    if (prev) {
      usedVars.add(stripLeadingQ(prev.aliasVar));
      for (const a of prev.selectedAttrs) usedVars.add(stripLeadingQ(a.varName));
      const cloned: QueryGraphNode = {
        ...prev,
        role,
        selectedAttrs: prev.selectedAttrs.map((a) => ({ ...a })),
      };
      nextNodes.push(cloned);
      nodeByClass.set(canon, cloned);
      return cloned;
    }
    const cp = sanitized.classByCurie.get(canon);
    const id = `node:${canon}`;
    const aliasVar = toSparqlVarName(canon, usedVars);
    const created: QueryGraphNode = {
      id,
      classCurie: canon,
      aliasVar,
      role,
      selectedAttrs:
        role === "selected"
          ? buildDefaultAttrsForNode(id, cp, sanitized, usedVars, liveBridges, 2)
          : [],
    };
    nextNodes.push(created);
    nodeByClass.set(canon, created);
    return created;
  };

  const nextEdges: QueryGraphEdge[] = [];
  for (const st of path.steps) {
    const fromRole = selectedClasses.includes(st.fromClass)
      ? "selected"
      : "bridge";
    const toRole = selectedClasses.includes(st.toClass) ? "selected" : "bridge";
    const fromNode = getOrCreate(st.fromClass, fromRole);
    const toNode = getOrCreate(st.toClass, toRole);
    nextEdges.push({
      id: `edge:${fromNode.id}:${st.predicate}:${toNode.id}:${nextEdges.length}`,
      fromNodeId: fromNode.id,
      toNodeId: toNode.id,
      predicateCurie: st.predicate,
      reverse: st.reverse,
      joinType: "inner",
      candidatePredicates: findCandidatePredicatesBetween(
        fromNode.classCurie,
        toNode.classCurie,
        st.reverse,
        sanitized,
      ),
    });
  }

  for (const sc of selectedClasses) {
    getOrCreate(sc, "selected");
  }

  const validIds = new Set(nextNodes.map((n) => n.id));
  return {
    ...graph,
    nodes: nextNodes,
    edges: nextEdges,
    filters: graph.filters.filter((f) => validIds.has(f.nodeId)),
    pinnedRowKeys: [],
    excludedRowKeys: [],
  };
}

export function addBranchToQueryGraph(
  graph: QueryGraphState,
  fromNodeId: string,
  link: { predicate: string; targetClass: string; reverse: boolean },
  sanitized: SanitizedSchema,
  liveBridges: LiveBridgeEdge[] = [],
): QueryGraphState {
  const fromNode = graph.nodes.find((n) => n.id === fromNodeId);
  if (!fromNode) return graph;

  const targetCanon =
    sanitized.aliasToCanonical.get(link.targetClass) ?? link.targetClass;
  const targetCp = sanitized.classByCurie.get(targetCanon);
  const usedVars = collectUsedVars(graph.nodes);

  // If the target class is already in the graph, reuse it unless self-looping
  let toNode = graph.nodes.find(
    (n) => n.classCurie === targetCanon && n.id !== fromNodeId,
  );
  const nextNodes = [...graph.nodes];

  if (!toNode) {
    const suffix = graph.nodes.filter((n) => n.classCurie === targetCanon).length;
    const nodeId =
      suffix === 0 ? `node:${targetCanon}` : `node:${targetCanon}:${suffix + 1}`;
    const aliasVar = toSparqlVarName(targetCanon, usedVars);
    const selectedAttrs = buildDefaultAttrsForNode(
      nodeId,
      targetCp,
      sanitized,
      usedVars,
      liveBridges,
      1,
    );
    toNode = {
      id: nodeId,
      classCurie: targetCanon,
      aliasVar,
      role: "selected",
      selectedAttrs,
    };
    nextNodes.push(toNode);
  }

  const duplicateEdge = graph.edges.some(
    (e) =>
      e.fromNodeId === fromNode.id &&
      e.toNodeId === toNode!.id &&
      e.predicateCurie === link.predicate &&
      e.reverse === link.reverse,
  );
  if (duplicateEdge) return graph;

  const candidates = findCandidatePredicatesBetween(
    fromNode.classCurie,
    toNode.classCurie,
    link.reverse,
    sanitized,
  );

  const nextEdge: QueryGraphEdge = {
    id: `edge:${fromNode.id}:${link.predicate}:${toNode.id}:${Date.now().toString(36)}`,
    fromNodeId: fromNode.id,
    toNodeId: toNode.id,
    predicateCurie: link.predicate,
    reverse: link.reverse,
    joinType: "inner",
    candidatePredicates:
      candidates.length > 0 ? candidates : [link.predicate],
  };

  return {
    ...graph,
    nodes: nextNodes,
    edges: [...graph.edges, nextEdge],
    pinnedRowKeys: [],
    excludedRowKeys: [],
  };
}

export function toggleNodeAttribute(
  graph: QueryGraphState,
  nodeId: string,
  predicateCurie: string,
  sanitized: SanitizedSchema,
): QueryGraphState {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return graph;

  const existingAttr = node.selectedAttrs.find(
    (a) => a.predicateCurie === predicateCurie,
  );
  if (existingAttr) {
    const remainingAttrs = node.selectedAttrs.filter(
      (a) => a.predicateCurie !== predicateCurie,
    );
    return {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === nodeId ? { ...n, selectedAttrs: remainingAttrs } : n,
      ),
      filters: graph.filters.filter((f) => f.attrId !== existingAttr.id),
      sorts: graph.sorts.filter((s) => s.varName !== existingAttr.varName),
      aggregates: graph.aggregates.filter(
        (ag) => ag.varName !== existingAttr.varName,
      ),
      groupByVar:
        graph.groupByVar === existingAttr.varName ? null : graph.groupByVar,
    };
  }

  const cp = sanitized.classByCurie.get(node.classCurie);
  const usedVars = collectUsedVars(graph.nodes);
  const isLabel = Boolean(cp?.labelPredicates.includes(predicateCurie));
  const isNumeric = Boolean(cp?.numericPredicates.includes(predicateCurie));
  const varName = toSparqlVarName(
    predicateCurie,
    usedVars,
  );
  const newAttr: QueryGraphAttr = {
    id: `${node.id}:${predicateCurie}`,
    predicateCurie,
    varName,
    displayLabel: makeAttrDisplayLabel(predicateCurie, isLabel),
    visible: true,
    isLabel,
    isNumeric,
  };

  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.id === nodeId
        ? { ...n, selectedAttrs: [...n.selectedAttrs, newAttr] }
        : n,
    ),
  };
}

export function removeNodeFromQueryGraph(
  graph: QueryGraphState,
  nodeId: string,
): QueryGraphState {
  const removed = graph.nodes.find((n) => n.id === nodeId);
  if (!removed) return graph;
  const remainingNodes = graph.nodes.filter((n) => n.id !== nodeId);
  const remainingEdges = graph.edges.filter(
    (e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId,
  );
  const removedVars = new Set([
    removed.aliasVar,
    ...removed.selectedAttrs.map((a) => a.varName),
  ]);
  return {
    ...graph,
    nodes: remainingNodes,
    edges: remainingEdges,
    filters: graph.filters.filter((f) => f.nodeId !== nodeId),
    sorts: graph.sorts.filter((s) => !removedVars.has(s.varName)),
    aggregates: graph.aggregates.filter((a) => !removedVars.has(a.varName)),
    groupByVar:
      graph.groupByVar && removedVars.has(graph.groupByVar)
        ? null
        : graph.groupByVar,
    pinnedRowKeys: [],
    excludedRowKeys: [],
  };
}

/**
 * Hydrate a QueryGraphState + Adaptive Complexity verdict directly from VectorGroundingResult.
 */
export function buildQueryGraphFromGrounding(
  grounding: VectorGroundingResult,
  schema: SchemaContext,
  liveBridges: LiveBridgeEdge[] = [],
): GroundedGraphBootstrap {
  const sanitized = sanitizeSchemaContext(schema);
  const topEndgoal = grounding.endgoalClasses[0];
  const secondEndgoal = grounding.endgoalClasses[1];
  const topScore = topEndgoal?.score ?? 0;
  const scoreMargin = topEndgoal
    ? topScore - (secondEndgoal?.score ?? 0)
    : 0;

  // Check exact non-class named entity hits (like "AAOT")
  const qLowerTokens = splitStructuralTokens(grounding.originalQuestion, {
    keepStopwords: false,
  });
  const endCp = topEndgoal
    ? sanitized.classByCurie.get(topEndgoal.doc.curieOrUri)
    : undefined;
  const endClassToks = new Set<string>();
  for (const a of endCp?.aliases ?? []) {
    for (const t of splitStructuralTokens(humanizeIdentifier(a), {
      keepStopwords: false,
    })) {
      endClassToks.add(t);
      endClassToks.add(lightStem(t));
    }
  }

  const suggestedEntities: SuggestedEntityItem[] = [];
  const seenEnt = new Set<string>();
  for (const e of grounding.topEntities) {
    if (!e.doc.curieOrUri.startsWith("http") || seenEnt.has(e.doc.curieOrUri)) {
      continue;
    }
    seenEnt.add(e.doc.curieOrUri);
    suggestedEntities.push({
      uri: e.doc.curieOrUri,
      label: e.doc.label,
      classCurie: e.doc.subjectClass,
      score: e.score,
    });
  }
  for (const v of grounding.topVocab) {
    if (!v.doc.curieOrUri.startsWith("http") || seenEnt.has(v.doc.curieOrUri)) {
      continue;
    }
    seenEnt.add(v.doc.curieOrUri);
    suggestedEntities.push({
      uri: v.doc.curieOrUri,
      label: v.doc.label,
      classCurie: v.doc.subjectClass,
      score: v.score,
    });
  }

  const exactNamedEntityHits = suggestedEntities.filter((item) => {
    const lblToks = splitStructuralTokens(item.label, { keepStopwords: false });
    return lblToks.some(
      (lt) =>
        qLowerTokens.includes(lt) &&
        !endClassToks.has(lt) &&
        !endClassToks.has(lightStem(lt)),
    );
  });

  // Determine suggested classes (Endgoals + Anchors + Intermediaries)
  const suggestedMap = new Map<string, SuggestedClassItem>();
  for (const c of grounding.endgoalClasses.slice(0, 5)) {
    suggestedMap.set(c.doc.curieOrUri, {
      classCurie: c.doc.curieOrUri,
      score: c.score,
      role: "endgoal",
    });
  }
  for (const a of grounding.anchorClasses.slice(0, 3)) {
    if (!suggestedMap.has(a.doc.curieOrUri)) {
      suggestedMap.set(a.doc.curieOrUri, {
        classCurie: a.doc.curieOrUri,
        score: a.score,
        role: "anchor",
      });
    }
  }
  for (const m of grounding.intermediaryClasses.slice(0, 3)) {
    if (!suggestedMap.has(m.doc.curieOrUri)) {
      suggestedMap.set(m.doc.curieOrUri, {
        classCurie: m.doc.curieOrUri,
        score: m.score,
        role: "bridge",
      });
    }
  }
  const suggestedClasses = Array.from(suggestedMap.values()).sort(
    (a, b) => b.score - a.score,
  );

  // Adaptive Complexity Classifier
  const activeAnchor = grounding.anchorClasses[0];
  const hasMultipleCompetingPlans = grounding.plannedPaths.length > 1;
  const distinctConceptClasses = new Set(
    [
      topEndgoal?.doc.curieOrUri,
      ...(activeAnchor && activeAnchor.score >= 0.44
        ? [activeAnchor.doc.curieOrUri]
        : []),
    ].filter(Boolean),
  );

  let complexity: "simple" | "complex" = "simple";
  let complexityReason =
    "High-confidence class match executed automatically — expand any step below to explore related classes or attributes.";

  if (exactNamedEntityHits.length > 0 && topScore >= 0.42) {
    complexity = "simple";
    complexityReason = `Matched named entity "${exactNamedEntityHits[0].label}" directly on ${formatHumanClassLabel(topEndgoal?.doc.curieOrUri ?? "entity")}.`;
  } else if (topScore < 0.38) {
    complexity = "complex";
    complexityReason =
      "Low class-grounding confidence — pick one or more classes below to map the SPARQL path step by step.";
  } else if (
    scoreMargin < 0.1 &&
    secondEndgoal &&
    secondEndgoal.score >= 0.38 &&
    !grounding.aggregation
  ) {
    complexity = "complex";
    complexityReason = `Multiple candidate classes closely matched ("${formatHumanClassLabel(topEndgoal!.doc.curieOrUri)}" vs "${formatHumanClassLabel(secondEndgoal.doc.curieOrUri)}") — select the classes you want to combine.`;
  } else if (
    distinctConceptClasses.size >= 2 &&
    hasMultipleCompetingPlans &&
    !grounding.aggregation &&
    scoreMargin < 0.22
  ) {
    complexity = "complex";
    complexityReason =
      "Multiple multi-hop relation paths exist between your concepts — review or branch the path visually.";
  }

  // Build initial QueryGraphState
  const seedClasses: string[] = [];
  if (topEndgoal) seedClasses.push(topEndgoal.doc.curieOrUri);
  if (
    activeAnchor &&
    activeAnchor.score >= Math.max(0.45, topScore * 0.72) &&
    activeAnchor.doc.curieOrUri !== topEndgoal?.doc.curieOrUri &&
    grounding.plannedPaths.length > 0
  ) {
    seedClasses.push(activeAnchor.doc.curieOrUri);
  }

  const bridged = autoBridgeClasses(seedClasses, sanitized, undefined, liveBridges);
  let graph = bridged.graph;

  // Apply named entity filter if exact hit matches a node in the graph
  if (exactNamedEntityHits.length > 0 && graph.nodes.length > 0) {
    const primaryHit = exactNamedEntityHits[0];
    const targetNode =
      graph.nodes.find(
        (n) =>
          primaryHit.classCurie &&
          (sanitized.aliasToCanonical.get(primaryHit.classCurie) ??
            primaryHit.classCurie) === n.classCurie,
      ) ?? graph.nodes[0];

    const matchingUris = exactNamedEntityHits
      .filter(
        (h) =>
          !h.classCurie ||
          (sanitized.aliasToCanonical.get(h.classCurie) ?? h.classCurie) ===
            targetNode.classCurie,
      )
      .slice(0, 4);

    if (matchingUris.length > 0) {
      graph = {
        ...graph,
        filters: [
          {
            id: `filter:entity:${targetNode.id}`,
            targetType: "node",
            nodeId: targetNode.id,
            operator: "in_iris",
            iris: matchingUris.map((m) => m.uri),
            labels: matchingUris.map((m) => m.label),
          },
        ],
      };
    }
  }

  // If numeric/count aggregation cue was present, attach numeric attr + Group By/Sort hints cleanly
  if (grounding.aggregation && graph.nodes.length > 0) {
    const primaryNode = graph.nodes[0];
    const numericNode =
      graph.nodes.find((n) =>
        sanitized.classByCurie.get(n.classCurie)?.isNumericClass,
      ) ?? primaryNode;
    const numCp = sanitized.classByCurie.get(numericNode.classCurie);
    const numPred = numCp?.numericPredicates[0];
    if (
      numPred &&
      !numericNode.selectedAttrs.some((a) => a.predicateCurie === numPred)
    ) {
      graph = toggleNodeAttribute(graph, numericNode.id, numPred, sanitized);
    }
  }

  return {
    graph,
    complexity,
    complexityReason,
    suggestedClasses,
    suggestedEntities: suggestedEntities.slice(0, 8),
    bridgedVia: bridged.bridgedVia,
    alternativePaths: bridged.alternativePaths,
  };
}

/**
 * Hydrate an editable QueryGraphState for any curated starter button.
 */
export function buildQueryGraphFromStarter(
  starterId: string,
  schema: SchemaContext,
): QueryGraphState | null {
  const sanitized = sanitizeSchemaContext(schema);
  const pickIfPresent = (c: string) =>
    sanitized.aliasToCanonical.get(c) ?? (sanitized.classByCurie.has(c) ? c : null);

  if (starterId === "observatories") {
    const c = pickIfPresent("emobon:Observatory") ?? pickIfPresent("dcat:Dataset");
    return c ? createSingleClassQueryGraph(c, sanitized) : null;
  }
  if (starterId === "formats") {
    const c = pickIfPresent("schema:MediaObject");
    if (!c) return null;
    const base = createSingleClassQueryGraph(c, sanitized);
    const encPred = sanitized.classByCurie
      .get(c)
      ?.predicates.find((p) => /encodingFormat/i.test(p.curie))?.curie;
    if (encPred && base.nodes[0]) {
      const withEnc = base.nodes[0].selectedAttrs.some(
        (a) => a.predicateCurie === encPred,
      )
        ? base
        : toggleNodeAttribute(base, base.nodes[0].id, encPred, sanitized);
      const encAttr = withEnc.nodes[0].selectedAttrs.find(
        (a) => a.predicateCurie === encPred,
      );
      if (encAttr) {
        return {
          ...withEnc,
          groupByVar: encAttr.varName,
          aggregates: [
            {
              id: "agg:files",
              varName: withEnc.nodes[0].aliasVar,
              fn: "COUNT",
              alias: "?fileCount",
            },
          ],
          sorts: [{ varName: "?fileCount", direction: "DESC" }],
        };
      }
    }
    return base;
  }
  if (starterId === "variables") {
    const c = pickIfPresent("sosa:ObservableProperty");
    return c ? createSingleClassQueryGraph(c, sanitized) : null;
  }
  if (starterId === "crates") {
    const c = pickIfPresent("dcat:Dataset") ?? pickIfPresent("schema:Dataset");
    return c ? createSingleClassQueryGraph(c, sanitized) : null;
  }
  if (starterId === "themes") {
    const c = pickIfPresent("skos:Concept");
    return c ? createSingleClassQueryGraph(c, sanitized) : null;
  }
  return null;
}

function escapeSparqlString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function emitFilterLines(
  filter: QueryGraphFilter,
  varName: string,
  indent = "  ",
): { valuesLine?: string; filterLines: string[] } {
  const filterLines: string[] = [];
  if (filter.operator === "in_iris" && filter.iris && filter.iris.length > 0) {
    const cleanUris = filter.iris
      .map((u) => u.replace(/[<>]/g, "").trim())
      .filter((u) => /^https?:\/\//i.test(u));
    if (cleanUris.length > 0) {
      return {
        valuesLine: `${indent}VALUES ${varName} { ${cleanUris.map((u) => `<${u}>`).join(" ")} }`,
        filterLines,
      };
    }
  }
  if (filter.operator === "contains" && filter.text?.trim()) {
    const safe = escapeSparqlString(filter.text.trim().toLowerCase());
    filterLines.push(
      `${indent}FILTER(CONTAINS(LCASE(STR(${varName})), "${safe}"))`,
    );
  } else if (filter.operator === "equals" && filter.text?.trim()) {
    const safe = escapeSparqlString(filter.text.trim().toLowerCase());
    filterLines.push(`${indent}FILTER(LCASE(STR(${varName})) = "${safe}")`);
  } else if (filter.operator === "range") {
    const minNum =
      filter.min !== undefined && filter.min.trim() !== ""
        ? Number(filter.min)
        : null;
    const maxNum =
      filter.max !== undefined && filter.max.trim() !== ""
        ? Number(filter.max)
        : null;
    const conds: string[] = [];
    if (minNum !== null && Number.isFinite(minNum)) {
      conds.push(`xsd:double(${varName}) >= ${minNum}`);
    }
    if (maxNum !== null && Number.isFinite(maxNum)) {
      conds.push(`xsd:double(${varName}) <= ${maxNum}`);
    }
    if (conds.length > 0) {
      filterLines.push(`${indent}FILTER(${conds.join(" && ")})`);
    }
  }
  return { filterLines };
}

/**
 * Compile any QueryGraphState deterministically into fast, blank-node-safe SPARQL 1.1.
 */
export function compileQueryGraphToSparql(
  graph: QueryGraphState,
  sanitized: SanitizedSchema,
): CompiledSparqlResult {
  if (graph.nodes.length === 0) {
    return {
      sparql: "SELECT * WHERE { ?s ?p ?o } LIMIT 25",
      columns: [],
      warnings: ["Select at least one class in Stage 1 to build a SPARQL query."],
    };
  }

  const warnings: string[] = [];
  const bodyLines: string[] = [];
  const emittedOptionalAttrs: string[] = [];
  const postFilterLines: string[] = [];
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

  // Determine which nodes are joined via OPTIONAL edges so their filters/attrs can stay safe
  const incomingEdgeByNode = new Map<string, QueryGraphEdge>();
  for (const e of graph.edges) {
    if (!incomingEdgeByNode.has(e.toNodeId)) {
      incomingEdgeByNode.set(e.toNodeId, e);
    }
  }

  // Emit node filters mapped by nodeId / attrId
  const nodeFilters = new Map<string, QueryGraphFilter[]>();
  const attrFilters = new Map<string, QueryGraphFilter[]>();
  for (const f of graph.filters) {
    if (f.targetType === "attr" && f.attrId) {
      const list = attrFilters.get(f.attrId) ?? [];
      list.push(f);
      attrFilters.set(f.attrId, list);
    } else {
      const list = nodeFilters.get(f.nodeId) ?? [];
      list.push(f);
      nodeFilters.set(f.nodeId, list);
    }
  }

  // 1. Emit root/required node type assertions & VALUES constraints
  let anyLargeClass = false;
  let hasSelectiveFilter = false;
  const typedNodes = new Set<string>();

  for (const node of graph.nodes) {
    const cp = sanitized.classByCurie.get(node.classCurie);
    if ((cp?.count ?? 0) > 2_000) anyLargeClass = true;
    const inc = incomingEdgeByNode.get(node.id);
    const isOptionalTarget = inc?.joinType === "optional";
    const nFilters = nodeFilters.get(node.id) ?? [];

    for (const nf of nFilters) {
      const { valuesLine, filterLines } = emitFilterLines(nf, node.aliasVar);
      if (valuesLine) {
        bodyLines.push(valuesLine);
        hasSelectiveFilter = true;
      }
      if (filterLines.length > 0) {
        postFilterLines.push(...filterLines);
        hasSelectiveFilter = true;
      }
    }

    if (!isOptionalTarget) {
      bodyLines.push(`  ${node.aliasVar} a ${node.classCurie} .`);
      typedNodes.add(node.id);
      if (cp?.hasIriInstances) {
        bodyLines.push(`  FILTER(!isBlank(${node.aliasVar}))`);
      }
    }
  }

  // 2. Emit edges (inner first, then optional wrapping target type/attrs)
  for (const edge of graph.edges) {
    const fromN = nodeMap.get(edge.fromNodeId);
    const toN = nodeMap.get(edge.toNodeId);
    if (!fromN || !toN) continue;
    const triple = edge.reverse
      ? `${toN.aliasVar} ${edge.predicateCurie} ${fromN.aliasVar} .`
      : `${fromN.aliasVar} ${edge.predicateCurie} ${toN.aliasVar} .`;

    if (edge.joinType === "optional") {
      const toCp = sanitized.classByCurie.get(toN.classCurie);
      const optInner: string[] = [`    ${triple}`];
      if (!typedNodes.has(toN.id)) {
        optInner.push(`    ${toN.aliasVar} a ${toN.classCurie} .`);
        typedNodes.add(toN.id);
        if (toCp?.hasIriInstances) {
          optInner.push(`    FILTER(!isBlank(${toN.aliasVar}))`);
        }
      }
      bodyLines.push(`  OPTIONAL {\n${optInner.join("\n")}\n  }`);
    } else {
      bodyLines.push(`  ${triple}`);
    }
  }

  // 3. Emit attributes for each node (blank-node-safe & performance-guarded)
  const columns: CompiledColumnMeta[] = [];
  const selectVars: string[] = [];

  for (const node of graph.nodes) {
    const cp = sanitized.classByCurie.get(node.classCurie);
    const isLargeClass = (cp?.count ?? 0) > 2_000;
    const isBnodeSubjectClass = Boolean(cp && !cp.hasIriInstances);
    const visibleAttrs = node.selectedAttrs.filter((a) => a.visible);
    const firstLabelAttr = node.selectedAttrs.find((a) => a.isLabel);

    // Project subject variable ONLY when instances are IRIs or no label attribute is projected
    const includeSubjectVar =
      node.role === "selected" && (!isBnodeSubjectClass || visibleAttrs.length === 0);
    if (includeSubjectVar) {
      selectVars.push(node.aliasVar);
      columns.push({
        varName: stripLeadingQ(node.aliasVar),
        displayLabel: formatHumanClassLabel(node.classCurie),
        nodeId: node.id,
        isNumeric: false,
        isUri: true,
      });
    }

    for (const attr of node.selectedAttrs) {
      const aFilters = attrFilters.get(attr.id) ?? [];
      const hasAttrFilter = aFilters.length > 0;
      if (hasAttrFilter) hasSelectiveFilter = true;

      const mustBindRequired =
        hasAttrFilter ||
        graph.groupByVar === attr.varName ||
        (isBnodeSubjectClass && firstLabelAttr?.id === attr.id);

      if (mustBindRequired) {
        bodyLines.push(`  ${node.aliasVar} ${attr.predicateCurie} ${attr.varName} .`);
        bodyLines.push(`  FILTER(!isBlank(${attr.varName}))`);
        for (const af of aFilters) {
          const { valuesLine, filterLines } = emitFilterLines(af, attr.varName);
          if (valuesLine) bodyLines.push(valuesLine);
          if (filterLines.length > 0) postFilterLines.push(...filterLines);
        }
      } else {
        emittedOptionalAttrs.push(
          ...buildDereferencedOptional(
            node.aliasVar,
            attr.predicateCurie,
            attr.varName,
            sanitized,
            !isLargeClass,
            node.classCurie,
          ),
        );
      }

      if (attr.visible) {
        selectVars.push(attr.varName);
        columns.push({
          varName: stripLeadingQ(attr.varName),
          displayLabel: attr.displayLabel,
          nodeId: node.id,
          isNumeric: Boolean(attr.isNumeric),
          isUri: false,
        });
      }
    }
  }

  bodyLines.push(...emittedOptionalAttrs, ...postFilterLines);

  // Deduplicate selectVars preserving order
  const uniqueSelectVars = Array.from(new Set(selectVars));
  if (uniqueSelectVars.length === 0 && graph.nodes[0]) {
    uniqueSelectVars.push(graph.nodes[0].aliasVar);
    columns.push({
      varName: stripLeadingQ(graph.nodes[0].aliasVar),
      displayLabel: formatHumanClassLabel(graph.nodes[0].classCurie),
      nodeId: graph.nodes[0].id,
      isNumeric: false,
      isUri: true,
    });
  }

  // 4. Compile GROUP BY + Aggregates OR flat SELECT + ORDER BY + LIMIT
  const clampedLimit = Math.max(1, Math.min(250, graph.limit || 25));
  let headClause = "";
  let tailClause = "";

  if (graph.groupByVar && graph.aggregates.length > 0) {
    const groupVar = graph.groupByVar.startsWith("?")
      ? graph.groupByVar
      : `?${graph.groupByVar}`;
    const aggExprs = graph.aggregates.map((ag) => {
      const targetVar = ag.varName.startsWith("?") ? ag.varName : `?${ag.varName}`;
      const aliasVar = ag.alias.startsWith("?") ? ag.alias : `?${ag.alias}`;
      if (ag.fn === "COUNT") {
        return `(COUNT(DISTINCT ${targetVar}) AS ${aliasVar})`;
      }
      return `(${ag.fn}(xsd:double(${targetVar})) AS ${aliasVar})`;
    });
    headClause = `SELECT ${groupVar} ${aggExprs.join(" ")} WHERE {`;
    const aggCols: CompiledColumnMeta[] = [
      columns.find((c) => `?${c.varName}` === groupVar) ?? {
        varName: stripLeadingQ(groupVar),
        displayLabel: stripLeadingQ(groupVar),
        nodeId: graph.nodes[0]?.id ?? "",
        isNumeric: false,
        isUri: false,
      },
      ...graph.aggregates.map((ag) => ({
        varName: stripLeadingQ(ag.alias),
        displayLabel: `${ag.fn}(${stripLeadingQ(ag.varName)})`,
        nodeId: graph.nodes[0]?.id ?? "",
        isNumeric: true,
        isUri: false,
      })),
    ];
    columns.splice(0, columns.length, ...aggCols);

    const validSortVars = new Set([
      groupVar,
      ...graph.aggregates.map((a) => (a.alias.startsWith("?") ? a.alias : `?${a.alias}`)),
    ]);
    const validSorts = graph.sorts.filter((s) =>
      validSortVars.has(s.varName.startsWith("?") ? s.varName : `?${s.varName}`),
    );
    const orderPart =
      validSorts.length > 0
        ? ` ORDER BY ${validSorts
            .map(
              (s) =>
                `${s.direction}(${s.varName.startsWith("?") ? s.varName : `?${s.varName}`})`,
            )
            .join(" ")}`
        : ` ORDER BY DESC(${graph.aggregates[0].alias.startsWith("?") ? graph.aggregates[0].alias : `?${graph.aggregates[0].alias}`})`;
    tailClause = `} GROUP BY ${groupVar}${orderPart} LIMIT ${clampedLimit}`;
  } else {
    const selectKw = anyLargeClass && !hasSelectiveFilter ? "SELECT" : "SELECT DISTINCT";
    headClause = `${selectKw} ${uniqueSelectVars.join(" ")} WHERE {`;
    const activeSet = new Set(uniqueSelectVars);
    const validSorts = graph.sorts.filter((s) =>
      activeSet.has(s.varName.startsWith("?") ? s.varName : `?${s.varName}`),
    );
    const orderPart =
      validSorts.length > 0
        ? ` ORDER BY ${validSorts
            .map(
              (s) =>
                `${s.direction}(${s.varName.startsWith("?") ? s.varName : `?${s.varName}`})`,
            )
            .join(" ")}`
        : "";
    tailClause = `}${orderPart} LIMIT ${clampedLimit}`;
  }

  const sparqlBody = `${headClause}\n${bodyLines.join("\n")}\n${tailClause}`;
  return {
    sparql: buildPrefixHeader(sparqlBody, sanitized.prefixes),
    columns,
    warnings,
  };
}
