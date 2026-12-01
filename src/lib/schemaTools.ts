import type {
  SchemaContext,
  VocabularyEntry,
} from "../types/rdf.ts";
import {
  GRAMMATICAL_STOPWORDS,
  humanizeIdentifier,
  lightStem,
  sanitizeSchemaContext,
  shortenWithPrefixes,
  splitStructuralTokens,
} from "./schemaSanitizer.ts";

export function expandQueryTokens(query: string): string[] {
  const tokens = splitStructuralTokens(query, { keepStopwords: false });
  const expanded = new Set<string>();
  for (const tok of tokens) {
    expanded.add(tok);
    const stem = lightStem(tok);
    if (stem.length >= 2) expanded.add(stem);
  }
  return Array.from(expanded);
}

export interface VocabularySearchHit {
  entry: VocabularyEntry;
  score: number;
}

function scoreTokenAgainstWord(
  qTok: string,
  qStem: string,
  word: string,
  idfWeight: number,
): number {
  const wStem = lightStem(word);
  if (word === qTok) return 4.5 * idfWeight;
  if (wStem === qStem && qStem.length >= 3) return 3.8 * idfWeight;
  // Structural abbreviation match: short label token (e.g. "surf", "temp", "sal", "conduc", "diss")
  // is a prefix of the longer query token ("surface", "temperature", "salinity", etc.).
  // Asymmetric check prevents "temperature" from falsely matching "temporal".
  if (word.length >= 3 && qTok.length > word.length && qTok.startsWith(word)) {
    const coverage = word.length / qTok.length;
    return (2.2 + 1.8 * coverage) * idfWeight;
  }
  if (
    qTok.length >= 5 &&
    word.length >= 5 &&
    (word.startsWith(qTok) || (word.startsWith(qStem) && qStem.length >= 4))
  ) {
    return 2.6 * idfWeight;
  }
  return 0;
}

export function searchVocabulary(
  schema: SchemaContext,
  query: string,
  limit = 8,
): VocabularySearchHit[] {
  const sanitized = sanitizeSchemaContext(schema);
  const vocab = sanitized.vocabulary;
  if (vocab.length === 0) return [];

  const qTokens = splitStructuralTokens(query, { keepStopwords: false });
  if (qTokens.length === 0) return [];

  // Identify query tokens that directly name a schema class (e.g. "observatories", "samples", "files")
  // so they carry lower weight when matching controlled-vocabulary *instances/properties*.
  const classNameStems = new Set<string>();
  for (const cp of sanitized.classes) {
    if (cp.isOpaque) continue;
    for (const alias of cp.aliases) {
      for (const tok of splitStructuralTokens(humanizeIdentifier(alias), {
        keepStopwords: false,
      })) {
        classNameStems.add(tok);
        classNameStems.add(lightStem(tok));
      }
    }
  }

  // Compute vocabulary-specific IDF so tokens shared by many vocab items (e.g. "marine")
  // don't outrank specific terms (e.g. "temp", "salinity", "chlorophyll").
  const vocabDf = new Map<string, number>();
  for (const v of vocab) {
    const uniq = new Set<string>();
    for (const w of splitStructuralTokens(v.label, { keepStopwords: false })) {
      uniq.add(w);
      uniq.add(lightStem(w));
    }
    for (const u of uniq) vocabDf.set(u, (vocabDf.get(u) ?? 0) + 1);
  }

  const queryPairs = qTokens.map((t) => {
    const stem = lightStem(t);
    const isClassNoun = classNameStems.has(t) || classNameStems.has(stem);
    const dfVal = vocabDf.get(t) ?? vocabDf.get(stem) ?? 0;
    const vIdf = Math.log(1 + (vocab.length - dfVal + 0.5) / (dfVal + 0.5));
    const baseIdf = sanitized.idf.get(t) ?? sanitized.idf.get(stem) ?? 1.8;
    const idf = (0.5 * vIdf + 0.5 * baseIdf) * (isClassNoun ? 0.35 : 1.0);
    return { tok: t, stem, idf, isClassNoun };
  });

  const scored: VocabularySearchHit[] = [];
  for (const entry of vocab) {
    const uriParts = entry.uri
      .split(/[/#&?=]+/)
      .filter((s) => s && !/^https?:$/i.test(s) && !s.startsWith("index.php"));
    const lastSeg = uriParts[uriParts.length - 1] ?? "";
    const uriFragment = /^\d+$/.test(lastSeg) ? "" : lastSeg;

    const labelWords = splitStructuralTokens(entry.label, { keepStopwords: false });
    const fragWords = splitStructuralTokens(uriFragment, { keepStopwords: false });
    const clsWords = splitStructuralTokens(humanizeIdentifier(entry.classCurie), {
      keepStopwords: false,
    });

    let score = 0;
    let distinctHits = 0;
    let nonClassHits = 0;

    for (const q of queryPairs) {
      let bestLabel = 0;
      for (const w of labelWords) {
        const s = scoreTokenAgainstWord(q.tok, q.stem, w, q.idf);
        if (s > bestLabel) bestLabel = s;
      }

      let bestFrag = 0;
      for (const w of fragWords) {
        const s = scoreTokenAgainstWord(q.tok, q.stem, w, q.idf) * 0.85;
        if (s > bestFrag) bestFrag = s;
      }

      const bestTokScore = Math.max(bestLabel, bestFrag);
      if (bestTokScore > 0) {
        score += bestTokScore + (bestLabel > 0 && bestFrag > 0 ? 0.5 : 0);
        distinctHits += 1;
        if (!q.isClassNoun) nonClassHits += 1;
      }
    }

    if (distinctHits > 0 && (nonClassHits > 0 || score > 0)) {
      for (const q of queryPairs) {
        if (clsWords.some((w) => w === q.tok || lightStem(w) === q.stem)) {
          score += 0.5 * q.idf;
        }
      }
      if (nonClassHits >= 2) {
        score += nonClassHits * 2.5;
      }
      scored.push({ entry, score });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

export interface SchemaSearchResult {
  classes: {
    curie: string;
    iri: string;
    count: number;
    topPredicates: string[];
    score: number;
  }[];
  predicates: {
    curie: string;
    iri: string;
    count: number;
    sampleValues: string[];
    score: number;
  }[];
  links: { path: string; count: number; score: number }[];
}

export function searchSchema(
  schema: SchemaContext,
  query: string,
  limit = 8,
): SchemaSearchResult {
  const sanitized = sanitizeSchemaContext(schema);
  const qTokens = splitStructuralTokens(query, { keepStopwords: false });
  const queryPairs = qTokens.map((t) => ({
    tok: t,
    stem: lightStem(t),
    idf: sanitized.idf.get(t) ?? sanitized.idf.get(lightStem(t)) ?? 1.8,
  }));

  const scoreText = (haystack: string, weight = 1): number => {
    if (queryPairs.length === 0) return 0;
    const words = splitStructuralTokens(haystack, { keepStopwords: false });
    if (words.length === 0) return 0;
    let total = 0;
    for (const q of queryPairs) {
      let best = 0;
      for (const w of words) {
        const s = scoreTokenAgainstWord(q.tok, q.stem, w, q.idf);
        if (s > best) best = s;
      }
      total += best;
    }
    return total * weight;
  };

  const vocabMatches = searchVocabulary(schema, query, 10);
  const classBoost = new Map<string, number>();
  for (const vm of vocabMatches) {
    const canon =
      sanitized.aliasToCanonical.get(vm.entry.classCurie) ??
      sanitized.aliasToCanonical.get(vm.entry.classIri) ??
      vm.entry.classCurie;
    classBoost.set(canon, Math.max(classBoost.get(canon) ?? 0, vm.score));
  }

  const scoredClasses = sanitized.classes
    .map((c) => {
      const aliasNames = c.aliases.map(humanizeIdentifier).join(" ");
      let s =
        scoreText(`${c.curie} ${aliasNames}`, 1.4) +
        (classBoost.get(c.curie) ?? 0) * 1.1;
      for (const p of c.predicates.slice(0, 8)) {
        s += scoreText(humanizeIdentifier(p.curie), 0.55);
      }
      for (const t of c.sampleTriples.slice(0, 4)) {
        s += scoreText(`${humanizeIdentifier(t.p)} ${t.o}`, 0.45);
      }
      for (const v of c.attachedVocab.slice(0, 6)) {
        s += scoreText(v.label, 0.35);
      }
      if (c.isOpaque && s > 0) s *= 0.65;
      return {
        curie: c.curie,
        iri: c.iri,
        count: c.count,
        topPredicates: c.predicates.slice(0, 5).map((p) => p.curie),
        score: s,
      };
    })
    .filter((x) => x.score > 0 || queryPairs.length === 0)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit);

  const scoredPreds = sanitized.predicates
    .map((p) => {
      let s = scoreText(`${p.curie} ${humanizeIdentifier(p.curie)}`, 1.8);
      let sampleScore = 0;
      for (const v of p.sampleValues) {
        sampleScore += scoreText(v, 0.4);
      }
      s += Math.min(4, sampleScore);
      return {
        curie: p.curie,
        iri: p.iri,
        count: p.count,
        sampleValues: p.sampleValues.slice(0, 5),
        score: s,
      };
    })
    .filter((x) => x.score > 0 || queryPairs.length === 0)
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit);

  const scoredLinks = sanitized.canonicalLinks
    .map((l) => {
      const pathStr = `(${l.subjectClass}) --${l.predicate}--> (${l.objectClass})`;
      const s = scoreText(
        `${humanizeIdentifier(l.subjectClass)} ${humanizeIdentifier(l.predicate)} ${l.isLiteral ? "" : humanizeIdentifier(l.objectClass)}`,
        0.9,
      );
      return { path: pathStr, count: l.count, score: s };
    })
    .filter((x) => x.score > 0 || queryPairs.length === 0)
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
  const sanitized = sanitizeSchemaContext(schema);
  const links = sanitized.canonicalLinks;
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
    if (!l.isLiteral) {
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

    // 1. Exact CURIE, alias, or IRI match
    for (const [alias, canon] of sanitized.aliasToCanonical.entries()) {
      if (alias.toLowerCase() === trimmed && allNodes.has(canon)) {
        nodes.add(canon);
      }
    }
    for (const n of allNodes) {
      if (n.toLowerCase() === trimmed) nodes.add(n);
    }
    for (const p of sanitized.predicates) {
      if (p.curie.toLowerCase() === trimmed || p.iri.toLowerCase() === trimmed) {
        predicates.add(p.curie);
      }
    }
    if (nodes.size > 0 || predicates.size > 0) {
      return { nodes, predicates };
    }

    // 2. Structural token match over local names
    const strippedQuery = trimmed.includes(":")
      ? trimmed.split(":").slice(1).join(":")
      : trimmed;
    const prefixNames = new Set(
      Object.keys(schema.prefixes ?? {}).map((k) => k.toLowerCase()),
    );
    const qTokens = expandQueryTokens(strippedQuery).filter(
      (t) => !prefixNames.has(t) && !GRAMMATICAL_STOPWORDS.has(t),
    );
    if (qTokens.length === 0) return { nodes, predicates };

    for (const n of allNodes) {
      const prof = sanitized.classByCurie.get(n);
      const text = prof
        ? prof.aliases.map(humanizeIdentifier).join(" ")
        : humanizeIdentifier(n);
      const words = splitStructuralTokens(text, { keepStopwords: true });
      if (qTokens.some((t) => words.some((w) => w === t || lightStem(w) === t))) {
        nodes.add(n);
      }
    }
    for (const p of sanitized.predicates) {
      const words = splitStructuralTokens(humanizeIdentifier(p.curie), {
        keepStopwords: true,
      });
      if (qTokens.some((t) => words.some((w) => w === t || lightStem(w) === t))) {
        predicates.add(p.curie);
      }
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
    for (const c of sanitized.classes.slice(0, 3)) {
      if (allNodes.has(c.curie)) fromResolved.nodes.add(c.curie);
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

  while (queue.length > 0 && results.length < 10) {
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
          const arrowParts: string[] = [`(${nextSteps[0].from})`];
          const tripleParts: string[] = [];
          if (!nextSteps[0].from.startsWith("(")) {
            tripleParts.push(`?n0 a ${nextSteps[0].from} .`);
          }
          nextSteps.forEach((st, idx) => {
            arrowParts.push(`${st.reverse ? "^" : ""}${st.predicate}--> (${st.to})`);
            const vLeft = `?n${idx}`;
            const vRight = idx === nextSteps.length - 1 ? "?target" : `?n${idx + 1}`;
            if (st.reverse) {
              tripleParts.push(`${vRight} ${st.predicate} ${vLeft} .`);
            } else {
              tripleParts.push(`${vLeft} ${st.predicate} ${vRight} .`);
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
    ...schema.predicates.map((p) => shortenWithPrefixes(p.curie || p.iri, schema.prefixes)),
    ...schema.classes.map((c) => shortenWithPrefixes(c.curie || c.iri, schema.prefixes)),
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
