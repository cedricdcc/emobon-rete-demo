import { open, type Graph, type Row, type Term, type Triple } from "rete-graph";
import type {
  EntityInspection,
  EntityMatch,
  GraphMetadata,
  QueryExecutionResult,
  SchemaClassEntry,
  SchemaClassLink,
  SchemaContext,
  SchemaPredicateEntry,
  SerializedRow,
  SerializedTerm,
  TextSearchHit,
  VocabularyEntry,
} from "@/types/rdf";

type WorkerRequest =
  | { id: number; type: "openUrl"; payload: { url: string; sourceName: string } }
  | { id: number; type: "openBytes"; payload: { buffer: ArrayBuffer; sourceName: string } }
  | {
      id: number;
      type: "query";
      payload: { sparql: string; unionDefault: boolean; reason: boolean };
    }
  | { id: number; type: "introspectSchema"; payload: { title?: string } }
  | { id: number; type: "prefixSearch"; payload: { terms: string[]; limit?: number } }
  | { id: number; type: "textSearch"; payload: { words: string[]; limit?: number } }
  | { id: number; type: "inspectEntity"; payload: { uri: string; limit?: number } };

type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; isWasmTrap?: boolean };

function isWasmTrapError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    (typeof WebAssembly !== "undefined" &&
      err instanceof WebAssembly.RuntimeError) ||
    /table index is out of bounds|memory access out of bounds|unreachable|call_indirect/i.test(
      msg,
    )
  );
}

let currentGraph: Graph | null = null;
let currentMode: "remote" | "memory" = "remote";
let currentSourceName = "emobon.rete";

function freeCurrentGraph(): void {
  if (!currentGraph) return;
  try {
    (currentGraph as unknown as { free?: () => void }).free?.();
  } catch {
    // ignore cleanup failure on already-trapped graph handle
  }
  currentGraph = null;
}

const KNOWN_PREFIXES: Record<string, string> = {
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  owl: "http://www.w3.org/2002/07/owl#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
  dcat: "http://www.w3.org/ns/dcat#",
  dcterms: "http://purl.org/dc/terms/",
  schema: "https://schema.org/",
  schema_http: "http://schema.org/",
  foaf: "http://xmlns.com/foaf/0.1/",
  skos: "http://www.w3.org/2004/02/skos/core#",
  prov: "http://www.w3.org/ns/prov#",
  sh: "http://www.w3.org/ns/shacl#",
  void: "http://rdfs.org/ns/void#",
  geo: "http://www.opengis.net/ont/geosparql#",
  pcdm: "http://pcdm.org/models#",
  edam: "http://edamontology.org/",
  efo: "http://www.ebi.ac.uk/efo/",
  sosa: "http://www.w3.org/ns/sosa/",
  qudt: "http://qudt.org/schema/qudt/",
  emobon: "https://data.emobon.embrc.eu/ns/core#",
  emobon_sampling: "https://data.emobon.embrc.eu/ns/sampling#",
  emobon_product: "https://data.emobon.embrc.eu/ns/product#",
  emobon_legacy: "http://www.embrc.eu/emobon/EmoBonOntology#",
  csvw: "http://www.w3.org/ns/csvw#",
  dwc: "http://rs.tdwg.org/dwc/terms/",
  mr: "http://marineregions.org/ns/ontology#",
  mr_placetypes: "http://marineregions.org/ns/placetypes#",
};

function serializeTerm(term: Term): SerializedTerm {
  return {
    kind: term.kind,
    value: term.value,
    datatype: term.datatype ?? null,
    lang: term.lang ?? null,
  };
}

function extractClassLinks(g: Graph, limit = 400): SchemaClassLink[] {
  try {
    const schemaInfo = g.schema();
    const sorted = [...(schemaInfo.relations ?? [])].sort((a, b) => b[3] - a[3]);
    return sorted.slice(0, limit).map(([subjectClass, predicate, objectClass, count]) => ({
      subjectClass,
      predicate,
      objectClass,
      count,
    }));
  } catch {
    return [];
  }
}

function buildMetadata(g: Graph): GraphMetadata {
  return {
    mode: currentMode,
    sourceName: currentSourceName,
    info: g.info(),
    card: g.card(),
    stats: g.stats(),
    contentHash: g.contentHash(),
    graphNames: g.graphNames(),
    classLinks: extractClassLinks(g),
  };
}

function toCurie(iri: string, prefixes: Record<string, string>): string {
  let bestPfx = "";
  let bestNs = "";
  for (const [pfx, ns] of Object.entries(prefixes)) {
    if (iri.startsWith(ns) && ns.length > bestNs.length) {
      bestPfx = pfx;
      bestNs = ns;
    }
  }
  if (bestPfx) {
    const local = iri.slice(bestNs.length);
    if (local && !local.includes(" ")) {
      return `${bestPfx}:${local}`;
    }
  }
  return iri;
}

function formatShortTerm(
  term: Term | undefined,
  prefixes: Record<string, string>,
  maxLen = 100,
): string {
  if (!term) return "";
  if (term.kind === "iri") return toCurie(term.value, prefixes);
  if (term.kind === "bnode") return `_:${term.value.slice(0, 12)}`;
  if (term.value.length > maxLen) {
    return `${term.value.slice(0, maxLen - 3)}...`;
  }
  return term.value;
}

const META_VOCAB_CLASSES = new Set([
  "http://www.w3.org/2002/07/owl#ObjectProperty",
  "http://www.w3.org/2002/07/owl#DatatypeProperty",
  "http://www.w3.org/2002/07/owl#AnnotationProperty",
  "http://www.w3.org/2002/07/owl#Class",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#Property",
  "http://www.w3.org/2000/01/rdf-schema#Class",
]);

function cleanVocabLabel(rawLabel: string | undefined, uri: string, prefixes: Record<string, string>): string {
  const trimmed = rawLabel?.trim() ?? "";
  if (trimmed && !/^(file|https?):\/\//i.test(trimmed)) {
    return trimmed;
  }
  const curie = toCurie(uri, prefixes);
  if (curie !== uri && curie.includes(":")) {
    return curie.split(":").slice(1).join(":").replace(/[_-]+/g, " ");
  }
  const parts = uri.split(/[/#&?]+/).filter((seg) => seg && !seg.startsWith("index.php"));
  return (parts[parts.length - 1] ?? uri).replace(/[_-]+/g, " ");
}

function extractVocabulary(
  g: Graph,
  classes: SchemaClassEntry[],
  prefixes: Record<string, string>,
  hasNamedGraphs: boolean,
  cap = 220,
): VocabularyEntry[] {
  const opts = { unionDefault: hasNamedGraphs };
  const entries: VocabularyEntry[] = [];
  const seen = new Set<string>();

  for (const cls of classes) {
    if (entries.length >= cap) break;
    if (META_VOCAB_CLASSES.has(cls.iri)) continue;
    if (cls.count < 1 || cls.count > 80) continue;
    try {
      const rows = g.query(
        `SELECT ?s ?lbl WHERE {
          ?s a <${cls.iri}> .
          FILTER(isIRI(?s))
          OPTIONAL { ?s <https://schema.org/name> ?lbl1 }
          OPTIONAL { ?s <http://purl.org/dc/terms/title> ?lbl2 }
          OPTIONAL { ?s <http://www.w3.org/2004/02/skos/core#prefLabel> ?lbl3 }
          OPTIONAL { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?lbl4 }
          OPTIONAL { ?s <http://xmlns.com/foaf/0.1/name> ?lbl5 }
          BIND(COALESCE(?lbl1, ?lbl2, ?lbl3, ?lbl4, ?lbl5) AS ?lbl)
        } LIMIT 50`,
        opts,
      ) as Row[];
      for (const r of rows) {
        const uri = r.s?.value;
        if (!uri || uri.startsWith("file://") || uri.startsWith("_:")) continue;
        const key = `${cls.iri}|${uri}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          uri,
          label: cleanVocabLabel(r.lbl?.value, uri, prefixes),
          classIri: cls.iri,
          classCurie: cls.curie,
        });
        if (entries.length >= cap) break;
      }
    } catch {
      // ignore if COALESCE or query isn't supported on an edge case
    }
  }

  return entries;
}

function executeIntrospection(title?: string): SchemaContext {
  if (!currentGraph) {
    throw new Error("No .rete graph is currently open.");
  }
  const g = currentGraph;
  const info = g.info();
  const card = g.card();
  const hasNamedGraphs = info.namedGraphs > 0 || g.graphNames().length > 0;
  const opts = { unionDefault: hasNamedGraphs };

  const countRows = g.query("SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }", opts) as Row[];
  const tripleCount =
    countRows.length > 0 && countRows[0].n
      ? Number(countRows[0].n.value)
      : info.quads;

  const classRows = g.query(
    "SELECT ?type (COUNT(?s) AS ?n) WHERE { ?s a ?type } GROUP BY ?type ORDER BY DESC(?n) LIMIT 60",
    opts,
  ) as Row[];

  const predRows = g.query(
    "SELECT ?p (COUNT(*) AS ?n) WHERE { ?s ?p ?o } GROUP BY ?p ORDER BY DESC(?n) LIMIT 80",
    opts,
  ) as Row[];

  const usedIris = new Set<string>();
  for (const r of classRows) if (r.type) usedIris.add(r.type.value);
  for (const r of predRows) if (r.p) usedIris.add(r.p.value);

  const prefixes: Record<string, string> = {
    rdf: KNOWN_PREFIXES.rdf,
    rdfs: KNOWN_PREFIXES.rdfs,
    xsd: KNOWN_PREFIXES.xsd,
  };
  for (const [pfx, ns] of Object.entries(KNOWN_PREFIXES)) {
    for (const iri of usedIris) {
      if (iri.startsWith(ns)) {
        prefixes[pfx] = ns;
        break;
      }
    }
  }

  const classes: SchemaClassEntry[] = [];
  for (const r of classRows) {
    const clsIri = r.type?.value;
    if (!clsIri) continue;
    const clsCount = Number(r.n?.value ?? 0);
    const clsPredRows = g.query(
      `SELECT ?p (COUNT(*) AS ?n) WHERE { ?s a <${clsIri}> ; ?p ?o } GROUP BY ?p ORDER BY DESC(?n) LIMIT 14`,
      opts,
    ) as Row[];

    const predicates = clsPredRows
      .filter((pr) => pr.p && pr.p.value !== `${KNOWN_PREFIXES.rdf}type`)
      .slice(0, 12)
      .map((pr) => ({
        iri: pr.p.value,
        curie: toCurie(pr.p.value, prefixes),
        count: Number(pr.n?.value ?? 0),
      }));

    const sampleRows = g.query(
      `SELECT ?s ?p ?o WHERE { ?s a <${clsIri}> ; ?p ?o . FILTER(?p != <${KNOWN_PREFIXES.rdf}type>) } LIMIT 2`,
      opts,
    ) as Row[];

    const sampleTriples = sampleRows.map((sr) => ({
      s: formatShortTerm(sr.s, prefixes),
      p: formatShortTerm(sr.p, prefixes, 80),
      o: formatShortTerm(sr.o, prefixes, 110),
    }));

    classes.push({
      iri: clsIri,
      curie: toCurie(clsIri, prefixes),
      count: clsCount,
      predicates,
      sampleTriples,
    });
  }

  const predicates: SchemaPredicateEntry[] = [];
  for (const r of predRows) {
    const pIri = r.p?.value;
    if (!pIri) continue;
    const valRows = g.query(
      `SELECT DISTINCT ?o WHERE { ?s <${pIri}> ?o } LIMIT 2`,
      opts,
    ) as Row[];
    predicates.push({
      iri: pIri,
      curie: toCurie(pIri, prefixes),
      count: Number(r.n?.value ?? 0),
      sampleValues: valRows.map((vr) => formatShortTerm(vr.o, prefixes, 90)),
    });
  }

  const cardTitle =
    card && typeof card.title === "string" && card.title
      ? card.title
      : title || currentSourceName;

  const baseLinks = extractClassLinks(g, 400);
  const seenLinkKeys = new Set(
    baseLinks.map((l) => `${l.subjectClass}|${l.predicate}|${l.objectClass}`),
  );
  const linkedSubjects = new Set(baseLinks.map((l) => l.subjectClass));
  let probeBudget = 15;
  for (const cls of classes) {
    if (probeBudget <= 0 || baseLinks.length >= 400) break;
    if (cls.count > 1000 && linkedSubjects.has(cls.iri)) continue;
    probeBudget -= 1;
    try {
      const bridgeRows = g.query(
        `SELECT ?p ?oType (COUNT(*) AS ?n) WHERE {
          ?s a <${cls.iri}> ; ?p ?o .
          FILTER(?p != <${KNOWN_PREFIXES.rdf}type> && isIRI(?o))
          ?o a ?oType .
        } GROUP BY ?p ?oType ORDER BY DESC(?n) LIMIT 12`,
        opts,
      ) as Row[];
      for (const br of bridgeRows) {
        const p = br.p?.value;
        const oType = br.oType?.value;
        if (!p || !oType) continue;
        const key = `${cls.iri}|${p}|${oType}`;
        if (seenLinkKeys.has(key)) continue;
        seenLinkKeys.add(key);
        baseLinks.push({
          subjectClass: cls.iri,
          predicate: p,
          objectClass: oType,
          count: Number(br.n?.value ?? 1),
        });
      }
    } catch {
      // ignore low-count bridge probe error
    }
  }

  return {
    title: cardTitle,
    generatedAt: new Date().toISOString(),
    tripleCount,
    hasNamedGraphs,
    prefixes,
    classes,
    predicates,
    classLinks: baseLinks,
    vocabulary: extractVocabulary(g, classes, prefixes, hasNamedGraphs),
    card: card ?? undefined,
  };
}

function runPrefixSearch(terms: string[], limit = 8): EntityMatch[] {
  if (!currentGraph || terms.length === 0) return [];
  const seen = new Set<string>();
  const matches: EntityMatch[] = [];

  for (const rawTerm of terms) {
    const clean = rawTerm.trim();
    if (clean.length < 2) continue;
    const variants = Array.from(
      new Set([
        clean,
        clean.toUpperCase(),
        clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase(),
        clean.toLowerCase(),
      ]),
    );
    for (const v of variants) {
      if (matches.length >= limit) break;
      try {
        const hits = currentGraph.prefixSearch(v, Math.min(limit, 5));
        for (const h of hits) {
          if (!seen.has(h.subject)) {
            seen.add(h.subject);
            matches.push({ label: h.label, subject: h.subject });
            if (matches.length >= limit) break;
          }
        }
      } catch {
        // Label index may not exist in dropped custom .rete files
      }
    }
    if (matches.length >= limit) break;
  }

  return matches;
}

function runTextSearch(words: string[], limit = 8): TextSearchHit[] {
  if (!currentGraph || words.length === 0) return [];
  const g = currentGraph;
  const hasNamed = g.info().namedGraphs > 0 || g.graphNames().length > 0;
  const opts = { unionDefault: hasNamed };

  const cleanWords = words.map((w) => w.trim()).filter((w) => w.length >= 2);
  if (cleanWords.length === 0) return [];

  let subjects: string[] = [];
  try {
    if (cleanWords.length > 1) {
      subjects = g.textSearch(cleanWords.join(" "), { limit });
    }
    if (subjects.length === 0) {
      const seen = new Set<string>();
      for (const w of cleanWords) {
        const hits = g.textSearch(w, { limit });
        for (const s of hits) {
          if (!seen.has(s)) {
            seen.add(s);
            subjects.push(s);
            if (subjects.length >= limit) break;
          }
        }
        if (subjects.length >= limit) break;
      }
    }
  } catch {
    return [];
  }

  return subjects.slice(0, limit).map((subject) => {
    const types: string[] = [];
    let label: string | undefined;
    if (subject.startsWith("http") || subject.startsWith("urn:")) {
      try {
        const typeRows = g.query(
          `SELECT DISTINCT ?t WHERE { <${subject}> a ?t } LIMIT 4`,
          opts,
        ) as Row[];
        for (const r of typeRows) {
          if (r.t?.value) types.push(r.t.value);
        }
        const labelRows = g.query(
          `SELECT ?lbl WHERE {
            <${subject}> ?p ?lbl .
            FILTER(?p IN (
              <http://purl.org/dc/terms/title>,
              <https://schema.org/name>,
              <http://www.w3.org/2000/01/rdf-schema#label>,
              <http://www.w3.org/2004/02/skos/core#prefLabel>,
              <http://xmlns.com/foaf/0.1/name>
            ))
          } LIMIT 1`,
          opts,
        ) as Row[];
        label = labelRows[0]?.lbl?.value;
      } catch {
        // ignore lookup errors on unusual IRIs
      }
    }
    return { subject, label, types };
  });
}

function runInspectEntity(uri: string, limit = 25): EntityInspection {
  if (!currentGraph) {
    throw new Error("No .rete graph is currently loaded.");
  }
  const g = currentGraph;
  const hasNamed = g.info().namedGraphs > 0 || g.graphNames().length > 0;
  const opts = { unionDefault: hasNamed };

  const safeUri = uri.replace(/[<>]/g, "").trim();
  const outRows = g.query(
    `SELECT ?p ?o WHERE { <${safeUri}> ?p ?o } LIMIT ${Math.min(40, Math.max(1, limit))}`,
    opts,
  ) as Row[];
  const inRows = g.query(
    `SELECT ?s ?p WHERE { ?s ?p <${safeUri}> } LIMIT 12`,
    opts,
  ) as Row[];

  const types: string[] = [];
  const outgoing: EntityInspection["outgoing"] = [];
  for (const r of outRows) {
    const p = r.p?.value;
    const o = r.o;
    if (!p || !o) continue;
    if (p === `${KNOWN_PREFIXES.rdf}type` && o.kind === "iri") {
      types.push(o.value);
    } else {
      outgoing.push({ p, o: o.value, oKind: o.kind });
    }
  }

  const incoming: EntityInspection["incoming"] = [];
  for (const r of inRows) {
    if (r.s?.value && r.p?.value) {
      incoming.push({ s: r.s.value, p: r.p.value });
    }
  }

  return { uri: safeUri, types, outgoing, incoming };
}

async function handleMessage(msg: WorkerRequest): Promise<void> {
  const reply = (response: WorkerResponse) => {
    self.postMessage(response);
  };

  try {
    switch (msg.type) {
      case "openUrl": {
        freeCurrentGraph();
        currentGraph = await open(msg.payload.url);
        currentMode = "remote";
        currentSourceName = msg.payload.sourceName;
        reply({ id: msg.id, ok: true, result: buildMetadata(currentGraph) });
        break;
      }
      case "openBytes": {
        freeCurrentGraph();
        currentGraph = await open(new Uint8Array(msg.payload.buffer));
        currentMode = "memory";
        currentSourceName = msg.payload.sourceName;
        reply({ id: msg.id, ok: true, result: buildMetadata(currentGraph) });
        break;
      }
      case "query": {
        if (!currentGraph) {
          throw new Error("No .rete graph is currently loaded.");
        }
        const before = currentGraph.stats();
        const t0 = performance.now();
        const rawResult = currentGraph.query(msg.payload.sparql, {
          unionDefault: msg.payload.unionDefault,
          reason: msg.payload.reason,
        });
        const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
        const warnings = currentGraph.lastWarnings();
        const after = currentGraph.stats();
        const deltaStats =
          before && after
            ? {
                requests: Math.max(0, after.requests - before.requests),
                bytes: Math.max(0, after.bytes - before.bytes),
              }
            : null;

        let result: QueryExecutionResult;

        if (typeof rawResult === "boolean") {
          result = {
            resultType: "ask",
            vars: ["result"],
            rows: [
              {
                result: {
                  kind: "literal",
                  value: String(rawResult),
                  datatype: "http://www.w3.org/2001/XMLSchema#boolean",
                  lang: null,
                },
              },
            ],
            booleanResult: rawResult,
            warnings,
            elapsedMs,
            stats: after,
            deltaStats,
          };
        } else if (
          Array.isArray(rawResult) &&
          rawResult.length > 0 &&
          Array.isArray(rawResult[0])
        ) {
          const triples = (rawResult as Triple[]).map(
            ([s, p, o]) =>
              [serializeTerm(s), serializeTerm(p), serializeTerm(o)] as [
                SerializedTerm,
                SerializedTerm,
                SerializedTerm,
              ],
          );
          const rows: SerializedRow[] = triples.map(([s, p, o]) => ({
            subject: s,
            predicate: p,
            object: o,
          }));
          result = {
            resultType: "construct",
            vars: ["subject", "predicate", "object"],
            rows,
            triples,
            warnings,
            elapsedMs,
            stats: after,
            deltaStats,
          };
        } else {
          const selectRows = rawResult as Row[];
          const varSet = new Set<string>();
          for (const row of selectRows) {
            for (const key of Object.keys(row)) {
              varSet.add(key);
            }
          }
          const vars = Array.from(varSet);
          const serializedRows: SerializedRow[] = selectRows.map((row) => {
            const out: SerializedRow = {};
            for (const v of vars) {
              const term = row[v];
              out[v] = term ? serializeTerm(term) : null;
            }
            return out;
          });
          result = {
            resultType: "select",
            vars,
            rows: serializedRows,
            warnings,
            elapsedMs,
            stats: after,
            deltaStats,
          };
        }

        reply({ id: msg.id, ok: true, result });
        break;
      }
      case "introspectSchema": {
        const schema = executeIntrospection(msg.payload.title);
        reply({ id: msg.id, ok: true, result: schema });
        break;
      }
      case "prefixSearch": {
        const matches = runPrefixSearch(
          msg.payload.terms,
          msg.payload.limit ?? 8,
        );
        reply({ id: msg.id, ok: true, result: matches });
        break;
      }
      case "textSearch": {
        const hits = runTextSearch(
          msg.payload.words,
          msg.payload.limit ?? 8,
        );
        reply({ id: msg.id, ok: true, result: hits });
        break;
      }
      case "inspectEntity": {
        const inspection = runInspectEntity(
          msg.payload.uri,
          msg.payload.limit ?? 25,
        );
        reply({ id: msg.id, ok: true, result: inspection });
        break;
      }
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isWasmTrap = isWasmTrapError(err);
    reply({
      id: msg.id,
      ok: false,
      error: `[Rete WASM ${msg.type}] ${rawMsg}`,
      isWasmTrap,
    });
  }
}

let workQueue: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  workQueue = workQueue.then(() => handleMessage(event.data));
};
