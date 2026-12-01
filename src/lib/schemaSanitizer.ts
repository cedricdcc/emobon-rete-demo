import type {
  SchemaClassEntry,
  SchemaClassLink,
  SchemaContext,
  SchemaPredicateEntry,
  VocabularyEntry,
} from "../types/rdf.ts";

export const GRAMMATICAL_STOPWORDS = new Set([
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
  "being",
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
  "may",
  "might",
  "will",
  "show",
  "list",
  "find",
  "get",
  "give",
  "tell",
  "return",
  "all",
  "any",
  "some",
  "there",
  "their",
  "them",
  "they",
  "per",
  "each",
  "every",
  "exist",
  "exists",
  "existing",
  "used",
  "using",
  "into",
  "about",
  "across",
  "between",
  "among",
  "within",
  "inside",
  "linked",
  "related",
  "belong",
  "belongs",
  "belonging",
  "associated",
  "recorded",
  "referenced",
  "catalogued",
  "cataloged",
  "listed",
  "collected",
  "produced",
  "appear",
  "appears",
  "appearing",
  "i",
  "me",
  "my",
  "mine",
  "myself",
  "you",
  "your",
  "yours",
  "we",
  "us",
  "our",
  "ours",
  "he",
  "him",
  "his",
  "she",
  "her",
  "hers",
  "it",
  "its",
  "please",
  "hey",
  "hi",
  "hello",
  "want",
  "need",
  "know",
  "info",
  "information",
  "detail",
  "details",
  "overview",
  "summary",
  "describe",
  "explain",
  "something",
  "anything",
  "everything",
]);

const META_ONTOLOGY_CLASSES = new Set([
  "http://www.w3.org/2002/07/owl#ObjectProperty",
  "http://www.w3.org/2002/07/owl#DatatypeProperty",
  "http://www.w3.org/2002/07/owl#AnnotationProperty",
  "http://www.w3.org/2002/07/owl#Class",
  "http://www.w3.org/2002/07/owl#Restriction",
  "http://www.w3.org/2002/07/owl#Ontology",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#Property",
  "http://www.w3.org/2000/01/rdf-schema#Class",
  "owl:ObjectProperty",
  "owl:DatatypeProperty",
  "owl:AnnotationProperty",
  "owl:Class",
  "owl:Restriction",
  "owl:Ontology",
  "rdf:Property",
  "rdfs:Class",
]);

function isMetaOntologyClass(iriOrCurie: string): boolean {
  return (
    META_ONTOLOGY_CLASSES.has(iriOrCurie) ||
    iriOrCurie.startsWith("http://www.w3.org/2002/07/owl#") ||
    iriOrCurie.startsWith("owl:")
  );
}

const META_ONTOLOGY_PREDICATES = new Set([
  "rdf:type",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#type",
  "rdfs:subClassOf",
  "http://www.w3.org/2000/01/rdf-schema#subClassOf",
  "rdfs:subPropertyOf",
  "http://www.w3.org/2000/01/rdf-schema#subPropertyOf",
  "rdfs:domain",
  "http://www.w3.org/2000/01/rdf-schema#domain",
  "rdfs:range",
  "http://www.w3.org/2000/01/rdf-schema#range",
]);

export function isMetaOntologyPredicate(iriOrCurie: string): boolean {
  return (
    META_ONTOLOGY_PREDICATES.has(iriOrCurie) ||
    iriOrCurie.startsWith("http://www.w3.org/2002/07/owl#") ||
    iriOrCurie.startsWith("owl:")
  );
}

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

export function lightStem(word: string): string {
  if (word.length <= 4) return word;
  if (word.endsWith("ies") && word.length > 5) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ments") && word.length > 7) return word.slice(0, -5);
  if (word.endsWith("ment") && word.length > 6) return word.slice(0, -4);
  if (word.endsWith("ations") && word.length > 8) return `${word.slice(0, -5)}e`;
  if (word.endsWith("ation") && word.length > 7) return `${word.slice(0, -4)}e`;
  if (word.endsWith("ings") && word.length > 6) return word.slice(0, -4);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 4) {
    return word.slice(0, -1);
  }
  return word;
}

export function splitStructuralTokens(
  text: string,
  opts: { keepStopwords?: boolean } = {},
): string[] {
  const normalized = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_/:.#()<>?!,;'"\[\]{}-]+/g, " ")
    .toLowerCase();

  return normalized
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 2 &&
        (opts.keepStopwords || !GRAMMATICAL_STOPWORDS.has(t)),
    );
}

export function isOpaqueOntologyCurie(curieOrIri: string): boolean {
  const local = curieOrIri.includes(":")
    ? curieOrIri.split(":").slice(1).join(":")
    : curieOrIri.split(/[/#]/).pop() ?? curieOrIri;
  return /^(?:[A-Za-z]+_\d+|data_\d+|operation_\d+|format_\d+|topic_\d+)$/i.test(
    local.trim(),
  );
}

export function humanizeIdentifier(raw: string): string {
  if (!raw) return "";
  const noBracket = raw.replace(/[<>()]/g, " ");
  let tail = noBracket;
  if (/^https?:\/\//i.test(noBracket.trim())) {
    const parts = noBracket
      .split(/[/#&?]+/)
      .filter((p) => p && !/^https?:$/i.test(p) && !p.startsWith("index.php"));
    tail = parts.slice(-2).join(" ");
  } else if (noBracket.includes(":")) {
    tail = noBracket.split(":").slice(1).join(" ");
  }
  if (isOpaqueOntologyCurie(raw)) {
    return "";
  }
  const tokens = splitStructuralTokens(tail, { keepStopwords: true }).filter(
    (w) => w.length >= 2,
  );
  return Array.from(new Set(tokens)).join(" ");
}

export function isNoisyValue(val: string): boolean {
  const v = val.trim();
  if (!v) return true;
  if (v.startsWith("file://") || v.startsWith("_:")) return true;
  return false;
}

export function cleanSampleText(
  raw: string,
  prefixes?: Record<string, string>,
  maxLen = 80,
): string {
  const trimmed = raw.trim();
  if (isNoisyValue(trimmed)) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    const shortened = shortenWithPrefixes(trimmed, prefixes);
    if (shortened !== trimmed && !isOpaqueOntologyCurie(shortened)) {
      return humanizeIdentifier(shortened);
    }
    const segs = trimmed
      .split(/[/#?&=]+/)
      .filter(
        (s) =>
          s.length >= 2 &&
          !/^https?:$/i.test(s) &&
          !/^\d+$/.test(s) &&
          !s.includes(".php") &&
          !s.includes(".cgi"),
      );
    const tail = segs.slice(-2).join(" ").replace(/[_-]+/g, " ");
    return tail.slice(0, maxLen);
  }
  return trimmed.replace(/\s+/g, " ").slice(0, maxLen);
}

export function cleanVocabularyLabel(
  rawLabel: string,
  uri: string,
  prefixes?: Record<string, string>,
): string {
  const trimmed = rawLabel.trim();
  if (trimmed && !/^(file|https?):\/\//i.test(trimmed)) {
    return trimmed;
  }
  const curie = shortenWithPrefixes(uri, prefixes);
  if (curie !== uri && curie.includes(":") && !isOpaqueOntologyCurie(curie)) {
    return curie.split(":").slice(1).join(":").replace(/[_-]+/g, " ");
  }
  const parts = uri
    .split(/[/#&?=]+/)
    .filter((seg) => seg && !seg.startsWith("index.php") && !/^https?:$/i.test(seg));
  const last = parts[parts.length - 1] ?? uri;
  return last.replace(/[_-]+/g, " ");
}

function normalizedLocalName(curieOrIri: string, prefixes?: Record<string, string>): string {
  const curie = shortenWithPrefixes(curieOrIri, prefixes);
  const local = curie.includes(":")
    ? curie.split(":").slice(1).join(":")
    : curie.split(/[/#]/).pop() ?? curie;
  return local.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isNumericLiteralSample(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  return /^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(trimmed);
}

export interface CanonicalLink {
  subjectClass: string;
  rawSubjectClass: string;
  predicate: string;
  objectClass: string;
  rawObjectClass: string;
  count: number;
  isLiteral: boolean;
}

export interface ClassProfile {
  curie: string;
  iri: string;
  count: number;
  aliases: string[];
  aliasIris: string[];
  isOpaque: boolean;
  predicates: { curie: string; iri: string; count: number }[];
  sampleTriples: { p: string; o: string }[];
  labelPredicates: string[];
  displayPredicates: string[];
  numericPredicates: string[];
  bnodePredicates: string[];
  isNumericClass: boolean;
  hasIriInstances: boolean;
  outgoingLinks: CanonicalLink[];
  incomingLinks: CanonicalLink[];
  attachedVocab: VocabularyEntry[];
}

export interface PredicateProfile {
  curie: string;
  iri: string;
  count: number;
  ownerClasses: string[];
  sampleValues: string[];
  isNumeric: boolean;
}

export interface SanitizedSchema {
  schemaKey: string;
  prefixes: Record<string, string>;
  classes: ClassProfile[];
  classByCurie: Map<string, ClassProfile>;
  aliasToCanonical: Map<string, string>;
  canonicalToAliases: Map<string, string[]>;
  predicates: PredicateProfile[];
  predicateByCurie: Map<string, PredicateProfile>;
  canonicalLinks: CanonicalLink[];
  vocabulary: VocabularyEntry[];
  idf: Map<string, number>;
}

const sanitizedCache = new Map<string, SanitizedSchema>();

export function sanitizeSchemaContext(schema: SchemaContext): SanitizedSchema {
  const schemaKey = `${schema.title}|${schema.tripleCount}|${schema.classes.length}|${schema.predicates.length}|${schema.classLinks?.length ?? 0}|${schema.vocabulary?.length ?? 0}`;
  const cached = sanitizedCache.get(schemaKey);
  if (cached) return cached;
  if (sanitizedCache.size > 6) sanitizedCache.clear();

  const prefixes = schema.prefixes ?? {};
  const rawClasses = schema.classes ?? [];
  const rawPredicates = schema.predicates ?? [];
  const rawLinks = schema.classLinks ?? [];

  // 1. Sanitize vocabulary entries
  const cleanVocab: VocabularyEntry[] = [];
  const seenVocabUris = new Set<string>();
  for (const v of schema.vocabulary ?? []) {
    if (!v.uri || isNoisyValue(v.uri)) continue;
    if (
      isMetaOntologyClass(v.classIri) ||
      isMetaOntologyClass(v.classCurie)
    ) {
      continue;
    }
    const cleanLbl = cleanVocabularyLabel(v.label, v.uri, prefixes);
    if (!cleanLbl || isNoisyValue(cleanLbl)) continue;
    const dedupKey = `${v.uri}|${v.classCurie}`;
    if (seenVocabUris.has(dedupKey)) continue;
    seenVocabUris.add(dedupKey);
    cleanVocab.push({
      uri: v.uri,
      label: cleanLbl,
      classIri: v.classIri,
      classCurie: shortenWithPrefixes(v.classCurie || v.classIri, prefixes),
    });
  }

  // Count how many classLinks touch each raw class IRI/CURIE
  const linkDegree = new Map<string, number>();
  for (const l of rawLinks) {
    const sC = shortenWithPrefixes(l.subjectClass, prefixes);
    linkDegree.set(sC, (linkDegree.get(sC) ?? 0) + 1);
    if (!l.objectClass.startsWith("(")) {
      const oC = shortenWithPrefixes(l.objectClass, prefixes);
      linkDegree.set(oC, (linkDegree.get(oC) ?? 0) + 1);
    }
  }

  // 2. Dynamic Class Alias Clustering
  // Build normalized entries for every class in schema.classes
  const classEntries = rawClasses
    .filter((c) => !isMetaOntologyClass(c.iri) && !isMetaOntologyClass(c.curie))
    .map((c) => {
      const curie = shortenWithPrefixes(c.curie || c.iri, prefixes);
      return {
        entry: c,
        curie,
        protoFreeIri: c.iri.replace(/^https?:\/\//i, ""),
        localNorm: normalizedLocalName(c.iri, prefixes),
        predSet: new Set(c.predicates.map((p) => shortenWithPrefixes(p.curie || p.iri, prefixes))),
        degree: linkDegree.get(curie) ?? 0,
      };
    });

  const parent = classEntries.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < classEntries.length; i++) {
    for (let j = i + 1; j < classEntries.length; j++) {
      const a = classEntries[i];
      const b = classEntries[j];
      if (!a.localNorm || !b.localNorm) continue;
      const minCount = Math.min(a.entry.count, b.entry.count);
      const maxCount = Math.max(a.entry.count, b.entry.count);
      const countRatio = maxCount > 0 ? minCount / maxCount : 0;

      let sharedPreds = 0;
      for (const p of a.predSet) {
        if (b.predSet.has(p)) sharedPreds += 1;
      }
      const minPreds = Math.max(1, Math.min(a.predSet.size, b.predSet.size));
      const predOverlap = sharedPreds / minPreds;

      const sameProtoFreeIri = a.protoFreeIri === b.protoFreeIri;
      const sameLocal = a.localNorm === b.localNorm;
      const aOpaque = isOpaqueOntologyCurie(a.curie);
      const bOpaque = isOpaqueOntologyCurie(b.curie);
      // Merge when IRIs differ only by http/https, or normalized local names match with compatible count/preds,
      // or when an opaque ontology ID shares >=3 predicates with a matching-count class.
      const opaqueAliasMatch =
        (aOpaque !== bOpaque || (aOpaque && bOpaque)) &&
        countRatio >= 0.85 &&
        predOverlap >= 0.75 &&
        sharedPreds >= 3;
      if (
        sameProtoFreeIri ||
        (sameLocal && (countRatio >= 0.65 || predOverlap >= 0.3)) ||
        opaqueAliasMatch
      ) {
        union(i, j);
      }
    }
  }

  const clusterGroups = new Map<number, typeof classEntries>();
  for (let i = 0; i < classEntries.length; i++) {
    const root = find(i);
    const grp = clusterGroups.get(root) ?? [];
    grp.push(classEntries[i]);
    clusterGroups.set(root, grp);
  }

  const aliasToCanonical = new Map<string, string>();
  const canonicalToAliases = new Map<string, string[]>();
  const classProfiles: ClassProfile[] = [];
  const classByCurie = new Map<string, ClassProfile>();
  const rawSubjectsByClass = new Map<string, Set<string>>();

  // Pre-build predicate sample lookup for numeric / label classification
  const predSampleMap = new Map<string, SchemaPredicateEntry>();
  for (const p of rawPredicates) {
    const pCurie = shortenWithPrefixes(p.curie || p.iri, prefixes);
    predSampleMap.set(pCurie, p);
  }

  for (const grp of clusterGroups.values()) {
    // Prefer non-opaque class first, then log-count * (degree + 1), then https://, then shortest CURIE
    grp.sort((a, b) => {
      const aOpaque = isOpaqueOntologyCurie(a.curie) ? 1 : 0;
      const bOpaque = isOpaqueOntologyCurie(b.curie) ? 1 : 0;
      if (aOpaque !== bOpaque) return aOpaque - bOpaque;
      const aScore = (a.degree + 1) * Math.log10(a.entry.count + 2);
      const bScore = (b.degree + 1) * Math.log10(b.entry.count + 2);
      if (Math.abs(bScore - aScore) > 0.25) return bScore - aScore;
      const aHttps = a.entry.iri.startsWith("https://") ? 1 : 0;
      const bHttps = b.entry.iri.startsWith("https://") ? 1 : 0;
      if (bHttps !== aHttps) return bHttps - aHttps;
      if (a.curie.length !== b.curie.length) return a.curie.length - b.curie.length;
      return b.entry.count - a.entry.count;
    });

    const rep = grp[0];
    const canonicalCurie = rep.curie;
    const aliases = Array.from(new Set(grp.map((g) => g.curie)));
    const aliasIris = Array.from(new Set(grp.map((g) => g.entry.iri)));
    canonicalToAliases.set(canonicalCurie, aliases);
    for (const g of grp) {
      aliasToCanonical.set(g.curie, canonicalCurie);
      aliasToCanonical.set(g.entry.iri, canonicalCurie);
    }

    // Merge predicates across aliases
    const predMap = new Map<string, { curie: string; iri: string; count: number }>();
    for (const g of grp) {
      for (const p of g.entry.predicates) {
        const pCurie = shortenWithPrefixes(p.curie || p.iri, prefixes);
        const existing = predMap.get(pCurie);
        if (!existing || p.count > existing.count) {
          predMap.set(pCurie, { curie: pCurie, iri: p.iri, count: p.count });
        }
      }
    }
    const mergedPreds = Array.from(predMap.values()).sort((a, b) => b.count - a.count);

    // Merge clean sample triples across aliases
    const sampleTriples: { p: string; o: string }[] = [];
    const seenTripleStr = new Set<string>();
    for (const g of grp) {
      for (const t of g.entry.sampleTriples ?? []) {
        const pCurie = shortenWithPrefixes(t.p, prefixes);
        const cleanO = cleanSampleText(t.o, prefixes, 90);
        if (!cleanO) continue;
        const key = `${pCurie}|${cleanO}`;
        if (seenTripleStr.has(key)) continue;
        seenTripleStr.add(key);
        sampleTriples.push({ p: pCurie, o: cleanO });
      }
    }

    // Infer numeric, label, and display predicates dynamically
    const numericPredicates: string[] = [];
    const labelScored: { curie: string; score: number }[] = [];
    const displayScored: { curie: string; score: number }[] = [];
    const maxClsCount = Math.max(1, ...grp.map((g) => g.entry.count));
    const hasIriInstances = grp.some((g) =>
      (g.entry.sampleTriples ?? []).some((t) => !t.s.startsWith("_:")),
    );
    const subjSet = new Set<string>();
    for (const g of grp) {
      for (const t of g.entry.sampleTriples ?? []) {
        if (t.s) subjSet.add(t.s.trim());
      }
    }
    rawSubjectsByClass.set(canonicalCurie, subjSet);

    const bnodeTriplePreds = new Set(
      grp.flatMap((g) =>
        (g.entry.sampleTriples ?? [])
          .filter((t) => t.o.trim().startsWith("_:"))
          .map((t) => shortenWithPrefixes(t.p, prefixes)),
      ),
    );
    const bnodePredicatesSet = new Set<string>(bnodeTriplePreds);

    for (const p of mergedPreds) {
      if (isMetaOntologyPredicate(p.curie) || isMetaOntologyPredicate(p.iri)) {
        continue;
      }
      const pMeta = predSampleMap.get(p.curie);
      const samples = pMeta?.sampleValues ?? [];
      const hasBnodeSample =
        bnodeTriplePreds.has(p.curie) ||
        samples.some((s) => s.trim().startsWith("_:"));
      if (hasBnodeSample) {
        bnodePredicatesSet.add(p.curie);
      }
      const nonEmpty = samples.filter((s) => !isNoisyValue(s));
      const numericHits = nonEmpty.filter((s) => isNumericLiteralSample(s)).length;
      const localLower = (p.curie.includes(":") ? p.curie.split(":").slice(1).join(":") : p.curie).toLowerCase();

      const hasNumericSamples = nonEmpty.length > 0 && numericHits / nonEmpty.length >= 0.4;
      const hasNumericStructCue =
        /(numeric|amount|count|size|value|score|funding|bytes|length|depth|weight|height|year)/i.test(
          localLower,
        ) &&
        !/(identifier|url|title|name|format|type|part)/i.test(localLower) &&
        nonEmpty.every((s) => !/^https?:\/\//i.test(s) || isNumericLiteralSample(s));

      if (hasNumericSamples || (hasNumericStructCue && numericHits > 0)) {
        numericPredicates.push(p.curie);
      }

      // Score predicate suitability as human-readable label
      const textSamples = nonEmpty.filter(
        (s) => !/^https?:\/\//i.test(s) && !isNumericLiteralSample(s) && s.length >= 2 && s.length <= 90,
      );
      let lblScore = textSamples.length * 2;
      if (
        /(preflabel|scientificname|label|name|title|observatoryid)$/i.test(localLower) &&
        !/(regionname|sampleid)/i.test(localLower)
      ) {
        lblScore += 12;
      } else if (/id$/i.test(localLower) && !/(sampleid)/i.test(localLower)) {
        lblScore += 8;
      } else if (/(label|name|title|description)/i.test(localLower)) {
        lblScore += 4;
      }
      if (/(ispartof|type|downloadurl|url|sameas|seealso|country|region|biome)/i.test(localLower)) {
        lblScore -= 4;
      }
      if (hasBnodeSample) lblScore -= 8;
      if (lblScore > 0) {
        labelScored.push({ curie: p.curie, score: lblScore });
      }

      // Score predicate suitability as clean display attribute (favor scalar literal fields over blank nodes)
      let dispScore = 3;
      const ratio = p.count / maxClsCount;
      if (ratio >= 0.7 && ratio <= 1.25) dispScore += 4; // near 1:1 scalar attribute
      else if (ratio > 1.8) dispScore -= 2; // 1:N fanout attribute
      if (textSamples.length > 0) dispScore += 3;
      if (hasBnodeSample) dispScore -= 6;
      if (/(ispartof|sameas|seealso|type)$/i.test(localLower)) dispScore -= 8;
      if (/(country|regionname|siteinfo|description|title|name|format|size|rank|scientificname|package|biome|depth|year|amount|status)/i.test(localLower)) {
        dispScore += 3;
      }
      if (dispScore > 0) {
        displayScored.push({ curie: p.curie, score: dispScore });
      }
    }
    labelScored.sort((a, b) => b.score - a.score);
    displayScored.sort((a, b) => b.score - a.score);
    const primaryLabel = labelScored[0]?.curie;
    const displayPredicates = displayScored
      .map((x) => x.curie)
      .filter((c) => c !== primaryLabel)
      .slice(0, 6);

    const attachedVocab = cleanVocab.filter(
      (v) =>
        aliases.includes(v.classCurie) ||
        aliasIris.includes(v.classIri) ||
        aliasToCanonical.get(v.classCurie) === canonicalCurie,
    );

    const profile: ClassProfile = {
      curie: canonicalCurie,
      iri: rep.entry.iri,
      count: maxClsCount,
      aliases,
      aliasIris,
      isOpaque: grp.every((g) => isOpaqueOntologyCurie(g.curie)),
      predicates: mergedPreds,
      sampleTriples: sampleTriples.slice(0, 6),
      labelPredicates: labelScored.slice(0, 4).map((x) => x.curie),
      displayPredicates,
      numericPredicates,
      bnodePredicates: Array.from(bnodePredicatesSet),
      isNumericClass: numericPredicates.length > 0,
      hasIriInstances,
      outgoingLinks: [],
      incomingLinks: [],
      attachedVocab,
    };

    classProfiles.push(profile);
    classByCurie.set(canonicalCurie, profile);
    for (const a of aliases) classByCurie.set(a, profile);
  }

  // 3. Canonicalize classLinks (resolve aliases cleanly and aggregate)
  const linkMap = new Map<string, CanonicalLink>();
  for (const l of rawLinks) {
    const rawS = shortenWithPrefixes(l.subjectClass, prefixes);
    const canonS = aliasToCanonical.get(rawS) ?? aliasToCanonical.get(l.subjectClass) ?? rawS;
    const pCurie = shortenWithPrefixes(l.predicate, prefixes);
    if (isMetaOntologyPredicate(pCurie) || isMetaOntologyPredicate(l.predicate)) {
      continue;
    }
    const isLit = l.objectClass.startsWith("(");
    const rawO = isLit ? l.objectClass : shortenWithPrefixes(l.objectClass, prefixes);
    const canonO = isLit
      ? rawO
      : aliasToCanonical.get(rawO) ?? aliasToCanonical.get(l.objectClass) ?? rawO;

    const key = `${canonS}|${pCurie}|${canonO}`;
    const existing = linkMap.get(key);
    if (existing) {
      existing.count = Math.max(existing.count, l.count);
    } else {
      linkMap.set(key, {
        subjectClass: canonS,
        rawSubjectClass: rawS,
        predicate: pCurie,
        objectClass: canonO,
        rawObjectClass: rawO,
        count: l.count,
        isLiteral: isLit,
      });
    }
  }
  const canonicalLinks = Array.from(linkMap.values());

  // Infer missing object links when a class has a predicate `p` in its own predicates
  // and `canonicalLinks` already connects a same-count co-typed class via `p`
  const linksByPred = new Map<string, CanonicalLink[]>();
  for (const l of canonicalLinks) {
    if (l.isLiteral) continue;
    const arr = linksByPred.get(l.predicate) ?? [];
    arr.push(l);
    linksByPred.set(l.predicate, arr);
  }
  for (const cp of classProfiles) {
    for (const p of cp.predicates) {
      const hasOut = canonicalLinks.some(
        (l) => l.subjectClass === cp.curie && l.predicate === p.curie && !l.isLiteral,
      );
      if (hasOut) continue;
      const peers = linksByPred.get(p.curie) ?? [];
      for (const peer of peers) {
        if (peer.objectClass === cp.curie) continue;
        const minC = Math.min(p.count, peer.count);
        const maxC = Math.max(p.count, peer.count);
        if (maxC > 0 && minC / maxC >= 0.75) {
          const key = `${cp.curie}|${p.curie}|${peer.objectClass}`;
          if (!linkMap.has(key)) {
            const inferred: CanonicalLink = {
              subjectClass: cp.curie,
              rawSubjectClass: cp.curie,
              predicate: p.curie,
              objectClass: peer.objectClass,
              rawObjectClass: peer.objectClass,
              count: minC,
              isLiteral: false,
            };
            linkMap.set(key, inferred);
            canonicalLinks.push(inferred);
          }
        }
      }
    }
  }

  // Attach incoming/outgoing links to class profiles & supplement numeric predicates from links
  for (const link of canonicalLinks) {
    const subjProf = classByCurie.get(link.subjectClass);
    if (subjProf) {
      subjProf.outgoingLinks.push(link);
      if (
        link.isLiteral &&
        !subjProf.numericPredicates.includes(link.predicate)
      ) {
        const pMeta = predSampleMap.get(link.predicate);
        const nonEmpty = (pMeta?.sampleValues ?? []).filter((s) => !isNoisyValue(s));
        if (nonEmpty.some((s) => isNumericLiteralSample(s))) {
          subjProf.numericPredicates.push(link.predicate);
          subjProf.isNumericClass = true;
        }
      }
    }
    if (!link.isLiteral) {
      if (subjProf && !subjProf.bnodePredicates.includes(link.predicate)) {
        subjProf.bnodePredicates.push(link.predicate);
      }
      const objProf = classByCurie.get(link.objectClass);
      if (objProf) {
        objProf.incomingLinks.push(link);
      }
    }
  }

  // Co-typed orphan link inheritance: when a class `a` (e.g. sosa:Result) has no
  // incoming links in classLinks, inherit incoming links from a co-typed twin `b`
  // (e.g. qudt:QuantityValue) with 100% identical predicate names and shared sample subjects.
  for (const a of classProfiles) {
    if (a.incomingLinks.length > 0 || a.isOpaque || a.predicates.length < 2) {
      continue;
    }
    const aPreds = new Set(a.predicates.map((p) => p.curie));
    const aSubjs = rawSubjectsByClass.get(a.curie);
    if (!aSubjs || aSubjs.size === 0) continue;

    for (const b of classProfiles) {
      if (b.curie === a.curie || b.incomingLinks.length === 0) continue;
      if (b.predicates.length !== aPreds.size) continue;
      const bMatchesAll = b.predicates.every((p) => aPreds.has(p.curie));
      if (!bMatchesAll) continue;
      const bSubjs = rawSubjectsByClass.get(b.curie);
      const sharesSampleSubject =
        bSubjs && Array.from(bSubjs).some((s) => aSubjs.has(s));
      if (!sharesSampleSubject) continue;

      const aPrefix = a.curie.includes(":") ? a.curie.split(":")[0] : "";
      const aNameTokens = new Set(
        splitStructuralTokens(humanizeIdentifier(a.curie)).map(lightStem),
      );
      const alignedLinks = b.incomingLinks.filter((bIn) => {
        const pPrefix = bIn.predicate.includes(":")
          ? bIn.predicate.split(":")[0]
          : "";
        if (aPrefix && pPrefix === aPrefix) return true;
        const pTokens = splitStructuralTokens(
          humanizeIdentifier(bIn.predicate),
        ).map(lightStem);
        return pTokens.some((t) => aNameTokens.has(t));
      });
      const linksToMirror =
        alignedLinks.length > 0
          ? alignedLinks
          : b.incomingLinks.filter((bIn) => bIn.count >= a.count * 0.25);

      for (const bIn of linksToMirror) {
        const key = `${bIn.subjectClass}|${bIn.predicate}|${a.curie}`;
        if (!linkMap.has(key)) {
          const mirrored: CanonicalLink = {
            subjectClass: bIn.subjectClass,
            rawSubjectClass: bIn.subjectClass,
            predicate: bIn.predicate,
            objectClass: a.curie,
            rawObjectClass: a.curie,
            count: Math.min(a.count, bIn.count),
            isLiteral: false,
          };
          linkMap.set(key, mirrored);
          canonicalLinks.push(mirrored);
          a.incomingLinks.push(mirrored);
          const subjProf = classByCurie.get(bIn.subjectClass);
          if (subjProf) {
            subjProf.outgoingLinks.push(mirrored);
          }
        }
      }
    }
  }

  // 4. Build Predicate Profiles with owning classes
  const predOwners = new Map<string, Set<string>>();
  for (const cp of classProfiles) {
    for (const p of cp.predicates) {
      const set = predOwners.get(p.curie) ?? new Set<string>();
      set.add(cp.curie);
      predOwners.set(p.curie, set);
    }
  }
  for (const l of canonicalLinks) {
    const set = predOwners.get(l.predicate) ?? new Set<string>();
    set.add(l.subjectClass);
    predOwners.set(l.predicate, set);
  }

  const predicateProfiles: PredicateProfile[] = [];
  const predicateByCurie = new Map<string, PredicateProfile>();
  for (const p of rawPredicates) {
    const curie = shortenWithPrefixes(p.curie || p.iri, prefixes);
    if (isMetaOntologyPredicate(curie) || isMetaOntologyPredicate(p.iri)) {
      continue;
    }
    const cleanVals = p.sampleValues
      .map((v) => cleanSampleText(v, prefixes, 80))
      .filter(Boolean);
    const nonEmpty = p.sampleValues.filter((v) => !isNoisyValue(v));
    const numHits = nonEmpty.filter((v) => isNumericLiteralSample(v)).length;
    const profile: PredicateProfile = {
      curie,
      iri: p.iri,
      count: p.count,
      ownerClasses: Array.from(predOwners.get(curie) ?? []),
      sampleValues: cleanVals.slice(0, 5),
      isNumeric: nonEmpty.length > 0 && numHits / nonEmpty.length >= 0.4,
    };
    predicateProfiles.push(profile);
    predicateByCurie.set(curie, profile);
  }

  // 5. Compute dynamic corpus IDF across class cards, predicates, and vocab entries
  const df = new Map<string, number>();
  let totalDocs = 0;
  const addDocTokens = (text: string) => {
    totalDocs += 1;
    const uniq = new Set<string>();
    for (const tok of splitStructuralTokens(text)) {
      uniq.add(tok);
      uniq.add(lightStem(tok));
    }
    for (const t of uniq) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  };

  for (const cp of classProfiles) {
    const text = [
      cp.aliases.map(humanizeIdentifier).join(" "),
      cp.predicates.map((p) => humanizeIdentifier(p.curie)).join(" "),
      cp.sampleTriples.map((t) => `${humanizeIdentifier(t.p)} ${t.o}`).join(" "),
      cp.attachedVocab.slice(0, 12).map((v) => v.label).join(" "),
    ].join(" ");
    addDocTokens(text);
  }
  for (const pp of predicateProfiles) {
    addDocTokens(`${humanizeIdentifier(pp.curie)} ${pp.sampleValues.join(" ")}`);
  }
  for (const v of cleanVocab) {
    addDocTokens(`${v.label} ${humanizeIdentifier(v.uri)}`);
  }

  const idf = new Map<string, number>();
  for (const [tok, freq] of df.entries()) {
    const val = Math.log(1 + (totalDocs - freq + 0.5) / (freq + 0.5));
    idf.set(tok, Math.max(0.25, val));
  }

  const result: SanitizedSchema = {
    schemaKey,
    prefixes,
    classes: classProfiles,
    classByCurie,
    aliasToCanonical,
    canonicalToAliases,
    predicates: predicateProfiles,
    predicateByCurie,
    canonicalLinks,
    vocabulary: cleanVocab,
    idf,
  };
  sanitizedCache.set(schemaKey, result);
  return result;
}
