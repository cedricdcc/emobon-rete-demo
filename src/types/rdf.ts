export type TermKind = "iri" | "literal" | "bnode" | "triple";

export interface SerializedTerm {
  kind: TermKind;
  value: string;
  datatype: string | null;
  lang: string | null;
}

export type SerializedRow = Record<string, SerializedTerm | null>;

export interface QueryWarningItem {
  severity: "type-error" | "hint";
  function: string;
  argument: number;
  argKind: string;
  count: number;
  sample: string | null;
  hint: string;
  message: string;
}

export interface RangeStats {
  fileLength: number;
  bytes: number;
  requests: number;
}

export interface GraphInfo {
  quads: number;
  terms: number;
  pyramidLevels: number;
  namedGraphs: number;
}

export interface SchemaClassLink {
  subjectClass: string;
  predicate: string;
  objectClass: string;
  count: number;
}

export interface EntityMatch {
  label: string;
  subject: string;
}

export interface TextSearchHit {
  subject: string;
  label?: string;
  types: string[];
}

export interface EntityInspection {
  uri: string;
  types: string[];
  outgoing: { p: string; o: string; oKind: TermKind }[];
  incoming: { s: string; p: string }[];
}

export interface GraphMetadata {
  mode: "remote" | "memory";
  sourceName: string;
  info: GraphInfo;
  card: Record<string, unknown> | null;
  stats: RangeStats | null;
  contentHash: string | null;
  graphNames: string[];
  classLinks: SchemaClassLink[];
}

export interface QueryExecutionResult {
  resultType: "select" | "ask" | "construct";
  vars: string[];
  rows: SerializedRow[];
  booleanResult?: boolean;
  triples?: [SerializedTerm, SerializedTerm, SerializedTerm][];
  warnings: QueryWarningItem[];
  elapsedMs: number;
  stats: RangeStats | null;
  deltaStats: { requests: number; bytes: number } | null;
}

export interface SchemaClassPredicate {
  iri: string;
  curie: string;
  count: number;
}

export interface SchemaSampleTriple {
  s: string;
  p: string;
  o: string;
}

export interface SchemaClassEntry {
  iri: string;
  curie: string;
  count: number;
  predicates: SchemaClassPredicate[];
  sampleTriples: SchemaSampleTriple[];
}

export interface SchemaPredicateEntry {
  iri: string;
  curie: string;
  count: number;
  sampleValues: string[];
}

export interface VocabularyEntry {
  uri: string;
  label: string;
  classIri: string;
  classCurie: string;
}

export interface SchemaContext {
  title: string;
  generatedAt: string;
  tripleCount: number;
  hasNamedGraphs: boolean;
  prefixes: Record<string, string>;
  classes: SchemaClassEntry[];
  predicates: SchemaPredicateEntry[];
  classLinks?: SchemaClassLink[];
  vocabulary?: VocabularyEntry[];
  card?: Record<string, unknown>;
}
