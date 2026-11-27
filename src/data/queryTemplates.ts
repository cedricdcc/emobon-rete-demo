export type TemplateIntent =
  | "observatories"
  | "measurements"
  | "station_crates"
  | "crate_files"
  | "format_counts"
  | "env_variables"
  | "themes"
  | "people"
  | "organizations"
  | "software"
  | "largest_files";

export const ALLOWED_INTENTS: TemplateIntent[] = [
  "observatories",
  "measurements",
  "station_crates",
  "crate_files",
  "format_counts",
  "env_variables",
  "themes",
  "people",
  "organizations",
  "software",
  "largest_files",
];

export interface GuidedIntentDecision {
  answerable: boolean;
  intent: TemplateIntent;
  filter: string;
  limit: number;
  reason?: string;
}

function escapeSparqlString(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim()
    .slice(0, 64);
}

function clampLimit(limit?: number): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return 20;
  return Math.max(1, Math.min(50, Math.round(n)));
}

export function buildTemplateSparql(
  intent: TemplateIntent,
  opts: { filter?: string; limit?: number } = {},
): string {
  const rawFilter = opts.filter?.trim() ?? "";
  const safeFilter = rawFilter ? escapeSparqlString(rawFilter) : "";
  const limit = clampLimit(opts.limit);

  switch (intent) {
    case "observatories": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?title)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?s)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX schema: <https://schema.org/>
SELECT ?s ?title ?bbox ?repo WHERE {
  ?s dcterms:spatial ?loc .
  ?loc dcat:bbox ?bbox .
  OPTIONAL { ?s dcterms:title ?title }
  OPTIONAL { ?s schema:item ?repo }${filterClause}
} ORDER BY ?title LIMIT ${limit}`;
    }

    case "measurements": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?property)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?obsId)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?country)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX sosa: <http://www.w3.org/ns/sosa/>
PREFIX qudt: <http://qudt.org/schema/qudt/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
PREFIX emobon: <https://data.emobon.embrc.eu/ns/core#>
PREFIX emobon_sampling: <https://data.emobon.embrc.eu/ns/sampling#>
SELECT ?obsId ?country ?property (xsd:double(?val) AS ?value) ?unit ?date ?sample WHERE {
  ?obs a sosa:Observation ;
       sosa:observedProperty ?prop ;
       sosa:hasResult ?res ;
       sosa:hasFeatureOfInterest ?sample .
  ?res qudt:numericValue ?val .
  OPTIONAL { ?res qudt:unit ?unit }
  OPTIONAL { ?prop rdfs:label ?propLabel }
  BIND(COALESCE(?propLabel, STR(?prop)) AS ?property)
  OPTIONAL {
    ?sample sosa:isResultOf ?event .
    OPTIONAL { ?event sosa:resultTime ?date }
    OPTIONAL {
      ?event emobon_sampling:linkedToObservatory ?observatory .
      OPTIONAL { ?observatory emobon:observatoryId ?obsId }
      OPTIONAL { ?observatory emobon:originCountry ?country }
    }
  }${filterClause}
} ORDER BY DESC(?value) LIMIT ${limit}`;
    }

    case "station_crates": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?crate)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?title)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX schema: <https://schema.org/>
SELECT ?crate ?title ?date ?desc WHERE {
  ?crate a dcat:Dataset ; schema:datePublished ?date .
  OPTIONAL { ?crate dcterms:title ?title }
  OPTIONAL { ?crate schema:name ?title }
  OPTIONAL { ?crate dcterms:description ?desc }${filterClause}
} ORDER BY DESC(?date) LIMIT ${limit}`;
    }

    case "crate_files": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?crate)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?format)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
SELECT ?crate ?name ?format ?size ?downloadUrl WHERE {
  ?crate schema:hasPart ?file .
  ?file a schema:MediaObject .
  OPTIONAL { ?file schema:name ?name }
  OPTIONAL { ?file schema:encodingFormat ?format }
  OPTIONAL { ?file schema:contentSize ?size }
  OPTIONAL { ?file schema:downloadUrl ?downloadUrl }${filterClause}
} LIMIT ${limit}`;
    }

    case "format_counts": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?fmt)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
SELECT ?fmt (COUNT(?f) AS ?files) WHERE {
  ?f a schema:MediaObject ; schema:encodingFormat ?fmt .${filterClause}
} GROUP BY ?fmt ORDER BY DESC(?files) LIMIT ${limit}`;
    }

    case "env_variables": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?var)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
SELECT ?var ?name ?id WHERE {
  ?var a schema:PropertyValue .
  OPTIONAL { ?var schema:name ?name }
  OPTIONAL { ?var schema:propertyID ?id }${filterClause}
} ORDER BY ?name LIMIT ${limit}`;
    }

    case "themes": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?label)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?label ?theme (COUNT(?d) AS ?datasets) WHERE {
  ?d dcat:theme ?theme .
  OPTIONAL { ?theme skos:prefLabel ?label }${filterClause}
} GROUP BY ?label ?theme ORDER BY DESC(?datasets) LIMIT ${limit}`;
    }

    case "people": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?email)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX foaf: <http://xmlns.com/foaf/0.1/>
SELECT DISTINCT ?person ?name ?email WHERE {
  ?person a foaf:Person .
  OPTIONAL { ?person foaf:name ?name }
  OPTIONAL { ?person foaf:mbox ?email }${filterClause}
} ORDER BY ?name LIMIT ${limit}`;
    }

    case "organizations": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?org)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
SELECT ?org ?name (COUNT(?d) AS ?datasets) WHERE {
  ?d schema:publisher ?org .
  OPTIONAL { ?org schema:name ?name }${filterClause}
} GROUP BY ?org ?name ORDER BY DESC(?datasets) LIMIT ${limit}`;
    }

    case "software": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?version)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
SELECT DISTINCT ?app ?name ?version ?url WHERE {
  ?app a schema:SoftwareApplication .
  OPTIONAL { ?app schema:name ?name }
  OPTIONAL { ?app schema:softwareVersion ?version }
  OPTIONAL { ?app schema:downloadUrl ?url }${filterClause}
} LIMIT ${limit}`;
    }

    case "largest_files": {
      const filterClause = safeFilter
        ? `\n  FILTER(CONTAINS(LCASE(STR(?name)), LCASE("${safeFilter}")) || CONTAINS(LCASE(STR(?format)), LCASE("${safeFilter}")))`
        : "";
      return `PREFIX schema: <https://schema.org/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?name ?format (xsd:integer(?size) AS ?bytes) ?downloadUrl WHERE {
  ?f a schema:MediaObject ; schema:contentSize ?size .
  OPTIONAL { ?f schema:name ?name }
  OPTIONAL { ?f schema:encodingFormat ?format }
  OPTIONAL { ?f schema:downloadUrl ?downloadUrl }${filterClause}
} ORDER BY DESC(?bytes) LIMIT ${limit}`;
    }
  }
}

export const GUIDED_ROUTER_SYSTEM_PROMPT = `You are a query router for the EMO-BON DCAT & SOSA Observation knowledge graph.

CATALOGUE & OBSERVATION SCOPE:
- Contains metadata AND real numeric SOSA/QUDT sensor observations: marine observatories & coordinates ("observatories"), numeric sensor measurements & highest/lowest rankings such as temperature, salinity, chlorophyll, nitrate, dissolved oxygen, pH ("measurements"), RO-Crate analysis datasets ("station_crates"), downloadable files ("crate_files"), file format counts ("format_counts"), measured variable definitions ("env_variables"), SKOS research themes ("themes"), people/contacts ("people"), publishing organizations ("organizations"), MetaGOflow software versions ("software"), and largest files by byte size ("largest_files").

OUTPUT ONLY ONE JSON OBJECT (no markdown, no extra text):
{"answerable": true, "intent": "observatories", "filter": "", "limit": 20, "reason": ""}

Rules:
- "intent" MUST be one of: observatories, measurements, station_crates, crate_files, format_counts, env_variables, themes, people, organizations, software, largest_files.
- Use "measurements" whenever the user asks for numeric readings, highest/lowest values, temperature, salinity, chlorophyll, oxygen, nitrate, or measurements at observatories/samples (set "filter" to the parameter/station keyword like "temp", "sal", "chlorophyll", "aaot", or "").
- "filter": short lowercase keyword or station code ONLY if the user named a specific parameter/station/person/format (e.g. "temp", "aaot", "bpns", "zip", "nitrate"), otherwise "".
- "limit": integer 5..50.
- "reason": short explanation ONLY if answerable is false, otherwise "".`;

export function fallbackClassifyIntent(question: string): GuidedIntentDecision {
  const q = question.toLowerCase();
  const asksMeasurementValue =
    /(highest|lowest|max|maximum|min|minimum|average|mean|value|values|reading|readings|measurement|measurements|observation|observations|qudt|celsius|temperature|sea_surf|sea_subsurf)/i.test(
      q,
    );

  if (asksMeasurementValue) {
    let filter = "";
    if (/temp/.test(q)) filter = "temp";
    else if (/salin|sea_surf_sal|sea_subsurf_sal/.test(q)) filter = "sal";
    else if (/chloro/.test(q)) filter = "chloro";
    else if (/nitrat/.test(q)) filter = "nitrat";
    else if (/oxygen|doxm/.test(q)) filter = "oxygen";
    else if (/phosphate/.test(q)) filter = "phosphate";
    else if (/ammonium/.test(q)) filter = "ammonium";
    return {
      answerable: true,
      intent: "measurements",
      filter,
      limit: 25,
    };
  }
  if (/(largest|biggest|size|bytes|heavy)/.test(q)) {
    return { answerable: true, intent: "largest_files", filter: "", limit: 15 };
  }
  if (/(format|mime|zip|fasta|turtle|json-ld|encoding)/.test(q)) {
    return { answerable: true, intent: "format_counts", filter: "", limit: 15 };
  }
  if (/(variable|chlorophyll|nitrate|oxygen|conduc|salinity|density|nerc)/.test(q)) {
    return { answerable: true, intent: "env_variables", filter: "", limit: 25 };
  }
  if (/(theme|topic|skos|biodiversity|genetics|asfa)/.test(q)) {
    return { answerable: true, intent: "themes", filter: "", limit: 15 };
  }
  if (/(person|people|creator|author|contact|email|orcid)/.test(q)) {
    return { answerable: true, intent: "people", filter: "", limit: 25 };
  }
  if (/(organization|organisation|publisher|embrc|institution)/.test(q)) {
    return { answerable: true, intent: "organizations", filter: "", limit: 20 };
  }
  if (/(software|metagoflow|version|tool|workflow)/.test(q)) {
    return { answerable: true, intent: "software", filter: "", limit: 20 };
  }
  if (/(file|download|mediaobject|tsv|biom)/.test(q)) {
    return { answerable: true, intent: "crate_files", filter: "", limit: 25 };
  }
  if (/(crate|dataset|sample)/.test(q)) {
    return { answerable: true, intent: "station_crates", filter: "", limit: 20 };
  }
  return { answerable: true, intent: "observatories", filter: "", limit: 25 };
}

export function parseGuidedIntent(
  raw: string,
  question: string,
): GuidedIntentDecision {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```$/i, "")
    .trim();

  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const obj = JSON.parse(match[0]) as Record<string, unknown>;
      const intentRaw = String(obj.intent ?? "");
      const intent = ALLOWED_INTENTS.includes(intentRaw as TemplateIntent)
        ? (intentRaw as TemplateIntent)
        : fallbackClassifyIntent(question).intent;
      const answerable =
        typeof obj.answerable === "boolean" ? obj.answerable : true;
      const filter =
        typeof obj.filter === "string"
          ? obj.filter.trim().slice(0, 48)
          : "";
      const limit = clampLimit(
        typeof obj.limit === "number" ? obj.limit : undefined,
      );
      const reason =
        typeof obj.reason === "string" && obj.reason.trim()
          ? obj.reason.trim()
          : undefined;
      return { answerable, intent, filter, limit, reason };
    } catch {
      // fall through to keyword classifier
    }
  }

  return fallbackClassifyIntent(question);
}
