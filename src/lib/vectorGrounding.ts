import type {
  EntityMatch,
  SchemaClassLink,
  SchemaContext,
  TextSearchHit,
} from "../types/rdf.ts";
import {
  buildMultiEntityConnectionSparql,
  expandQueryTokens,
} from "./schemaTools.ts";

export type EmbedFn = (texts: string[]) => Promise<Float32Array[] | null>;

export type VectorDocKind = "path" | "class" | "predicate" | "vocab" | "entity";
export type AggregationCue = "max" | "min" | "avg" | "count" | null;

export interface GraphVectorDoc {
  id: string;
  kind: VectorDocKind;
  label: string;
  curieOrUri: string;
  embedText: string;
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
  method: "minilm+lexical" | "lexical-vector";
}

export interface VectorScoredDoc {
  doc: GraphVectorDoc;
  score: number;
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
  aggregation: AggregationCue;
  embeddingBackend: "minilm-wasm" | "lexical-vector";
  indexedDocCount: number;
  elapsedMs: number;
}

export interface SynthesizedSparqlCandidate {
  strategy: string;
  description: string;
  sparql: string;
}

const GRAMMATICAL_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "by",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "what",
  "which",
  "where",
  "when",
  "who",
  "whom",
  "whose",
  "how",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "show",
  "list",
  "find",
  "get",
  "give",
  "tell",
  "all",
  "any",
  "there",
  "their",
  "per",
  "exist",
  "exists",
  "used",
  "into",
  "about",
]);

const SCIENTIFIC_EXPANSIONS: Record<string, string[]> = {
  temp: ["temperature", "temp", "thermal", "heat", "warmest", "coldest"],
  temperature: ["temp", "temperature", "thermal", "warmest", "coldest"],
  surf: ["surface", "surf"],
  surface: ["surf", "surface"],
  subsurf: ["subsurface", "subsurf", "sampledepth", "depth"],
  subsurface: ["subsurf", "subsurface", "depth"],
  sal: ["salinity", "sal"],
  salinity: ["sal", "salinity"],
  conduc: ["conductivity", "conduc"],
  conductivity: ["conduc", "conductivity"],
  doxm: ["dissolved", "oxygen", "doxm"],
  diss: ["dissolved", "diss"],
  oxygen: ["oxygen", "doxm", "diss"],
  chl: ["chlorophyll", "chl"],
  chlorophyll: ["chl", "chlorophyll"],
  ntra: ["nitrate", "ntra"],
  nitrate: ["ntra", "nitrate"],
  ntri: ["nitrite", "ntri"],
  nitrite: ["ntri", "nitrite"],
  slca: ["silicate", "slca"],
  silicate: ["slca", "silicate"],
  sigt: ["density", "sigt"],
  density: ["sigt", "density"],
  numericvalue: ["numeric", "value", "measurement", "measurements", "reading", "readings", "highest", "lowest", "average"],
  observedproperty: ["observed", "property", "variable", "parameter", "measured"],
  hasresult: ["result", "measurement", "value", "observation"],
  hasfeatureofinterest: ["sample", "feature", "observatory", "station", "location"],
  encodingformat: ["format", "encoding", "mime", "file", "type"],
  downloadurl: ["download", "url", "file", "link"],
  contentsize: ["size", "bytes", "file"],
  mediaobject: ["file", "files", "media", "download"],
  observatory: ["observatory", "observatories", "station", "stations", "site"],
  observatories: ["observatory", "observatories", "station", "stations", "site"],
  station: ["observatory", "observatories", "station", "stations", "crate"],
  stations: ["observatory", "observatories", "station", "stations", "crate"],
};

const AGGREGATION_PHRASES: { pattern: RegExp; cue: AggregationCue }[] = [
  { pattern: /\b(highest|maximum|max|warmest|largest|biggest|most|top)\b/i, cue: "max" },
  { pattern: /\b(lowest|minimum|min|coldest|smallest|least)\b/i, cue: "min" },
  { pattern: /\b(average|mean|avg)\b/i, cue: "avg" },
  { pattern: /\b(how many|count|number of|total)\b/i, cue: "count" },
];

export function shortenWithPrefixes(
  iri: string,
  prefixes?: Record<string, string>,
): string {
  if (!iri) return "";
  if (iri.startsWith("(")) return iri;
  if (prefixes) {
    let bestPrefix = "";
    let bestNs = "";
    for (const [pfx, ns] of Object.entries(prefixes)) {
      if (iri.startsWith(ns) && ns.length > bestNs.length) {
        bestPrefix = pfx;
        bestNs = ns;
      }
    }
    if (bestPrefix) {
      const local = iri.slice(bestNs.length);
      if (local && !local.includes(" ")) {
        return `${bestPrefix}:${local}`;
      }
    }
  }
  return iri;
}

function humanizeIdentifier(raw: string): string {
  const noBracket = raw.replace(/[<>()]/g, " ");
  const afterColon = noBracket.includes(":")
    ? noBracket.split(":").slice(1).join(" ")
    : noBracket;
  const tail = afterColon.includes("/") || afterColon.includes("#")
    ? afterColon.split(/[/#]/).filter(Boolean).slice(-2).join(" ")
    : afterColon;
  const words = tail
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const expanded = new Set<string>(words);
  for (const w of words) {
    for (const syn of expandQueryTokens(w)) expanded.add(syn);
    const sci = SCIENTIFIC_EXPANSIONS[w];
    if (sci) {
      for (const s of sci) expanded.add(s);
    }
  }
  return Array.from(expanded).join(" ");
}

function lightStem(word: string): string {
  if (word.length <= 4) return word;
  if (word.endsWith("ies") && word.length > 5) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ments") && word.length > 7) return word.slice(0, -5);
  if (word.endsWith("ment") && word.length > 6) return word.slice(0, -4);
  if (word.endsWith("ings") && word.length > 6) return word.slice(0, -4);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 4) return word.slice(0, -1);
  return word;
}

export function computeLexicalVector(text: string): Map<string, number> {
  const vec = new Map<string, number>();
  const add = (key: string, weight: number) => {
    vec.set(key, (vec.get(key) ?? 0) + weight);
  };

  const normalized = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_/:.#()<>-]+/g, " ")
    .toLowerCase();

  const tokens = normalized
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !GRAMMATICAL_STOPWORDS.has(t));

  for (const tok of tokens) {
    add(`w:${tok}`, 1.0);
    const stem = lightStem(tok);
    if (stem !== tok) add(`s:${stem}`, 0.75);

    const sci = SCIENTIFIC_EXPANSIONS[tok];
    if (sci) {
      for (const exp of sci) {
        add(`w:${exp}`, 0.65);
        add(`s:${lightStem(exp)}`, 0.45);
      }
    }
    const gen = expandQueryTokens(tok);
    for (const g of gen) {
      if (g !== tok) add(`e:${g}`, 0.35);
    }

    if (tok.length >= 4) {
      const padded = `^${tok}$`;
      for (let i = 0; i <= padded.length - 3; i++) {
        add(`g:${padded.slice(i, i + 3)}`, 0.28);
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

/**
 * Dynamically build searchable vector documents across ALL classes, predicates,
 * 1-hop and 2-hop property paths (`schema.classLinks`), and vocabulary entries
 * of any loaded `.rete` graph.
 */
export function buildGraphVectorDocuments(
  schema: SchemaContext,
): GraphVectorDoc[] {
  const docs: GraphVectorDoc[] = [];
  const seenIds = new Set<string>();
  const prefixes = schema.prefixes ?? {};
  const links: SchemaClassLink[] = schema.classLinks ?? [];

  const pushDoc = (doc: GraphVectorDoc) => {
    if (seenIds.has(doc.id)) return;
    seenIds.add(doc.id);
    docs.push(doc);
  };

  // 1. Dynamic 1-hop property paths from classLinks
  for (const link of links) {
    const sC = shortenWithPrefixes(link.subjectClass, prefixes);
    const pC = shortenWithPrefixes(link.predicate, prefixes);
    const oIsMeta = link.objectClass.startsWith("(");
    const oC = oIsMeta
      ? link.objectClass
      : shortenWithPrefixes(link.objectClass, prefixes);

    const arrow = `(${sC}) --${pC}--> (${oC})`;
    const sparqlPattern = oIsMeta
      ? `?n0 a ${sC} . ?n0 ${pC} ?n1 .`
      : `?n0 a ${sC} . ?n0 ${pC} ?n1 . ?n1 a ${oC} .`;

    pushDoc({
      id: `path:${arrow}`,
      kind: "path",
      label: arrow,
      curieOrUri: pC,
      sparqlPattern,
      subjectClass: sC,
      predicateCurie: pC,
      objectClass: oC,
      count: link.count,
      embedText: [
        humanizeIdentifier(sC),
        humanizeIdentifier(pC),
        oIsMeta ? "literal value" : humanizeIdentifier(oC),
        sC,
        pC,
      ].join(" "),
    });
  }

  // 2. Dynamic 2-hop chained paths composed by joining outgoing edges (subject -> mid -> end)
  const linksBySubj = new Map<string, SchemaClassLink[]>();
  for (const l of links) {
    const list = linksBySubj.get(l.subjectClass) ?? [];
    list.push(l);
    linksBySubj.set(l.subjectClass, list);
  }
  const twoHopCandidates: { doc: GraphVectorDoc; score: number }[] = [];
  for (const l1 of links) {
    if (l1.objectClass.startsWith("(")) continue;
    const nextLinks = linksBySubj.get(l1.objectClass) ?? [];
    for (const l2 of nextLinks) {
      if (l2.subjectClass === l2.objectClass && l2.predicate === l1.predicate) {
        continue;
      }
      const sC = shortenWithPrefixes(l1.subjectClass, prefixes);
      const p1 = shortenWithPrefixes(l1.predicate, prefixes);
      const mC = shortenWithPrefixes(l1.objectClass, prefixes);
      const p2 = shortenWithPrefixes(l2.predicate, prefixes);
      const oIsMeta = l2.objectClass.startsWith("(");
      const oC = oIsMeta
        ? l2.objectClass
        : shortenWithPrefixes(l2.objectClass, prefixes);
      const arrow = `(${sC}) --${p1}--> (${mC}) --${p2}--> (${oC})`;
      const sparqlPattern = oIsMeta
        ? `?n0 a ${sC} . ?n0 ${p1} ?n1 . ?n1 ${p2} ?n2 .`
        : `?n0 a ${sC} . ?n0 ${p1} ?n1 . ?n1 ${p2} ?n2 . ?n2 a ${oC} .`;
      const minCount = Math.min(l1.count, l2.count);
      twoHopCandidates.push({
        score: minCount,
        doc: {
          id: `path2:${arrow}`,
          kind: "path",
          label: arrow,
          curieOrUri: `${p1} / ${p2}`,
          sparqlPattern,
          subjectClass: sC,
          predicateCurie: p2,
          objectClass: oC,
          count: minCount,
          embedText: [
            humanizeIdentifier(sC),
            humanizeIdentifier(p1),
            humanizeIdentifier(mC),
            humanizeIdentifier(p2),
            oIsMeta ? "literal value" : humanizeIdentifier(oC),
          ].join(" "),
        },
      });
    }
  }
  twoHopCandidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 120)
    .forEach((c) => pushDoc(c.doc));

  // 3. Classes
  for (const cls of schema.classes) {
    const predsText = cls.predicates
      .slice(0, 6)
      .map((p) => humanizeIdentifier(p.curie))
      .join(" ");
    const sampleText = cls.sampleTriples
      .slice(0, 3)
      .map((t) => `${humanizeIdentifier(t.p)} ${t.o.slice(0, 60)}`)
      .join(" ");
    pushDoc({
      id: `class:${cls.curie}`,
      kind: "class",
      label: cls.curie,
      curieOrUri: cls.curie,
      subjectClass: cls.curie,
      count: cls.count,
      embedText: `class ${cls.curie} ${humanizeIdentifier(cls.curie)} ${predsText} ${sampleText}`,
    });
  }

  // 4. Predicates
  for (const pred of schema.predicates) {
    const samplesText = pred.sampleValues.slice(0, 3).join(" ");
    pushDoc({
      id: `pred:${pred.curie}`,
      kind: "predicate",
      label: pred.curie,
      curieOrUri: pred.curie,
      predicateCurie: pred.curie,
      count: pred.count,
      embedText: `predicate property ${pred.curie} ${humanizeIdentifier(pred.curie)} ${samplesText}`,
    });
  }

  // 5. Controlled Vocabulary entries
  for (const entry of schema.vocabulary ?? []) {
    pushDoc({
      id: `vocab:${entry.uri}`,
      kind: "vocab",
      label: entry.label,
      curieOrUri: entry.uri,
      subjectClass: entry.classCurie,
      embedText: `${entry.label} ${humanizeIdentifier(entry.label)} ${humanizeIdentifier(entry.uri)} ${humanizeIdentifier(entry.classCurie)}`,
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

// Per-schema in-memory sparse + optional dense vector index cache
interface CachedIndex {
  schemaKey: string;
  docs: GraphVectorDoc[];
  sparseVecs: Map<string, number>[];
}

const sparseIndexCache = new Map<string, CachedIndex>();

function getOrBuildIndex(schema: SchemaContext): CachedIndex {
  const schemaKey = `${schema.title}|${schema.tripleCount}|${schema.classes.length}|${schema.predicates.length}|${schema.classLinks?.length ?? 0}|${schema.vocabulary?.length ?? 0}`;
  const cached = sparseIndexCache.get(schemaKey);
  if (cached) return cached;

  if (sparseIndexCache.size > 4) {
    sparseIndexCache.clear();
  }
  const docs = buildGraphVectorDocuments(schema);
  const sparseVecs = docs.map((d) => computeLexicalVector(d.embedText));
  const entry = { schemaKey, docs, sparseVecs };
  sparseIndexCache.set(schemaKey, entry);
  return entry;
}

/**
 * Stage 1+2: Dynamically vectorize the active `.rete` graph schema + paths,
 * break the question into phrase spans, match spans by vector cosine similarity,
 * and FIRST rewrite the question with allocated graph values & paths.
 */
export async function groundAndRewriteQuestion(params: {
  question: string;
  schema: SchemaContext;
  embedFn?: EmbedFn;
  labelHits?: EntityMatch[];
  textHits?: TextSearchHit[];
  onIndexedDocs?: (count: number) => void;
}): Promise<VectorGroundingResult> {
  const {
    question,
    schema,
    embedFn,
    labelHits = [],
    textHits = [],
    onIndexedDocs,
  } = params;
  const t0 = performance.now();

  const index = getOrBuildIndex(schema);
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
      embedText: `${hit.label} ${humanizeIdentifier(hit.subject)}`,
    });
  }
  for (const hit of textHits) {
    if (seenEntityUris.has(hit.subject)) continue;
    seenEntityUris.add(hit.subject);
    const label = hit.label || shortenWithPrefixes(hit.subject, schema.prefixes);
    entityDocs.push({
      id: `entity:${hit.subject}`,
      kind: "entity",
      label,
      curieOrUri: hit.subject,
      embedText: `${label} ${hit.types.map((t) => humanizeIdentifier(t)).join(" ")} ${humanizeIdentifier(hit.subject)}`,
    });
  }

  const allDocs = [...index.docs, ...entityDocs];
  const allSparseDocs = [
    ...index.sparseVecs,
    ...entityDocs.map((d) => computeLexicalVector(d.embedText)),
  ];
  onIndexedDocs?.(allDocs.length);

  const { spans, aggregation } = extractQuestionSpans(question);
  const spanTexts = [question, ...spans.map((s) => s.text)];
  const spanSparseVecs = spanTexts.map((t) => computeLexicalVector(t));

  // Embed graph docs + question + spans via in-browser MiniLM when available
  let denseDocVecs: Float32Array[] | null = null;
  let denseSpanVecs: Float32Array[] | null = null;
  if (embedFn) {
    try {
      const combined = await embedFn([
        ...allDocs.map((d) => d.embedText),
        ...spanTexts,
      ]);
      if (combined && combined.length === allDocs.length + spanTexts.length) {
        denseDocVecs = combined.slice(0, allDocs.length);
        denseSpanVecs = combined.slice(allDocs.length);
      }
    } catch {
      denseDocVecs = null;
      denseSpanVecs = null;
    }
  }

  const usingDense = Boolean(denseDocVecs && denseSpanVecs);
  const backend: "minilm-wasm" | "lexical-vector" = usingDense
    ? "minilm-wasm"
    : "lexical-vector";
  const method: "minilm+lexical" | "lexical-vector" = usingDense
    ? "minilm+lexical"
    : "lexical-vector";

  const scoreDocForQuery = (queryIdx: number, docIdx: number): number => {
    const lex = sparseCosine(spanSparseVecs[queryIdx], allSparseDocs[docIdx]);
    if (usingDense && denseSpanVecs && denseDocVecs) {
      const dense = denseCosine(denseSpanVecs[queryIdx], denseDocVecs[docIdx]);
      // Blend neural MiniLM semantics + exact lexical/CURIE cosine similarity
      return 0.62 * dense + 0.38 * lex;
    }
    return lex;
  };

  // Global document ranking against full question (queryIdx = 0)
  const fullScores: VectorScoredDoc[] = allDocs.map((doc, idx) => ({
    doc,
    score: scoreDocForQuery(0, idx),
  }));
  fullScores.sort((a, b) => b.score - a.score);

  const topPaths = fullScores.filter((x) => x.doc.kind === "path").slice(0, 6);
  const topClasses = fullScores.filter((x) => x.doc.kind === "class").slice(0, 6);
  const topPredicates = fullScores.filter((x) => x.doc.kind === "predicate").slice(0, 6);
  const topVocab = fullScores.filter((x) => x.doc.kind === "vocab").slice(0, 6);
  const topEntities = fullScores.filter((x) => x.doc.kind === "entity").slice(0, 5);

  // Per-span matching & greedy non-overlapping phrase replacement
  const numericPath =
    fullScores.find(
      (x) => x.doc.kind === "path" && /numericValue/i.test(x.doc.label),
    ) ??
    fullScores.find(
      (x) =>
        x.doc.kind === "path" &&
        /amount|quantity|size|value/i.test(x.doc.label),
    ) ??
    null;

  interface CandidateAlloc {
    span: QuestionSpan;
    alloc: VectorAllocation;
    priority: number;
  }
  const candidates: CandidateAlloc[] = [];

  spans.forEach((span, sIdx) => {
    const qIdx = sIdx + 1;

    if (span.aggregationCue) {
      const aggTarget = numericPath?.doc.label ?? topPaths[0]?.doc.label ?? "COUNT/ORDER";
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
      // Avoid replacing a generic 1-word category/adjective (like "observatories" or "marine")
      // with an unrelated specific instance/URI that happens to mention one word.
      if (doc.kind === "vocab" || doc.kind === "entity") {
        const labelTokCount = doc.label
          .split(/[^A-Za-z0-9]+/)
          .filter((w) => w.length >= 2).length;
        const looksLikeUrl = /^https?:\/\//i.test(doc.label);
        if (looksLikeUrl || (span.nGram === 1 && labelTokCount >= 3 && sc < 0.65)) {
          sc *= 0.65;
        } else {
          sc *= 1.05;
        }
      } else if (doc.kind === "path") {
        sc *= 1.04;
      } else if (doc.kind === "class" || doc.kind === "predicate") {
        sc *= 1.03;
      }
      if (sc > bestScore) {
        bestScore = sc;
        bestDoc = doc;
      }
    }

    const threshold = usingDense ? 0.30 : 0.22;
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
    aggregation,
    embeddingBackend: backend,
    indexedDocCount: allDocs.length,
    elapsedMs: Math.max(1, Math.round(performance.now() - t0)),
  };
}

function buildPrefixHeader(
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

const PROPERTY_FILTER_STOPWORDS = new Set([
  ...GRAMMATICAL_STOPWORDS,
  "highest",
  "lowest",
  "maximum",
  "minimum",
  "max",
  "min",
  "average",
  "mean",
  "count",
  "most",
  "least",
  "measurement",
  "measurements",
  "measured",
  "observatory",
  "observatories",
  "station",
  "stations",
  "marine",
  "value",
  "values",
  "data",
  "dataset",
  "datasets",
]);

function extractPropertyFilterTerms(grounding: VectorGroundingResult): {
  vocabUris: string[];
  specificTokens: string[];
  primaryStem: string | null;
} {
  const vocabAllocs = grounding.allocations.filter((a) => a.kind === "vocab");
  const vocabUris = Array.from(
    new Set([
      ...vocabAllocs.map((a) => a.curieOrUri),
      ...grounding.topVocab
        .filter((v) => v.score >= 0.25)
        .slice(0, 3)
        .map((v) => v.doc.curieOrUri),
    ]),
  ).filter((u) => u.startsWith("http"));

  const questionWords = grounding.originalQuestion
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((w) => w.length >= 3 && !PROPERTY_FILTER_STOPWORDS.has(w));

  const specificTokens: string[] = [];
  for (const w of questionWords) {
    if (w === "surface" || w === "surf") specificTokens.push("surf");
    else if (w === "subsurface" || w === "subsurf") specificTokens.push("subsurf");
    else if (w === "temperature" || w === "temp" || w === "warmest" || w === "coldest")
      specificTokens.push("temp");
    else if (w === "salinity" || w === "sal") specificTokens.push("sal");
    else if (w === "chlorophyll" || w === "chl") specificTokens.push("chlorophyll");
    else if (w === "oxygen" || w === "doxm") specificTokens.push("oxygen");
    else if (w === "nitrate" || w === "nitrite") specificTokens.push(w);
    else if (w === "depth") specificTokens.push("depth");
    else specificTokens.push(w);
  }

  if (vocabAllocs.length > 0 && specificTokens.length === 0) {
    for (const part of vocabAllocs[0].matchedLabel
      .toLowerCase()
      .split(/[^a-z0-9]+/)) {
      if (part.length >= 3) specificTokens.push(part);
    }
  }

  const deduped = Array.from(new Set(specificTokens));
  const stemPriority = ["temp", "sal", "chlorophyll", "oxygen", "nitrate", "nitrite", "conduc", "density"];
  const primaryStem =
    deduped.find((t) => stemPriority.includes(t)) ??
    deduped.find((t) => t !== "surf" && t !== "subsurf" && t !== "sea" && t !== "water") ??
    deduped[0] ??
    null;

  return { vocabUris, specificTokens: deduped, primaryStem };
}

function pickLabelPredicateForClass(
  classCurie: string,
  schema: SchemaContext,
  liveBridges: LiveBridgeEdge[],
): string | null {
  const fromBridge = liveBridges.find((b) => b.objectClass === classCurie);
  if (fromBridge && fromBridge.objectLabelPreds.length > 0) {
    return fromBridge.objectLabelPreds[0];
  }
  const clsEntry = schema.classes.find((c) => c.curie === classCurie);
  if (!clsEntry) return null;
  const preferred = [
    "observatoryId",
    "dcterms:title",
    "schema:name",
    "rdfs:label",
    "skos:prefLabel",
    "foaf:name",
    "dcterms:identifier",
    "dcterms:description",
  ];
  for (const cand of preferred) {
    const found = clsEntry.predicates.find(
      (p) => p.curie === cand || p.curie.endsWith(`:${cand}`),
    );
    if (found) return found.curie;
  }
  return clsEntry.predicates[0]?.curie ?? null;
}

/**
 * Stage 3: Dynamically synthesize executable read-only SPARQL query candidates
 * from vector-matched property paths, classes, predicates, vocab URIs, and
 * optional live bridge edges discovered on `.rete`.
 */
export function synthesizeSparqlCandidates(
  grounding: VectorGroundingResult,
  schema: SchemaContext,
  liveBridges: LiveBridgeEdge[] = [],
): SynthesizedSparqlCandidate[] {
  const prefixes = schema.prefixes ?? {};
  const links = schema.classLinks ?? [];
  const candidates: SynthesizedSparqlCandidate[] = [];

  const shorten = (iri: string) => shortenWithPrefixes(iri, prefixes);

  // Detect any observation/measurement structure dynamically from classLinks
  const numericEdge = links.find((l) =>
    /numericValue|amount|value$/i.test(shorten(l.predicate)),
  );
  const resultClassCurie = numericEdge ? shorten(numericEdge.subjectClass) : null;
  const numericPredCurie = numericEdge ? shorten(numericEdge.predicate) : null;

  const obsToResultEdge = resultClassCurie
    ? links.find((l) => shorten(l.objectClass) === resultClassCurie && !/storage|size|filter/i.test(shorten(l.predicate)))
    : undefined;
  const obsClassCurie = obsToResultEdge ? shorten(obsToResultEdge.subjectClass) : null;
  const hasResultPred = obsToResultEdge ? shorten(obsToResultEdge.predicate) : null;

  const obsToPropEdge = obsClassCurie
    ? links.find(
        (l) =>
          shorten(l.subjectClass) === obsClassCurie &&
          /observedProperty|variableMeasured|property/i.test(shorten(l.predicate)),
      )
    : undefined;
  const propPred = obsToPropEdge ? shorten(obsToPropEdge.predicate) : null;
  const unitEdge = resultClassCurie
    ? links.find(
        (l) =>
          shorten(l.subjectClass) === resultClassCurie &&
          /unit/i.test(shorten(l.predicate)),
      )
    : undefined;
  const unitPred = unitEdge ? shorten(unitEdge.predicate) : null;

  const obsToFoiEdge = obsClassCurie
    ? links.find(
        (l) =>
          shorten(l.subjectClass) === obsClassCurie &&
          /hasFeatureOfInterest|about|location|sample/i.test(shorten(l.predicate)),
      )
    : undefined;
  const foiPred = obsToFoiEdge ? shorten(obsToFoiEdge.predicate) : null;
  const foiClassCurie = obsToFoiEdge ? shorten(obsToFoiEdge.objectClass) : null;

  const isMeasurementQuestion =
    Boolean(obsClassCurie && hasResultPred && numericPredCurie) &&
    (grounding.topPaths.some((p) =>
      /numericValue|observedProperty|hasResult|Observation/i.test(p.doc.label),
    ) ||
      grounding.topClasses.some((c) => /Observation|QuantityValue|Result/i.test(c.doc.curieOrUri)) ||
      grounding.topPredicates.some((p) =>
        /numericValue|observedProperty|hasResult/i.test(p.doc.curieOrUri),
      ) ||
      grounding.topVocab.some((v) => v.score >= 0.24 && /PropertyValue|ObservableProperty|Concept/i.test(v.doc.subjectClass ?? "")) ||
      grounding.aggregation === "max" ||
      grounding.aggregation === "min" ||
      grounding.aggregation === "avg");

  // --------------------------------------------------------------------------
  // STRATEGY A: Dynamic Quantitative Observation / Measurement Synthesis
  // --------------------------------------------------------------------------
  if (isMeasurementQuestion && obsClassCurie && hasResultPred && numericPredCurie) {
    const { vocabUris, specificTokens, primaryStem } =
      extractPropertyFilterTerms(grounding);

    // Dynamically construct multi-hop link from Sample/FeatureOfInterest to Observatory/Site
    const groupClauses: string[] = [];
    let groupSelectVars = "";
    let groupByVars = "";
    let groupSortVar = "?sample";

    if (foiPred && foiClassCurie) {
      // Look for 1-hop classLink from foiClass (e.g. sosa:Sample -> sosa:Sampling)
      const foiOut = links.find(
        (l) =>
          shorten(l.subjectClass) === foiClassCurie &&
          !l.objectClass.startsWith("(") &&
          /isResultOf|Sampling|Location|Observatory|Dataset|Event/i.test(
            `${shorten(l.predicate)} ${shorten(l.objectClass)}`,
          ),
      );

      if (foiOut) {
        const midPred = shorten(foiOut.predicate);
        const midClass = shorten(foiOut.objectClass);
        const bridge = liveBridges.find((b) => b.subjectClass === midClass);

        if (bridge) {
          const idPred = bridge.objectLabelPreds[0];
          const countryPred = bridge.objectLabelPreds.find((p) =>
            /country|region|location|name|title|label/i.test(p) && p !== idPred,
          );
          groupClauses.push(
            `OPTIONAL {`,
            `  ?sample ${midPred} ?midEvent .`,
            `  ?midEvent ${bridge.predicateCurie} ?entity .`,
            ...(idPred ? [`  OPTIONAL { ?entity ${idPred} ?entityId }`] : []),
            ...(countryPred ? [`  OPTIONAL { ?entity ${countryPred} ?region }`] : []),
            `}`,
            `BIND(COALESCE(?entityId, STR(?entity), STR(?sample)) AS ?site)`,
          );
          groupSelectVars = countryPred ? "?site ?region" : "?site";
          groupByVars = countryPred ? "?site ?region" : "?site";
          groupSortVar = "?site";
        } else {
          const midLabelPred = pickLabelPredicateForClass(midClass, schema, liveBridges);
          groupClauses.push(
            `OPTIONAL {`,
            `  ?sample ${midPred} ?midEvent .`,
            ...(midLabelPred ? [`  OPTIONAL { ?midEvent ${midLabelPred} ?siteLabel }`] : []),
            `}`,
            `BIND(COALESCE(?siteLabel, STR(?sample)) AS ?site)`,
          );
          groupSelectVars = "?site";
          groupByVars = "?site";
          groupSortVar = "?site";
        }
      } else {
        const sampleLabelPred = pickLabelPredicateForClass(
          foiClassCurie,
          schema,
          liveBridges,
        );
        if (sampleLabelPred) {
          groupClauses.push(
            `OPTIONAL { ?sample ${sampleLabelPred} ?siteLabel }`,
            `BIND(COALESCE(?siteLabel, STR(?sample)) AS ?site)`,
          );
          groupSelectVars = "?site";
          groupByVars = "?site";
          groupSortVar = "?site";
        } else {
          groupSelectVars = "?sample";
          groupByVars = "?sample";
        }
      }
    }

    const propTriples = propPred
      ? [
          `  ?obs ${propPred} ?prop .`,
          ...(prefixes.rdfs ? [`  OPTIONAL { ?prop rdfs:label ?propLabel }`] : []),
          ...(prefixes.schema ? [`  OPTIONAL { ?prop schema:name ?propName }`] : []),
          ...(prefixes.dcterms ? [`  OPTIONAL { ?prop dcterms:identifier ?propId }`] : []),
          `  BIND(COALESCE(?propLabel, ?propName, STR(?propId), STR(?prop)) AS ?property)`,
        ]
      : [];

    const corePatterns = [
      `  ?obs a ${obsClassCurie} ;`,
      `       ${hasResultPred} ?res .`,
      `  ?res ${numericPredCurie} ?val .`,
      ...(foiPred ? [`  ?obs ${foiPred} ?sample .`] : []),
      ...(unitPred ? [`  OPTIONAL { ?res ${unitPred} ?unit }`] : []),
      ...propTriples,
      ...groupClauses.map((l) => `  ${l}`),
    ];

    const buildFilterExprs = (): string[] => {
      const filters: string[] = [];
      if (propPred && (specificTokens.length > 0 || vocabUris.length > 0)) {
        const uriConds = vocabUris.flatMap((u) => [
          `?prop = <${u}>`,
          ...(prefixes.dcterms ? [`?propId = <${u}>`] : []),
        ]);
        const strictToks = specificTokens.slice(0, 2);
        const strictLabelExpr =
          strictToks.length > 0
            ? strictToks
                .map((t) => `CONTAINS(LCASE(STR(?property)), "${t}")`)
                .join(" && ")
            : "";
        const combinedSpecific = [...uriConds, ...(strictLabelExpr ? [`(${strictLabelExpr})`] : [])].join(" || ");
        if (combinedSpecific) {
          filters.push(`FILTER(${combinedSpecific})`);
        }
      }
      if (propPred && primaryStem) {
        filters.push(`FILTER(CONTAINS(LCASE(STR(?property)), "${primaryStem}"))`);
      }
      if (propPred && primaryStem && grounding.aggregation) {
        filters.push(""); // also provide unfiltered aggregation over numeric measurements as safety net
      }
      return Array.from(new Set(filters));
    };

    const filterVariants = buildFilterExprs();
    const variantsToBuild = filterVariants.length > 0 ? filterVariants : [""];

    variantsToBuild.forEach((filterClause, idx) => {
      const bodyLines = [...corePatterns, ...(filterClause ? [`  ${filterClause}`] : [])];
      let sparqlBody = "";
      if (grounding.aggregation === "max") {
        sparqlBody = `SELECT ${groupSelectVars || "?property"} (MAX(xsd:double(?val)) AS ?maxValue) (COUNT(?obs) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupByVars || "?property"} ORDER BY DESC(?maxValue) LIMIT 25`;
      } else if (grounding.aggregation === "min") {
        sparqlBody = `SELECT ${groupSelectVars || "?property"} (MIN(xsd:double(?val)) AS ?minValue) (COUNT(?obs) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupByVars || "?property"} ORDER BY ASC(?minValue) LIMIT 25`;
      } else if (grounding.aggregation === "avg") {
        sparqlBody = `SELECT ${groupSelectVars || "?property"} (AVG(xsd:double(?val)) AS ?avgValue) (COUNT(?obs) AS ?readings) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupByVars || "?property"} ORDER BY DESC(?avgValue) LIMIT 25`;
      } else if (grounding.aggregation === "count") {
        sparqlBody = `SELECT ${groupSelectVars || "?property"} (COUNT(?obs) AS ?measurements) WHERE {\n${bodyLines.join("\n")}\n} GROUP BY ${groupByVars || "?property"} ORDER BY DESC(?measurements) LIMIT 25`;
      } else {
        sparqlBody = `SELECT ${groupSortVar} ${groupSelectVars.includes("?region") ? "?region " : ""}?property (xsd:double(?val) AS ?value) ${unitPred ? "?unit " : ""}WHERE {\n${bodyLines.join("\n")}\n} ORDER BY DESC(?value) LIMIT 30`;
      }

      candidates.push({
        strategy: idx === 0 ? "vector-measurement-exact" : "vector-measurement-broad",
        description:
          idx === 0
            ? `Dynamic vector-path numeric query over ${obsClassCurie} -> ${numericPredCurie}${groupByVars ? ` grouped by ${groupSortVar}` : ""}`
            : `Broadened stem numeric query ("${primaryStem ?? "all numeric"}") over ${obsClassCurie}`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    });
  }

  // --------------------------------------------------------------------------
  // STRATEGY B: Count / Group-By over Vector-Matched Class + Predicate
  // --------------------------------------------------------------------------
  const bestClass = grounding.topClasses[0]?.doc.curieOrUri;
  const bestPredForCount =
    grounding.allocations.find((a) => a.kind === "predicate")?.curieOrUri ??
    grounding.topPredicates.find((p) => {
      const cls = schema.classes.find((c) => c.curie === bestClass);
      return cls?.predicates.some((cp) => cp.curie === p.doc.curieOrUri);
    })?.doc.curieOrUri ??
    grounding.topPredicates[0]?.doc.curieOrUri;

  if (grounding.aggregation === "count" && bestPredForCount) {
    // Prefer the highest-count class link that uses this predicate
    const predLinks = links
      .filter((l) => shorten(l.predicate) === bestPredForCount)
      .sort((a, b) => b.count - a.count);
    const highestLinkClass = predLinks[0]
      ? shorten(predLinks[0].subjectClass)
      : undefined;
    const matchedOwnerClass = grounding.topClasses.find((tc) =>
      schema.classes
        .find((c) => c.curie === tc.doc.curieOrUri)
        ?.predicates.some((p) => p.curie === bestPredForCount),
    )?.doc.curieOrUri;
    const subjectClass = highestLinkClass ?? matchedOwnerClass ?? bestClass;

    const patternLines = subjectClass
      ? [`  ?item a ${subjectClass} ;`, `        ${bestPredForCount} ?category .`]
      : [`  ?item ${bestPredForCount} ?category .`];

    const sparqlBody = `SELECT ?category (COUNT(?item) AS ?count) WHERE {\n${patternLines.join("\n")}\n} GROUP BY ?category ORDER BY DESC(?count) LIMIT 25`;
    candidates.push({
      strategy: "vector-count-groupby",
      description: `Dynamic COUNT/GROUP BY on ${subjectClass ?? "items"} by ${bestPredForCount}`,
      sparql: buildPrefixHeader(sparqlBody, prefixes),
    });
  }

  // --------------------------------------------------------------------------
  // STRATEGY C: Dynamic Multi-Hop Path / Class + Predicate Projection
  // --------------------------------------------------------------------------
  const topPathDoc = grounding.topPaths[0]?.doc;
  const pathSubjectClass = topPathDoc?.subjectClass ?? bestClass;
  if (pathSubjectClass && !pathSubjectClass.startsWith("(")) {
    const clsEntry = schema.classes.find((c) => c.curie === pathSubjectClass);
    const matchedPreds = Array.from(
      new Set(
        [
          ...grounding.allocations
            .filter((a) => a.kind === "predicate")
            .map((a) => a.curieOrUri),
          ...(topPathDoc?.predicateCurie ? [topPathDoc.predicateCurie] : []),
          ...grounding.topPredicates.slice(0, 2).map((p) => p.doc.curieOrUri),
        ].filter((p) =>
          clsEntry ? clsEntry.predicates.some((cp) => cp.curie === p) : true,
        ),
      ),
    ).slice(0, 3);

    const labelPred = pickLabelPredicateForClass(
      pathSubjectClass,
      schema,
      liveBridges,
    );

    const lines: string[] = [`  ?item a ${pathSubjectClass} .`];
    const vars: string[] = ["?item"];
    if (labelPred && !matchedPreds.includes(labelPred)) {
      lines.push(`  OPTIONAL { ?item ${labelPred} ?label }`);
      vars.push("?label");
    }
    matchedPreds.forEach((p, idx) => {
      const vName = `?v${idx + 1}`;
      lines.push(idx === 0 ? `  ?item ${p} ${vName} .` : `  OPTIONAL { ?item ${p} ${vName} }`);
      vars.push(vName);
    });

    if (matchedPreds.length > 0 || labelPred) {
      const sparqlBody = `SELECT DISTINCT ${vars.join(" ")} WHERE {\n${lines.join("\n")}\n} LIMIT 30`;
      candidates.push({
        strategy: "vector-class-path-projection",
        description: `Dynamic vector projection over ${pathSubjectClass} (${matchedPreds.join(", ") || labelPred})`,
        sparql: buildPrefixHeader(sparqlBody, prefixes),
      });
    }
  }

  // --------------------------------------------------------------------------
  // STRATEGY D: Bound-Concept / Entity Vector Fallback
  // --------------------------------------------------------------------------
  const boundUris = Array.from(
    new Set([
      ...grounding.topEntities.map((e) => e.doc.curieOrUri),
      ...grounding.topVocab.slice(0, 4).map((v) => v.doc.curieOrUri),
    ]),
  ).filter((u) => u.startsWith("http"));

  if (boundUris.length > 0) {
    candidates.push({
      strategy: "vector-bound-concepts",
      description: `Linked resources connected to vector-matched concept(s)`,
      sparql: buildMultiEntityConnectionSparql(boundUris, prefixes),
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
