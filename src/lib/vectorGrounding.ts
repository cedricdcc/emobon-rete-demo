import type {
  EntityMatch,
  SchemaContext,
  TextSearchHit,
} from "../types/rdf.ts";
import {
  cleanSampleText,
  GRAMMATICAL_STOPWORDS,
  humanizeIdentifier,
  lightStem,
  sanitizeSchemaContext,
  shortenWithPrefixes,
  splitStructuralTokens,
  type CanonicalLink,
  type ClassProfile,
  type SanitizedSchema,
} from "./schemaSanitizer.ts";

export type EmbedFn = (
  texts: string[],
  opts?: { isQuery?: boolean },
) => Promise<Float32Array[] | null>;

export type VectorDocKind = "path" | "class" | "predicate" | "vocab" | "entity";
export type AggregationCue = "max" | "min" | "avg" | "count" | null;

export interface GraphVectorDoc {
  id: string;
  kind: VectorDocKind;
  label: string;
  curieOrUri: string;
  embedText: string;
  discriminativeText?: string;
  sparqlPattern?: string;
  subjectClass?: string;
  predicateCurie?: string;
  objectClass?: string;
  count?: number;
}

export interface LiveBridgeEdge {
  subjectClass: string;
  predicateCurie: string;
  predicateIri: string;
  objectClass: string;
  objectLabelPreds: string[];
}

export interface QuestionSpan {
  text: string;
  start: number;
  end: number;
  tokens: string[];
  nGram: number;
  aggregationCue: AggregationCue;
}

export interface VectorAllocation {
  originalPhrase: string;
  start: number;
  end: number;
  kind: VectorDocKind | "aggregation";
  matchedLabel: string;
  curieOrUri: string;
  sparqlPattern?: string;
  score: number;
  method: "neural+lexical" | "lexical-vector";
}

export interface VectorScoredDoc {
  doc: GraphVectorDoc;
  score: number;
}

export interface PlannedPathStep {
  fromClass: string;
  predicate: string;
  toClass: string;
  reverse: boolean;
  count: number;
}

export interface PlannedGraphPath {
  id: string;
  label: string;
  anchorClass: string;
  endgoalClass: string;
  intermediaryClasses: string[];
  steps: PlannedPathStep[];
  sparqlTriples: string[];
  score: number;
  hops: number;
}

export interface VectorGroundingResult {
  originalQuestion: string;
  rewrittenQuestion: string;
  allocations: VectorAllocation[];
  topPaths: VectorScoredDoc[];
  topClasses: VectorScoredDoc[];
  topPredicates: VectorScoredDoc[];
  topVocab: VectorScoredDoc[];
  topEntities: VectorScoredDoc[];
  endgoalClasses: VectorScoredDoc[];
  anchorClasses: VectorScoredDoc[];
  intermediaryClasses: VectorScoredDoc[];
  plannedPaths: PlannedGraphPath[];
  scopedPredicates: VectorScoredDoc[];
  aggregation: AggregationCue;
  embeddingBackend: "minilm-wasm" | "neural-wasm" | "lexical-vector";
  indexedDocCount: number;
  elapsedMs: number;
}

export interface SynthesizedSparqlCandidate {
  strategy: string;
  description: string;
  sparql: string;
}

export { shortenWithPrefixes };

const AGGREGATION_PHRASES: { pattern: RegExp; cue: AggregationCue }[] = [
  { pattern: /\b(highest|maximum|max|warmest|largest|biggest|most|top|tallest|deepest|oldest|newest)\b/i, cue: "max" },
  { pattern: /\b(lowest|minimum|min|coldest|smallest|least|shallowest|fewest)\b/i, cue: "min" },
  { pattern: /\b(average|mean|avg)\b/i, cue: "avg" },
  { pattern: /\b(how many|count|number of|total)\b/i, cue: "count" },
];

const AGGREGATION_WORDS = new Set([
  "highest",
  "maximum",
  "max",
  "warmest",
  "largest",
  "biggest",
  "most",
  "top",
  "tallest",
  "deepest",
  "lowest",
  "minimum",
  "min",
  "coldest",
  "smallest",
  "least",
  "shallowest",
  "fewest",
  "average",
  "mean",
  "avg",
  "many",
  "count",
  "number",
  "total",
  "per",
]);

export function computeLexicalVector(
  text: string,
  idf?: Map<string, number>,
): Map<string, number> {
  const vec = new Map<string, number>();
  const add = (key: string, weight: number) => {
    vec.set(key, (vec.get(key) ?? 0) + weight);
  };

  const tokens = splitStructuralTokens(text, { keepStopwords: false });
  for (const tok of tokens) {
    const stem = lightStem(tok);
    const w = idf ? idf.get(tok) ?? idf.get(stem) ?? 1.4 : 1.0;
    add(`w:${tok}`, 1.0 * w);
    if (stem !== tok) add(`s:${stem}`, 0.78 * w);

    if (tok.length >= 4) {
      const padded = `^${tok}$`;
      for (let i = 0; i <= padded.length - 3; i++) {
        add(`g:${padded.slice(i, i + 3)}`, 0.24 * Math.min(2.0, w));
      }
    }
  }

  let normSq = 0;
  for (const val of vec.values()) normSq += val * val;
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (const [k, v] of vec.entries()) vec.set(k, v / norm);
  }
  return vec;
}

export function sparseCosine(
  a: Map<string, number>,
  b: Map<string, number>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const bv = large.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  return Math.max(0, Math.min(1, dot));
}

export function denseCosine(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
  }
  return Math.max(0, Math.min(1, dot));
}

function l2Normalize(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm <= 0) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

function asymmetricAbbrevBonus(
  queryTokens: string[],
  docTokens: string[],
  idf: Map<string, number>,
): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0;
  let hits = 0;
  let weightSum = 0;
  for (const q of queryTokens) {
    if (q.length < 5) continue;
    for (const d of docTokens) {
      if (d.length >= 3 && d.length <= 6 && q.length > d.length && q.startsWith(d)) {
        const w = idf.get(q) ?? idf.get(d) ?? 1.5;
        weightSum += (d.length / q.length) * Math.min(2.2, w);
        hits += 1;
        break;
      }
    }
  }
  if (hits === 0) return 0;
  return Math.min(0.28, (weightSum / Math.max(1, queryTokens.length)) * 0.25);
}

/**
 * Dynamically build rich, sanitized vector documents (Class Cards, 1- & 2-hop
 * canonical paths, predicates, and vocabulary) for any `.rete` SchemaContext.
 */
export function buildGraphVectorDocuments(
  schema: SchemaContext,
): GraphVectorDoc[] {
  const sanitized = sanitizeSchemaContext(schema);
  const docs: GraphVectorDoc[] = [];
  const seenIds = new Set<string>();

  const pushDoc = (doc: GraphVectorDoc) => {
    if (seenIds.has(doc.id)) return;
    seenIds.add(doc.id);
    docs.push(doc);
  };

  // 1. Canonical 1-hop property paths
  for (const link of sanitized.canonicalLinks) {
    const arrow = `(${link.subjectClass}) --${link.predicate}--> (${link.objectClass})`;
    const sparqlPattern = link.isLiteral
      ? `?n0 a ${link.subjectClass} . ?n0 ${link.predicate} ?n1 .`
      : `?n0 a ${link.subjectClass} . ?n0 ${link.predicate} ?n1 . ?n1 a ${link.objectClass} .`;

    pushDoc({
      id: `path:${arrow}`,
      kind: "path",
      label: arrow,
      curieOrUri: link.predicate,
      sparqlPattern,
      subjectClass: link.subjectClass,
      predicateCurie: link.predicate,
      objectClass: link.objectClass,
      count: link.count,
      embedText: [
        humanizeIdentifier(link.subjectClass),
        humanizeIdentifier(link.predicate),
        link.isLiteral ? "literal value" : humanizeIdentifier(link.objectClass),
        link.subjectClass,
        link.predicate,
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  // 2. Canonical 2-hop chained paths (log-scaled scoring so low-count hub bridges survive!)
  const linksBySubj = new Map<string, CanonicalLink[]>();
  for (const l of sanitized.canonicalLinks) {
    const list = linksBySubj.get(l.subjectClass) ?? [];
    list.push(l);
    linksBySubj.set(l.subjectClass, list);
  }

  const twoHopCandidates: { doc: GraphVectorDoc; rankScore: number }[] = [];
  for (const l1 of sanitized.canonicalLinks) {
    if (l1.isLiteral) continue;
    const nextLinks = linksBySubj.get(l1.objectClass) ?? [];
    for (const l2 of nextLinks) {
      if (l2.subjectClass === l2.objectClass && l2.predicate === l1.predicate) {
        continue;
      }
      if (l2.objectClass === l1.subjectClass) continue;
      const arrow = `(${l1.subjectClass}) --${l1.predicate}--> (${l1.objectClass}) --${l2.predicate}--> (${l2.objectClass})`;
      const sparqlPattern = l2.isLiteral
        ? `?n0 a ${l1.subjectClass} . ?n0 ${l1.predicate} ?n1 . ?n1 ${l2.predicate} ?n2 .`
        : `?n0 a ${l1.subjectClass} . ?n0 ${l1.predicate} ?n1 . ?n1 ${l2.predicate} ?n2 . ?n2 a ${l2.objectClass} .`;
      const minCount = Math.min(l1.count, l2.count);
      const bridgeBonus =
        !l2.isLiteral && l1.subjectClass !== l2.objectClass ? 2.0 : 1.0;
      twoHopCandidates.push({
        rankScore: Math.log10(minCount + 10) * bridgeBonus,
        doc: {
          id: `path2:${arrow}`,
          kind: "path",
          label: arrow,
          curieOrUri: `${l1.predicate} / ${l2.predicate}`,
          sparqlPattern,
          subjectClass: l1.subjectClass,
          predicateCurie: l2.predicate,
          objectClass: l2.objectClass,
          count: minCount,
          embedText: [
            humanizeIdentifier(l1.subjectClass),
            humanizeIdentifier(l1.predicate),
            humanizeIdentifier(l1.objectClass),
            humanizeIdentifier(l2.predicate),
            l2.isLiteral ? "literal value" : humanizeIdentifier(l2.objectClass),
          ]
            .filter(Boolean)
            .join(" "),
        },
      });
    }
  }
  twoHopCandidates
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, 180)
    .forEach((c) => pushDoc(c.doc));

  // 3. Rich Class Cards (Identity + Aliases + IDF-ranked Predicates + Neighbors + Attached Vocab)
  for (const cls of sanitized.classes) {
    const aliasNames = cls.aliases
      .map((a) => humanizeIdentifier(a))
      .filter(Boolean);
    const primaryName = humanizeIdentifier(cls.curie) || aliasNames[0] || cls.curie;

    // Sort predicates by IDF specificity so domain predicates outrank dcterms:title
    const rankedPreds = [...cls.predicates].sort((a, b) => {
      const tokA = splitStructuralTokens(humanizeIdentifier(a.curie));
      const tokB = splitStructuralTokens(humanizeIdentifier(b.curie));
      const idfA = tokA.reduce((s, t) => Math.max(s, sanitized.idf.get(t) ?? 1.0), 0);
      const idfB = tokB.reduce((s, t) => Math.max(s, sanitized.idf.get(t) ?? 1.0), 0);
      return idfB - idfA;
    });

    const predNames = rankedPreds
      .slice(0, 8)
      .map((p) => humanizeIdentifier(p.curie))
      .filter(Boolean);

    const outNeighborhood = cls.outgoingLinks
      .filter((l) => !l.isLiteral)
      .slice(0, 6)
      .map(
        (l) =>
          `${humanizeIdentifier(l.predicate)} ${humanizeIdentifier(l.objectClass)}`,
      )
      .filter(Boolean);

    const inNeighborhood = cls.incomingLinks
      .slice(0, 6)
      .map(
        (l) =>
          `${humanizeIdentifier(l.subjectClass)} ${humanizeIdentifier(l.predicate)}`,
      )
      .filter(Boolean);

    const sampleText = cls.sampleTriples
      .slice(0, 3)
      .map((t) => `${humanizeIdentifier(t.p)} ${t.o}`)
      .filter(Boolean);

    const vocabLabels = cls.attachedVocab
      .slice(0, 10)
      .map((v) => v.label)
      .filter(Boolean);

    const embedParts = [
      primaryName,
      primaryName,
      ...aliasNames,
      cls.curie,
      ...predNames,
      ...outNeighborhood,
      ...inNeighborhood,
      ...vocabLabels,
      ...sampleText,
    ].filter(Boolean);

    const discriminativeParts = [
      primaryName,
      ...rankedPreds.slice(0, 4).map((p) => humanizeIdentifier(p.curie)),
      ...vocabLabels.slice(0, 6),
    ].filter(Boolean);

    pushDoc({
      id: `class:${cls.curie}`,
      kind: "class",
      label: cls.curie,
      curieOrUri: cls.curie,
      subjectClass: cls.curie,
      count: cls.count,
      embedText: embedParts.join(" "),
      discriminativeText: discriminativeParts.join(" "),
    });
  }

  // 4. Predicates (with owning classes & clean sample values)
  for (const pred of sanitized.predicates) {
    const ownerNames = pred.ownerClasses
      .slice(0, 4)
      .map((c) => humanizeIdentifier(c))
      .filter(Boolean)
      .join(" ");
    const samplesText = pred.sampleValues.slice(0, 3).join(" ");
    pushDoc({
      id: `pred:${pred.curie}`,
      kind: "predicate",
      label: pred.curie,
      curieOrUri: pred.curie,
      predicateCurie: pred.curie,
      subjectClass: pred.ownerClasses[0],
      count: pred.count,
      embedText: [
        humanizeIdentifier(pred.curie),
        pred.curie,
        ownerNames,
        samplesText,
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  // 5. Sanitized Controlled Vocabulary entries
  for (const entry of sanitized.vocabulary) {
    const canonClass =
      sanitized.aliasToCanonical.get(entry.classCurie) ??
      sanitized.aliasToCanonical.get(entry.classIri) ??
      entry.classCurie;
    const uriParts = entry.uri
      .split(/[/#&?=]+/)
      .filter((s) => s && !/^https?:$/i.test(s) && !s.startsWith("index.php"));
    const lastSeg = uriParts[uriParts.length - 1] ?? "";
    const uriHint =
      /^\d+$/.test(lastSeg) || entry.label.toLowerCase().includes(lastSeg.toLowerCase())
        ? ""
        : lastSeg.replace(/[_-]+/g, " ");
    pushDoc({
      id: `vocab:${entry.uri}`,
      kind: "vocab",
      label: entry.label,
      curieOrUri: entry.uri,
      subjectClass: canonClass,
      embedText: [
        entry.label,
        uriHint,
        humanizeIdentifier(canonClass),
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  return docs;
}

export function extractQuestionSpans(question: string): {
  spans: QuestionSpan[];
  aggregation: AggregationCue;
} {
  let aggregation: AggregationCue = null;
  for (const rule of AGGREGATION_PHRASES) {
    if (rule.pattern.test(question)) {
      aggregation = rule.cue;
      break;
    }
  }

  const rawTokens: { text: string; lower: string; start: number; end: number }[] = [];
  for (const match of question.matchAll(/[A-Za-z0-9_.-]+/g)) {
    const start = match.index ?? 0;
    const text = match[0];
    rawTokens.push({
      text,
      lower: text.toLowerCase(),
      start,
      end: start + text.length,
    });
  }

  const spans: QuestionSpan[] = [];
  const seenText = new Set<string>();

  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i <= rawTokens.length - n; i++) {
      const slice = rawTokens.slice(i, i + n);
      const firstStop = GRAMMATICAL_STOPWORDS.has(slice[0].lower);
      const lastStop = GRAMMATICAL_STOPWORDS.has(slice[slice.length - 1].lower);
      if (firstStop || lastStop) continue;

      const meaningfulTokens = slice.filter(
        (t) => !GRAMMATICAL_STOPWORDS.has(t.lower) && t.lower.length >= 2,
      );
      if (meaningfulTokens.length === 0) continue;

      const start = slice[0].start;
      const end = slice[slice.length - 1].end;
      const spanText = question.slice(start, end);
      const key = `${start}:${end}`;
      if (seenText.has(key)) continue;
      seenText.add(key);

      let spanAgg: AggregationCue = null;
      for (const rule of AGGREGATION_PHRASES) {
        if (rule.pattern.test(spanText)) {
          spanAgg = rule.cue;
          break;
        }
      }

      spans.push({
        text: spanText,
        start,
        end,
        tokens: meaningfulTokens.map((t) => t.lower),
        nGram: n,
        aggregationCue: spanAgg,
      });
    }
  }

  return { spans, aggregation };
}

/**
 * Structurally split a natural-language question into:
 * - headTargetPhrase: the target entity noun phrase after interrogative/imperative
 *   or after "per <class>" / "by <class>" grouping cues
 * - constraintPhrase: the remaining filter/metric/anchor clauses
 */
function extractHeadAndConstraintPhrases(question: string): {
  headTargetPhrase: string;
  groupByTargetPhrase: string;
  constraintPhrase: string;
} {
  const cleaned = question.replace(/[?!.]+$/g, "").trim();

  // Check "per <X>" or "by <X>" at end (e.g. "average chlorophyll measurement per observatory")
  const perMatch = cleaned.match(/\b(?:per|by)\s+([A-Za-z0-9_\s-]{2,40})$/i);
  const groupByTargetPhrase = perMatch ? perMatch[1].trim() : "";

  // Extract head noun phrase after optional preposition + interrogative/imperative before main verb/preposition
  const headMatch = cleaned.match(
    /^(?:(?:in|at|on|from|for|to|by|with|of)\s+)?(?:which|what|who|where|how\s+many|show\s+me|show|list|find|get|give\s+me|give)\s+(?:are\s+|is\s+|were\s+|was\s+|the\s+|all\s+)?(.+)$/i,
  );
  let headTargetPhrase = "";
  let constraintPhrase = cleaned;

  if (headMatch) {
    const rest = headMatch[1];
    // Split on first clause boundary (finite verb, relative pronoun, or prepositional link)
    const boundary = rest.match(
      /\s+(?:are|is|was|were|have|has|had|do|does|did|can|belong|belongs|recorded|linked|referenced|collected|produced|published|used|found|located|associated|affiliated|funded|exist|that|which|who|from|inside|per|by)\b/i,
    );
    if (boundary && boundary.index !== undefined && boundary.index > 0) {
      headTargetPhrase = rest.slice(0, boundary.index).trim();
      constraintPhrase = rest.slice(boundary.index).trim();
    } else {
      headTargetPhrase = rest.trim();
    }
  }

  // Strip aggregation adjectives from headTargetPhrase (e.g. "largest downloadable files" -> "downloadable files")
  const stripAgg = (txt: string) =>
    splitStructuralTokens(txt, { keepStopwords: false })
      .filter((t) => !AGGREGATION_WORDS.has(t))
      .join(" ");

  return {
    headTargetPhrase: stripAgg(headTargetPhrase),
    groupByTargetPhrase: stripAgg(groupByTargetPhrase),
    constraintPhrase: stripAgg(constraintPhrase),
  };
}

export function rewriteQuestionWithVectorBindings(
  question: string,
  allocations: VectorAllocation[],
): string {
  if (allocations.length === 0) return question;
  const sorted = [...allocations].sort((a, b) => b.start - a.start);
  let rewritten = question;
  for (const alloc of sorted) {
    if (alloc.start < 0 || alloc.end > rewritten.length || alloc.start >= alloc.end) {
      continue;
    }
    let replacement: string;
    if (alloc.kind === "vocab") {
      replacement = `[vocab:${alloc.matchedLabel} <${alloc.curieOrUri}>]`;
    } else if (alloc.kind === "entity") {
      replacement = `[entity:${alloc.matchedLabel} <${alloc.curieOrUri}>]`;
    } else if (alloc.kind === "aggregation") {
      replacement = `[${alloc.matchedLabel}]`;
    } else if (alloc.kind === "path") {
      replacement = `[path:${alloc.matchedLabel}]`;
    } else {
      replacement = `[${alloc.kind}:${alloc.curieOrUri}]`;
    }
    rewritten =
      rewritten.slice(0, alloc.start) + replacement + rewritten.slice(alloc.end);
  }
  return rewritten;
}

interface CachedIndex {
  schemaKey: string;
  sanitized: SanitizedSchema;
  docs: GraphVectorDoc[];
  sparseVecs: Map<string, number>[];
  docTokens: string[][];
}

const sparseIndexCache = new Map<string, CachedIndex>();

function getOrBuildIndex(schema: SchemaContext): CachedIndex {
  const sanitized = sanitizeSchemaContext(schema);
  const cached = sparseIndexCache.get(sanitized.schemaKey);
  if (cached) return cached;

  if (sparseIndexCache.size > 4) {
    sparseIndexCache.clear();
  }
  const docs = buildGraphVectorDocuments(schema);
  const sparseVecs = docs.map((d) =>
    computeLexicalVector(d.embedText, sanitized.idf),
  );
  const docTokens = docs.map((d) =>
    splitStructuralTokens(d.embedText, { keepStopwords: false }),
  );
  const entry = {
    schemaKey: sanitized.schemaKey,
    sanitized,
    docs,
    sparseVecs,
    docTokens,
  };
  sparseIndexCache.set(sanitized.schemaKey, entry);
  return entry;
}

/**
 * In-browser schema-adaptive fitting for dense doc vectors:
 * 1) 1-hop graph propagation over classLinks (so bridge classes absorb neighbor semantics)
 * 2) Neighbor lookup for contrastive sibling calibration
 */
function applyGraphPropagationToClassDocs(
  docs: GraphVectorDoc[],
  denseDocVecs: Float32Array[],
  sanitized: SanitizedSchema,
): Float32Array[] {
  const classVecByCurie = new Map<string, Float32Array>();
  const classIdxByCurie = new Map<string, number>();

  docs.forEach((doc, idx) => {
    if (doc.kind === "class") {
      classVecByCurie.set(doc.curieOrUri, denseDocVecs[idx]);
      classIdxByCurie.set(doc.curieOrUri, idx);
    }
  });

  const result = [...denseDocVecs];
  for (const [curie, idx] of classIdxByCurie.entries()) {
    const baseVec = denseDocVecs[idx];
    const cp = sanitized.classByCurie.get(curie);
    if (!cp || baseVec.length === 0) continue;

    const neighborAccum = new Float32Array(baseVec.length);
    let totalWeight = 0;

    for (const l of cp.outgoingLinks) {
      if (l.isLiteral) continue;
      const nVec = classVecByCurie.get(l.objectClass);
      if (!nVec) continue;
      const w = Math.log10(l.count + 10);
      for (let d = 0; d < baseVec.length; d++) neighborAccum[d] += nVec[d] * w;
      totalWeight += w;
    }
    for (const l of cp.incomingLinks) {
      const nVec = classVecByCurie.get(l.subjectClass);
      if (!nVec) continue;
      const w = Math.log10(l.count + 10);
      for (let d = 0; d < baseVec.length; d++) neighborAccum[d] += nVec[d] * w;
      totalWeight += w;
    }

    if (totalWeight > 0) {
      const blended = new Float32Array(baseVec.length);
      for (let d = 0; d < baseVec.length; d++) {
        blended[d] = 0.82 * baseVec[d] + 0.18 * (neighborAccum[d] / totalWeight);
      }
      result[idx] = l2Normalize(blended);
    }
  }
  return result;
}

/**
 * Multi-hop shortest/Steiner-like path planner over canonical classLinks (+ liveBridges).
 */
export function planMultiHopPaths(params: {
  sanitized: SanitizedSchema;
  liveBridges: LiveBridgeEdge[];
  anchors: string[];
  endgoals: string[];
  questionTokens: string[];
  maxHops?: number;
}): PlannedGraphPath[] {
  const {
    sanitized,
    liveBridges,
    anchors,
    endgoals,
    questionTokens,
    maxHops = 4,
  } = params;

  interface Edge {
    to: string;
    predicate: string;
    reverse: boolean;
    count: number;
  }
  const adj = new Map<string, Edge[]>();
  const addEdge = (from: string, e: Edge) => {
    const list = adj.get(from) ?? [];
    list.push(e);
    adj.set(from, list);
  };

  const seenEdge = new Set<string>();
  for (const l of sanitized.canonicalLinks) {
    if (l.isLiteral) continue;
    const fwdKey = `${l.subjectClass}|${l.predicate}|${l.objectClass}|0`;
    if (!seenEdge.has(fwdKey)) {
      seenEdge.add(fwdKey);
      addEdge(l.subjectClass, {
        to: l.objectClass,
        predicate: l.predicate,
        reverse: false,
        count: l.count,
      });
    }
    const revKey = `${l.objectClass}|${l.predicate}|${l.subjectClass}|1`;
    if (!seenEdge.has(revKey)) {
      seenEdge.add(revKey);
      addEdge(l.objectClass, {
        to: l.subjectClass,
        predicate: l.predicate,
        reverse: true,
        count: l.count,
      });
    }
  }

  for (const lb of liveBridges) {
    const s = sanitized.aliasToCanonical.get(lb.subjectClass) ?? lb.subjectClass;
    const o = sanitized.aliasToCanonical.get(lb.objectClass) ?? lb.objectClass;
    const fwdKey = `${s}|${lb.predicateCurie}|${o}|0`;
    if (!seenEdge.has(fwdKey)) {
      seenEdge.add(fwdKey);
      addEdge(s, { to: o, predicate: lb.predicateCurie, reverse: false, count: 50 });
    }
    const revKey = `${o}|${lb.predicateCurie}|${s}|1`;
    if (!seenEdge.has(revKey)) {
      seenEdge.add(revKey);
      addEdge(o, { to: s, predicate: lb.predicateCurie, reverse: true, count: 50 });
    }
  }

  const endgoalSet = new Set(endgoals);
  const qSet = new Set(questionTokens.map((t) => lightStem(t)));

  const scoreSteps = (steps: PlannedPathStep[]): number => {
    let predRelevance = 0;
    let genericPenalty = 0;
    let minLog = 10;
    for (const st of steps) {
      const pTokens = splitStructuralTokens(humanizeIdentifier(st.predicate));
      for (const pt of pTokens) {
        if (qSet.has(pt) || qSet.has(lightStem(pt))) predRelevance += 0.25;
      }
      const pIdf = pTokens.reduce(
        (m, t) => Math.max(m, sanitized.idf.get(t) ?? 1.0),
        0,
      );
      if (st.reverse) genericPenalty += pIdf < 1.1 ? 0.28 : 0.08;
      minLog = Math.min(minLog, Math.log10(st.count + 10));
    }
    // Penalize converging v-joins through vocabulary/leaf hubs (e.g. unit -> Concept <- observedProperty)
    for (let i = 1; i < steps.length; i++) {
      const prev = steps[i - 1];
      const cur = steps[i];
      if (!prev.reverse && cur.reverse && prev.predicate !== cur.predicate) {
        const pivotCp = sanitized.classByCurie.get(prev.toClass);
        const pivotObjOut =
          pivotCp?.outgoingLinks.filter((l) => !l.isLiteral).length ?? 0;
        if (pivotCp && (pivotCp.attachedVocab.length > 0 || pivotObjOut === 0)) {
          genericPenalty += 1.25;
        }
      }
    }
    const hopFactor = 1 / (1 + 0.38 * (steps.length - 1));
    return hopFactor * (1.0 + Math.min(0.6, predRelevance) + 0.08 * minLog) - genericPenalty;
  };

  const planned: PlannedGraphPath[] = [];
  const seenSigs = new Set<string>();

  for (const start of anchors) {
    if (!adj.has(start)) continue;
    let foundForStart = 0;
    interface QItem {
      node: string;
      steps: PlannedPathStep[];
      visited: Set<string>;
    }
    const queue: QItem[] = [{ node: start, steps: [], visited: new Set([start]) }];

    while (queue.length > 0 && foundForStart < 8 && planned.length < 48) {
      const cur = queue.shift()!;
      if (cur.steps.length >= maxHops) continue;

      const edges = adj.get(cur.node) ?? [];
      for (const edge of edges) {
        if (cur.visited.has(edge.to)) continue;
        const nextSteps: PlannedPathStep[] = [
          ...cur.steps,
          {
            fromClass: cur.node,
            predicate: edge.predicate,
            toClass: edge.to,
            reverse: edge.reverse,
            count: edge.count,
          },
        ];

        if (endgoalSet.has(edge.to)) {
          const sig = nextSteps
            .map((s) => `${s.fromClass}|${s.reverse ? "^" : ""}${s.predicate}|${s.toClass}`)
            .join(";");
          if (!seenSigs.has(sig)) {
            seenSigs.add(sig);
            const arrowParts = [`(${nextSteps[0].fromClass})`];
            const sparqlTriples: string[] = [`?n0 a ${nextSteps[0].fromClass} .`];
            const intermediaries: string[] = [];

            nextSteps.forEach((st, idx) => {
              arrowParts.push(`${st.reverse ? "^" : ""}${st.predicate}--> (${st.toClass})`);
              const vLeft = `?n${idx}`;
              const vRight = idx === nextSteps.length - 1 ? "?endgoal" : `?n${idx + 1}`;
              if (st.reverse) {
                sparqlTriples.push(`${vRight} ${st.predicate} ${vLeft} .`);
              } else {
                sparqlTriples.push(`${vLeft} ${st.predicate} ${vRight} .`);
              }
              if (idx < nextSteps.length - 1) {
                intermediaries.push(st.toClass);
              }
            });

            planned.push({
              id: `plan:${sig}`,
              label: arrowParts.join(" --"),
              anchorClass: start,
              endgoalClass: edge.to,
              intermediaryClasses: Array.from(new Set(intermediaries)),
              steps: nextSteps,
              sparqlTriples,
              score: scoreSteps(nextSteps),
              hops: nextSteps.length,
            });
            foundForStart += 1;
          }
        }

        if (nextSteps.length < maxHops) {
          const nextVisited = new Set(cur.visited);
          nextVisited.add(edge.to);
          queue.push({ node: edge.to, steps: nextSteps, visited: nextVisited });
        }
      }
    }
  }

  return planned.sort((a, b) => b.score - a.score || a.hops - b.hops).slice(0, 8);
}

/**
 * Two-stage Class-First & Multi-Hop Graph Grounding:
 * Stage 1: Ground Endgoal classes, Anchor/Filter classes, and Multi-hop Intermediary Paths.
 * Stage 2: Scope Predicates & Vocabulary to the grounded subgraph + rewrite spans.
 */
export async function groundAndRewriteQuestion(params: {
  question: string;
  schema: SchemaContext;
  embedFn?: EmbedFn;
  labelHits?: EntityMatch[];
  textHits?: TextSearchHit[];
  liveBridges?: LiveBridgeEdge[];
  onIndexedDocs?: (count: number) => void;
}): Promise<VectorGroundingResult> {
  const {
    question,
    schema,
    embedFn,
    labelHits = [],
    textHits = [],
    liveBridges = [],
    onIndexedDocs,
  } = params;
  const t0 = performance.now();

  const index = getOrBuildIndex(schema);
  const { sanitized } = index;

  const entityDocs: GraphVectorDoc[] = [];
  const seenEntityUris = new Set<string>();
  for (const hit of labelHits) {
    if (seenEntityUris.has(hit.subject)) continue;
    seenEntityUris.add(hit.subject);
    entityDocs.push({
      id: `entity:${hit.subject}`,
      kind: "entity",
      label: hit.label || shortenWithPrefixes(hit.subject, schema.prefixes),
      curieOrUri: hit.subject,
      embedText: `${hit.label} ${cleanSampleText(hit.subject, schema.prefixes)}`,
    });
  }
  for (const hit of textHits) {
    if (seenEntityUris.has(hit.subject)) continue;
    seenEntityUris.add(hit.subject);
    const label = hit.label || shortenWithPrefixes(hit.subject, schema.prefixes);
    const canonTypes = hit.types.map(
      (t) =>
        sanitized.aliasToCanonical.get(shortenWithPrefixes(t, schema.prefixes)) ??
        shortenWithPrefixes(t, schema.prefixes),
    );
    entityDocs.push({
      id: `entity:${hit.subject}`,
      kind: "entity",
      label,
      curieOrUri: hit.subject,
      subjectClass: canonTypes[0],
      embedText: `${label} ${canonTypes.map(humanizeIdentifier).join(" ")} ${cleanSampleText(hit.subject, schema.prefixes)}`,
    });
  }

  const allDocs = [...index.docs, ...entityDocs];
  const allSparseDocs = [
    ...index.sparseVecs,
    ...entityDocs.map((d) => computeLexicalVector(d.embedText, sanitized.idf)),
  ];
  const allDocTokens = [
    ...index.docTokens,
    ...entityDocs.map((d) =>
      splitStructuralTokens(d.embedText, { keepStopwords: false }),
    ),
  ];
  onIndexedDocs?.(allDocs.length);

  const { spans, aggregation } = extractQuestionSpans(question);
  const { headTargetPhrase, groupByTargetPhrase, constraintPhrase } =
    extractHeadAndConstraintPhrases(question);

  // Query list: [0]=fullQuestion, [1..spans.length]=spans, then optional headTarget, groupByTarget, constraint
  const spanTexts = [question, ...spans.map((s) => s.text)];
  const headIdx = headTargetPhrase ? spanTexts.length : -1;
  if (headTargetPhrase) spanTexts.push(headTargetPhrase);
  const groupIdx =
    groupByTargetPhrase && groupByTargetPhrase !== headTargetPhrase
      ? spanTexts.length
      : -1;
  if (groupIdx >= 0) spanTexts.push(groupByTargetPhrase);
  const constraintIdx = constraintPhrase ? spanTexts.length : -1;
  if (constraintPhrase) spanTexts.push(constraintPhrase);

  const spanSparseVecs = spanTexts.map((t) =>
    computeLexicalVector(t, sanitized.idf),
  );
  const spanTokensList = spanTexts.map((t) =>
    splitStructuralTokens(t, { keepStopwords: false }),
  );

  // Embed graph docs (document mode) + question & spans (query mode) when neural encoder is available
  let denseDocVecs: Float32Array[] | null = null;
  let denseSpanVecs: Float32Array[] | null = null;
  if (embedFn) {
    try {
      const docEmbeds = await embedFn(
        allDocs.map((d) => d.embedText),
        { isQuery: false },
      );
      const queryEmbeds = await embedFn(spanTexts, { isQuery: true });
      if (
        docEmbeds &&
        queryEmbeds &&
        docEmbeds.length === allDocs.length &&
        queryEmbeds.length === spanTexts.length
      ) {
        denseDocVecs = applyGraphPropagationToClassDocs(
          allDocs,
          docEmbeds,
          sanitized,
        );
        denseSpanVecs = queryEmbeds;
      }
    } catch {
      denseDocVecs = null;
      denseSpanVecs = null;
    }
  }

  const usingDense = Boolean(denseDocVecs && denseSpanVecs);
  const backend: "minilm-wasm" | "neural-wasm" | "lexical-vector" = usingDense
    ? "neural-wasm"
    : "lexical-vector";
  const method: "neural+lexical" | "lexical-vector" = usingDense
    ? "neural+lexical"
    : "lexical-vector";

  const scoreDocForQuery = (queryIdx: number, docIdx: number): number => {
    const lex =
      sparseCosine(spanSparseVecs[queryIdx], allSparseDocs[docIdx]) +
      asymmetricAbbrevBonus(
        spanTokensList[queryIdx],
        allDocTokens[docIdx],
        sanitized.idf,
      );
    if (usingDense && denseSpanVecs && denseDocVecs) {
      const dense = denseCosine(denseSpanVecs[queryIdx], denseDocVecs[docIdx]);
      return Math.min(1, 0.58 * dense + 0.42 * Math.min(1, lex));
    }
    return Math.min(1, lex);
  };

  // Global document ranking against full question (queryIdx = 0)
  const fullScores: VectorScoredDoc[] = allDocs.map((doc, idx) => {
    let score = scoreDocForQuery(0, idx);
    if (doc.kind === "class") {
      const cp = sanitized.classByCurie.get(doc.curieOrUri);
      if (cp?.isOpaque) score *= 0.72;
    }
    return { doc, score };
  });

  // Contrastive sibling margin calibration across class cards
  const classIndices = allDocs
    .map((d, i) => (d.kind === "class" ? i : -1))
    .filter((i) => i >= 0);

  if (usingDense && denseDocVecs && classIndices.length > 2) {
    const rawClassScores = new Map<number, number>();
    for (const ci of classIndices) {
      rawClassScores.set(ci, fullScores[ci].score);
    }
    for (const ci of classIndices) {
      const siblingScores: number[] = [];
      for (const cj of classIndices) {
        if (ci === cj) continue;
        if (denseCosine(denseDocVecs[ci], denseDocVecs[cj]) > 0.7) {
          siblingScores.push(rawClassScores.get(cj) ?? 0);
        }
      }
      if (siblingScores.length > 0) {
        siblingScores.sort((a, b) => b - a);
        const topSibMean =
          siblingScores.slice(0, 2).reduce((a, b) => a + b, 0) /
          Math.min(2, siblingScores.length);
        const own = rawClassScores.get(ci) ?? 0;
        fullScores[ci].score = Math.max(0, own + 0.1 * (own - topSibMean));
      }
    }
  }

  // Score each class card specifically for ENDGOAL role (head target + group-by target)
  const classScoreMap = new Map<string, number>();
  const endgoalScoreMap = new Map<string, number>();
  const constraintScoreMap = new Map<string, number>();

  for (const ci of classIndices) {
    const doc = allDocs[ci];
    const cp = sanitized.classByCurie.get(doc.curieOrUri);
    const fullSc = fullScores[ci].score;
    classScoreMap.set(doc.curieOrUri, fullSc);

    const headSc = headIdx >= 0 ? scoreDocForQuery(headIdx, ci) : fullSc;
    const grpSc = groupIdx >= 0 ? scoreDocForQuery(groupIdx, ci) : 0;
    const targetSc = Math.max(headSc, grpSc * 1.08);
    const constrSc = constraintIdx >= 0 ? scoreDocForQuery(constraintIdx, ci) : 0;

    // Direct class-name identity boost when the head-target phrase names this class.
    // The final token of a noun phrase (e.g. "procedures" in "sampling procedures",
    // "observatories" in "marine observatories") is the grammatical head noun.
    let identityBoost = 0;
    const headToks = headIdx >= 0 ? spanTokensList[headIdx] : [];
    const grpToks = groupIdx >= 0 ? spanTokensList[groupIdx] : [];
    const headPrimary = headToks.length > 0 ? headToks[headToks.length - 1] : null;
    const grpPrimary = grpToks.length > 0 ? grpToks[grpToks.length - 1] : null;
    const headOrGrpToks = Array.from(new Set([...headToks, ...grpToks]));

    if (cp && headOrGrpToks.length > 0) {
      const aliasToks = cp.aliases
        .flatMap((a) => splitStructuralTokens(humanizeIdentifier(a)))
        .map(lightStem);
      for (const ht of headOrGrpToks) {
        const hStem = lightStem(ht);
        if (aliasToks.includes(hStem) || aliasToks.includes(ht)) {
          const isPrimaryHead = ht === headPrimary || ht === grpPrimary;
          identityBoost += isPrimaryHead ? 0.34 : 0.14;
        }
      }
    }

    const countPrior = cp ? 1 + 0.03 * Math.log10(cp.count + 1) : 1;
    const endSc =
      ((headIdx >= 0 || groupIdx >= 0
        ? 0.62 * targetSc + 0.38 * fullSc
        : fullSc) *
        countPrior +
        Math.min(0.48, identityBoost)) *
      (cp?.isOpaque ? 0.55 : 1.0);
    endgoalScoreMap.set(doc.curieOrUri, endSc);
    constraintScoreMap.set(doc.curieOrUri, constrSc);
  }

  const endgoalClasses: VectorScoredDoc[] = classIndices
    .map((ci) => ({
      doc: allDocs[ci],
      score: endgoalScoreMap.get(allDocs[ci].curieOrUri) ?? fullScores[ci].score,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  // Rank vocab & entities first so they inform Anchor classes!
  fullScores.sort((a, b) => b.score - a.score);
  const topVocab = fullScores.filter((x) => x.doc.kind === "vocab").slice(0, 6);
  const topEntities = fullScores.filter((x) => x.doc.kind === "entity").slice(0, 5);

  // Determine Anchor classes (from matched vocab owners, entity types, metric classes, and constraint clause)
  const anchorScoreMap = new Map<string, number>();
  const bumpAnchor = (curie: string | undefined, val: number) => {
    if (!curie) return;
    const canon = sanitized.aliasToCanonical.get(curie) ?? curie;
    if (!sanitized.classByCurie.has(canon)) return;
    anchorScoreMap.set(canon, Math.max(anchorScoreMap.get(canon) ?? 0, val));
  };

  for (const v of topVocab) {
    if (v.score >= (usingDense ? 0.34 : 0.16)) {
      bumpAnchor(v.doc.subjectClass, v.score * 1.15);
    }
  }
  for (const e of topEntities) {
    if (e.score >= 0.2) {
      bumpAnchor(e.doc.subjectClass, e.score * 1.1);
    }
  }
  const topEndgoalCurie = endgoalClasses[0]?.doc.curieOrUri;
  for (const [curie, cSc] of constraintScoreMap.entries()) {
    if (curie !== topEndgoalCurie && cSc >= (usingDense ? 0.34 : 0.14)) {
      bumpAnchor(curie, cSc);
    }
  }

  // If aggregation cue (max/min/avg) is present, ensure top numeric class(es) are considered
  if (aggregation === "max" || aggregation === "min" || aggregation === "avg") {
    for (const cp of sanitized.classes) {
      if (cp.isNumericClass) {
        const sc = classScoreMap.get(cp.curie) ?? 0;
        if (sc >= (usingDense ? 0.28 : 0.08) || cp.curie === topEndgoalCurie) {
          bumpAnchor(cp.curie, sc + 0.15);
        }
      }
    }
  }

  const anchorClasses: VectorScoredDoc[] = Array.from(anchorScoreMap.entries())
    .map(([curie, score]) => ({
      doc: allDocs.find((d) => d.kind === "class" && d.curieOrUri === curie)!,
      score,
    }))
    .filter((x) => Boolean(x.doc))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  // Plan Multi-Hop Paths connecting Anchors <-> Endgoals
  const bestNumericForPlan =
    aggregation === "max" || aggregation === "min" || aggregation === "avg"
      ? pickBestNumericTarget(
          {
            originalQuestion: question,
            rewrittenQuestion: question,
            allocations: [],
            topPaths: [],
            topClasses: endgoalClasses,
            topPredicates: [],
            topVocab,
            topEntities,
            endgoalClasses,
            anchorClasses,
            intermediaryClasses: [],
            plannedPaths: [],
            scopedPredicates: [],
            aggregation,
            embeddingBackend: backend,
            indexedDocCount: allDocs.length,
            elapsedMs: 0,
          },
          sanitized,
        )
      : null;

  const numericHubForPlan = bestNumericForPlan
    ? findNumericHubForVocab(
        bestNumericForPlan.numericClass,
        sanitized,
        topVocab,
        classScoreMap,
        topEndgoalCurie,
        liveBridges,
      )
    : null;

  const anchorSeeds = Array.from(
    new Set([
      ...(numericHubForPlan ? [numericHubForPlan.hubClass.curie] : []),
      ...(bestNumericForPlan ? [bestNumericForPlan.numericClass.curie] : []),
      ...anchorClasses.slice(0, 4).map((a) => a.doc.curieOrUri),
    ]),
  ).filter((c) => c !== topEndgoalCurie);

  const endgoalSeeds = endgoalClasses.slice(0, 3).map((e) => e.doc.curieOrUri);
  const plannedPaths = planMultiHopPaths({
    sanitized,
    liveBridges,
    anchors: anchorSeeds,
    endgoals: endgoalSeeds,
    questionTokens: spanTokensList[0],
    maxHops: 4,
  });

  // Collect Intermediary Bridge classes from planned paths
  const interScoreMap = new Map<string, number>();
  for (const pp of plannedPaths.slice(0, 4)) {
    for (const mid of pp.intermediaryClasses) {
      interScoreMap.set(mid, Math.max(interScoreMap.get(mid) ?? 0, pp.score));
    }
  }
  const intermediaryClasses: VectorScoredDoc[] = Array.from(interScoreMap.entries())
    .map(([curie, score]) => ({
      doc: allDocs.find((d) => d.kind === "class" && d.curieOrUri === curie)!,
      score,
    }))
    .filter((x) => Boolean(x.doc))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  // Stage 2: Scope Predicates to the active subgraph (Endgoals U Intermediaries U Anchors)
  const activeSubgraphClasses = new Set<string>([
    ...endgoalClasses.slice(0, 3).map((c) => c.doc.curieOrUri),
    ...intermediaryClasses.slice(0, 4).map((c) => c.doc.curieOrUri),
    ...anchorClasses.slice(0, 3).map((c) => c.doc.curieOrUri),
  ]);

  const topPaths = fullScores.filter((x) => x.doc.kind === "path").slice(0, 6);
  const topClasses = endgoalClasses;
  const topPredicates = fullScores.filter((x) => x.doc.kind === "predicate").slice(0, 6);

  const scopedPredicates: VectorScoredDoc[] = fullScores
    .filter((x) => x.doc.kind === "predicate")
    .map((x) => {
      const pp = sanitized.predicateByCurie.get(x.doc.curieOrUri);
      const inSubgraph = pp
        ? pp.ownerClasses.some((oc) => activeSubgraphClasses.has(oc))
        : false;
      const inTopEndgoal = pp && topEndgoalCurie
        ? pp.ownerClasses.includes(topEndgoalCurie)
        : false;
      const boost = inTopEndgoal ? 1.35 : inSubgraph ? 1.2 : 0.72;
      return { doc: x.doc, score: Math.min(1, x.score * boost) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  // Per-span matching & greedy non-overlapping phrase replacement
  const numericPath =
    fullScores.find(
      (x) =>
        x.doc.kind === "path" &&
        x.doc.predicateCurie &&
        sanitized.predicateByCurie.get(x.doc.predicateCurie)?.isNumeric,
    ) ?? null;

  interface CandidateAlloc {
    span: QuestionSpan;
    alloc: VectorAllocation;
    priority: number;
  }
  const candidates: CandidateAlloc[] = [];

  spans.forEach((span, sIdx) => {
    const qIdx = sIdx + 1;

    if (span.aggregationCue) {
      const aggTarget =
        numericPath?.doc.label ??
        plannedPaths[0]?.label ??
        topPaths[0]?.doc.label ??
        "COUNT/ORDER";
      const opLabel =
        span.aggregationCue === "max"
          ? `MAX DESC via ${aggTarget}`
          : span.aggregationCue === "min"
            ? `MIN ASC via ${aggTarget}`
            : span.aggregationCue === "avg"
              ? `AVG via ${aggTarget}`
              : `COUNT GROUP BY via ${topClasses[0]?.doc.curieOrUri ?? aggTarget}`;
      candidates.push({
        span,
        priority: 0.92 + span.nGram * 0.03,
        alloc: {
          originalPhrase: span.text,
          start: span.start,
          end: span.end,
          kind: "aggregation",
          matchedLabel: opLabel,
          curieOrUri: span.aggregationCue.toUpperCase(),
          sparqlPattern: numericPath?.doc.sparqlPattern,
          score: 0.92,
          method,
        },
      });
    }

    let bestDoc: GraphVectorDoc | null = null;
    let bestScore = 0;
    for (let dIdx = 0; dIdx < allDocs.length; dIdx++) {
      let sc = scoreDocForQuery(qIdx, dIdx);
      const doc = allDocs[dIdx];
      if (doc.kind === "vocab" || doc.kind === "entity") {
        const labelTokCount = doc.label
          .split(/[^A-Za-z0-9]+/)
          .filter((w) => w.length >= 2).length;
        if (span.nGram === 1 && labelTokCount >= 3 && sc < 0.65) {
          sc *= 0.65;
        } else {
          sc *= 1.05;
        }
      } else if (doc.kind === "class") {
        const cp = sanitized.classByCurie.get(doc.curieOrUri);
        sc *= cp?.isOpaque ? 0.68 : 1.08;
      } else if (doc.kind === "path") {
        sc *= 1.03;
      } else if (doc.kind === "predicate") {
        const pp = sanitized.predicateByCurie.get(doc.curieOrUri);
        const inSubgraph = pp?.ownerClasses.some((oc) =>
          activeSubgraphClasses.has(oc),
        );
        sc *= inSubgraph ? 1.12 : 0.92;
      }
      if (sc > bestScore) {
        bestScore = sc;
        bestDoc = doc;
      }
    }

    const threshold = usingDense ? 0.32 : 0.2;
    if (bestDoc && bestScore >= threshold) {
      candidates.push({
        span,
        priority: Math.min(1, bestScore) + (span.nGram - 1) * 0.04,
        alloc: {
          originalPhrase: span.text,
          start: span.start,
          end: span.end,
          kind: bestDoc.kind,
          matchedLabel: bestDoc.label,
          curieOrUri: bestDoc.curieOrUri,
          sparqlPattern: bestDoc.sparqlPattern,
          score: Math.round(Math.min(1, bestScore) * 1000) / 1000,
          method,
        },
      });
    }
  });

  candidates.sort((a, b) => b.priority - a.priority || b.span.nGram - a.span.nGram);

  const chosen: VectorAllocation[] = [];
  for (const cand of candidates) {
    const overlaps = chosen.some(
      (c) => !(cand.alloc.end <= c.start || cand.alloc.start >= c.end),
    );
    if (!overlaps) {
      chosen.push(cand.alloc);
    }
  }
  chosen.sort((a, b) => a.start - b.start);

  const rewrittenQuestion = rewriteQuestionWithVectorBindings(question, chosen);

  return {
    originalQuestion: question,
    rewrittenQuestion,
    allocations: chosen,
    topPaths,
    topClasses,
    topPredicates,
    topVocab,
    topEntities,
    endgoalClasses,
    anchorClasses,
    intermediaryClasses,
    plannedPaths,
    scopedPredicates,
    aggregation,
    embeddingBackend: backend,
    indexedDocCount: allDocs.length,
    elapsedMs: Math.max(1, Math.round(performance.now() - t0)),
  };
}

const LEAF_DEREF_PATH =
  "(<http://qudt.org/schema/qudt/numericValue>|<https://schema.org/legalName>|<https://schema.org/name>|<http://www.w3.org/2000/01/rdf-schema#label>|<http://purl.org/dc/terms/title>|<http://www.w3.org/2004/02/skos/core#prefLabel>|<http://www.opengis.net/ont/geosparql#asWKT>|<http://purl.org/dc/terms/description>)";

export function toSparqlVarName(curieOrIri: string, usedVars: Set<string>): string {
  const afterColon = curieOrIri.includes(":")
    ? curieOrIri.split(":").slice(1).join("_")
    : curieOrIri.split(/[/#]/).pop() ?? curieOrIri;
  const parts = afterColon
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .split(/_+/)
    .filter(Boolean);
  let base = parts
    .map((p, idx) =>
      idx === 0
        ? p.charAt(0).toLowerCase() + p.slice(1)
        : p.charAt(0).toUpperCase() + p.slice(1),
    )
    .join("");
  if (!base || /^\d/.test(base)) base = `v${base || "item"}`;
  let cand = base;
  let n = 2;
  while (usedVars.has(cand)) {
    cand = `${base}${n++}`;
  }
  usedVars.add(cand);
  return `?${cand}`;
}

export function buildDereferencedOptional(
  subjVar: string,
  predCurie: string,
  outVar: string,
  sanitized: SanitizedSchema,
  allowBnodeSubquery = true,
  subjectClassCurie?: string,
): string[] {
  const globalPredCount = sanitized.predicateByCurie.get(predCurie)?.count ?? 0;
  const subjCp = subjectClassCurie
    ? sanitized.classByCurie.get(subjectClassCurie)
    : undefined;
  const mayPointToBnode =
    !subjCp || subjCp.bnodePredicates.includes(predCurie);
  const canDeref = allowBnodeSubquery && globalPredCount <= 5_000 && mayPointToBnode;
  if (!canDeref) {
    return [
      `  OPTIONAL { ${subjVar} ${predCurie} ${outVar} . FILTER(!isBlank(${outVar})) }`,
    ];
  }
  const clean = outVar.replace(/^\?/, "");
  return [
    `  OPTIONAL {`,
    `    ${subjVar} ${predCurie} ?raw_${clean} .`,
    `    OPTIONAL { ?raw_${clean} ${LEAF_DEREF_PATH} ?bn_${clean} }`,
    `    BIND(IF(isBlank(?raw_${clean}), ?bn_${clean}, ?raw_${clean}) AS ${outVar})`,
    `  }`,
  ];
}

export function buildPrefixHeader(
  sparqlBody: string,
  prefixes: Record<string, string>,
): string {
  const mergedPrefixes: Record<string, string> = {
    xsd: "http://www.w3.org/2001/XMLSchema#",
    ...prefixes,
  };
  const needed: string[] = [];
  for (const [pfx, ns] of Object.entries(mergedPrefixes)) {
    const re = new RegExp(`(?:^|[^A-Za-z0-9_:<])${pfx}:[A-Za-z0-9_-]+`);
    if (re.test(sparqlBody)) {
      needed.push(`PREFIX ${pfx}: <${ns}>`);
    }
  }
  return needed.length > 0 ? `${needed.join("\n")}\n${sparqlBody}` : sparqlBody;
}

export function pickLabelPredicateForClass(
  classCurie: string,
  sanitized: SanitizedSchema,
  liveBridges: LiveBridgeEdge[],
): string | null {
  const canon = sanitized.aliasToCanonical.get(classCurie) ?? classCurie;
  const cp = sanitized.classByCurie.get(canon);
  if (cp && cp.labelPredicates.length > 0) {
    return cp.labelPredicates[0];
  }
  const bridge = liveBridges.find(
    (b) =>
      b.objectClass === classCurie ||
      sanitized.aliasToCanonical.get(b.objectClass) === canon,
  );
  if (bridge && bridge.objectLabelPreds.length > 0) {
    return bridge.objectLabelPreds[0];
  }
  if (cp) {
    const nonNum = cp.predicates.find(
      (p) => !cp.numericPredicates.includes(p.curie),
    );
    return nonNum?.curie ?? cp.predicates[0]?.curie ?? null;
  }
  return null;
}

/**
 * Dynamically pick the most relevant constraint tokens & vocab URIs for filtering
 * a path without any hardcoded domain stems or property lists.
 */
function extractDynamicFilterTerms(
  grounding: VectorGroundingResult,
  sanitized: SanitizedSchema,
  targetVocabClasses: Set<string>,
): {
  vocabUris: string[];
  strictFilterTokens: string[];
  broadStemToken: string | null;
} {
  const matchedVocabs = [
    ...grounding.allocations
      .filter((a) => a.kind === "vocab")
      .map((a) => ({
        uri: a.curieOrUri,
        label: a.matchedLabel,
        score: a.score,
      })),
    ...grounding.topVocab
      .filter((v) => v.score >= 0.22)
      .map((v) => ({
        uri: v.doc.curieOrUri,
        label: v.doc.label,
        score: v.score,
        subjectClass: v.doc.subjectClass,
      })),
  ];

  // Filter vocab hits to those whose class matches a vocab/anchor class on our active path (when non-empty)
  const scopedVocab = matchedVocabs.filter((v) => {
    if (!v.uri.startsWith("http")) return false;
    if (targetVocabClasses.size === 0) return true;
    const entry = sanitized.vocabulary.find((sv) => sv.uri === v.uri);
    const cls = entry
      ? sanitized.aliasToCanonical.get(entry.classCurie) ?? entry.classCurie
      : undefined;
    return !cls || targetVocabClasses.has(cls);
  });

  // Identify class-name tokens and numeric-predicate tokens so we don't filter
  // property labels by class names ("observatory") or numeric metric words ("numeric", "value")
  const classAndMetricTokens = new Set<string>();
  for (const cp of sanitized.classes) {
    if (cp.isOpaque) continue;
    for (const a of cp.aliases) {
      for (const tok of splitStructuralTokens(humanizeIdentifier(a))) {
        classAndMetricTokens.add(tok);
        classAndMetricTokens.add(lightStem(tok));
      }
    }
    for (const np of cp.numericPredicates) {
      for (const tok of splitStructuralTokens(humanizeIdentifier(np))) {
        classAndMetricTokens.add(tok);
        classAndMetricTokens.add(lightStem(tok));
      }
    }
  }

  const qTokens = splitStructuralTokens(grounding.originalQuestion, {
    keepStopwords: false,
  }).filter(
    (t) =>
      t.length >= 3 &&
      !AGGREGATION_WORDS.has(t) &&
      !classAndMetricTokens.has(t) &&
      !classAndMetricTokens.has(lightStem(t)),
  );

  // Map any query token to the matching abbreviated token found inside top matched vocab labels
  // (e.g. "temperature" -> "temp", "surface" -> "surf", "salinity" -> "sal") purely dynamically!
  const vocabLabelWords = scopedVocab
    .slice(0, 3)
    .flatMap((v) => splitStructuralTokens(v.label, { keepStopwords: false }));

  const resolvedTokens: string[] = [];
  for (const qt of qTokens) {
    const abbrevHit = vocabLabelWords.find(
      (vw) => vw.length >= 3 && vw.length <= 6 && qt.length > vw.length && qt.startsWith(vw),
    );
    resolvedTokens.push(abbrevHit ?? qt);
  }

  // Sort by corpus IDF descending so the most specific domain term becomes broadStemToken
  const deduped = Array.from(new Set(resolvedTokens)).sort((a, b) => {
    const idfA = sanitized.idf.get(a) ?? 1.5;
    const idfB = sanitized.idf.get(b) ?? 1.5;
    return idfB - idfA;
  });
  const broadStemToken = deduped[0] ?? null;

  const baseVocab = scopedVocab.length > 0 ? scopedVocab : matchedVocabs;
  const focusedVocab =
    broadStemToken
      ? baseVocab.filter((v) =>
          v.label.toLowerCase().includes(broadStemToken.toLowerCase()),
        )
      : baseVocab;
  const finalVocab = focusedVocab.length > 0 ? focusedVocab : baseVocab;

  const vocabUris = Array.from(new Set(finalVocab.map((v) => v.uri)))
    .filter((u) => u.startsWith("http"))
    .slice(0, 4);

  return {
    vocabUris,
    strictFilterTokens: deduped.slice(0, 2),
    broadStemToken,
  };
}

/**
 * Find the best numeric (class, predicate) pair dynamically from the schema + grounding.
 */
function pickBestNumericTarget(
  grounding: VectorGroundingResult,
  sanitized: SanitizedSchema,
): {
  numericClass: ClassProfile;
  numericPredicate: string;
  unitPredicate: string | null;
} | null {
  const candidates: {
    cls: ClassProfile;
    pred: string;
    score: number;
  }[] = [];

  const qTokens = splitStructuralTokens(grounding.originalQuestion);

  for (const cp of sanitized.classes) {
    if (!cp.isNumericClass) continue;
    for (const np of cp.numericPredicates) {
      let sc = 0;
      const scopedMatch = grounding.scopedPredicates.find(
        (sp) => sp.doc.curieOrUri === np,
      );
      if (scopedMatch) sc += scopedMatch.score * 2.0;

      const topClassMatch = grounding.topClasses.find(
        (tc) => tc.doc.curieOrUri === cp.curie,
      );
      if (topClassMatch) sc += topClassMatch.score * 1.4;

      const anchorMatch = grounding.anchorClasses.find(
        (ac) => ac.doc.curieOrUri === cp.curie,
      );
      if (anchorMatch) sc += anchorMatch.score * 1.2;

      // Take the BEST connected hub (do not sum across self-loops or duplicate incoming links)
      let bestHubScore = 0;
      for (const inLink of cp.incomingLinks) {
        if (inLink.subjectClass === cp.curie) continue;
        const hub = sanitized.classByCurie.get(inLink.subjectClass);
        if (!hub) continue;
        const hubClassScore =
          grounding.anchorClasses.find((a) => a.doc.curieOrUri === hub.curie)?.score ??
          grounding.endgoalClasses.find((e) => e.doc.curieOrUri === hub.curie)?.score ??
          0;
        let bestVocabOnHub = 0;
        for (const ol of hub.outgoingLinks) {
          for (const tv of grounding.topVocab) {
            if (tv.score >= 0.22 && tv.doc.subjectClass === ol.objectClass) {
              const linkWeight = Math.min(1.4, 0.4 + 0.28 * Math.log10(ol.count + 1));
              bestVocabOnHub = Math.max(bestVocabOnHub, tv.score * linkWeight);
            }
          }
        }
        const candHubScore = hubClassScore * 1.1 + bestVocabOnHub * 1.4;
        if (candHubScore > bestHubScore) bestHubScore = candHubScore;
      }
      sc += bestHubScore;

      // Direct query token overlap with predicate or class name
      const npTokens = splitStructuralTokens(humanizeIdentifier(np));
      for (const qt of qTokens) {
        if (npTokens.some((nt) => nt === qt || lightStem(nt) === lightStem(qt))) {
          sc += 0.65;
        }
      }

      // Scale tie-breaker by log predicate count so high-volume measurement predicates
      // outweigh low-volume metadata counts unless the query names the metadata field
      const predMeta = cp.predicates.find((p) => p.curie === np);
      sc += 0.14 * Math.log10((predMeta?.count ?? cp.count) + 10);

      candidates.push({ cls: cp, pred: np, score: sc });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;

  const unitPred =
    best.cls.predicates.find((p) => /unit/i.test(p.curie))?.curie ?? null;

  return {
    numericClass: best.cls,
    numericPredicate: best.pred,
    unitPredicate: unitPred,
  };
}

/**
 * Check if a numeric class (e.g. qudt:QuantityValue / sosa:Result) is reached
 * from a hub class (e.g. schema:Observation) that also connects directly to a
 * top-matched vocabulary class (e.g. sosa:ObservableProperty / schema:PropertyValue).
 */
function findNumericHubForVocab(
  numericClass: ClassProfile,
  sanitized: SanitizedSchema,
  topVocab: VectorScoredDoc[],
  classScoreMap?: Map<string, number>,
  endgoalClass?: string,
  liveBridges: LiveBridgeEdge[] = [],
): {
  hubClass: ClassProfile;
  hubToNumPred: string;
  vocabLink: CanonicalLink;
} | null {
  let best: {
    hubClass: ClassProfile;
    hubToNumPred: string;
    vocabLink: CanonicalLink;
    score: number;
  } | null = null;

  for (const inLink of numericClass.incomingLinks) {
    if (inLink.subjectClass === numericClass.curie) continue;
    const hub = sanitized.classByCurie.get(inLink.subjectClass);
    if (!hub) continue;
    const hubSem = classScoreMap?.get(hub.curie) ?? 0;
    const hubCountBonus = 0.65 * Math.log10(hub.count + 10);
    // Prefer hubs whose own name overlaps with query or has forward object links (e.g. Observation -> Sample)
    const forwardObjLinks = hub.outgoingLinks.filter((l) => !l.isLiteral).length;
    const hubRichness = 0.12 * Math.min(6, forwardObjLinks);
    const joinToEnd = endgoalClass
      ? findDirectedJoinPath(sanitized, liveBridges, hub.curie, endgoalClass, 4)
      : null;
    const reverseCount = joinToEnd
      ? joinToEnd.steps.filter((s) => s.reverse).length
      : 0;
    const pathBonus = endgoalClass
      ? joinToEnd
        ? joinToEnd.score * 0.8 - reverseCount * 0.85
        : -1.0
      : 0;
    for (const ol of hub.outgoingLinks) {
      if (ol.isLiteral) continue;
      for (let tvIdx = 0; tvIdx < topVocab.length; tvIdx++) {
        const tv = topVocab[tvIdx];
        if (tv.score < 0.22 || tv.doc.subjectClass !== ol.objectClass) continue;
        const sc =
          tv.score * (1.8 + 0.12 * Math.log10(ol.count + 1)) +
          (tvIdx === 0 ? 0.35 : tvIdx === 1 ? 0.15 : 0) +
          hubSem * 0.9 +
          hubCountBonus +
          hubRichness +
          pathBonus;
        if (!best || sc > best.score) {
          best = {
            hubClass: hub,
            hubToNumPred: inLink.predicate,
            vocabLink: ol,
            score: sc,
          };
        }
      }
    }
  }

  return best
    ? {
        hubClass: best.hubClass,
        hubToNumPred: best.hubToNumPred,
        vocabLink: best.vocabLink,
      }
    : null;
}

/**
 * Find shortest path connecting two specific classes using sanitized canonicalLinks + liveBridges.
 */
export function findDirectedJoinPath(
  sanitized: SanitizedSchema,
  liveBridges: LiveBridgeEdge[],
  fromClass: string,
  toClass: string,
  maxHops = 4,
): PlannedGraphPath | null {
  if (fromClass === toClass) {
    return {
      id: `self:${fromClass}`,
      label: `(${fromClass})`,
      anchorClass: fromClass,
      endgoalClass: toClass,
      intermediaryClasses: [],
      steps: [],
      sparqlTriples: [`?n0 a ${fromClass} .`],
      score: 1,
      hops: 0,
    };
  }
  const paths = planMultiHopPaths({
    sanitized,
    liveBridges,
    anchors: [fromClass],
    endgoals: [toClass],
    questionTokens: [],
    maxHops,
  });
  return paths[0] ?? null;
}

/**
 * Stage 3: Generic Multi-Hop SPARQL Synthesis (Zero Hardcoded Domain Rules).
 * Synthesizes executable SPARQL candidates from planned class paths,
 * dynamic numeric/label profiling, and scoped predicates/vocab.
 */
export function synthesizeSparqlCandidates(
  grounding: VectorGroundingResult,
  schema: SchemaContext,
  liveBridges: LiveBridgeEdge[] = [],
): SynthesizedSparqlCandidate[] {
  const sanitized = sanitizeSchemaContext(schema);
  const prefixes = sanitized.prefixes;
  const candidates: SynthesizedSparqlCandidate[] = [];

  const endgoalClass = grounding.endgoalClasses[0]?.doc.curieOrUri;
  const numericTarget = pickBestNumericTarget(grounding, sanitized);

  const qStems = new Set(
    splitStructuralTokens(grounding.originalQuestion, {
      keepStopwords: false,
    }).map(lightStem),
  );
  const isDedicatedQuantityClass = (curie: string): boolean => {
    const cp = sanitized.classByCurie.get(curie);
    if (!cp) return false;
    return (
      cp.predicates.length <= 5 &&
      cp.numericPredicates.length / Math.max(1, cp.predicates.length) >= 0.35
    );
  };
  const hasRelevantNumericPredicate = grounding.scopedPredicates.some((sp) => {
    if (sp.score < 0.25) return false;
    const pp = sanitized.predicateByCurie.get(sp.doc.curieOrUri);
    if (!pp?.isNumeric) return false;
    if (sp.score >= 0.45 && pp.ownerClasses.some(isDedicatedQuantityClass)) {
      return true;
    }
    const ownerClassStems = new Set(
      pp.ownerClasses.flatMap((oc) =>
        splitStructuralTokens(humanizeIdentifier(oc)).map(lightStem),
      ),
    );
    const predNonClassStems = splitStructuralTokens(
      humanizeIdentifier(sp.doc.curieOrUri),
    )
      .map(lightStem)
      .filter((t) => !ownerClassStems.has(t));
    return predNonClassStems.some((t) => qStems.has(t));
  });

  // Determine whether this is a quantitative / numeric query
  const numericRelevant =
    Boolean(numericTarget) &&
    (grounding.aggregation === "max" ||
      grounding.aggregation === "min" ||
      grounding.aggregation === "avg" ||
      hasRelevantNumericPredicate ||
      (numericTarget !== null &&
        isDedicatedQuantityClass(numericTarget.numericClass.curie) &&
        grounding.topClasses
          .slice(0, 2)
          .some((c) => c.doc.curieOrUri === numericTarget.numericClass.curie)));

  // --------------------------------------------------------------------------
  // STRATEGY 1: Generic Multi-Hop Numeric Aggregation / Value Projection
  // --------------------------------------------------------------------------
  if (numericRelevant && numericTarget && endgoalClass) {
    const { numericClass, numericPredicate, unitPredicate } = numericTarget;
    const hubScores = new Map(
      [...grounding.topClasses, ...grounding.anchorClasses].map(
        (c) => [c.doc.curieOrUri, c.score],
      ),
    );
    const numericHub = findNumericHubForVocab(
      numericClass,
      sanitized,
      grounding.topVocab,
      hubScores,
      endgoalClass,
      liveBridges,
    );
    const useHubRoot =
      Boolean(numericHub) && numericClass.curie !== endgoalClass;

    const rootClassCurie = useHubRoot
      ? numericHub!.hubClass.curie
      : numericClass.curie;
    const joinPath = findDirectedJoinPath(
      sanitized,
      liveBridges,
      rootClassCurie,
      endgoalClass,
      4,
    );

    const pathClasses = new Set<string>([
      numericClass.curie,
      rootClassCurie,
      endgoalClass,
      ...(joinPath?.intermediaryClasses ?? []),
      ...(joinPath?.steps.flatMap((s) => [s.fromClass, s.toClass]) ?? []),
    ]);

    let vocabAnchorLink: CanonicalLink | null = useHubRoot
      ? numericHub!.vocabLink
      : null;
    if (!vocabAnchorLink) {
      for (const pc of pathClasses) {
        const cp = sanitized.classByCurie.get(pc);
        if (!cp) continue;
        for (const ol of cp.outgoingLinks) {
          if (ol.isLiteral) continue;
          const objProf = sanitized.classByCurie.get(ol.objectClass);
          const hasAttachedVocab =
            (objProf && objProf.attachedVocab.length > 0) ||
            grounding.topVocab.some((tv) => tv.doc.subjectClass === ol.objectClass);
          if (hasAttachedVocab && !pathClasses.has(ol.objectClass)) {
            vocabAnchorLink = ol;
            break;
          }
        }
        if (vocabAnchorLink) break;
      }
    }

    const vocabClassSet = new Set<string>(
      vocabAnchorLink ? [vocabAnchorLink.objectClass] : [],
    );
    const { vocabUris, strictFilterTokens, broadStemToken } =
      extractDynamicFilterTerms(grounding, sanitized, vocabClassSet);

    const lines: string[] = [];
    const numVar = "?n0";
    let endVar = "?n0";

    if (useHubRoot && numericHub) {
      lines.push(`  ?n0 a ${numericHub.hubClass.curie} .`);
      lines.push(`  ?n0 ${numericHub.hubToNumPred} ?res .`);
      lines.push(`  ?res ${numericPredicate} ?val .`);
      if (unitPredicate) {
        lines.push(`  OPTIONAL { ?res ${unitPredicate} ?unit }`);
      }
      if (joinPath && joinPath.steps.length > 0) {
        joinPath.steps.forEach((st, idx) => {
          const vL = `?n${idx}`;
          const vR = idx === joinPath.steps.length - 1 ? "?target" : `?n${idx + 1}`;
          if (st.reverse) {
            lines.push(`  ${vR} ${st.predicate} ${vL} .`);
          } else {
            lines.push(`  ${vL} ${st.predicate} ${vR} .`);
          }
        });
        endVar = "?target";
      } else {
        endVar = "?n0";
      }
    } else if (joinPath && joinPath.steps.length > 0) {
      lines.push(`  ?n0 a ${numericClass.curie} .`);
      lines.push(`  ?n0 ${numericPredicate} ?val .`);
      if (unitPredicate) {
        lines.push(`  OPTIONAL { ?n0 ${unitPredicate} ?unit }`);
      }
      joinPath.steps.forEach((st, idx) => {
        const vL = `?n${idx}`;
        const vR = idx === joinPath.steps.length - 1 ? "?target" : `?n${idx + 1}`;
        if (st.reverse) {
          lines.push(`  ${vR} ${st.predicate} ${vL} .`);
        } else {
          lines.push(`  ${vL} ${st.predicate} ${vR} .`);
        }
      });
      endVar = "?target";
    } else {
      lines.push(`  ?n0 a ${numericClass.curie} .`);
      lines.push(`  ?n0 ${numericPredicate} ?val .`);
      if (unitPredicate) {
        lines.push(`  OPTIONAL { ?n0 ${unitPredicate} ?unit }`);
      }
      endVar = "?n0";
    }

    // Bind endgoal label if endgoal != root (or if root has a label predicate)
    const endLabelPred = pickLabelPredicateForClass(
      joinPath ? endgoalClass : rootClassCurie,
      sanitized,
      liveBridges,
    );
    let groupVar = endVar;
    if (endLabelPred) {
      lines.push(`  OPTIONAL { ${endVar} ${endLabelPred} ?siteLabel }`);
      lines.push(`  BIND(COALESCE(?siteLabel, STR(${endVar})) AS ?site)`);
      groupVar = "?site";
    }

    // Attach vocab/property filter clause if a vocab-bearing link was found on the path
    let hasPropBinding = false;
    if (vocabAnchorLink) {
      const ownerIdx =
        vocabAnchorLink.subjectClass === rootClassCurie
          ? 0
          : joinPath
            ? joinPath.steps.findIndex(
                (s) => s.toClass === vocabAnchorLink!.subjectClass,
              ) + 1
            : -1;
      if (ownerIdx >= 0) {
        const ownerVar =
          joinPath && joinPath.steps.length > 0 && ownerIdx === joinPath.steps.length
            ? "?target"
            : `?n${ownerIdx}`;
        lines.push(`  ${ownerVar} ${vocabAnchorLink.predicate} ?prop .`);
        const vocabObjProf = sanitized.classByCurie.get(vocabAnchorLink.objectClass);
        const propLblPred = vocabObjProf?.labelPredicates[0];
        if (propLblPred) {
          lines.push(`  OPTIONAL { ?prop ${propLblPred} ?propLbl }`);
          lines.push(`  BIND(COALESCE(?propLbl, STR(?prop)) AS ?property)`);
        } else {
          lines.push(`  BIND(STR(?prop) AS ?property)`);
        }
        hasPropBinding = true;
      }
    }

    const filterVariants: string[] = [];
    if (hasPropBinding && (vocabUris.length > 0 || strictFilterTokens.length > 0)) {
      const uriConds = vocabUris.map((u) => `?prop = <${u}>`);
      const tokConds =
        strictFilterTokens.length > 0
          ? `(${strictFilterTokens
              .map((t) => `CONTAINS(LCASE(STR(?property)), "${t}")`)
              .join(" && ")})`
          : "";
      const combined = [...uriConds, ...(tokConds ? [tokConds] : [])].join(" || ");
      if (combined) filterVariants.push(`FILTER(${combined})`);
      if (broadStemToken) {
        filterVariants.push(`FILTER(CONTAINS(LCASE(STR(?property)), "${broadStemToken}"))`);
      }
      if (grounding.aggregation) filterVariants.push("");
    } else {
      filterVariants.push("");
    }

    Array.from(new Set(filterVariants)).forEach((fc, idx) => {
      const bodyLines = [...lines, ...(fc ? [`  ${fc}`] : [])];
      let sparqlBody = "";
      if (grounding.aggregation === "max") {
        sparqlBody = `SELECT ${groupVar} (MAX(xsd:double(?val)) AS ?maxValue) (COUNT(${numVar}) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupVar} ORDER BY DESC(?maxValue) LIMIT 25`;
      } else if (grounding.aggregation === "min") {
        sparqlBody = `SELECT ${groupVar} (MIN(xsd:double(?val)) AS ?minValue) (COUNT(${numVar}) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupVar} ORDER BY ASC(?minValue) LIMIT 25`;
      } else if (grounding.aggregation === "avg") {
        sparqlBody = `SELECT ${groupVar} (AVG(xsd:double(?val)) AS ?avgValue) (COUNT(${numVar}) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupVar} ORDER BY DESC(?avgValue) LIMIT 25`;
      } else if (grounding.aggregation === "count") {
        sparqlBody = `SELECT ${groupVar} (COUNT(${numVar}) AS ?count) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupVar} ORDER BY DESC(?count) LIMIT 25`;
      } else {
        sparqlBody = `SELECT ${groupVar} ${hasPropBinding ? "?property " : ""}(xsd:double(?val) AS ?value) ${unitPredicate ? "?unit " : ""}WHERE {\n${bodyLines.join("\n")}\n} ORDER BY DESC(?value) LIMIT 30`;
      }

      candidates.push({
        strategy: idx === 0 ? "planned-numeric-exact" : "planned-numeric-broad",
        description: `Planned multi-hop numeric query (${numericClass.curie}.${numericPredicate} -> ${endgoalClass})`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    });
  }

  // --------------------------------------------------------------------------
  // STRATEGY 2: Planned Count / Group-By over Endgoal Class + Scoped Predicate
  // --------------------------------------------------------------------------
  if (grounding.aggregation === "count" && endgoalClass) {
    const endProfile = sanitized.classByCurie.get(endgoalClass);
    const isHugeClass = (endProfile?.count ?? 0) > 500_000;
    const countPred =
      grounding.scopedPredicates.find(
        (sp) =>
          endProfile?.predicates.some((p) => p.curie === sp.doc.curieOrUri) &&
          (sanitized.idf.get(
            splitStructuralTokens(humanizeIdentifier(sp.doc.curieOrUri))[0] ?? "",
          ) ?? 1) >= 0.8,
      )?.doc.curieOrUri ??
      endProfile?.labelPredicates[0] ??
      grounding.scopedPredicates[0]?.doc.curieOrUri;

    if (countPred && !isHugeClass) {
      const sparqlBody = `SELECT ?category (COUNT(?item) AS ?count) WHERE {\n  ?item a ${endgoalClass} ;\n        ${countPred} ?category .\n} GROUP BY ?category ORDER BY DESC(?count) LIMIT 25`;
      candidates.push({
        strategy: "planned-count-groupby",
        description: `Scoped COUNT/GROUP BY on ${endgoalClass} by ${countPred}`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    } else if (endProfile) {
      const sparqlBody = `SELECT (COUNT(?item) AS ?total) WHERE {\n  ?item a ${endgoalClass} .\n}`;
      candidates.push({
        strategy: "planned-count-total",
        description: `Total COUNT on ${endgoalClass}`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    }
  }

  // --------------------------------------------------------------------------
  // STRATEGY 0: Specific Endgoal Instance Profile (e.g. "info about observatory AAOT")
  // --------------------------------------------------------------------------
  if (!grounding.aggregation && endgoalClass) {
    const endCp = sanitized.classByCurie.get(endgoalClass);
    const endAliases = new Set(endCp?.aliases ?? [endgoalClass]);
    const endClassTokens = new Set<string>();
    for (const alias of endAliases) {
      for (const tok of splitStructuralTokens(humanizeIdentifier(alias), {
        keepStopwords: false,
      })) {
        endClassTokens.add(tok);
        endClassTokens.add(lightStem(tok));
      }
    }
    const qLowerTokens = splitStructuralTokens(grounding.originalQuestion, {
      keepStopwords: false,
    });

    const candidateEntities = [
      ...grounding.topEntities.map((e) => ({
        uri: e.doc.curieOrUri,
        label: e.doc.label,
        cls: e.doc.subjectClass,
        score: e.score,
      })),
      ...grounding.topVocab.map((v) => ({
        uri: v.doc.curieOrUri,
        label: v.doc.label,
        cls: v.doc.subjectClass,
        score: v.score,
      })),
    ]
      .filter((item) => {
        if (!item.uri.startsWith("http")) return false;
        const clsMatch = item.cls
          ? endAliases.has(
              sanitized.aliasToCanonical.get(item.cls) ?? item.cls,
            )
          : true;
        return clsMatch;
      })
      .map((item) => {
        const lblTokens = splitStructuralTokens(item.label, { keepStopwords: false });
        const exactTokenHit = lblTokens.some(
          (lt) =>
            qLowerTokens.includes(lt) &&
            !endClassTokens.has(lt) &&
            !endClassTokens.has(lightStem(lt)),
        );
        return { ...item, exactTokenHit };
      });

    const exactHits = candidateEntities.filter((item) => item.exactTokenHit);
    const matchedEndgoalEntities = exactHits;

    const uniqueEntityUris = Array.from(
      new Set(matchedEndgoalEntities.map((m) => m.uri)),
    ).slice(0, 4);

    if (uniqueEntityUris.length > 0 && endCp) {
      const isLargeEndClass = (endCp.count ?? 0) > 2_000;
      const usedVars = new Set<string>(["label"]);
      const endVar = toSparqlVarName(endgoalClass, usedVars);
      const labelPred = pickLabelPredicateForClass(endgoalClass, sanitized, liveBridges);
      const projPreds = [
        ...grounding.scopedPredicates
          .filter(
            (sp) =>
              sp.score >= 0.25 &&
              endCp.predicates.some((cp) => cp.curie === sp.doc.curieOrUri) &&
              sp.doc.curieOrUri !== labelPred,
          )
          .map((sp) => sp.doc.curieOrUri),
        ...endCp.displayPredicates,
      ];
      const uniquePreds = Array.from(new Set(projPreds))
        .filter((p) => p !== labelPred)
        .slice(0, 4);

      const vars = [endVar];
      const lines: string[] = [
        `  VALUES ${endVar} { ${uniqueEntityUris.map((u) => `<${u}>`).join(" ")} }`,
      ];
      if (labelPred) {
        lines.push(`  OPTIONAL { ${endVar} ${labelPred} ?label }`);
        vars.push("?label");
      }
      for (const p of uniquePreds) {
        const pVar = toSparqlVarName(p, usedVars);
        vars.push(pVar);
        lines.push(
          ...buildDereferencedOptional(
            endVar,
            p,
            pVar,
            sanitized,
            !isLargeEndClass,
            endgoalClass,
          ),
        );
      }

      candidates.push({
        strategy: "planned-endgoal-entity",
        description: `Direct profile of matched ${endgoalClass} instance(s)`,
        sparql: buildPrefixHeader(
          `SELECT DISTINCT ${vars.join(" ")} WHERE {\n${lines.join("\n")}\n} LIMIT 30`,
          prefixes,
        ),
      });

      const primaryLabel = matchedEndgoalEntities[0]?.label?.trim();
      if (labelPred && primaryLabel && primaryLabel.length >= 2 && primaryLabel.length <= 40) {
        const safeFilter = primaryLabel.replace(/["\\]/g, "").toLowerCase();
        const subUsed = new Set<string>(["label"]);
        const subEndVar = toSparqlVarName(endgoalClass, subUsed);
        const subVars = [subEndVar, "?label"];
        const subLines: string[] = [
          `  ${subEndVar} a ${endgoalClass} .`,
          `  ${subEndVar} ${labelPred} ?label .`,
          `  FILTER(CONTAINS(LCASE(STR(?label)), "${safeFilter}"))`,
        ];
        for (const p of uniquePreds) {
          const pVar = toSparqlVarName(p, subUsed);
          subVars.push(pVar);
          subLines.push(
            ...buildDereferencedOptional(
              subEndVar,
              p,
              pVar,
              sanitized,
              !isLargeEndClass,
              endgoalClass,
            ),
          );
        }
        const subSelectKw = isLargeEndClass ? "SELECT" : "SELECT DISTINCT";
        candidates.push({
          strategy: "planned-endgoal-entity-label",
          description: `All ${endgoalClass} records matching "${primaryLabel}"`,
          sparql: buildPrefixHeader(
            `${subSelectKw} ${subVars.join(" ")} WHERE {\n${subLines.join("\n")}\n} LIMIT 30`,
            prefixes,
          ),
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // STRATEGY 3 vs STRATEGY 4 builders (Multi-Hop Traversal vs Direct Endgoal Projection)
  // --------------------------------------------------------------------------
  const buildMultiHopCandidates = () => {
    for (const plan of grounding.plannedPaths.slice(0, 2)) {
      const anchorCp = sanitized.classByCurie.get(plan.anchorClass);
      const endCp = sanitized.classByCurie.get(plan.endgoalClass);
      const isLargeGraph = (anchorCp?.count ?? 0) > 2_000 || (endCp?.count ?? 0) > 2_000;
      const isHugeStart = isLargeGraph;

      const usedVars = new Set<string>(["label"]);
      const endVar = toSparqlVarName(plan.endgoalClass, usedVars);
      const lines = plan.sparqlTriples.map((t) =>
        `  ${t.replace(/\?endgoal\b/g, endVar)}`,
      );
      if (endCp?.hasIriInstances) {
        lines.push(`  FILTER(!isBlank(${endVar}))`);
      }

      const endLabelPred = pickLabelPredicateForClass(
        plan.endgoalClass,
        sanitized,
        liveBridges,
      );
      const isBnodeSubjectClass = Boolean(endCp && !endCp.hasIriInstances);
      const vars: string[] = [];
      if (isBnodeSubjectClass && endLabelPred) {
        lines.push(`  ${endVar} ${endLabelPred} ?label .`);
        vars.push("?label");
      } else {
        vars.push(endVar);
        if (endLabelPred) {
          lines.push(`  OPTIONAL { ${endVar} ${endLabelPred} ?label }`);
          vars.push("?label");
        }
      }

      const anchorVocab = grounding.topVocab.filter(
        (v) => v.score >= 0.28 && v.doc.subjectClass === plan.anchorClass,
      );
      if (anchorVocab.length > 0 && anchorVocab[0].doc.curieOrUri.startsWith("http")) {
        const filteredLines = lines.map((l) =>
          l.replace(/\?n0\b/g, `<${anchorVocab[0].doc.curieOrUri}>`),
        );
        const selectKw = isHugeStart ? "SELECT" : "SELECT DISTINCT";
        candidates.push({
          strategy: "planned-multihop-vocab",
          description: `Multi-hop traversal from matched concept "${anchorVocab[0].doc.label}" via ${plan.label}`,
          sparql: buildPrefixHeader(
            `${selectKw} ${vars.join(" ")} WHERE {\n${filteredLines.join("\n")}\n} LIMIT 30`,
            prefixes,
          ),
        });
      }

      const extraPreds = Array.from(
        new Set([
          ...grounding.scopedPredicates
            .filter((sp) => {
              const pp = sanitized.predicateByCurie.get(sp.doc.curieOrUri);
              return (
                pp &&
                pp.ownerClasses.includes(plan.endgoalClass) &&
                sp.doc.curieOrUri !== endLabelPred
              );
            })
            .map((sp) => sp.doc.curieOrUri),
          ...(endCp?.displayPredicates ?? []).filter((p) => p !== endLabelPred),
        ]),
      ).slice(0, 2);

      const projLines = [...lines];
      const projVars = [...vars];
      for (const p of extraPreds) {
        const pVar = toSparqlVarName(p, usedVars);
        projVars.push(pVar);
        projLines.push(
          ...buildDereferencedOptional(
            endVar,
            p,
            pVar,
            sanitized,
            !isLargeGraph,
            plan.endgoalClass,
          ),
        );
      }

      const selectKw = isHugeStart ? "SELECT" : "SELECT DISTINCT";
      candidates.push({
        strategy: "planned-multihop-path",
        description: `Multi-hop class path: ${plan.label}`,
        sparql: buildPrefixHeader(
          `${selectKw} ${projVars.join(" ")} WHERE {\n${projLines.join("\n")}\n} LIMIT 30`,
          prefixes,
        ),
      });
    }
  };

  const buildDirectEndgoalCandidate = () => {
    if (!endgoalClass) return;
    const endCp = sanitized.classByCurie.get(endgoalClass);
    const isLargeClass = (endCp?.count ?? 0) > 2_000;
    const isHugeClass = isLargeClass;
    const labelPred = pickLabelPredicateForClass(endgoalClass, sanitized, liveBridges);

    const matchedPreds = Array.from(
      new Set([
        ...grounding.allocations
          .filter((a) => a.kind === "predicate")
          .map((a) => a.curieOrUri),
        ...grounding.scopedPredicates
          .filter((p) => p.score >= 0.25)
          .slice(0, 3)
          .map((p) => p.doc.curieOrUri),
        ...(endCp?.displayPredicates ?? []),
      ].filter((p) =>
        (endCp ? endCp.predicates.some((cp) => cp.curie === p) : true) &&
        p !== labelPred,
      )),
    ).slice(0, 3);

    const usedVars = new Set<string>(["label"]);
    const endVar = toSparqlVarName(endgoalClass, usedVars);
    const lines: string[] = [`  ${endVar} a ${endgoalClass} .`];
    if (endCp?.hasIriInstances) {
      lines.push(`  FILTER(!isBlank(${endVar}))`);
    }
    const isBnodeSubjectClass = Boolean(endCp && !endCp.hasIriInstances);
    const vars: string[] = [];
    if (isBnodeSubjectClass && labelPred) {
      lines.push(`  ${endVar} ${labelPred} ?label .`);
      vars.push("?label");
    } else {
      vars.push(endVar);
      if (labelPred) {
        lines.push(`  OPTIONAL { ${endVar} ${labelPred} ?label }`);
        vars.push("?label");
      }
    }
    for (const p of matchedPreds) {
      const pVar = toSparqlVarName(p, usedVars);
      vars.push(pVar);
      lines.push(
        ...buildDereferencedOptional(
          endVar,
          p,
          pVar,
          sanitized,
          !isLargeClass,
          endgoalClass,
        ),
      );
    }

    if (matchedPreds.length > 0 || labelPred) {
      const selectKw = isHugeClass ? "SELECT" : "SELECT DISTINCT";
      const sparqlBody = `${selectKw} ${vars.join(" ")} WHERE {\n${lines.join("\n")}\n} LIMIT 30`;
      candidates.push({
        strategy: "planned-endgoal-projection",
        description: `Scoped projection over ${endgoalClass} (${matchedPreds.join(", ") || labelPred})`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    }
  };

  // Prefer multi-hop first ONLY when a genuine anchor class/concept constrains the endgoal;
  // otherwise prefer direct endgoal projection first so single-class queries don't lose rows.
  const topPlan = grounding.plannedPaths[0];
  const topEndgoalScore = grounding.endgoalClasses[0]?.score ?? 0;
  const hasStrongAnchor =
    Boolean(topPlan) &&
    topPlan.anchorClass !== endgoalClass &&
    (grounding.anchorClasses.some(
      (a) =>
        a.doc.curieOrUri === topPlan.anchorClass &&
        a.score >= Math.max(0.45, topEndgoalScore * 0.68),
    ) ||
      grounding.topVocab.some(
        (v) => v.doc.subjectClass === topPlan.anchorClass && v.score >= 0.44,
      ));

  if (hasStrongAnchor) {
    buildMultiHopCandidates();
    buildDirectEndgoalCandidate();
  } else {
    buildDirectEndgoalCandidate();
    buildMultiHopCandidates();
  }

  // --------------------------------------------------------------------------
  // STRATEGY 5: Bound-Concept / Entity Vector Fallback
  // --------------------------------------------------------------------------
  const boundUris = Array.from(
    new Set([
      ...grounding.topEntities.map((e) => e.doc.curieOrUri),
      ...grounding.topVocab
        .filter((v) => v.score >= 0.24)
        .slice(0, 4)
        .map((v) => v.doc.curieOrUri),
    ]),
  ).filter((u) => u.startsWith("http"));

  if (boundUris.length > 0) {
    const pfxLines: string[] = [];
    if (prefixes.dcterms) pfxLines.push(`PREFIX dcterms: <${prefixes.dcterms}>`);
    if (prefixes.schema) pfxLines.push(`PREFIX schema: <${prefixes.schema}>`);
    if (prefixes.skos) pfxLines.push(`PREFIX skos: <${prefixes.skos}>`);
    if (prefixes.rdfs) pfxLines.push(`PREFIX rdfs: <${prefixes.rdfs}>`);

    const titleOpts = [
      prefixes.dcterms ? "OPTIONAL { ?related dcterms:title ?title }" : "",
      prefixes.schema ? "OPTIONAL { ?related schema:name ?title }" : "",
      prefixes.skos ? "OPTIONAL { ?related skos:prefLabel ?title }" : "",
      prefixes.rdfs ? "OPTIONAL { ?related rdfs:label ?title }" : "",
    ]
      .filter(Boolean)
      .join("\n    ");

    const branches = boundUris.slice(0, 4).map((u) => {
      const clean = u.replace(/[<>]/g, "").trim();
      return `  {\n    ?related ?predicate <${clean}> .\n    FILTER(isIRI(?related) && ?related != <${clean}>)\n    BIND(<${clean}> AS ?concept)\n    ${titleOpts}\n  }`;
    });

    candidates.push({
      strategy: "vector-bound-concepts",
      description: `Linked resources connected to vector-matched concept(s)`,
      sparql: `${pfxLines.join("\n")}\nSELECT DISTINCT ?related ?title ?predicate ?concept WHERE {\n${branches.join(" UNION\n")}\n} LIMIT 40`.trim(),
    });
  }

  // Deduplicate exact SPARQL strings
  const deduped: SynthesizedSparqlCandidate[] = [];
  const seenSql = new Set<string>();
  for (const c of candidates) {
    if (!seenSql.has(c.sparql)) {
      seenSql.add(c.sparql);
      deduped.push(c);
    }
  }
  return deduped;
}
