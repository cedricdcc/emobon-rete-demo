import { A2UI_CATALOG_SYSTEM_PROMPT } from "@/a2ui/catalogPrompt";
import { buildFollowUpA2UISurface } from "@/a2ui/followUpSurface";
import { parseA2UIPayload, reduceA2UIMessages } from "@/a2ui/protocol";
import {
  buildSmartA2UISurface,
  type SmartFollowUpOption,
} from "@/a2ui/smartSurface";
import type { A2UIMessage } from "@/a2ui/types";
import { retrieveFewShotExamples } from "@/data/fewShotExamples";
import {
  buildTemplateSparql,
  GUIDED_ROUTER_SYSTEM_PROMPT,
  parseGuidedIntent,
} from "@/data/queryTemplates";
import {
  executeGraphTool,
  findPropertyPaths,
  lintSparqlAgainstSchema,
  searchSchema,
  searchVocabulary,
  TOOL_DECLARATIONS_PROMPT,
  type PropertyPathMatch,
  type SchemaSearchResult,
  type VocabularySearchHit,
} from "@/lib/graphTools";
import {
  buildMultiEntityConnectionSparql,
  buildRelaxedSparql,
} from "@/lib/schemaTools";
import { getEmbedClient } from "@/lib/embedClient";
import {
  groundAndRewriteQuestion,
  shortenWithPrefixes,
  synthesizeSparqlCandidates,
  type LiveBridgeEdge,
  type VectorGroundingResult,
} from "@/lib/vectorGrounding";
import type { ReteWorkerClient } from "@/lib/reteClient";
import { shortenIri } from "@/lib/utils";
import type {
  EntityInspection,
  EntityMatch,
  QueryExecutionResult,
  SchemaContext,
  TextSearchHit,
} from "@/types/rdf";
import { callLLMWithMeta, type ChatMessage, type LLMConfig } from "./llm";

export interface AgentTraceStep {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "warning" | "error" | "skipped";
  durationMs?: number;
  summary?: string;
  detail?: string;
  streamText?: string;
  metrics?: {
    tokenCount?: number;
    ttftMs?: number | null;
    tokensPerSec?: number | null;
    truncated?: boolean;
    rangeReqs?: number;
    rangeBytes?: number;
  };
  promptMessages?: ChatMessage[];
  rawOutput?: string;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "which",
  "where",
  "when",
  "who",
  "how",
  "many",
  "much",
  "are",
  "was",
  "were",
  "have",
  "has",
  "list",
  "show",
  "find",
  "get",
  "all",
  "give",
  "about",
  "could",
  "used",
  "marine",
  "observatory",
  "observatories",
  "station",
  "stations",
  "measurement",
  "measurements",
  "measured",
  "highest",
  "lowest",
  "most",
  "least",
  "average",
  "count",
  "total",
  "number",
  "temperature",
  "water",
  "data",
  "metadata",
  "catalogue",
  "catalog",
  "results",
  "analysis",
  "sensor",
  "values",
  "value",
  "datasets",
  "dataset",
  "files",
  "file",
  "emobon",
  "emo-bon",
  "crates",
  "crate",
]);

export function extractCandidateEntityTerms(question: string): string[] {
  const tokens = question
    .split(/[^A-Za-z0-9_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t.toLowerCase()));

  tokens.sort((a, b) => {
    const aUpper = /[A-Z0-9-]/.test(a) ? 1 : 0;
    const bUpper = /[A-Z0-9-]/.test(b) ? 1 : 0;
    return bUpper - aUpper;
  });

  return Array.from(new Set(tokens)).slice(0, 5);
}

export function extractSparqlCandidate(raw: string): string {
  let cleaned = raw.trim();
  const closedFence = cleaned.match(/```(?:sparql|sql)?\s*\n?([\s\S]*?)\n?```/i);
  if (closedFence) {
    cleaned = closedFence[1].trim();
  } else {
    cleaned = cleaned
      .replace(/^```(?:sparql|sql)?\s*\n?/i, "")
      .replace(/\n?```$/i, "")
      .trim();
  }

  const lines = cleaned.split(/\r?\n/);
  const startIdx = lines.findIndex((l) =>
    /^\s*(PREFIX|BASE|SELECT|ASK|CONSTRUCT|DESCRIBE)\b/i.test(l),
  );
  if (startIdx > 0) {
    cleaned = lines.slice(startIdx).join("\n").trim();
  }

  return cleaned;
}

export function ensureMissingPrefixes(
  sparql: string,
  prefixes: Record<string, string>,
): { sparql: string; added: string[] } {
  const declared = new Set<string>();
  for (const m of sparql.matchAll(/^\s*PREFIX\s+([A-Za-z0-9_-]*)\s*:/gim)) {
    declared.add(m[1]);
  }

  const bodyOnly = sparql.replace(
    /^\s*PREFIX\s+[A-Za-z0-9_-]*\s*:\s*<[^>]+>\s*/gim,
    "",
  );
  const needed: string[] = [];

  for (const [pfx, ns] of Object.entries(prefixes)) {
    if (declared.has(pfx)) continue;
    const re = new RegExp(`(?:^|[^A-Za-z0-9_:<])${pfx}:[A-Za-z0-9_-]+`);
    if (re.test(bodyOnly)) {
      needed.push(`PREFIX ${pfx}: <${ns}>`);
      declared.add(pfx);
    }
  }

  if (needed.length === 0) return { sparql, added: [] };
  return {
    sparql: `${needed.join("\n")}\n${sparql}`,
    added: needed,
  };
}

export function validateReadOnlySparql(raw: string): string {
  const cleaned = extractSparqlCandidate(raw);
  const withoutComments = cleaned
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n")
    .trim();

  const forbidden = /\b(INSERT|DELETE|LOAD|CLEAR|CREATE|DROP|COPY|MOVE|ADD)\b/i;
  if (forbidden.test(withoutComments)) {
    throw new Error("Generated SPARQL contains disallowed write/update keywords.");
  }

  if (!/\b(SELECT|ASK|CONSTRUCT|DESCRIBE)\b/i.test(withoutComments)) {
    throw new Error(
      "Generated output does not contain a valid SPARQL SELECT/ASK/CONSTRUCT query.",
    );
  }

  return cleaned;
}

function diagnoseEmptyOrFailedQuery(
  sparql: string,
  schema: SchemaContext,
  result?: QueryExecutionResult,
  errorMsg?: string,
): string {
  const hints: string[] = [];
  if (errorMsg) hints.push(`Execution error: ${errorMsg}`);

  if (result && result.warnings.length > 0) {
    hints.push(
      `Engine warnings: ${result.warnings.map((w) => w.message).join("; ")}`,
    );
  }

  const lintIssues = lintSparqlAgainstSchema(sparql, schema);
  for (const issue of lintIssues) {
    hints.push(
      `Unknown term "${issue.term}" does not exist in this graph.${
        issue.suggestions.length > 0
          ? ` Closest verified terms: ${issue.suggestions.join(", ")}.`
          : ""
      }`,
    );
  }

  if (result && result.rows.length === 0 && hints.length === 0) {
    hints.push(
      'Query returned 0 rows. Use OPTIONAL for optional fields, CONTAINS(LCASE(STR(?x)), "term") for text matching, and stick strictly to the discovered property paths.',
    );
  }

  return hints.join("\n");
}

function parseClarifyOrUnanswerable(
  raw: string,
): { reason: string; options: string[] } | null {
  const clarifyMatch = raw.match(/^CLARIFY:\s*(.+)$/im);
  if (clarifyMatch) {
    const parts = clarifyMatch[1]
      .split("|")
      .map((p) => p.trim())
      .filter(Boolean);
    return {
      reason:
        parts[0] ||
        "The exact metric requested is outside the metadata graph, but related concepts are available.",
      options: parts.slice(1, 5),
    };
  }
  const unansMatch = raw.match(/^UNANSWERABLE:\s*(.+)$/im);
  if (unansMatch) {
    return {
      reason: unansMatch[1].trim(),
      options: [],
    };
  }
  return null;
}

async function executeClosestConceptFallback(params: {
  vocabHits: VocabularySearchHit[];
  schema: SchemaContext;
  reteClient: ReteWorkerClient;
  unionDefault: boolean;
  reason: boolean;
  upsertStep: (step: AgentTraceStep) => void;
  onSparql?: (sparql: string) => void;
}): Promise<{ sparql: string; result: QueryExecutionResult } | null> {
  const {
    vocabHits,
    schema,
    reteClient,
    unionDefault,
    reason,
    upsertStep,
    onSparql,
  } = params;
  if (vocabHits.length === 0) return null;

  const propHits = vocabHits.filter(
    (v) => v.entry.classCurie === "schema:PropertyValue",
  );
  const chosenHits = (propHits.length > 0 ? propHits : vocabHits).slice(0, 4);
  const uris = chosenHits.map((v) => v.entry.uri);
  const fallbackSparql = buildMultiEntityConnectionSparql(uris, schema.prefixes);

  try {
    const fallbackRes = await reteClient.query(fallbackSparql, {
      unionDefault,
      reason,
    });
    if (fallbackRes.rows.length > 0) {
      onSparql?.(fallbackSparql);
      upsertStep({
        id: "closest-exec",
        label: "Auto Closest-Match SPARQL",
        status: "done",
        durationMs: fallbackRes.elapsedMs,
        summary: `Queried ${chosenHits.map((h) => h.entry.label).join(", ")} -> ${fallbackRes.rows.length} linked record(s)`,
        streamText: fallbackSparql,
        metrics: fallbackRes.deltaStats
          ? {
              rangeReqs: fallbackRes.deltaStats.requests,
              rangeBytes: fallbackRes.deltaStats.bytes,
            }
          : undefined,
      });
      return { sparql: fallbackSparql, result: fallbackRes };
    }
  } catch {
    // ignore fallback failure
  }
  return null;
}

function buildGraphRagPrompt(params: {
  question: string;
  vectorGrounding?: VectorGroundingResult;
  schema: SchemaContext;
  schemaSearch: SchemaSearchResult;
  paths: PropertyPathMatch[];
  vocabHits: VocabularySearchHit[];
  labelHits: EntityMatch[];
  textHits: TextSearchHit[];
  inspection: EntityInspection | null;
}): string {
  const {
    question,
    vectorGrounding,
    schema,
    schemaSearch,
    paths,
    vocabHits,
    labelHits,
    textHits,
    inspection,
  } = params;

  // Include only prefixes needed by discovered terms + core prefixes
  const usedPrefixNames = new Set<string>(["rdf", "rdfs", "xsd"]);
  const collectPrefix = (curie: string) => {
    const idx = curie.indexOf(":");
    if (idx > 0) usedPrefixNames.add(curie.slice(0, idx));
  };
  schemaSearch.classes.forEach((c) => collectPrefix(c.curie));
  schemaSearch.predicates.forEach((p) => collectPrefix(p.curie));
  paths.forEach((p) => {
    for (const m of p.sparqlPattern.matchAll(/\b([a-z][a-z0-9_-]*):/g)) {
      usedPrefixNames.add(m[1]);
    }
  });

  const prefixLines = Object.entries(schema.prefixes)
    .filter(([p]) => usedPrefixNames.has(p))
    .map(([p, ns]) => `PREFIX ${p}: <${ns}>`)
    .join("\n");

  const classLines = schemaSearch.classes
    .slice(0, 4)
    .map((c) => `- ${c.curie} (${c.count}): predicates=[${c.topPredicates.slice(0, 4).join(", ")}]`)
    .join("\n");

  const compactSample = (raw: string): string => {
    const clean = raw.replace(/\s+/g, " ").trim();
    const shortened = shortenIri(clean, schema.prefixes);
    return shortened.length > 42 ? `${shortened.slice(0, 39)}...` : shortened;
  };

  const predLines = schemaSearch.predicates
    .slice(0, 6)
    .map(
      (p) =>
        `- ${p.curie} (${p.count})${p.sampleValues.length > 0 ? `: ex=${compactSample(p.sampleValues[0])}` : ""}`,
    )
    .join("\n");

  const pathLines = paths
    .slice(0, 3)
    .map((p) => `- ${p.arrowPath}\n  SPARQL: ${p.sparqlPattern}`)
    .join("\n");

  const entityLines = [
    ...vocabHits.map(
      (v) =>
        `- [vocab ${v.entry.classCurie}] "${v.entry.label}" => <${v.entry.uri}>`,
    ),
    ...labelHits.map((m) => `- [label] "${m.label}" => <${m.subject}>`),
    ...textHits.map(
      (t) =>
        `- [text] <${t.subject}>${t.label ? ` "${t.label}"` : ""}${t.types.length ? ` (${t.types.map((tp) => shortenIri(tp, schema.prefixes)).join(", ")})` : ""}`,
    ),
  ].slice(0, 4);

  const inspectionLines = inspection
    ? [
        `SAMPLE INSTANCE <${inspection.uri}> (${inspection.types.map((t) => shortenIri(t, schema.prefixes)).join(", ")}):`,
        ...inspection.outgoing.slice(0, 5).map(
          (o) =>
            `  ${shortenIri(o.p, schema.prefixes)} -> ${o.oKind === "iri" ? shortenIri(o.o, schema.prefixes) : JSON.stringify(o.o.slice(0, 50))}`,
        ),
      ]
    : [];

  const fewShots = retrieveFewShotExamples(question, schema, 1);

  const vectorRewriteLines = vectorGrounding
    ? [
        ...(vectorGrounding.rewrittenQuestion !== question
          ? [`VECTOR-REWRITTEN QUESTION: ${vectorGrounding.rewrittenQuestion}`]
          : []),
        ...(vectorGrounding.endgoalClasses.length > 0
          ? [
              `ENDGOAL CLASSES: ${vectorGrounding.endgoalClasses
                .slice(0, 3)
                .map((c) => `${c.doc.curieOrUri} (${c.score.toFixed(2)})`)
                .join(", ")}`,
            ]
          : []),
        ...(vectorGrounding.intermediaryClasses.length > 0
          ? [
              `INTERMEDIARY BRIDGE CLASSES: ${vectorGrounding.intermediaryClasses
                .slice(0, 4)
                .map((c) => c.doc.curieOrUri)
                .join(", ")}`,
            ]
          : []),
        ...(vectorGrounding.plannedPaths.length > 0
          ? [
              "PLANNED MULTI-HOP PATHS:",
              ...vectorGrounding.plannedPaths
                .slice(0, 2)
                .map((p) => `- ${p.label}\n  ${p.sparqlTriples.join(" ")}`),
            ]
          : []),
        ...vectorGrounding.allocations
          .slice(0, 4)
          .map(
            (a) =>
              `- "${a.originalPhrase}" -> ${a.curieOrUri} (${a.kind}, cos=${a.score.toFixed(2)})`,
          ),
      ]
    : [];

  const fullContext = [
    `Dataset: ${schema.title} (${schema.tripleCount} triples)`,
    ...(vectorRewriteLines.length > 0 ? ["", ...vectorRewriteLines] : []),
    "",
    "PREFIXES:",
    prefixLines,
    "",
    "DISCOVERED RELEVANT CLASSES:",
    classLines || "(none matched)",
    "",
    "DISCOVERED RELEVANT PREDICATES:",
    predLines || "(none matched)",
    ...(pathLines ? ["", "VERIFIED PROPERTY PATHS:", pathLines] : []),
    ...(entityLines.length > 0 ? ["", "MATCHED ENTITIES:", ...entityLines] : []),
    ...(inspectionLines.length > 0 ? ["", ...inspectionLines] : []),
    ...(fewShots.length > 0
      ? ["", `SIMILAR VERIFIED QUERY (${fewShots[0].question}):`, fewShots[0].sparql]
      : []),
  ].join("\n");

  if (fullContext.length <= 2600) {
    return fullContext;
  }
  const sliced = fullContext.slice(0, 2600);
  const lastNl = sliced.lastIndexOf("\n");
  return lastNl > 1800 ? sliced.slice(0, lastNl) : sliced;
}

const GRAPHRAG_SPARQL_SYSTEM_PROMPT = `You are a SPARQL 1.1 query generator.
Using ONLY the discovered classes, predicates, verified property paths, and sample entity below, write ONE read-only SPARQL query answering the user's question.

RULES:
1. Use ONLY predicates and classes shown in the discovered schema context — never invent predicates.
2. Copy the verified SPARQL property paths when joining classes.
3. If the exact requested metric or class does not exist in the discovered schema OR the question is ambiguous across multiple discovered concepts, output ONLY one line:
CLARIFY: <brief explanation> | <follow-up option 1> | <follow-up option 2> | <follow-up option 3>
(or UNANSWERABLE: <brief explanation>)
4. Include explicit PREFIX lines and LIMIT 50 (unless aggregated).
5. Output ONLY the SPARQL query (or the single CLARIFY/UNANSWERABLE line). Never repeat lines.`;

export interface NLQueryOutcome {
  question: string;
  sparql: string;
  retried: boolean;
  result: QueryExecutionResult;
  a2uiMessages: A2UIMessage[];
  usedFallbackUI: boolean;
  unanswerableReason?: string;
  trace: AgentTraceStep[];
  vectorGrounding?: VectorGroundingResult;
  liveBridges?: LiveBridgeEdge[];
}

export async function groundQuestionForDiscovery(params: {
  question: string;
  schema: SchemaContext;
  reteClient?: ReteWorkerClient | null;
  config?: LLMConfig;
}): Promise<{ grounding: VectorGroundingResult; liveBridges: LiveBridgeEdge[] }> {
  const { question, schema, reteClient, config } = params;
  const candidateTerms = extractCandidateEntityTerms(question);
  let preLabelHits: EntityMatch[] = [];
  let preTextHits: TextSearchHit[] = [];
  if (reteClient && candidateTerms.length > 0) {
    try {
      preLabelHits = await reteClient.prefixSearch(candidateTerms, 4);
    } catch {
      preLabelHits = [];
    }
    try {
      preTextHits = await reteClient.textSearch(candidateTerms, 4);
    } catch {
      preTextHits = [];
    }
  }
  const embedClient = getEmbedClient();
  const activeEmbedModel =
    config?.provider === "vector" && config.model.trim()
      ? config.model.trim()
      : undefined;
  const grounding = await groundAndRewriteQuestion({
    question,
    schema,
    embedFn: (texts, opts) =>
      embedClient.embedTexts(texts, activeEmbedModel, opts),
    labelHits: preLabelHits,
    textHits: preTextHits,
    onIndexedDocs: (count) => embedClient.setIndexedDocs(count),
  });
  return { grounding, liveBridges: [] };
}

export async function generateA2UIForResults(
  config: LLMConfig,
  question: string,
  sparql: string,
  result: QueryExecutionResult,
  prefixes?: Record<string, string>,
): Promise<{
  messages: A2UIMessage[];
  usedFallbackUI: boolean;
  layoutLabel: string;
}> {
  if (config.provider === "vector" || config.provider === "webgpu") {
    const smart = buildSmartA2UISurface({ question, sparql, result, prefixes });
    return {
      messages: smart.messages,
      usedFallbackUI: false,
      layoutLabel: smart.layoutLabel,
    };
  }

  const sampleRows = result.rows.slice(0, 30).map((row) => {
    const compact: Record<string, string> = {};
    for (const v of result.vars) {
      const term = row[v];
      compact[v] = term ? term.value.slice(0, 180) : "";
    }
    return compact;
  });

  const userPayload = JSON.stringify(
    {
      question,
      sparql,
      resultType: result.resultType,
      totalRowsReturned: result.rows.length,
      vars: result.vars,
      booleanResult: result.booleanResult,
      rows: sampleRows,
    },
    null,
    2,
  );

  try {
    const res = await callLLMWithMeta(
      config,
      [
        { role: "system", content: A2UI_CATALOG_SYSTEM_PROMPT },
        { role: "user", content: userPayload },
      ],
      { temperature: 0.1, maxTokens: 2800 },
    );
    const parsed = parseA2UIPayload(res.text);
    const reduced = reduceA2UIMessages(parsed);
    if (reduced && reduced.rootId && reduced.components.size > 0) {
      return {
        messages: parsed,
        usedFallbackUI: false,
        layoutLabel: "LLM-Authored A2UI v0.9",
      };
    }
  } catch {
    // Fall back deterministically below
  }

  const smart = buildSmartA2UISurface({ question, sparql, result, prefixes });
  return {
    messages: smart.messages,
    usedFallbackUI: true,
    layoutLabel: smart.layoutLabel,
  };
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```$/i, "")
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function discoverLiveBridges(params: {
  grounding: VectorGroundingResult;
  schema: SchemaContext;
  reteClient: ReteWorkerClient;
  unionDefault: boolean;
  reason: boolean;
}): Promise<LiveBridgeEdge[]> {
  const { grounding, schema, reteClient, unionDefault, reason } = params;
  const links = schema.classLinks ?? [];
  const shorten = (iri: string) => shortenWithPrefixes(iri, schema.prefixes);

  // Identify grounded classes (intermediaries, anchors, endgoals) that may have undiscovered object links
  const candidateMidClasses = new Set<string>();
  const linkSubjectSet = new Set(
    links.filter((l) => !l.objectClass.startsWith("(")).map((l) => shorten(l.subjectClass)),
  );
  for (const c of [
    ...grounding.intermediaryClasses.slice(0, 2),
    ...grounding.anchorClasses.slice(0, 2),
    ...grounding.endgoalClasses.slice(0, 2),
  ]) {
    if (!linkSubjectSet.has(c.doc.curieOrUri)) {
      candidateMidClasses.add(c.doc.curieOrUri);
    }
  }
  for (const p of grounding.topPaths.slice(0, 2)) {
    if (p.doc.objectClass && !p.doc.objectClass.startsWith("(") && !linkSubjectSet.has(p.doc.objectClass)) {
      candidateMidClasses.add(p.doc.objectClass);
    }
  }

  const bridges: LiveBridgeEdge[] = [];
  const seenPairs = new Set<string>();

  for (const midClassCurie of Array.from(candidateMidClasses).slice(0, 2)) {
    const classEntry = schema.classes.find((c) => c.curie === midClassCurie);
    const midClassIri = classEntry?.iri;
    if (!midClassIri) continue;

    try {
      const sampleRes = await reteClient.query(
        `SELECT ?s WHERE { ?s a <${midClassIri}> } LIMIT 2`,
        { unionDefault, reason },
      );
      const sampleUri = sampleRes.rows[0]?.s?.value;
      if (!sampleUri || !sampleUri.startsWith("http")) continue;

      const inspection = await reteClient.inspectEntity(sampleUri, 20);
      for (const out of inspection.outgoing) {
        if (out.oKind !== "iri" || !out.o.startsWith("http")) continue;
        const predCurie = shorten(out.p);
        if (/rdf:type|usedProcedure|wasAssociatedWith/i.test(predCurie)) continue;

        const targetInsp = await reteClient.inspectEntity(out.o, 20);
        if (targetInsp.types.length === 0) continue;

        const objClassCurie = shorten(targetInsp.types[0]);
        if (objClassCurie === midClassCurie) continue;
        const pairKey = `${midClassCurie}|${predCurie}|${objClassCurie}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        const litPreds = Array.from(
          new Set(
            targetInsp.outgoing
              .filter((x) => x.oKind === "literal")
              .map((x) => shorten(x.p)),
          ),
        );
        litPreds.sort((a, b) => {
          const score = (p: string) =>
            /id$|name$|title$|label$/i.test(p)
              ? 3
              : /country|region|location|description/i.test(p)
                ? 2
                : 0;
          return score(b) - score(a);
        });

        bridges.push({
          subjectClass: midClassCurie,
          predicateCurie: predCurie,
          predicateIri: out.p,
          objectClass: objClassCurie,
          objectLabelPreds: litPreds.slice(0, 4),
        });
      }
    } catch {
      // Ignore individual bridge probe errors
    }
  }

  return bridges;
}

export async function runNaturalLanguageQuery(params: {
  question: string;
  schema: SchemaContext;
  config: LLMConfig;
  reteClient: ReteWorkerClient;
  unionDefault: boolean;
  reason: boolean;
  onPhase?: (
    phase:
      | "grounding"
      | "loading-model"
      | "generating-sparql"
      | "executing"
      | "retrying"
      | "generating-ui",
  ) => void;
  onTrace?: (steps: AgentTraceStep[]) => void;
  onSparql?: (sparql: string) => void;
}): Promise<NLQueryOutcome> {
  const {
    question,
    schema,
    config,
    reteClient,
    unionDefault,
    reason,
    onPhase,
    onTrace,
    onSparql,
  } = params;

  const isVectorMode = config.provider === "vector";
  const isLocal = config.provider === "webgpu";
  const isEmobon = Boolean(schema.prefixes.dcat && schema.prefixes.schema);
  const effectiveMode = isVectorMode
    ? "vector"
    : !isLocal
      ? "agent"
      : config.webgpuQueryMode === "guided" && !isEmobon
        ? "graphrag"
        : config.webgpuQueryMode;

  const steps: AgentTraceStep[] = [];
  const emitTrace = () => onTrace?.(steps.map((s) => ({ ...s })));
  const upsertStep = (step: AgentTraceStep) => {
    const idx = steps.findIndex((s) => s.id === step.id);
    if (idx >= 0) steps[idx] = { ...steps[idx], ...step };
    else steps.push(step);
    emitTrace();
  };
  const patchStep = (id: string, patch: Partial<AgentTraceStep>) => {
    const idx = steps.findIndex((s) => s.id === id);
    if (idx >= 0) {
      steps[idx] = { ...steps[idx], ...patch };
      emitTrace();
    }
  };

  // ============================================================================
  // STAGE 0 (ALL MODES): VECTOR SEMANTIC GROUNDING & QUESTION REWRITING
  // Dynamically vectorize graph property paths, classes, predicates & vocab,
  // break down the question into spans, match by cosine similarity, and
  // rewrite the question with allocated graph terms BEFORE generating SPARQL.
  // ============================================================================
  onPhase?.("grounding");
  upsertStep({
    id: "vector-grounding",
    label: "Vector Grounding & Question Rewrite",
    status: "running",
  });

  const candidateTerms = extractCandidateEntityTerms(question);
  let preLabelHits: EntityMatch[] = [];
  let preTextHits: TextSearchHit[] = [];
  if (candidateTerms.length > 0) {
    try {
      preLabelHits = await reteClient.prefixSearch(candidateTerms, 4);
    } catch {
      preLabelHits = [];
    }
    try {
      preTextHits = await reteClient.textSearch(candidateTerms, 4);
    } catch {
      preTextHits = [];
    }
  }

  const embedClient = getEmbedClient();
  const activeEmbedModel =
    config.provider === "vector" && config.model.trim()
      ? config.model.trim()
      : undefined;
  const vectorGrounding = await groundAndRewriteQuestion({
    question,
    schema,
    embedFn: (texts, opts) =>
      embedClient.embedTexts(texts, activeEmbedModel, opts),
    labelHits: preLabelHits,
    textHits: preTextHits,
    onIndexedDocs: (count) => embedClient.setIndexedDocs(count),
  });

  const endgoalLine =
    vectorGrounding.endgoalClasses.length > 0
      ? `Endgoal classes: ${vectorGrounding.endgoalClasses
          .slice(0, 3)
          .map((c) => `${c.doc.curieOrUri} (${c.score.toFixed(2)})`)
          .join(", ")}`
      : "";
  const interLine =
    vectorGrounding.intermediaryClasses.length > 0
      ? `Intermediaries: ${vectorGrounding.intermediaryClasses
          .slice(0, 4)
          .map((c) => c.doc.curieOrUri)
          .join(", ")}`
      : "";
  const scopedPredLine =
    vectorGrounding.scopedPredicates.length > 0
      ? `Scoped predicates: ${vectorGrounding.scopedPredicates
          .slice(0, 4)
          .map((p) => p.doc.curieOrUri)
          .join(", ")}`
      : "";
  const plannedPathLines = vectorGrounding.plannedPaths
    .slice(0, 3)
    .map((p) => `planned path (${p.score.toFixed(2)}): ${p.label}`);
  const allocationLines = vectorGrounding.allocations.map(
    (a) =>
      `"${a.originalPhrase}" -> [${a.kind}] ${a.matchedLabel} (cos=${a.score.toFixed(2)}, ${a.method})`,
  );

  patchStep("vector-grounding", {
    status: "done",
    durationMs: vectorGrounding.elapsedMs,
    summary: `${vectorGrounding.endgoalClasses[0]?.doc.curieOrUri ?? "schema"} · ${vectorGrounding.plannedPaths.length} planned path(s) · ${vectorGrounding.indexedDocCount} vectors (${vectorGrounding.embeddingBackend})`,
    detail:
      [
        endgoalLine,
        interLine,
        scopedPredLine,
        ...plannedPathLines,
        ...allocationLines,
      ]
        .filter(Boolean)
        .join("\n") || "Using full-question vector similarity",
    streamText: `ORIGINAL QUESTION:\n${vectorGrounding.originalQuestion}\n\nVECTOR-REWRITTEN QUESTION:\n${vectorGrounding.rewrittenQuestion}`,
  });

  // ============================================================================
  // MODE 0: LOCAL VECTOR SEMANTIC ENGINE (23 MB MiniLM + Dynamic Path SPARQL)
  // ============================================================================
  let discoveredBridges: LiveBridgeEdge[] = [];
  const runModes = async (): Promise<NLQueryOutcome> => {
  if (effectiveMode === "vector") {
    const tBridge = performance.now();
    const liveBridges = await discoverLiveBridges({
      grounding: vectorGrounding,
      schema,
      reteClient,
      unionDefault,
      reason,
    });
    discoveredBridges = liveBridges;
    if (liveBridges.length > 0) {
      upsertStep({
        id: "tool-bridge",
        label: "Tool: live_path_bridge",
        status: "done",
        durationMs: Math.round(performance.now() - tBridge),
        summary: `Discovered ${liveBridges.length} live multi-hop bridge(s)`,
        detail: liveBridges
          .map(
            (b) =>
              `(${b.subjectClass}) --${b.predicateCurie}--> (${b.objectClass}) [${b.objectLabelPreds.join(", ")}]`,
          )
          .join("\n"),
      });
    }

    onPhase?.("generating-sparql");
    const candidates = synthesizeSparqlCandidates(
      vectorGrounding,
      schema,
      liveBridges,
    );
    upsertStep({
      id: "vector-sparql",
      label: "Dynamic Vector-Path SPARQL Synthesis",
      status: "done",
      summary: `Generated ${candidates.length} candidate SPARQL plan(s) from rewritten question`,
      detail: candidates
        .map((c, idx) => `${idx + 1}. [${c.strategy}] ${c.description}`)
        .join("\n"),
      streamText: candidates[0]?.sparql ?? "",
    });

    onPhase?.("executing");
    upsertStep({ id: "exec", label: "Local WASM Execution", status: "running" });

    let winningSparql = "";
    let winningResult: QueryExecutionResult | null = null;
    let attemptCount = 0;

    for (const cand of candidates.slice(0, 4)) {
      attemptCount += 1;
      try {
        const cleanSql = validateReadOnlySparql(cand.sparql);
        onSparql?.(cleanSql);
        const execRes = await reteClient.query(cleanSql, {
          unionDefault,
          reason,
        });
        if (execRes.rows.length > 0) {
          winningSparql = cleanSql;
          winningResult = execRes;
          patchStep("vector-sparql", { streamText: winningSparql });
          patchStep("exec", {
            status: "done",
            durationMs: execRes.elapsedMs,
            summary: `[${cand.strategy}] ${execRes.rows.length} row(s) in ${execRes.elapsedMs} ms${attemptCount > 1 ? ` (attempt ${attemptCount})` : ""}`,
            metrics: execRes.deltaStats
              ? {
                  rangeReqs: execRes.deltaStats.requests,
                  rangeBytes: execRes.deltaStats.bytes,
                }
              : undefined,
          });
          break;
        }
      } catch {
        // try next synthesized candidate
      }
    }

    onPhase?.("generating-ui");

    if (winningResult && winningResult.rows.length > 0) {
      const mergedVocab = [
        ...vectorGrounding.topVocab
          .filter((v) => v.score >= 0.22)
          .map((v) => ({
            score: v.score,
            entry: {
              uri: v.doc.curieOrUri,
              label: v.doc.label,
              classIri: "",
              classCurie: v.doc.subjectClass ?? "skos:Concept",
            },
          })),
        ...searchVocabulary(schema, question, 4),
      ];
      const uniqueVocab = Array.from(
        new Map(mergedVocab.map((v) => [v.entry.uri, v])).values(),
      ).slice(0, 4);

      const firstRowSummary = winningResult.vars
        .map((v) => {
          const term = winningResult!.rows[0][v];
          if (!term || term.kind === "bnode" || term.value.startsWith("_:")) {
            return "";
          }
          return `${v}=${term.value}`;
        })
        .filter(Boolean)
        .slice(0, 4)
        .join(", ");

      const deterministicSummary = `Found ${winningResult.rows.length} row(s) using vector-grounded paths (${vectorGrounding.allocations
        .slice(0, 3)
        .map((a) => `${a.originalPhrase} -> ${a.matchedLabel}`)
        .join("; ")}). Top result: ${firstRowSummary}.`;

      const followUps: SmartFollowUpOption[] = uniqueVocab.map((v) => ({
        label: `Explore "${v.entry.label}"`,
        badge: `cos ${v.score.toFixed(2)}`,
        prompt: `Show resources linked to ${v.entry.label}`,
        sparql: buildMultiEntityConnectionSparql([v.entry.uri], schema.prefixes),
      }));

      const smart = buildSmartA2UISurface({
        question,
        sparql: winningSparql,
        result: winningResult,
        prefixes: schema.prefixes,
        summaryText: deterministicSummary,
        followUps,
      });

      upsertStep({
        id: "render",
        label: "Vector-Grounded Smart A2UI",
        status: "done",
        summary: `Rendered ${smart.layoutLabel}`,
        streamText: deterministicSummary,
      });

      return {
        question,
        sparql: winningSparql,
        retried: attemptCount > 1,
        result: winningResult,
        a2uiMessages: smart.messages,
        usedFallbackUI: false,
        trace: steps,
      };
    }

    patchStep("exec", {
      status: "warning",
      summary: "Synthesized vector queries returned 0 rows — loading closest concept explorer",
    });

    const lexicalVocabHits = searchVocabulary(schema, question, 5);
    const mergedVocab = Array.from(
      new Map(
        [
          ...vectorGrounding.topVocab.map((v) => ({
            score: v.score,
            entry: {
              uri: v.doc.curieOrUri,
              label: v.doc.label,
              classIri: "",
              classCurie: v.doc.subjectClass ?? "skos:Concept",
            },
          })),
          ...lexicalVocabHits,
        ].map((v) => [v.entry.uri, v]),
      ).values(),
    ).slice(0, 6);

    const fallback = await executeClosestConceptFallback({
      vocabHits: mergedVocab,
      schema,
      reteClient,
      unionDefault,
      reason,
      upsertStep,
      onSparql,
    });
    const emptyRes: QueryExecutionResult = {
      resultType: "select",
      vars: [],
      rows: [],
      warnings: [],
      elapsedMs: 0,
      stats: null,
      deltaStats: null,
    };
    const reasonText =
      "No exact triples matched the full query, so I matched the closest vector concepts in this .rete graph below.";

    return {
      question,
      sparql: fallback?.sparql ?? candidates[0]?.sparql ?? "",
      retried: attemptCount > 1,
      result: fallback?.result ?? emptyRes,
      a2uiMessages: buildFollowUpA2UISurface({
        question,
        reason: reasonText,
        vocabHits: mergedVocab,
        relatedResult: fallback?.result,
        relatedSparql: fallback?.sparql,
        schema,
      }),
      usedFallbackUI: false,
      unanswerableReason: reasonText,
      trace: steps,
    };
  }

  // ============================================================================
  // MODE 1: GUIDED EMO-BON TEMPLATES (100% deterministic SPARQL on local WebGPU)
  // ============================================================================
  if (effectiveMode === "guided") {
    upsertStep({ id: "grounding", label: "Label Grounding", status: "running" });
    onPhase?.("grounding");
    const t0 = performance.now();
    const candidateTerms = extractCandidateEntityTerms(question);
    const vocabHits = searchVocabulary(schema, question, 5);
    let labelHits: EntityMatch[] = [];
    if (candidateTerms.length > 0) {
      try {
        labelHits = await reteClient.prefixSearch(candidateTerms, 5);
      } catch {
        labelHits = [];
      }
    }
    patchStep("grounding", {
      status: "done",
      durationMs: Math.round(performance.now() - t0),
      summary: `Guided mode · ${vocabHits.length} vocab hit(s) · ${labelHits.length} label hit(s)`,
    });

    onPhase?.("loading-model");
    onPhase?.("generating-sparql");
    const hints: string[] = [];
    if (vocabHits.length > 0) {
      hints.push(
        `Matched concepts: ${vocabHits.map((v) => `${v.entry.label} (${v.entry.classCurie})`).join(", ")}`,
      );
    }
    if (labelHits.length > 0) {
      hints.push(`Matched entities: ${labelHits.map((m) => m.label).join(", ")}`);
    }

    const routerMessages: ChatMessage[] = [
      { role: "system", content: GUIDED_ROUTER_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Question: ${question}${
          vectorGrounding.rewrittenQuestion !== question
            ? `\nVector-rewritten question: ${vectorGrounding.rewrittenQuestion}`
            : ""
        }${hints.length > 0 ? `\n${hints.join("\n")}` : ""}`,
      },
    ];
    upsertStep({
      id: "draft",
      label: "Guided Intent Routing (WebGPU)",
      status: "running",
      promptMessages: routerMessages,
      streamText: "",
    });

    const routeRes = await callLLMWithMeta(config, routerMessages, {
      temperature: 0,
      maxTokens: 120,
      onToken: (ev) =>
        patchStep("draft", { streamText: ev.accumulated, metrics: ev.metrics }),
    });

    const decision = parseGuidedIntent(routeRes.text, question);
    const sparql = buildTemplateSparql(decision.intent, {
      filter: decision.filter,
      limit: decision.limit,
    });
    onSparql?.(sparql);

    patchStep("draft", {
      status: decision.answerable ? "done" : "warning",
      durationMs: routeRes.elapsedMs,
      rawOutput: routeRes.text,
      streamText: sparql,
      summary: decision.answerable
        ? `Routed to "${decision.intent}"${decision.filter ? ` (filter="${decision.filter}")` : ""}`
        : `Out of catalogue scope — closest "${decision.intent}"`,
      detail: decision.reason || undefined,
      metrics: routeRes.metrics,
    });

    onPhase?.("executing");
    upsertStep({ id: "exec", label: "Local WASM Execution", status: "running" });
    const result = await reteClient.query(sparql, { unionDefault, reason });
    patchStep("exec", {
      status: "done",
      durationMs: result.elapsedMs,
      summary: `${result.rows.length} row(s) in ${result.elapsedMs} ms`,
      metrics: result.deltaStats
        ? { rangeReqs: result.deltaStats.requests, rangeBytes: result.deltaStats.bytes }
        : undefined,
    });

    onPhase?.("generating-ui");
    if (!decision.answerable) {
      const reasonText =
        decision.reason ||
        "The requested metric needs clarification against the available schema concepts.";
      const fallback = await executeClosestConceptFallback({
        vocabHits,
        schema,
        reteClient,
        unionDefault,
        reason,
        upsertStep,
        onSparql,
      });
      const activeResult = fallback?.result ?? result;
      const activeSparql = fallback?.sparql ?? sparql;
      const a2uiMessages = buildFollowUpA2UISurface({
        question,
        reason: reasonText,
        vocabHits,
        relatedResult: activeResult,
        relatedSparql: activeSparql,
        schema,
      });
      upsertStep({
        id: "render",
        label: "Interactive A2UI Follow-Up Co-Pilot",
        status: "warning",
        summary:
          fallback && fallback.result.rows.length > 0
            ? `Rendered A2UI follow-up with ${fallback.result.rows.length} closest graph record(s)`
            : "Rendered interactive A2UI follow-up options",
      });
      return {
        question,
        sparql: activeSparql,
        retried: false,
        result: activeResult,
        a2uiMessages,
        usedFallbackUI: false,
        unanswerableReason: reasonText,
        trace: steps,
      };
    }

    const { a2uiMessages } = await renderLocalSummaryAndSmartSurface({
      config,
      question,
      sparql,
      result,
      schema,
      vocabHits,
      upsertStep,
      patchStep,
    });
    return {
      question,
      sparql,
      retried: false,
      result,
      a2uiMessages,
      usedFallbackUI: false,
      trace: steps,
    };
  }

  // ============================================================================
  // MODE 2: AGENTIC ReAct TOOL LOOP (Cloud API models, or WebGPU "agent" mode)
  // ============================================================================
  if (effectiveMode === "agent") {
    const toolCtx = {
      schema,
      reteClient,
      unionDefault,
      reason,
      ensurePrefixes: (raw: string) =>
        ensureMissingPrefixes(extractSparqlCandidate(raw), schema.prefixes).sparql,
    };

    const overviewPrompt = [
      `Dataset: ${schema.title} (${schema.tripleCount} triples, namedGraphs=${schema.hasNamedGraphs})`,
      `Prefixes available: ${Object.entries(schema.prefixes)
        .map(([p, ns]) => `${p}: <${ns}>`)
        .join(", ")}`,
      `Top classes: ${schema.classes
        .slice(0, 8)
        .map((c) => `${c.curie} (${c.count})`)
        .join(", ")}`,
    ].join("\n");

    const vectorSection = [
      `VECTOR-REWRITTEN QUESTION: ${vectorGrounding.rewrittenQuestion}`,
      ...vectorGrounding.endgoalClasses
        .slice(0, 3)
        .map((c) => `- Endgoal class (${c.score.toFixed(2)}): ${c.doc.curieOrUri}`),
      ...vectorGrounding.intermediaryClasses
        .slice(0, 3)
        .map((c) => `- Intermediary bridge: ${c.doc.curieOrUri}`),
      ...vectorGrounding.plannedPaths
        .slice(0, 3)
        .map((p) => `- Planned multi-hop path (${p.score.toFixed(2)}): ${p.sparqlTriples.join(" ")}`),
      ...vectorGrounding.allocations.map(
        (a) => `- "${a.originalPhrase}" -> [${a.kind}] ${a.matchedLabel} (${a.curieOrUri}, cos=${a.score.toFixed(2)})`,
      ),
      ...vectorGrounding.topPaths
        .slice(0, 3)
        .map((p) => `- Verified path (cos=${p.score.toFixed(2)}): ${p.doc.sparqlPattern ?? p.doc.label}`),
    ].join("\n");

    const conversation: ChatMessage[] = [
      { role: "system", content: TOOL_DECLARATIONS_PROMPT },
      {
        role: "user",
        content: `GRAPH OVERVIEW:\n${overviewPrompt}\n\nVECTOR GROUNDING:\n${vectorSection}\n\nUSER QUESTION:\n${question}`,
      },
    ];

    onPhase?.(isLocal ? "loading-model" : "grounding");

    let finalSparql = "";
    let unanswerableReason: string | undefined;
    let clarifyQuestion: string | undefined;
    let clarifyOptions: string[] = [];
    let finalResult: QueryExecutionResult | undefined;
    let retried = false;

    const maxTurns = 5;
    for (let turn = 1; turn <= maxTurns; turn++) {
      const stepId = `tool-turn-${turn}`;
      upsertStep({
        id: stepId,
        label: `Agent Step ${turn}`,
        status: "running",
        promptMessages: [...conversation],
        streamText: "",
      });

      const res = await callLLMWithMeta(config, conversation, {
        temperature: 0,
        maxTokens: isLocal ? 384 : 900,
        onToken: (ev) =>
          patchStep(stepId, { streamText: ev.accumulated, metrics: ev.metrics }),
      });

      const obj = tryParseJsonObject(res.text);

      // Tool invocation
      if (obj && typeof obj.tool === "string") {
        const toolName = obj.tool;
        const args =
          obj.args && typeof obj.args === "object"
            ? (obj.args as Record<string, unknown>)
            : {};
        const toolRes = await executeGraphTool(toolName, args, toolCtx);

        patchStep(stepId, {
          label: `Tool: ${toolName}`,
          status: "done",
          durationMs: res.elapsedMs,
          summary: toolRes.summary,
          rawOutput: res.text,
          streamText: JSON.stringify(toolRes.output, null, 2).slice(0, 1800),
          metrics: res.metrics,
        });

        conversation.push({ role: "assistant", content: res.text });
        conversation.push({
          role: "user",
          content: `TOOL RESULT (${toolName}):\n${JSON.stringify(toolRes.output).slice(0, 3200)}\n\nContinue exploring with another tool, or return {"final_sparql": "..."} or {"unanswerable": "..."}.`,
        });
        continue;
      }

      // Explicit clarify or unanswerable JSON
      if (obj && obj.clarify && typeof obj.clarify === "object") {
        const c = obj.clarify as Record<string, unknown>;
        unanswerableReason =
          typeof c.reason === "string" && c.reason.trim()
            ? c.reason.trim()
            : "Clarification requested to pick the right graph query.";
        clarifyQuestion =
          typeof c.question === "string" && c.question.trim()
            ? c.question.trim()
            : undefined;
        clarifyOptions = Array.isArray(c.options)
          ? c.options.map((x) => String(x)).filter(Boolean).slice(0, 4)
          : [];
        patchStep(stepId, {
          label: "Interactive Follow-Up",
          status: "warning",
          durationMs: res.elapsedMs,
          summary: "Agent requested A2UI follow-up clarification",
          streamText: unanswerableReason,
          rawOutput: res.text,
          metrics: res.metrics,
        });
        break;
      }

      if (obj && typeof obj.unanswerable === "string") {
        unanswerableReason = obj.unanswerable;
        patchStep(stepId, {
          label: "Scope Check",
          status: "warning",
          durationMs: res.elapsedMs,
          summary: "Agent determined question is outside graph scope",
          streamText: unanswerableReason,
          rawOutput: res.text,
          metrics: res.metrics,
        });
        break;
      }

      // Final SPARQL (via JSON or raw text)
      const candidateRaw =
        obj && typeof obj.final_sparql === "string" ? obj.final_sparql : res.text;

      const parsedClarify = parseClarifyOrUnanswerable(candidateRaw);
      if (parsedClarify) {
        unanswerableReason = parsedClarify.reason;
        clarifyOptions = parsedClarify.options;
        patchStep(stepId, {
          label: "Scope Check",
          status: "warning",
          durationMs: res.elapsedMs,
          summary: "Agent flagged question for follow-up",
          streamText: unanswerableReason,
          metrics: res.metrics,
        });
        break;
      }

      const extracted = extractSparqlCandidate(candidateRaw);
      const prefixed = ensureMissingPrefixes(extracted, schema.prefixes).sparql;
      finalSparql = prefixed;
      onSparql?.(finalSparql);

      patchStep(stepId, {
        label: "Final SPARQL",
        status: "done",
        durationMs: res.elapsedMs,
        summary: "Synthesized query after exploration",
        streamText: finalSparql,
        rawOutput: res.text,
        metrics: res.metrics,
      });

      // Execute and allow 1 repair turn if error / 0 rows and turns remain
      onPhase?.("executing");
      try {
        finalSparql = validateReadOnlySparql(finalSparql);
        const execRes = await reteClient.query(finalSparql, {
          unionDefault,
          reason,
        });
        if (execRes.rows.length === 0 && turn < maxTurns && !retried) {
          retried = true;
          const diag = diagnoseEmptyOrFailedQuery(finalSparql, schema, execRes);
          upsertStep({
            id: `tool-exec-${turn}`,
            label: "WASM Test (0 rows — retrying)",
            status: "warning",
            durationMs: execRes.elapsedMs,
            summary: "0 rows returned — sending linter feedback to agent",
            detail: diag,
          });
          conversation.push({ role: "assistant", content: res.text });
          conversation.push({
            role: "user",
            content: `EXECUTION DIAGNOSTIC:\n${diag}\n\nUse tools to inspect predicates/paths or fix the query and return {"final_sparql": "..."} (or {"unanswerable": "..."}).`,
          });
          continue;
        }
        finalResult = execRes;
        upsertStep({
          id: "exec",
          label: "Local WASM Execution",
          status: "done",
          durationMs: execRes.elapsedMs,
          summary: `${execRes.rows.length} row(s) in ${execRes.elapsedMs} ms`,
          metrics: execRes.deltaStats
            ? { rangeReqs: execRes.deltaStats.requests, rangeBytes: execRes.deltaStats.bytes }
            : undefined,
        });
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (turn < maxTurns && !retried) {
          retried = true;
          const diag = diagnoseEmptyOrFailedQuery(finalSparql, schema, undefined, msg);
          upsertStep({
            id: `tool-exec-${turn}`,
            label: "WASM Error (Retrying)",
            status: "warning",
            summary: msg.slice(0, 90),
            detail: diag,
          });
          conversation.push({ role: "assistant", content: res.text });
          conversation.push({
            role: "user",
            content: `EXECUTION ERROR:\n${diag}\n\nFix the query using tools or return {"final_sparql": "..."}.`,
          });
          continue;
        }
        throw err;
      }
    }

    if (unanswerableReason) {
      const vocabHits = searchVocabulary(schema, question, 6);
      const fallback = await executeClosestConceptFallback({
        vocabHits,
        schema,
        reteClient,
        unionDefault,
        reason,
        upsertStep,
        onSparql,
      });
      const emptyRes: QueryExecutionResult = {
        resultType: "select",
        vars: [],
        rows: [],
        warnings: [],
        elapsedMs: 0,
        stats: null,
        deltaStats: null,
      };
      return {
        question,
        sparql: fallback?.sparql ?? "",
        retried,
        result: fallback?.result ?? emptyRes,
        a2uiMessages: buildFollowUpA2UISurface({
          question,
          reason: unanswerableReason,
          followUpQuestion: clarifyQuestion,
          modelOptions: clarifyOptions,
          vocabHits,
          relatedResult: fallback?.result,
          relatedSparql: fallback?.sparql,
          schema,
        }),
        usedFallbackUI: false,
        unanswerableReason,
        trace: steps,
      };
    }

    if (!finalResult) {
      throw new Error(
        "Agent reached maximum exploration steps without producing a final SPARQL query.",
      );
    }

    onPhase?.("generating-ui");
    if (isLocal) {
      const vocabHits = searchVocabulary(schema, question, 5);
      const { a2uiMessages } = await renderLocalSummaryAndSmartSurface({
        config,
        question,
        sparql: finalSparql,
        result: finalResult,
        schema,
        vocabHits,
        upsertStep,
        patchStep,
      });
      return {
        question,
        sparql: finalSparql,
        retried,
        result: finalResult,
        a2uiMessages,
        usedFallbackUI: false,
        trace: steps,
      };
    }

    const tUi = performance.now();
    upsertStep({ id: "render", label: "A2UI Card Generation", status: "running" });
    const uiOutcome = await generateA2UIForResults(
      config,
      question,
      finalSparql,
      finalResult,
      schema.prefixes,
    );
    patchStep("render", {
      status: "done",
      durationMs: Math.round(performance.now() - tUi),
      summary: `Rendered ${uiOutcome.layoutLabel}`,
    });

    return {
      question,
      sparql: finalSparql,
      retried,
      result: finalResult,
      a2uiMessages: uiOutcome.messages,
      usedFallbackUI: uiOutcome.usedFallbackUI,
      trace: steps,
    };
  }

  // ============================================================================
  // MODE 3: GENERIC GRAPHRAG TOOL DISCOVERY (Works on ANY .rete file, local 1B+)
  // ============================================================================
  onPhase?.("grounding");

  // Tool 1: Schema search (classes, predicates, sample values)
  const tSchema = performance.now();
  const schemaSearch = searchSchema(schema, question, 6);
  upsertStep({
    id: "tool-schema",
    label: "Tool: search_schema",
    status: "done",
    durationMs: Math.round(performance.now() - tSchema),
    summary: `Matched ${schemaSearch.classes.length} classes, ${schemaSearch.predicates.length} predicates`,
    detail: [
      `Classes: ${schemaSearch.classes.map((c) => c.curie).join(", ") || "none"}`,
      `Predicates: ${schemaSearch.predicates.map((p) => p.curie).join(", ") || "none"}`,
    ].join("\n"),
  });

  // Tool 2: Entity & controlled-vocabulary search (reusing Stage 0 hits + schema vocab)
  const tEnt = performance.now();
  const vocabHits = searchVocabulary(schema, question, 6);
  const labelHits: EntityMatch[] = preLabelHits;
  const textHits: TextSearchHit[] = preTextHits;
  upsertStep({
    id: "tool-entities",
    label: "Tool: search_entities & vocab",
    status: "done",
    durationMs: Math.round(performance.now() - tEnt),
    summary: `${vocabHits.length} vocab hit(s), ${labelHits.length} label hit(s), ${textHits.length} text hit(s)`,
    detail: [
      candidateTerms.length > 0 ? `Terms: ${candidateTerms.join(", ")}` : "",
      ...vocabHits.map(
        (v) => `vocab [${v.entry.classCurie}]: ${v.entry.label} -> ${v.entry.uri}`,
      ),
      ...labelHits.map((m) => `label: ${m.label} -> ${m.subject}`),
      ...textHits.map((t) => `text: ${t.label || t.subject} (${t.subject})`),
    ]
      .filter(Boolean)
      .join("\n"),
  });

  // Tool 3: BFS property path discovery over classLinks
  const tPaths = performance.now();
  const preferredRoot = schemaSearch.classes.find((c) =>
    ["sosa:Observation", "schema:Observation", "schema:Dataset", "dcat:Dataset"].includes(c.curie),
  );
  const rootClassSeed =
    preferredRoot?.curie ?? schemaSearch.classes[0]?.curie ?? schema.classes[0]?.curie ?? "";
  const preferredPred = schemaSearch.predicates.find((p) =>
    ["qudt:numericValue", "sosa:observedProperty", "sosa:hasResult", "qudt:unit"].includes(p.curie),
  );
  const targetSeed =
    preferredPred?.curie ??
    schemaSearch.predicates[0]?.curie ??
    schemaSearch.classes[1]?.curie ??
    question;
  const discoveredPaths = [
    ...findPropertyPaths(schema, rootClassSeed, targetSeed, 3),
    ...findPropertyPaths(
      schema,
      preferredRoot?.curie ?? schema.classes[0]?.curie ?? "",
      schemaSearch.classes[0]?.curie ?? targetSeed,
      3,
    ),
  ];
  const uniquePaths = Array.from(
    new Map(discoveredPaths.map((p) => [p.arrowPath, p])).values(),
  ).slice(0, 5);

  upsertStep({
    id: "tool-paths",
    label: "Tool: find_paths (BFS)",
    status: "done",
    durationMs: Math.round(performance.now() - tPaths),
    summary: `Computed ${uniquePaths.length} verified property path(s)`,
    detail:
      uniquePaths.map((p) => `${p.arrowPath}\n  ${p.sparqlPattern}`).join("\n") ||
      "No multi-hop paths needed",
  });

  // Tool 4: Inspect 1 real matching entity (if found)
  let inspection: EntityInspection | null = null;
  const sampleEntityUri =
    vocabHits[0]?.entry.uri ?? textHits[0]?.subject ?? labelHits[0]?.subject;
  if (sampleEntityUri && sampleEntityUri.startsWith("http")) {
    const tInsp = performance.now();
    try {
      inspection = await reteClient.inspectEntity(sampleEntityUri, 12);
      upsertStep({
        id: "tool-inspect",
        label: "Tool: inspect_entity",
        status: "done",
        durationMs: Math.round(performance.now() - tInsp),
        summary: `Inspected ${shortenIri(sampleEntityUri, schema.prefixes)} (${inspection.outgoing.length} predicates)`,
        detail: inspection.outgoing
          .slice(0, 8)
          .map((o) => `${shortenIri(o.p, schema.prefixes)} -> ${o.o.slice(0, 70)}`)
          .join("\n"),
      });
    } catch {
      inspection = null;
    }
  }

  // Synthesize SPARQL from the laser-focused discovered tools output
  onPhase?.("loading-model");
  onPhase?.("generating-sparql");
  const graphRagContext = buildGraphRagPrompt({
    question,
    vectorGrounding,
    schema,
    schemaSearch,
    paths: uniquePaths,
    vocabHits,
    labelHits,
    textHits,
    inspection,
  });

  const draftMessages: ChatMessage[] = [
    { role: "system", content: GRAPHRAG_SPARQL_SYSTEM_PROMPT },
    { role: "user", content: `${graphRagContext}\n\nQUESTION:\n${question}` },
  ];

  upsertStep({
    id: "draft",
    label: "SPARQL Assembly (Attempt 1)",
    status: "running",
    promptMessages: draftMessages,
    streamText: "",
  });

  const sparqlMaxTokens = 512;
  const draftRes = await callLLMWithMeta(config, draftMessages, {
    temperature: 0,
    maxTokens: sparqlMaxTokens,
    onToken: (ev) =>
      patchStep("draft", { streamText: ev.accumulated, metrics: ev.metrics }),
  });

  const parsedDraftClarify = parseClarifyOrUnanswerable(draftRes.text);
  if (parsedDraftClarify) {
    const reasonText = parsedDraftClarify.reason;
    patchStep("draft", {
      status: "warning",
      durationMs: draftRes.elapsedMs,
      rawOutput: draftRes.text,
      streamText: draftRes.text,
      summary: "Model flagged question as outside exact graph scope",
      metrics: draftRes.metrics,
    });
    onPhase?.("generating-ui");
    const fallback = await executeClosestConceptFallback({
      vocabHits,
      schema,
      reteClient,
      unionDefault,
      reason,
      upsertStep,
      onSparql,
    });
    const emptyRes: QueryExecutionResult = {
      resultType: "select",
      vars: [],
      rows: [],
      warnings: [],
      elapsedMs: 0,
      stats: null,
      deltaStats: null,
    };
    upsertStep({
      id: "render",
      label: "Interactive A2UI Follow-Up Co-Pilot",
      status: "done",
      summary: fallback
        ? `Rendered A2UI follow-up + ${fallback.result.rows.length} closest record(s)`
        : "Rendered interactive A2UI follow-up options",
    });
    return {
      question,
      sparql: fallback?.sparql ?? "",
      retried: false,
      result: fallback?.result ?? emptyRes,
      a2uiMessages: buildFollowUpA2UISurface({
        question,
        reason: reasonText,
        modelOptions: parsedDraftClarify.options,
        vocabHits,
        relatedResult: fallback?.result,
        relatedSparql: fallback?.sparql,
        schema,
      }),
      usedFallbackUI: false,
      unanswerableReason: reasonText,
      trace: steps,
    };
  }

  const draftCandidate = extractSparqlCandidate(draftRes.text);
  const prefixCheck1 = ensureMissingPrefixes(draftCandidate, schema.prefixes);
  let sparql = prefixCheck1.sparql;
  onSparql?.(sparql);

  patchStep("draft", {
    status: draftRes.metrics?.truncated ? "warning" : "done",
    durationMs: draftRes.elapsedMs,
    rawOutput: draftRes.text,
    streamText: sparql,
    summary: draftRes.metrics?.truncated
      ? "Stopped early (max tokens / repetition guard)"
      : "Assembled SPARQL from discovered paths",
    metrics: draftRes.metrics,
  });

  // Execute + lint + 1 auto-repair pass
  onPhase?.("executing");
  upsertStep({ id: "exec", label: "Local WASM Execution", status: "running" });

  let retried = false;
  let result: QueryExecutionResult | undefined;

  try {
    sparql = validateReadOnlySparql(sparql);
    result = await reteClient.query(sparql, { unionDefault, reason });
    if (result.rows.length === 0) {
      patchStep("exec", {
        status: "warning",
        durationMs: result.elapsedMs,
        summary: "0 rows returned — repairing with schema linter",
      });
      throw new Error(diagnoseEmptyOrFailedQuery(sparql, schema, result));
    }
    patchStep("exec", {
      status: "done",
      durationMs: result.elapsedMs,
      summary: `${result.rows.length} row(s) in ${result.elapsedMs} ms`,
      metrics: result.deltaStats
        ? { rangeReqs: result.deltaStats.requests, rangeBytes: result.deltaStats.bytes }
        : undefined,
    });
  } catch (firstErr) {
    retried = true;
    const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (!result) {
      patchStep("exec", {
        status: "warning",
        summary: "Attempt 1 failed — repairing with schema linter",
        detail: errMsg,
      });
    }

    onPhase?.("retrying");
    const diagnostic = diagnoseEmptyOrFailedQuery(
      sparql,
      schema,
      result,
      result ? undefined : errMsg,
    );
    const repairMessages: ChatMessage[] = [
      { role: "system", content: GRAPHRAG_SPARQL_SYSTEM_PROMPT },
      {
        role: "user",
        content: `${graphRagContext}\n\nQUESTION:\n${question}\n\nPREVIOUS QUERY:\n${sparql}\n\nLINTER / ERROR DIAGNOSTIC:\n${diagnostic}\n\nFix using ONLY discovered predicates/paths, or output UNANSWERABLE: <reason>.`,
      },
    ];
    upsertStep({
      id: "repair",
      label: "Auto-Repair (Attempt 2)",
      status: "running",
      promptMessages: repairMessages,
      streamText: "",
      detail: diagnostic,
    });

    const repairRes = await callLLMWithMeta(config, repairMessages, {
      temperature: 0,
      maxTokens: sparqlMaxTokens,
      onToken: (ev) =>
        patchStep("repair", { streamText: ev.accumulated, metrics: ev.metrics }),
    });

    const parsedRepairClarify = parseClarifyOrUnanswerable(repairRes.text);
    if (parsedRepairClarify) {
      const reasonText = parsedRepairClarify.reason;
      patchStep("repair", {
        status: "warning",
        durationMs: repairRes.elapsedMs,
        rawOutput: repairRes.text,
        streamText: repairRes.text,
        summary: "Repair flagged question as outside exact graph scope",
      });
      onPhase?.("generating-ui");
      const fallback = await executeClosestConceptFallback({
        vocabHits,
        schema,
        reteClient,
        unionDefault,
        reason,
        upsertStep,
        onSparql,
      });
      const emptyRes: QueryExecutionResult = {
        resultType: "select",
        vars: [],
        rows: [],
        warnings: [],
        elapsedMs: 0,
        stats: null,
        deltaStats: null,
      };
      upsertStep({
        id: "render",
        label: "Interactive A2UI Follow-Up Co-Pilot",
        status: "done",
        summary: fallback
          ? `Rendered A2UI follow-up + ${fallback.result.rows.length} closest record(s)`
          : "Rendered interactive A2UI follow-up options",
      });
      return {
        question,
        sparql: fallback?.sparql ?? "",
        retried: true,
        result: fallback?.result ?? emptyRes,
        a2uiMessages: buildFollowUpA2UISurface({
          question,
          reason: reasonText,
          modelOptions: parsedRepairClarify.options,
          vocabHits,
          relatedResult: fallback?.result,
          relatedSparql: fallback?.sparql,
          schema,
        }),
        usedFallbackUI: false,
        unanswerableReason: reasonText,
        trace: steps,
      };
    }

    const repairCandidate = extractSparqlCandidate(repairRes.text);
    sparql = ensureMissingPrefixes(repairCandidate, schema.prefixes).sparql;
    onSparql?.(sparql);

    try {
      sparql = validateReadOnlySparql(sparql);
      result = await reteClient.query(sparql, { unionDefault, reason });
      patchStep("repair", {
        status: result.rows.length > 0 ? "done" : "warning",
        durationMs: repairRes.elapsedMs + result.elapsedMs,
        rawOutput: repairRes.text,
        streamText: sparql,
        summary: `Repaired query returned ${result.rows.length} row(s) (${result.elapsedMs} ms)`,
        metrics: {
          ...repairRes.metrics,
          rangeReqs: result.deltaStats?.requests,
          rangeBytes: result.deltaStats?.bytes,
        },
      });
    } catch (repairErr) {
      patchStep("repair", {
        status: "error",
        durationMs: repairRes.elapsedMs,
        rawOutput: repairRes.text,
        streamText: sparql,
        summary: "Repair failed",
        detail: repairErr instanceof Error ? repairErr.message : String(repairErr),
      });
      throw repairErr;
    }
  }

  onPhase?.("generating-ui");

  // 0-Row Relaxation Fallback: if repaired query still matched 0 rows, try relaxing FILTERs
  if (result.rows.length === 0) {
    const relaxed = buildRelaxedSparql(sparql);
    if (relaxed) {
      try {
        const relaxedRes = await reteClient.query(relaxed, {
          unionDefault,
          reason,
        });
        if (relaxedRes.rows.length > 0) {
          upsertStep({
            id: "relax",
            label: "0-Row Filter Relaxation",
            status: "warning",
            durationMs: relaxedRes.elapsedMs,
            summary: `Strict filter returned 0 rows; relaxed query found ${relaxedRes.rows.length} rows`,
            streamText: relaxed,
          });
          onSparql?.(relaxed);
          const smart = buildSmartA2UISurface({
            question,
            sparql: relaxed,
            result: relaxedRes,
            prefixes: schema.prefixes,
            summaryText: `Your exact filter matched 0 rows, so I relaxed the FILTER clause and found ${relaxedRes.rows.length} matching row(s) below so you can inspect the actual values.`,
          });
          return {
            question,
            sparql: relaxed,
            retried,
            result: relaxedRes,
            a2uiMessages: smart.messages,
            usedFallbackUI: false,
            trace: steps,
          };
        }
      } catch {
        // ignore if relaxed query fails
      }
    }
    if (vocabHits.length > 0) {
      const fallback = await executeClosestConceptFallback({
        vocabHits,
        schema,
        reteClient,
        unionDefault,
        reason,
        upsertStep,
        onSparql,
      });
      return {
        question,
        sparql: fallback?.sparql ?? sparql,
        retried,
        result: fallback?.result ?? result,
        a2uiMessages: buildFollowUpA2UISurface({
          question,
          reason:
            "The generated SPARQL query returned 0 rows, so I matched related graph concepts below.",
          vocabHits,
          relatedResult: fallback?.result,
          relatedSparql: fallback?.sparql ?? sparql,
          schema,
        }),
        usedFallbackUI: false,
        trace: steps,
      };
    }
  }

  const { a2uiMessages } = await renderLocalSummaryAndSmartSurface({
    config,
    question,
    sparql,
    result,
    schema,
    vocabHits,
    upsertStep,
    patchStep,
  });

  return {
    question,
    sparql,
    retried,
    result,
    a2uiMessages,
    usedFallbackUI: false,
    trace: steps,
  };
  };

  const outcome = await runModes();
  return {
    ...outcome,
    vectorGrounding,
    liveBridges: discoveredBridges,
  };
}

async function renderLocalSummaryAndSmartSurface(params: {
  config: LLMConfig;
  question: string;
  sparql: string;
  result: QueryExecutionResult;
  schema: SchemaContext;
  vocabHits?: VocabularySearchHit[];
  upsertStep: (step: AgentTraceStep) => void;
  patchStep: (id: string, patch: Partial<AgentTraceStep>) => void;
}): Promise<{ a2uiMessages: A2UIMessage[] }> {
  const {
    config,
    question,
    sparql,
    result,
    schema,
    vocabHits = [],
    upsertStep,
    patchStep,
  } = params;

  upsertStep({
    id: "render",
    label: "Grounded Summary & Smart A2UI",
    status: "running",
    streamText: "",
  });

  let summaryText: string | undefined;
  let renderDuration = 0;
  let renderMetrics: AgentTraceStep["metrics"];
  let renderRaw: string | undefined;
  let summaryMessages: ChatMessage[] | undefined;

  if (result.rows.length > 0) {
    const sampleRows = result.rows.slice(0, 6).map((row) => {
      const compact: Record<string, string> = {};
      for (const v of result.vars) {
        compact[v] = row[v]?.value.slice(0, 90) ?? "";
      }
      return compact;
    });
    summaryMessages = [
      {
        role: "system",
        content:
          "Write 1 to 2 concise sentences summarizing ONLY the provided SPARQL query result rows. Never invent facts or numbers.",
      },
      {
        role: "user",
        content: `Question: ${question}\nTotal rows: ${result.rows.length}\nRows:\n${JSON.stringify(sampleRows)}`,
      },
    ];
    try {
      const sumRes = await callLLMWithMeta(config, summaryMessages, {
        temperature: 0,
        maxTokens: 100,
        onToken: (ev) =>
          patchStep("render", { streamText: ev.accumulated, metrics: ev.metrics }),
      });
      summaryText = sumRes.text;
      renderDuration = sumRes.elapsedMs;
      renderRaw = sumRes.text;
      renderMetrics = sumRes.metrics;
    } catch {
      summaryText = undefined;
    }
  }

  const followUps: SmartFollowUpOption[] = [];
  if (vocabHits.length > 0) {
    followUps.push({
      label: `Inspect resources linked to "${vocabHits[0].entry.label}"`,
      badge: "Instant SPARQL",
      prompt: `Find resources linked to ${vocabHits[0].entry.label}`,
      sparql: buildMultiEntityConnectionSparql(
        [vocabHits[0].entry.uri],
        schema.prefixes,
      ),
    });
  }
  if (schema.prefixes.dcat && schema.prefixes.schema) {
    followUps.push(
      {
        label: "List marine observatories",
        badge: "Instant SPARQL",
        sparql: buildTemplateSparql("observatories", { limit: 25 }),
      },
      {
        label: "Show measured variables",
        badge: "Instant SPARQL",
        sparql: buildTemplateSparql("env_variables", { limit: 25 }),
      },
    );
  }

  const smart = buildSmartA2UISurface({
    question,
    sparql,
    result,
    prefixes: schema.prefixes,
    summaryText,
    followUps,
  });

  patchStep("render", {
    status: "done",
    durationMs: renderDuration,
    summary: `Shape-aware A2UI: ${smart.layoutLabel}`,
    streamText: summaryText,
    rawOutput: renderRaw,
    promptMessages: summaryMessages,
    metrics: renderMetrics,
  });

  return { a2uiMessages: smart.messages };
}
