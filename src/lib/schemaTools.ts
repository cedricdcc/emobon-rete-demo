import type {
  SchemaClassEntry,
  SchemaClassLink,
  SchemaContext,
  SchemaPredicateEntry,
  VocabularyEntry,
} from "../types/rdf.ts";

function shortenIriLocal(
  iri: string,
  prefixes?: Record<string, string>,
): string {
  if (!iri) return "";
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

const GENERIC_SYNONYMS: Record<string, string[]> = {
  variable: ["variable", "measured", "property", "parameter", "observation", "value", "env"],
  variables: ["variable", "measured", "property", "parameter", "observation", "value"],
  env: ["variable", "measured", "property", "definedterm", "envo"],
  environmental: ["variable", "measured", "property", "definedterm", "envo"],
  measurement: ["measurement", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured", "property", "value"],
  measurements: ["measurements", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured", "property", "value"],
  surface: ["surface", "surf", "variable", "measured"],
  surf: ["surf", "surface", "variable", "measured"],
  subsurface: ["subsurface", "subsurf", "sampledepth"],
  temperature: ["temperature", "temp", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured"],
  temp: ["temp", "temperature", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured"],
  salinity: ["salinity", "sal", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured"],
  sal: ["sal", "salinity", "numeric", "qudt", "sosa", "observed", "observation", "result", "unit", "variable", "measured"],
  highest: ["numeric", "value", "qudt", "observation", "result", "size"],
  lowest: ["numeric", "value", "qudt", "observation", "result", "size"],
  conductivity: ["conductivity", "conduc", "variable", "measured"],
  dissolved: ["dissolved", "diss", "doxm"],
  oxygen: ["oxygen", "doxm", "diss"],
  observatory: ["observatory", "obs", "spatial", "location", "crate"],
  observatories: ["observatory", "obs", "spatial", "location", "crate"],
  location: ["spatial", "bbox", "geometry", "wkt", "place", "location", "geo"],
  coordinates: ["spatial", "bbox", "geometry", "wkt", "location", "point"],
  where: ["spatial", "bbox", "location", "place", "url"],
  map: ["spatial", "bbox", "geometry", "wkt", "location"],
  file: ["media", "download", "content", "encoding", "format", "part", "size"],
  files: ["media", "download", "content", "encoding", "format", "part", "size"],
  format: ["encoding", "format", "mime", "media"],
  size: ["content", "size", "bytes"],
  person: ["person", "creator", "contributor", "author", "name", "mbox", "email"],
  people: ["person", "creator", "contributor", "author", "name", "mbox", "email"],
  author: ["creator", "contributor", "person", "name"],
  contact: ["contact", "email", "mbox", "url", "person", "organization"],
  organization: ["organization", "publisher", "provider", "maintainer", "affiliation"],
  publisher: ["publisher", "organization", "provider"],
  topic: ["theme", "keyword", "concept", "label"],
  theme: ["theme", "concept", "preflabel", "keyword"],
  software: ["software", "application", "version", "instrument", "member"],
  tool: ["software", "application", "instrument", "version"],
  date: ["date", "published", "modified", "generated", "temporal", "time"],
};

export function expandQueryTokens(query: string): string[] {
  const raw = query
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 2);

  const expanded = new Set<string>(raw);
  for (const tok of raw) {
    const syns = GENERIC_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) expanded.add(s);
    }
  }
  return Array.from(expanded);
}

function tokenizeText(text: string): string {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_/:.#-]+/g, " ")
    .toLowerCase();
}

export interface VocabularySearchHit {
  entry: VocabularyEntry;
  score: number;
}

const VOCAB_ABBREV_SYNONYMS: Record<string, string[]> = {
  surface: ["surf", "surface"],
  surf: ["surface", "surf"],
  subsurface: ["subsurf", "sampledepth", "subsurface"],
  subsurf: ["subsurface", "sampledepth", "subsurf"],
  temperature: ["temp", "temperature"],
  temp: ["temperature", "temp"],
  salinity: ["sal", "salinity"],
  sal: ["salinity", "sal"],
  conductivity: ["conduc", "conductivity"],
  dissolved: ["diss", "doxm", "dissolved"],
  oxygen: ["doxm", "diss", "oxygen"],
  chlorophyll: ["chlorophyll", "chl"],
  nitrate: ["nitrate", "ntra"],
  nitrite: ["nitrite", "ntri"],
  silicate: ["silicate", "slca"],
  density: ["density", "sigt"],
  water: ["water", "sea"],
};

const VOCAB_STOPWORDS = new Set([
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
  "have",
  "has",
  "are",
  "was",
  "were",
  "highest",
  "lowest",
  "average",
  "mean",
  "most",
  "least",
  "measurement",
  "measurements",
  "measured",
  "observatory",
  "observatories",
  "station",
  "stations",
  "value",
  "values",
  "data",
  "dataset",
  "datasets",
  "catalogue",
  "catalog",
]);

const VOCAB_ABBREV_WORDS = new Set([
  "temp",
  "sal",
  "surf",
  "subsurf",
  "sampledepth",
  "conduc",
  "diss",
  "doxm",
  "chl",
  "ntra",
  "ntri",
  "slca",
  "sigt",
]);

function splitWords(text: string): string[] {
  return tokenizeText(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
}

export function searchVocabulary(
  schema: SchemaContext,
  query: string,
  limit = 8,
): VocabularySearchHit[] {
  const vocab = schema.vocabulary ?? [];
  if (vocab.length === 0) return [];
  const rawTokens = query
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 2 && !VOCAB_STOPWORDS.has(t));
  if (rawTokens.length === 0) return [];

  const synTokens = new Set<string>();
  for (const tok of rawTokens) {
    const syns = VOCAB_ABBREV_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) {
        if (!rawTokens.includes(s)) synTokens.add(s);
      }
    }
  }
  const allTokens = Array.from(new Set([...rawTokens, ...synTokens]));

  const scored: VocabularySearchHit[] = [];
  for (const entry of vocab) {
    const uriFragment = entry.uri.split(/[/#]/).filter(Boolean).slice(-2).join(" ");
    const labelWords = splitWords(entry.label);
    const fragWords = splitWords(uriFragment);
    const clsWords = splitWords(entry.classCurie);

    let score = 0;
    let distinctHits = 0;
    let abbrevBonusApplied = false;

    for (const tok of allTokens) {
      const isRaw = rawTokens.includes(tok);
      let hit = false;

      if (isRaw) {
        if (labelWords.some((w) => w === tok)) {
          score += 5;
          hit = true;
        } else if (
          tok.length >= 5 &&
          labelWords.some((w) => w.startsWith(tok) || (w.length >= 4 && tok.startsWith(w)))
        ) {
          score += 3;
          hit = true;
        }

        if (fragWords.some((w) => w === tok)) {
          score += 4;
          hit = true;
        } else if (
          tok.length >= 5 &&
          fragWords.some((w) => w.startsWith(tok) || (w.length >= 4 && tok.startsWith(w)))
        ) {
          score += 2.5;
          hit = true;
        }
      } else {
        // Synonym expansion requires exact word boundary match so "temp" never matches "temporal"
        if (labelWords.some((w) => w === tok)) {
          score += 4;
          hit = true;
        }
        if (fragWords.some((w) => w === tok)) {
          score += 3.5;
          hit = true;
        }
        if (hit && !abbrevBonusApplied && VOCAB_ABBREV_WORDS.has(tok)) {
          score += 1.5;
          abbrevBonusApplied = true;
        }
      }

      if (hit) distinctHits += 1;
    }

    if (distinctHits > 0) {
      for (const tok of allTokens) {
        if (clsWords.some((w) => w === tok)) {
          score += 0.8;
        }
      }
      if (distinctHits >= 2) {
        score += distinctHits * 2;
      }
      scored.push({ entry, score });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

export interface SchemaSearchResult {
  classes: { curie: string; iri: string; count: number; topPredicates: string[]; score: number }[];
  predicates: { curie: string; iri: string; count: number; sampleValues: string[]; score: number }[];
  links: { path: string; count: number; score: number }[];
}

export function searchSchema(
  schema: SchemaContext,
  query: string,
  limit = 8,
): SchemaSearchResult {
  const tokens = expandQueryTokens(query);

  const scoreText = (haystack: string, weight = 1): number => {
    const norm = tokenizeText(haystack);
    let score = 0;
    for (const tok of tokens) {
      if (norm.includes(tok)) {
        score += weight;
      }
    }
    return score;
  };

  const vocabMatches = searchVocabulary(schema, query, 10);
  const classBoost = new Map<string, number>();
  for (const vm of vocabMatches) {
    classBoost.set(
      vm.entry.classIri,
      Math.max(classBoost.get(vm.entry.classIri) ?? 0, vm.score),
    );
  }

  const scoredClasses = schema.classes
    .map((c: SchemaClassEntry) => {
      let s =
        scoreText(c.curie, 3) +
        scoreText(c.iri, 2) +
        (classBoost.get(c.iri) ?? 0) * 1.5;
      for (const p of c.predicates) s += scoreText(p.curie, 1.2);
      for (const t of c.sampleTriples) {
        s += scoreText(`${t.p} ${t.o}`, 1.5);
      }
      return {
        curie: c.curie,
        iri: c.iri,
        count: c.count,
        topPredicates: c.predicates.slice(0, 5).map((p) => p.curie),
        score: s,
      };
    })
    .filter((x) => x.score > 0 || tokens.length === 0)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit);

  const scoredPreds = schema.predicates
    .map((p: SchemaPredicateEntry) => {
      let s = scoreText(p.curie, 5) + scoreText(p.iri, 2);
      let sampleScore = 0;
      for (const v of p.sampleValues) {
        sampleScore += scoreText(v, 1);
      }
      s += Math.min(2, sampleScore);
      return {
        curie: p.curie,
        iri: p.iri,
        count: p.count,
        sampleValues: p.sampleValues.slice(0, 5),
        score: s,
      };
    })
    .filter((x) => x.score > 0 || tokens.length === 0)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit);

  const scoredLinks = (schema.classLinks ?? [])
    .map((l: SchemaClassLink) => {
      const sC = shortenIriLocal(l.subjectClass, schema.prefixes);
      const pC = shortenIriLocal(l.predicate, schema.prefixes);
      const oC = l.objectClass.startsWith("(")
        ? l.objectClass
        : shortenIriLocal(l.objectClass, schema.prefixes);
      const pathStr = `(${sC}) --${pC}--> (${oC})`;
      const s = scoreText(`${sC} ${pC} ${oC}`, 2);
      return { path: pathStr, count: l.count, score: s };
    })
    .filter((x) => x.score > 0 || tokens.length === 0)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit);

  return {
    classes: scoredClasses,
    predicates: scoredPreds,
    links: scoredLinks,
  };
}

export interface PropertyPathMatch {
  hops: number;
  arrowPath: string;
  sparqlPattern: string;
  minEdgeCount: number;
}

interface BfsEdge {
  to: string;
  predicate: string;
  reverse: boolean;
  count: number;
}

export function findPropertyPaths(
  schema: SchemaContext,
  fromQuery: string,
  toQuery: string,
  maxHops = 3,
): PropertyPathMatch[] {
  const links = schema.classLinks ?? [];
  if (links.length === 0) return [];

  const adj = new Map<string, BfsEdge[]>();
  const addEdge = (from: string, edge: BfsEdge) => {
    const list = adj.get(from) ?? [];
    list.push(edge);
    adj.set(from, list);
  };

  const allNodes = new Set<string>();
  for (const l of links) {
    allNodes.add(l.subjectClass);
    addEdge(l.subjectClass, {
      to: l.objectClass,
      predicate: l.predicate,
      reverse: false,
      count: l.count,
    });
    if (!l.objectClass.startsWith("(")) {
      allNodes.add(l.objectClass);
      addEdge(l.objectClass, {
        to: l.subjectClass,
        predicate: l.predicate,
        reverse: true,
        count: l.count,
      });
    }
  }

  const resolveTargets = (
    query: string,
  ): { nodes: Set<string>; predicates: Set<string> } => {
    const trimmed = query.trim().toLowerCase();
    const nodes = new Set<string>();
    const predicates = new Set<string>();

    // 1. Exact CURIE or IRI match takes strict priority
    for (const n of allNodes) {
      const curie = shortenIriLocal(n, schema.prefixes).toLowerCase();
      if (curie === trimmed || n.toLowerCase() === trimmed) {
        nodes.add(n);
      }
    }
    for (const p of schema.predicates) {
      const curie = shortenIriLocal(p.iri, schema.prefixes).toLowerCase();
      if (curie === trimmed || p.iri.toLowerCase() === trimmed) {
        predicates.add(p.iri);
      }
    }
    if (nodes.size > 0 || predicates.size > 0) {
      return { nodes, predicates };
    }

    // 2. Tokenized / synonym match over local names (ignoring bare prefix names)
    const strippedQuery = trimmed.includes(":")
      ? trimmed.split(":").slice(1).join(":")
      : trimmed;
    const prefixNames = new Set(Object.keys(schema.prefixes).map((k) => k.toLowerCase()));
    const qTokens = expandQueryTokens(strippedQuery).filter(
      (t) => !prefixNames.has(t),
    );
    if (qTokens.length === 0) {
      return { nodes, predicates };
    }

    const localPart = (iri: string) => {
      const curie = shortenIriLocal(iri, schema.prefixes);
      const afterColon = curie.includes(":") ? curie.split(":").slice(1).join(":") : curie;
      return tokenizeText(afterColon);
    };

    for (const n of allNodes) {
      const norm = localPart(n);
      if (qTokens.some((t) => norm.includes(t))) nodes.add(n);
    }
    for (const p of schema.predicates) {
      const norm = localPart(p.iri);
      if (qTokens.some((t) => norm.includes(t))) predicates.add(p.iri);
    }
    return { nodes, predicates };
  };

  const fromResolved = resolveTargets(fromQuery);
  const toResolved = resolveTargets(toQuery);

  if (fromResolved.nodes.size === 0 && fromResolved.predicates.size > 0) {
    for (const l of links) {
      if (fromResolved.predicates.has(l.predicate)) {
        fromResolved.nodes.add(l.subjectClass);
      }
    }
  }
  if (fromResolved.nodes.size === 0) {
    for (const c of schema.classes.slice(0, 3)) {
      if (allNodes.has(c.iri)) fromResolved.nodes.add(c.iri);
    }
  }

  const results: PropertyPathMatch[] = [];
  const seenSignatures = new Set<string>();

  interface QueueItem {
    node: string;
    steps: {
      from: string;
      predicate: string;
      to: string;
      reverse: boolean;
      count: number;
    }[];
    visited: Set<string>;
  }

  const queue: QueueItem[] = Array.from(fromResolved.nodes).map((n) => ({
    node: n,
    steps: [],
    visited: new Set([n]),
  }));

  while (queue.length > 0 && results.length < 8) {
    const cur = queue.shift()!;
    if (cur.steps.length >= maxHops) continue;

    const edges = [...(adj.get(cur.node) ?? [])].sort((a, b) => b.count - a.count);
    for (const edge of edges) {
      const nextSteps = [
        ...cur.steps,
        {
          from: cur.node,
          predicate: edge.predicate,
          to: edge.to,
          reverse: edge.reverse,
          count: edge.count,
        },
      ];

      const reachedTarget =
        toResolved.nodes.has(edge.to) || toResolved.predicates.has(edge.predicate);

      if (reachedTarget) {
        const sig = nextSteps
          .map((s) => `${s.from}|${s.reverse ? "^" : ""}${s.predicate}|${s.to}`)
          .join(";");
        if (!seenSignatures.has(sig)) {
          seenSignatures.add(sig);
          const arrowParts: string[] = [
            `(${shortenIriLocal(nextSteps[0].from, schema.prefixes)})`,
          ];
          const tripleParts: string[] = [];
          const startClass = shortenIriLocal(nextSteps[0].from, schema.prefixes);
          if (!startClass.startsWith("(")) {
            tripleParts.push(`?n0 a ${startClass} .`);
          }
          nextSteps.forEach((st, idx) => {
            const pCurie = shortenIriLocal(st.predicate, schema.prefixes);
            const targetCurie = st.to.startsWith("(")
              ? st.to
              : shortenIriLocal(st.to, schema.prefixes);
            arrowParts.push(`${st.reverse ? "^" : ""}${pCurie}--> (${targetCurie})`);
            const vLeft = `?n${idx}`;
            const vRight = idx === nextSteps.length - 1 ? "?target" : `?n${idx + 1}`;
            if (st.reverse) {
              tripleParts.push(`${vRight} ${pCurie} ${vLeft} .`);
            } else {
              tripleParts.push(`${vLeft} ${pCurie} ${vRight} .`);
            }
          });

          results.push({
            hops: nextSteps.length,
            arrowPath: arrowParts.join(" --"),
            sparqlPattern: tripleParts.join(" "),
            minEdgeCount: Math.min(...nextSteps.map((s) => s.count)),
          });
        }
      }

      if (
        !edge.to.startsWith("(") &&
        !cur.visited.has(edge.to) &&
        nextSteps.length < maxHops
      ) {
        const nextVisited = new Set(cur.visited);
        nextVisited.add(edge.to);
        queue.push({
          node: edge.to,
          steps: nextSteps,
          visited: nextVisited,
        });
      }
    }
  }

  return results
    .sort((a, b) => a.hops - b.hops || b.minEdgeCount - a.minEdgeCount)
    .slice(0, 5);
}

export interface SchemaLintIssue {
  term: string;
  suggestions: string[];
}

export function lintSparqlAgainstSchema(
  sparql: string,
  schema: SchemaContext,
): SchemaLintIssue[] {
  const bodyOnly = sparql.replace(
    /^\s*PREFIX\s+[A-Za-z0-9_-]*\s*:\s*<[^>]+>\s*/gim,
    "",
  );
  const knownCuries = new Set([
    ...schema.predicates.map((p) => p.curie),
    ...schema.classes.map((c) => c.curie),
  ]);

  const used = Array.from(
    bodyOnly.matchAll(/\b([a-z][a-z0-9_-]*:[A-Za-z0-9_-]+)\b/g),
  ).map((m) => m[1]);

  const issues: SchemaLintIssue[] = [];
  const seen = new Set<string>();

  for (const term of used) {
    if (seen.has(term)) continue;
    seen.add(term);
    if (
      knownCuries.has(term) ||
      term.startsWith("xsd:") ||
      term.startsWith("rdf:") ||
      term.startsWith("rdfs:")
    ) {
      continue;
    }
    const local = term.split(":")[1] ?? term;
    const matched = searchSchema(schema, local, 4);
    const suggestions = [
      ...matched.predicates.map((p) => p.curie),
      ...matched.classes.map((c) => c.curie),
    ].slice(0, 4);
    issues.push({ term, suggestions });
  }

  return issues;
}

export function buildEntityConnectionSparql(
  uri: string,
  prefixes: Record<string, string>,
): string {
  const cleanUri = uri.replace(/[<>]/g, "").trim();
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

  return `${pfxLines.join("\n")}
SELECT DISTINCT ?related ?title ?predicate WHERE {
  {
    ?related ?predicate <${cleanUri}> .
    FILTER(isIRI(?related) && ?related != <${cleanUri}>)
    ${titleOpts}
  } UNION {
    <${cleanUri}> ?predicate ?related .
    FILTER(isIRI(?related) && ?related != <${cleanUri}>)
    ${titleOpts}
  }
} LIMIT 30`.trim();
}

export function buildMultiEntityConnectionSparql(
  uris: string[],
  prefixes: Record<string, string>,
): string {
  const cleanedUris = Array.from(
    new Set(
      uris
        .map((u) => u.replace(/[<>]/g, "").trim())
        .filter((u) => u.length > 0),
    ),
  ).slice(0, 6);

  if (cleanedUris.length === 0) {
    return "SELECT ?related ?title ?predicate ?concept ?conceptLabel WHERE { ?related ?predicate ?concept } LIMIT 25";
  }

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

  const branches = cleanedUris.map((u) => {
    const conceptOpts = [
      prefixes.schema ? `OPTIONAL { <${u}> schema:name ?conceptLabel }` : "",
      prefixes.skos ? `OPTIONAL { <${u}> skos:prefLabel ?conceptLabel }` : "",
      prefixes.rdfs ? `OPTIONAL { <${u}> rdfs:label ?conceptLabel }` : "",
    ]
      .filter(Boolean)
      .join("\n    ");

    return `  {
    ?related ?predicate <${u}> .
    FILTER(isIRI(?related) && ?related != <${u}>)
    BIND(<${u}> AS ?concept)
    ${conceptOpts}
    ${titleOpts}
  }`;
  });

  return `${pfxLines.join("\n")}
SELECT DISTINCT ?related ?title ?predicate ?concept ?conceptLabel WHERE {
${branches.join(" UNION\n")}
} LIMIT 40`.trim();
}

export function buildRelaxedSparql(sparql: string): string | null {
  // Strip FILTER(...) lines/clauses so overly strict literal/regex filters relax
  const relaxed = sparql
    .replace(/\bFILTER\s*\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)\s*\.?/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (relaxed === sparql.trim()) return null;
  if (!/\bLIMIT\s+\d+/i.test(relaxed)) {
    return `${relaxed}\nLIMIT 25`;
  }
  return relaxed;
}
