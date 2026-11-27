import type { SchemaContext } from "@/types/rdf";

export interface FewShotExample {
  id: string;
  question: string;
  keywords: string[];
  sparql: string;
}

export const EMOBON_FEW_SHOT_EXAMPLES: FewShotExample[] = [
  {
    id: "observatories",
    question: "Which EMO-BON marine observatories exist and what are their coordinates?",
    keywords: [
      "observatory",
      "observatories",
      "station",
      "stations",
      "location",
      "coordinates",
      "where",
      "map",
      "bbox",
      "spatial",
      "country",
    ],
    sparql: `PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX schema: <https://schema.org/>
SELECT ?s ?title ?bbox ?repo WHERE {
  ?s dcterms:spatial ?loc .
  ?loc dcat:bbox ?bbox .
  OPTIONAL { ?s dcterms:title ?title }
  OPTIONAL { ?s schema:item ?repo }
} ORDER BY ?title LIMIT 25`,
  },
  {
    id: "station-crates",
    question: "Which analysis crates belong to station AAOT or BPNS?",
    keywords: [
      "crate",
      "crates",
      "aaot",
      "bpns",
      "bergen",
      "emt21",
      "esc68n",
      "hcmr",
      "iuieilat",
      "mbal4",
      "nrmcb",
      "rformosa",
      "roskogo",
      "station",
      "sample",
      "dataset",
      "datasets",
    ],
    sparql: `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX schema: <https://schema.org/>
SELECT ?crate ?title ?date WHERE {
  ?crate a dcat:Dataset ; schema:datePublished ?date .
  OPTIONAL { ?crate dcterms:title ?title }
  OPTIONAL { ?crate schema:name ?title }
  FILTER(CONTAINS(LCASE(STR(?crate)), "aaot"))
} ORDER BY DESC(?date) LIMIT 25`,
  },
  {
    id: "crate-files",
    question: "What downloadable files or MediaObjects are inside an analysis crate?",
    keywords: [
      "file",
      "files",
      "download",
      "url",
      "mediaobject",
      "fasta",
      "tsv",
      "biom",
      "part",
      "inside",
      "contains",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?crate ?name ?format ?size ?downloadUrl WHERE {
  ?crate schema:hasPart ?file .
  ?file a schema:MediaObject .
  OPTIONAL { ?file schema:name ?name }
  OPTIONAL { ?file schema:encodingFormat ?format }
  OPTIONAL { ?file schema:contentSize ?size }
  OPTIONAL { ?file schema:downloadUrl ?downloadUrl }
} LIMIT 25`,
  },
  {
    id: "format-counts",
    question: "How many files exist per encoding format?",
    keywords: [
      "format",
      "formats",
      "encoding",
      "mime",
      "count",
      "how",
      "many",
      "breakdown",
      "group",
      "zip",
      "turtle",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?fmt (COUNT(?f) AS ?files) WHERE {
  ?f a schema:MediaObject ; schema:encodingFormat ?fmt .
} GROUP BY ?fmt ORDER BY DESC(?files) LIMIT 15`,
  },
  {
    id: "env-variables",
    question: "Which environmental variables are measured (e.g. chlorophyll, nitrate, oxygen)?",
    keywords: [
      "variable",
      "variables",
      "measured",
      "measure",
      "chlorophyll",
      "nitrate",
      "oxygen",
      "salinity",
      "temperature",
      "conduc",
      "nerc",
      "property",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?var ?name ?id WHERE {
  ?var a schema:PropertyValue .
  OPTIONAL { ?var schema:name ?name }
  OPTIONAL { ?var schema:propertyID ?id }
} ORDER BY ?name LIMIT 25`,
  },
  {
    id: "themes",
    question: "What research themes and topics are linked to datasets?",
    keywords: [
      "theme",
      "themes",
      "topic",
      "topics",
      "subject",
      "biodiversity",
      "genetics",
      "asfa",
      "skos",
    ],
    sparql: `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?label ?theme (COUNT(?d) AS ?datasets) WHERE {
  ?d dcat:theme ?theme .
  OPTIONAL { ?theme skos:prefLabel ?label }
} GROUP BY ?label ?theme ORDER BY DESC(?datasets) LIMIT 15`,
  },
  {
    id: "people",
    question: "Who are the people or creators listed in the EMO-BON catalogue?",
    keywords: [
      "person",
      "people",
      "creator",
      "creators",
      "author",
      "authors",
      "researcher",
      "contact",
      "email",
      "orcid",
      "who",
    ],
    sparql: `PREFIX foaf: <http://xmlns.com/foaf/0.1/>
SELECT DISTINCT ?person ?name ?email WHERE {
  ?person a foaf:Person .
  OPTIONAL { ?person foaf:name ?name }
  OPTIONAL { ?person foaf:mbox ?email }
} ORDER BY ?name LIMIT 25`,
  },
  {
    id: "organizations",
    question: "Which organizations publish EMO-BON datasets?",
    keywords: [
      "organization",
      "organizations",
      "organisation",
      "publisher",
      "publishers",
      "embrc",
      "institution",
      "ror",
      "who",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?org ?name (COUNT(?d) AS ?datasets) WHERE {
  ?d schema:publisher ?org .
  OPTIONAL { ?org schema:name ?name }
} GROUP BY ?org ?name ORDER BY DESC(?datasets) LIMIT 20`,
  },
  {
    id: "software",
    question: "Which software tools or MetaGOflow versions were used?",
    keywords: [
      "software",
      "metagoflow",
      "workflow",
      "tool",
      "tools",
      "version",
      "pipeline",
      "application",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
SELECT DISTINCT ?app ?name ?version ?url WHERE {
  ?app a schema:SoftwareApplication .
  OPTIONAL { ?app schema:name ?name }
  OPTIONAL { ?app schema:softwareVersion ?version }
  OPTIONAL { ?app schema:downloadUrl ?url }
} LIMIT 20`,
  },
  {
    id: "sensor-measurements",
    question: "Show numeric temperature or sensor measurements from SOSA observations",
    keywords: [
      "temperature",
      "temp",
      "sea_surf_temp",
      "sea_subsurf_temp",
      "measurement",
      "measurements",
      "observation",
      "observations",
      "reading",
      "readings",
      "value",
      "values",
      "salinity",
      "numeric",
      "qudt",
      "sosa",
      "surface",
    ],
    sparql: `PREFIX sosa: <http://www.w3.org/ns/sosa/>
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
  }
  FILTER(CONTAINS(LCASE(STR(?property)), "temp"))
} ORDER BY DESC(?value) LIMIT 20`,
  },
  {
    id: "highest-temp-by-observatory",
    question: "Which marine observatories have the highest temperature measurements?",
    keywords: [
      "highest",
      "max",
      "temperature",
      "observatory",
      "observatories",
      "warmest",
      "surface",
      "measurements",
    ],
    sparql: `PREFIX sosa: <http://www.w3.org/ns/sosa/>
PREFIX qudt: <http://qudt.org/schema/qudt/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
PREFIX emobon: <https://data.emobon.embrc.eu/ns/core#>
PREFIX emobon_sampling: <https://data.emobon.embrc.eu/ns/sampling#>
SELECT ?obsId ?country (MAX(xsd:double(?val)) AS ?maxTemp) (COUNT(?obs) AS ?readings) WHERE {
  ?obs a sosa:Observation ;
       sosa:observedProperty ?prop ;
       sosa:hasResult ?res ;
       sosa:hasFeatureOfInterest ?sample .
  ?res qudt:numericValue ?val .
  OPTIONAL { ?prop rdfs:label ?propLabel }
  BIND(COALESCE(?propLabel, STR(?prop)) AS ?property)
  ?sample sosa:isResultOf ?event .
  ?event emobon_sampling:linkedToObservatory ?observatory .
  ?observatory emobon:observatoryId ?obsId .
  OPTIONAL { ?observatory emobon:originCountry ?country }
  FILTER(CONTAINS(LCASE(STR(?property)), "temp"))
} GROUP BY ?obsId ?country ORDER BY DESC(?maxTemp) LIMIT 20`,
  },
  {
    id: "largest-files",
    question: "What are the largest files by content size?",
    keywords: [
      "largest",
      "biggest",
      "size",
      "bytes",
      "heavy",
      "large",
      "top",
      "contentsize",
    ],
    sparql: `PREFIX schema: <https://schema.org/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?name ?format (xsd:integer(?size) AS ?bytes) ?downloadUrl WHERE {
  ?f a schema:MediaObject ; schema:contentSize ?size .
  OPTIONAL { ?f schema:name ?name }
  OPTIONAL { ?f schema:encodingFormat ?format }
  OPTIONAL { ?f schema:downloadUrl ?downloadUrl }
} ORDER BY DESC(?bytes) LIMIT 15`,
  },
];

export function retrieveFewShotExamples(
  question: string,
  schema: SchemaContext,
  limit = 3,
): FewShotExample[] {
  // Only apply EMO-BON-specific examples when the active graph uses EMO-BON vocabularies.
  if (!schema.prefixes.dcat || !schema.prefixes.schema) {
    return [];
  }

  const tokens = question
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 2);

  const scored = EMOBON_FEW_SHOT_EXAMPLES.map((ex) => {
    let score = 0;
    for (const tok of tokens) {
      if (ex.keywords.includes(tok)) score += 3;
      else if (ex.keywords.some((k) => k.includes(tok) || tok.includes(k))) {
        score += 1.5;
      }
      if (ex.question.toLowerCase().includes(tok)) score += 1;
    }
    return { ex, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score > 0).slice(0, limit);
  if (top.length > 0) return top.map((t) => t.ex);
  return EMOBON_FEW_SHOT_EXAMPLES.slice(0, Math.min(2, limit));
}
