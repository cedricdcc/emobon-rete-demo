import fs from "node:fs";
import path from "node:path";
import { open } from "rete-graph";
import * as vg from "../src/lib/vectorGrounding.ts";

const args = process.argv.slice(2);
const NO_LIVE = args.includes("--no-live");
const USE_DENSE = args.includes("--dense");
const modelFlagIdx = args.indexOf("--model");
const MODEL_ID =
  modelFlagIdx >= 0 && args[modelFlagIdx + 1]
    ? args[modelFlagIdx + 1]
    : "Xenova/all-MiniLM-L6-v2";
const outFlagIdx = args.indexOf("--out");
const OUT_PATH =
  outFlagIdx >= 0 && args[outFlagIdx + 1] ? args[outFlagIdx + 1] : null;
const RETE_URL =
  process.env.VITE_RETE_URL?.trim() ||
  "https://github.com/cedricdcc/emobon-rete-demo/releases/download/data-latest/emobon.rete";

// Equivalent dual-typed classes in EMO-BON so recall doesn't penalize valid aliases
const EMOBON_ALIAS_GROUPS = [
  ["sosa:Observation", "schema:Observation"],
  ["dcterms:Taxon", "schema:Taxon"],
  ["schema:Person", "prov:Person", "foaf:Person"],
  ["dcat:Dataset", "void:Dataset", "schema:Dataset"],
  ["dcat:Distribution", "schema:DataDownload"],
  ["sosa:Result", "qudt:QuantityValue"],
  ["schema:MediaObject", "http://schema.org/MediaObject"],
  ["sosa:ObservableProperty", "schema:PropertyValue", "skos:Concept"],
];

function expandAliases(curies) {
  const out = new Set(curies);
  for (const c of curies) {
    for (const grp of EMOBON_ALIAS_GROUPS) {
      if (grp.includes(c)) {
        for (const item of grp) out.add(item);
      }
    }
  }
  return out;
}

const EMOBON_BENCHMARK = [
  {
    id: "emo-observatories",
    category: "single-class",
    question: "Which marine observatories are catalogued in EMO-BON?",
    expectedEndgoals: ["emobon:Observatory", "dcat:Dataset"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["emobon:observatoryId", "dcterms:spatial", "dcterms:title"],
    expectLiveRows: true,
  },
  {
    id: "emo-file-formats",
    category: "single-class-count",
    question: "How many files exist per encoding format?",
    expectedEndgoals: ["schema:MediaObject"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["schema:encodingFormat"],
    expectLiveRows: true,
  },
  {
    id: "emo-largest-files",
    category: "single-class-max",
    question: "What are the largest downloadable files by content size?",
    expectedEndgoals: ["schema:MediaObject"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["schema:contentSize", "schema:downloadUrl"],
    expectLiveRows: true,
  },
  {
    id: "emo-people",
    category: "single-class",
    question: "Who are the researchers and people listed in the catalogue?",
    expectedEndgoals: ["schema:Person", "prov:Person"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["schema:name", "foaf:name"],
    expectLiveRows: true,
  },
  {
    id: "emo-organizations",
    category: "single-class",
    question: "Which organizations are listed in EMO-BON?",
    expectedEndgoals: ["schema:Organization"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["schema:name"],
    expectLiveRows: true,
  },
  {
    id: "emo-procedures",
    category: "single-class",
    question: "What sampling procedures are recorded in the dataset?",
    expectedEndgoals: ["sosa:Procedure"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["rdfs:label", "dcterms:title"],
    expectLiveRows: true,
  },
  {
    id: "emo-marine-bays",
    category: "single-class",
    question: "Which marine bays and sea areas are referenced?",
    expectedEndgoals: ["mr_placetypes:Bay", "mr_placetypes:IHOSeaArea"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["skos:prefLabel", "schema:name"],
    expectLiveRows: true,
  },
  {
    id: "emo-datasets",
    category: "single-class",
    question: "List the analysis datasets and crates published in EMO-BON.",
    expectedEndgoals: ["schema:Dataset", "dcat:Dataset"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["dcterms:title", "schema:datePublished"],
    expectLiveRows: true,
  },
  {
    id: "emo-obs-props",
    category: "single-class",
    question: "Which environmental observable properties are measured?",
    expectedEndgoals: ["sosa:ObservableProperty", "schema:PropertyValue"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["rdfs:label", "schema:name"],
    expectLiveRows: true,
  },
  {
    id: "emo-themes",
    category: "single-class",
    question: "What SKOS concepts and research themes exist?",
    expectedEndgoals: ["skos:Concept"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["skos:prefLabel"],
    expectLiveRows: true,
  },
  {
    id: "emo-taxa",
    category: "single-class",
    question: "Which taxa and scientific names are recorded?",
    expectedEndgoals: ["schema:Taxon", "dcterms:Taxon"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["dcterms:scientificName", "dcterms:taxonRank"],
    expectLiveRows: true,
  },
  {
    id: "emo-sampling-events",
    category: "single-class",
    question: "Show sampling events recorded across stations.",
    expectedEndgoals: ["sosa:Sampling"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["sosa:usedProcedure", "sosa:resultTime"],
    expectLiveRows: true,
  },
  {
    id: "emo-tax-annot-sample",
    category: "multi-hop",
    question: "Which taxonomic annotations and OTU IDs belong to samples?",
    expectedEndgoals: ["emobon_product:TaxonomicAnnotation", "sosa:Sample"],
    expectedIntermediaries: ["emobon_product:TaxonomicAnnotation", "sosa:Sample"],
    expectedPredicatesOrVocab: ["emobon_product:ofSample", "emobon_product:otuID"],
    expectLiveRows: true,
  },
  {
    id: "emo-tax-annot-taxon",
    category: "multi-hop",
    question: "Which scientific names of taxa appear in taxonomic annotations?",
    expectedEndgoals: ["schema:Taxon", "emobon_product:TaxonomicAnnotation"],
    expectedIntermediaries: ["emobon_product:TaxonomicAnnotation", "schema:Taxon"],
    expectedPredicatesOrVocab: ["dcterms:identifier", "dcterms:scientificName"],
    expectLiveRows: true,
  },
  {
    id: "emo-func-annot-sample",
    category: "multi-hop",
    question: "Which functional annotations are linked to marine samples?",
    expectedEndgoals: ["emobon_product:FunctionalAnnotation", "sosa:Sample"],
    expectedIntermediaries: ["emobon_product:FunctionalAnnotation", "sosa:Sample"],
    expectedPredicatesOrVocab: ["emobon_product:ofSample"],
    expectLiveRows: true,
  },
  {
    id: "emo-max-temp-obs",
    category: "multi-hop-agg",
    question: "Which marine observatories have the highest sea surface temperature?",
    expectedEndgoals: ["emobon:Observatory", "sosa:Sample", "sosa:Observation"],
    expectedIntermediaries: ["sosa:Observation", "sosa:Result", "sosa:Sample", "sosa:Sampling"],
    expectedPredicatesOrVocab: ["qudt:numericValue", "sosa:observedProperty", "sea_surf_temp"],
    expectLiveRows: true,
  },
  {
    id: "emo-min-sal-obs",
    category: "multi-hop-agg",
    question: "Which observatories recorded the lowest sea surface salinity?",
    expectedEndgoals: ["emobon:Observatory", "sosa:Sample", "sosa:Observation"],
    expectedIntermediaries: ["sosa:Observation", "sosa:Result", "sosa:Sample", "sosa:Sampling"],
    expectedPredicatesOrVocab: ["qudt:numericValue", "sosa:observedProperty", "sea_surf_salinity"],
    expectLiveRows: true,
  },
  {
    id: "emo-avg-chl-obs",
    category: "multi-hop-agg",
    question: "What is the average chlorophyll measurement per observatory?",
    expectedEndgoals: ["emobon:Observatory", "sosa:Sample", "sosa:Observation"],
    expectedIntermediaries: ["sosa:Observation", "sosa:Result", "sosa:Sample", "sosa:Sampling"],
    expectedPredicatesOrVocab: ["qudt:numericValue", "sosa:observedProperty", "chlorophyll"],
    expectLiveRows: true,
  },
  {
    id: "emo-oxygen-obs",
    category: "multi-hop",
    question: "Show dissolved oxygen observations and their numeric values.",
    expectedEndgoals: ["sosa:Observation", "sosa:Result"],
    expectedIntermediaries: ["sosa:Observation", "sosa:Result", "sosa:ObservableProperty"],
    expectedPredicatesOrVocab: ["qudt:numericValue", "sosa:observedProperty", "diss_oxygen"],
    expectLiveRows: true,
  },
  {
    id: "emo-nitrate-obs",
    category: "multi-hop",
    question: "Find nitrate measurements and units from observations.",
    expectedEndgoals: ["sosa:Observation", "sosa:Result"],
    expectedIntermediaries: ["sosa:Observation", "sosa:Result", "sosa:ObservableProperty"],
    expectedPredicatesOrVocab: ["qudt:numericValue", "qudt:unit", "nitrate"],
    expectLiveRows: true,
  },
  {
    id: "emo-sample-sampling",
    category: "multi-hop",
    question: "Which sampling events produced water samples and what procedures were used?",
    expectedEndgoals: ["sosa:Sampling", "sosa:Procedure"],
    expectedIntermediaries: ["sosa:Sample", "sosa:Sampling"],
    expectedPredicatesOrVocab: ["sosa:isResultOf", "sosa:usedProcedure"],
    expectLiveRows: true,
  },
  {
    id: "emo-dataset-files",
    category: "multi-hop",
    question: "What downloadable MediaObject files belong to datasets?",
    expectedEndgoals: ["schema:MediaObject"],
    expectedIntermediaries: ["schema:Dataset", "schema:MediaObject"],
    expectedPredicatesOrVocab: ["schema:hasPart", "schema:downloadUrl"],
    expectLiveRows: true,
  },
  {
    id: "emo-sample-people",
    category: "multi-hop",
    question: "Which people are associated with collecting samples?",
    expectedEndgoals: ["schema:Person", "prov:Person"],
    expectedIntermediaries: ["sosa:Sample", "schema:Person"],
    expectedPredicatesOrVocab: ["prov:wasAssociatedWith", "schema:name"],
    expectLiveRows: true,
  },
  {
    id: "emo-result-units",
    category: "multi-hop",
    question: "Which measurement units are linked to observation results?",
    expectedEndgoals: ["skos:Concept", "sosa:Result"],
    expectedIntermediaries: ["sosa:Result", "skos:Concept"],
    expectedPredicatesOrVocab: ["qudt:unit", "skos:prefLabel"],
    expectLiveRows: true,
  },
];

// Completely unrelated synthetic schema: Academic Research Graph
const SYNTHETIC_ACADEMIC_SCHEMA = {
  title: "Academic Research Knowledge Graph",
  generatedAt: "2026-11-29T00:00:00Z",
  tripleCount: 250000,
  hasNamedGraphs: false,
  prefixes: {
    rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    rdfs: "http://www.w3.org/2000/01/rdf-schema#",
    xsd: "http://www.w3.org/2001/XMLSchema#",
    acad: "http://example.org/acad/",
    skos: "http://www.w3.org/2004/02/skos/core#",
  },
  classes: [
    {
      iri: "http://example.org/acad/Paper",
      curie: "acad:Paper",
      count: 18500,
      predicates: [
        { iri: "http://example.org/acad/paperTitle", curie: "acad:paperTitle", count: 18500 },
        { iri: "http://example.org/acad/citationCount", curie: "acad:citationCount", count: 18200 },
        { iri: "http://example.org/acad/publicationYear", curie: "acad:publicationYear", count: 18500 },
        { iri: "http://example.org/acad/hasAuthor", curie: "acad:hasAuthor", count: 42000 },
        { iri: "http://example.org/acad/publishedIn", curie: "acad:publishedIn", count: 18100 },
        { iri: "http://example.org/acad/aboutTopic", curie: "acad:aboutTopic", count: 29000 },
        { iri: "http://example.org/acad/usesDataset", curie: "acad:usesDataset", count: 5200 },
      ],
      sampleTriples: [
        { s: "acad:paper_1", p: "acad:paperTitle", o: "Graph Neural Networks for Ocean Genomics" },
        { s: "acad:paper_1", p: "acad:citationCount", o: "142" },
      ],
    },
    {
      iri: "http://example.org/acad/Author",
      curie: "acad:Author",
      count: 14200,
      predicates: [
        { iri: "http://example.org/acad/fullName", curie: "acad:fullName", count: 14200 },
        { iri: "http://example.org/acad/orcid", curie: "acad:orcid", count: 9800 },
        { iri: "http://example.org/acad/affiliatedWith", curie: "acad:affiliatedWith", count: 13900 },
      ],
      sampleTriples: [
        { s: "acad:author_1", p: "acad:fullName", o: "Dr. Elena Vance" },
      ],
    },
    {
      iri: "http://example.org/acad/Institution",
      curie: "acad:Institution",
      count: 680,
      predicates: [
        { iri: "http://example.org/acad/institutionName", curie: "acad:institutionName", count: 680 },
        { iri: "http://example.org/acad/countryCode", curie: "acad:countryCode", count: 680 },
      ],
      sampleTriples: [
        { s: "acad:inst_1", p: "acad:institutionName", o: "Delft University of Technology" },
        { s: "acad:inst_1", p: "acad:countryCode", o: "NL" },
      ],
    },
    {
      iri: "http://example.org/acad/Venue",
      curie: "acad:Venue",
      count: 420,
      predicates: [
        { iri: "http://example.org/acad/venueName", curie: "acad:venueName", count: 420 },
        { iri: "http://example.org/acad/venueType", curie: "acad:venueType", count: 420 },
      ],
      sampleTriples: [
        { s: "acad:venue_1", p: "acad:venueName", o: "ISWC Proceedings" },
        { s: "acad:venue_1", p: "acad:venueType", o: "conference" },
      ],
    },
    {
      iri: "http://example.org/acad/Grant",
      curie: "acad:Grant",
      count: 310,
      predicates: [
        { iri: "http://example.org/acad/grantTitle", curie: "acad:grantTitle", count: 310 },
        { iri: "http://example.org/acad/fundingAmount", curie: "acad:fundingAmount", count: 310 },
        { iri: "http://example.org/acad/fundedPaper", curie: "acad:fundedPaper", count: 4100 },
      ],
      sampleTriples: [
        { s: "acad:grant_1", p: "acad:grantTitle", o: "Horizon Blue Marine AI" },
        { s: "acad:grant_1", p: "acad:fundingAmount", o: "2450000" },
      ],
    },
    {
      iri: "http://example.org/acad/Dataset",
      curie: "acad:Dataset",
      count: 950,
      predicates: [
        { iri: "http://example.org/acad/datasetName", curie: "acad:datasetName", count: 950 },
        { iri: "http://example.org/acad/licenseType", curie: "acad:licenseType", count: 920 },
      ],
      sampleTriples: [
        { s: "acad:ds_1", p: "acad:datasetName", o: "Global Plankton Benchmark" },
      ],
    },
    {
      iri: "http://example.org/acad/Topic",
      curie: "acad:Topic",
      count: 95,
      predicates: [
        { iri: "http://www.w3.org/2004/02/skos/core#prefLabel", curie: "skos:prefLabel", count: 95 },
      ],
      sampleTriples: [
        { s: "acad:topic_ml", p: "skos:prefLabel", o: "machine learning" },
      ],
    },
  ],
  predicates: [
    { iri: "http://example.org/acad/hasAuthor", curie: "acad:hasAuthor", count: 42000, sampleValues: ["acad:author_1"] },
    { iri: "http://example.org/acad/aboutTopic", curie: "acad:aboutTopic", count: 29000, sampleValues: ["acad:topic_ml"] },
    { iri: "http://example.org/acad/paperTitle", curie: "acad:paperTitle", count: 18500, sampleValues: ["Graph Neural Networks for Ocean Genomics"] },
    { iri: "http://example.org/acad/publicationYear", curie: "acad:publicationYear", count: 18500, sampleValues: ["2025", "2024"] },
    { iri: "http://example.org/acad/citationCount", curie: "acad:citationCount", count: 18200, sampleValues: ["142", "87", "15"] },
    { iri: "http://example.org/acad/publishedIn", curie: "acad:publishedIn", count: 18100, sampleValues: ["acad:venue_1"] },
    { iri: "http://example.org/acad/fullName", curie: "acad:fullName", count: 14200, sampleValues: ["Dr. Elena Vance"] },
    { iri: "http://example.org/acad/affiliatedWith", curie: "acad:affiliatedWith", count: 13900, sampleValues: ["acad:inst_1"] },
    { iri: "http://example.org/acad/usesDataset", curie: "acad:usesDataset", count: 5200, sampleValues: ["acad:ds_1"] },
    { iri: "http://example.org/acad/fundedPaper", curie: "acad:fundedPaper", count: 4100, sampleValues: ["acad:paper_1"] },
    { iri: "http://example.org/acad/institutionName", curie: "acad:institutionName", count: 680, sampleValues: ["Delft University of Technology"] },
    { iri: "http://example.org/acad/countryCode", curie: "acad:countryCode", count: 680, sampleValues: ["NL", "BE"] },
    { iri: "http://example.org/acad/venueName", curie: "acad:venueName", count: 420, sampleValues: ["ISWC Proceedings"] },
    { iri: "http://example.org/acad/venueType", curie: "acad:venueType", count: 420, sampleValues: ["conference", "journal"] },
    { iri: "http://example.org/acad/grantTitle", curie: "acad:grantTitle", count: 310, sampleValues: ["Horizon Blue Marine AI"] },
    { iri: "http://example.org/acad/fundingAmount", curie: "acad:fundingAmount", count: 310, sampleValues: ["2450000", "980000"] },
    { iri: "http://example.org/acad/datasetName", curie: "acad:datasetName", count: 950, sampleValues: ["Global Plankton Benchmark"] },
    { iri: "http://www.w3.org/2004/02/skos/core#prefLabel", curie: "skos:prefLabel", count: 95, sampleValues: ["machine learning", "knowledge graphs"] },
  ],
  classLinks: [
    { subjectClass: "http://example.org/acad/Paper", predicate: "http://example.org/acad/hasAuthor", objectClass: "http://example.org/acad/Author", count: 42000 },
    { subjectClass: "http://example.org/acad/Paper", predicate: "http://example.org/acad/aboutTopic", objectClass: "http://example.org/acad/Topic", count: 29000 },
    { subjectClass: "http://example.org/acad/Paper", predicate: "http://example.org/acad/publishedIn", objectClass: "http://example.org/acad/Venue", count: 18100 },
    { subjectClass: "http://example.org/acad/Author", predicate: "http://example.org/acad/affiliatedWith", objectClass: "http://example.org/acad/Institution", count: 13900 },
    { subjectClass: "http://example.org/acad/Paper", predicate: "http://example.org/acad/usesDataset", objectClass: "http://example.org/acad/Dataset", count: 5200 },
    { subjectClass: "http://example.org/acad/Grant", predicate: "http://example.org/acad/fundedPaper", objectClass: "http://example.org/acad/Paper", count: 4100 },
    { subjectClass: "http://example.org/acad/Paper", predicate: "http://example.org/acad/citationCount", objectClass: "(literal)", count: 18200 },
    { subjectClass: "http://example.org/acad/Grant", predicate: "http://example.org/acad/fundingAmount", objectClass: "(literal)", count: 310 },
    { subjectClass: "http://example.org/acad/Venue", predicate: "http://example.org/acad/venueType", objectClass: "(literal)", count: 420 },
  ],
  vocabulary: [
    { uri: "http://example.org/acad/topic_ml", label: "machine learning", classIri: "http://example.org/acad/Topic", classCurie: "acad:Topic" },
    { uri: "http://example.org/acad/topic_kg", label: "knowledge graphs", classIri: "http://example.org/acad/Topic", classCurie: "acad:Topic" },
    { uri: "http://example.org/acad/topic_genomics", label: "ocean genomics", classIri: "http://example.org/acad/Topic", classCurie: "acad:Topic" },
  ],
};

const SYNTHETIC_BENCHMARK = [
  {
    id: "acad-venues",
    category: "single-class",
    question: "Which academic conferences and venues are in the catalogue?",
    expectedEndgoals: ["acad:Venue"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["acad:venueName", "acad:venueType"],
  },
  {
    id: "acad-count-venue-type",
    category: "single-class-count",
    question: "How many venues exist per venue type?",
    expectedEndgoals: ["acad:Venue"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["acad:venueType"],
  },
  {
    id: "acad-max-grant",
    category: "single-class-max",
    question: "Which research grants have the highest funding amount?",
    expectedEndgoals: ["acad:Grant"],
    expectedIntermediaries: [],
    expectedPredicatesOrVocab: ["acad:fundingAmount", "acad:grantTitle"],
  },
  {
    id: "acad-max-citations-inst",
    category: "multi-hop-agg",
    question: "Which institutions have authors with the highest paper citation count?",
    expectedEndgoals: ["acad:Institution", "acad:Author"],
    expectedIntermediaries: ["acad:Paper", "acad:Author", "acad:Institution"],
    expectedPredicatesOrVocab: ["acad:citationCount", "acad:affiliatedWith"],
  },
  {
    id: "acad-grant-to-institution",
    category: "multi-hop",
    question: "Which institutions are affiliated with authors of papers funded by grants?",
    expectedEndgoals: ["acad:Institution"],
    expectedIntermediaries: ["acad:Grant", "acad:Paper", "acad:Author"],
    expectedPredicatesOrVocab: ["acad:fundedPaper", "acad:hasAuthor", "acad:affiliatedWith"],
  },
  {
    id: "acad-topic-venue",
    category: "multi-hop",
    question: "In which venues are machine learning papers published?",
    expectedEndgoals: ["acad:Venue", "acad:Paper"],
    expectedIntermediaries: ["acad:Paper", "acad:Topic", "acad:Venue"],
    expectedPredicatesOrVocab: ["acad:publishedIn", "machine learning"],
  },
  {
    id: "acad-dataset-papers",
    category: "multi-hop",
    question: "Which benchmark datasets are used by published papers?",
    expectedEndgoals: ["acad:Dataset", "acad:Paper"],
    expectedIntermediaries: ["acad:Paper", "acad:Dataset"],
    expectedPredicatesOrVocab: ["acad:usesDataset", "acad:datasetName"],
  },
];

async function createNodeEmbedFn(modelId) {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowLocalModels = false;
  const pipe = await pipeline("feature-extraction", modelId, { dtype: "q8" });
  const cache = new Map();
  const isBgeOrSnowflake = /bge-|arctic-embed/i.test(modelId);
  const queryPrefix = isBgeOrSnowflake
    ? "Represent this sentence for searching relevant passages: "
    : "";

  return async (texts, opts) => {
    const isQuery = Boolean(opts?.isQuery);
    const missing = [];
    const results = texts.map((t) => {
      const key = `${isQuery && queryPrefix ? "Q:" : "D:"}${t}`;
      const hit = cache.get(key);
      if (hit) return hit;
      missing.push({ key, text: isQuery && queryPrefix ? `${queryPrefix}${t}` : t });
      return null;
    });
    if (missing.length > 0) {
      const chunkSize = 24;
      const computed = [];
      for (let i = 0; i < missing.length; i += chunkSize) {
        const batch = missing.slice(i, i + chunkSize).map((m) => m.text);
        const out = await pipe(batch, { pooling: "mean", normalize: true });
        const dims = out.dims[out.dims.length - 1];
        for (let r = 0; r < batch.length; r++) {
          const vec = new Float32Array(dims);
          for (let d = 0; d < dims; d++) {
            vec[d] = Number(out.data[r * dims + d] ?? 0);
          }
          computed.push(vec);
        }
      }
      missing.forEach((m, idx) => cache.set(m.key, computed[idx]));
      let cIdx = 0;
      for (let i = 0; i < results.length; i++) {
        if (!results[i]) {
          results[i] = computed[cIdx++];
        }
      }
    }
    return results;
  };
}

function getTopEndgoalClasses(grounding) {
  if (Array.isArray(grounding.endgoalClasses) && grounding.endgoalClasses.length > 0) {
    return grounding.endgoalClasses.map((x) => x.doc.curieOrUri);
  }
  // Baseline fallback: infer from topClasses + topPaths subjectClass
  const list = [];
  for (const c of grounding.topClasses ?? []) {
    if (!list.includes(c.doc.curieOrUri)) list.push(c.doc.curieOrUri);
  }
  for (const p of grounding.topPaths ?? []) {
    if (p.doc.subjectClass && !list.includes(p.doc.subjectClass)) {
      list.push(p.doc.subjectClass);
    }
  }
  return list;
}

function getIntermediaryAndPathClasses(grounding) {
  const found = new Set();
  for (const c of grounding.intermediaryClasses ?? []) {
    found.add(c.doc.curieOrUri);
  }
  for (const c of grounding.anchorClasses ?? []) {
    found.add(c.doc.curieOrUri);
  }
  for (const p of grounding.plannedPaths ?? []) {
    for (const step of p.steps ?? []) {
      if (step.fromClass) found.add(step.fromClass);
      if (step.toClass && !step.toClass.startsWith("(")) found.add(step.toClass);
    }
  }
  for (const p of (grounding.topPaths ?? []).slice(0, 4)) {
    if (p.doc.subjectClass) found.add(p.doc.subjectClass);
    if (p.doc.objectClass && !p.doc.objectClass.startsWith("(")) {
      found.add(p.doc.objectClass);
    }
    const matches = p.doc.label.matchAll(/\(([^)]+)\)/g);
    for (const m of matches) {
      if (!m[1].startsWith("(")) found.add(m[1]);
    }
  }
  return Array.from(found);
}

function getScopedTerms(grounding) {
  const terms = new Set();
  for (const p of grounding.scopedPredicates ?? grounding.topPredicates ?? []) {
    terms.add(p.doc.curieOrUri);
  }
  for (const v of grounding.topVocab ?? []) {
    terms.add(v.doc.label);
    terms.add(v.doc.curieOrUri);
  }
  for (const a of grounding.allocations ?? []) {
    terms.add(a.curieOrUri);
    terms.add(a.matchedLabel);
  }
  for (const p of grounding.plannedPaths ?? []) {
    for (const step of p.steps ?? []) {
      if (step.predicate) terms.add(step.predicate);
    }
  }
  return Array.from(terms);
}

async function evaluateSuite({ name, cases, schema, embedFn, graph }) {
  const details = [];
  let recall1 = 0;
  let recall3 = 0;
  let interHit = 0;
  let interTotal = 0;
  let predVocabHit = 0;
  let livePass = 0;
  let targetLivePass = 0;
  let blankNodeRowsTotal = 0;
  let liveTotal = 0;
  let validSparql = 0;

  for (const tc of cases) {
    const grounding = await vg.groundAndRewriteQuestion({
      question: tc.question,
      schema,
      embedFn,
    });
    const candidates = vg.synthesizeSparqlCandidates(grounding, schema, []);

    const predictedEndgoals = getTopEndgoalClasses(grounding);
    const expectedExpanded = expandAliases(tc.expectedEndgoals);
    const r1 = predictedEndgoals[0] && expectedExpanded.has(predictedEndgoals[0]) ? 1 : 0;
    const r3 = predictedEndgoals.slice(0, 3).some((c) => expectedExpanded.has(c)) ? 1 : 0;
    recall1 += r1;
    recall3 += r3;

    let pathHit = null;
    if (tc.expectedIntermediaries.length > 0) {
      interTotal += 1;
      const gotInter = expandAliases(getIntermediaryAndPathClasses(grounding));
      const hits = tc.expectedIntermediaries.filter((exp) =>
        Array.from(expandAliases([exp])).some((a) => gotInter.has(a)),
      );
      pathHit = hits.length >= Math.min(2, tc.expectedIntermediaries.length) ? 1 : 0;
      interHit += pathHit;
    }

    const gotTerms = getScopedTerms(grounding).map((s) => s.toLowerCase());
    const termHit = tc.expectedPredicatesOrVocab.some((exp) =>
      gotTerms.some((g) => g.includes(exp.toLowerCase())),
    )
      ? 1
      : 0;
    predVocabHit += termHit;

    const hasValidSparql =
      candidates.length > 0 &&
      candidates.some((c) => /\bSELECT\b/i.test(c.sparql) && /\bWHERE\s*\{/i.test(c.sparql));
    if (hasValidSparql) validSparql += 1;

    let liveRows = null;
    let targetLiveRows = null;
    let winningStrategy = null;
    let queryBlankRows = 0;
    if (graph && tc.expectLiveRows) {
      liveTotal += 1;
      const validTermsForQuery = new Set([
        ...expandAliases(tc.expectedEndgoals),
        ...expandAliases(tc.expectedIntermediaries),
        ...tc.expectedPredicatesOrVocab,
      ]);
      for (const cand of candidates.slice(0, 4)) {
        // Guard against unbounded GROUP BY / DISTINCT over 10M+ FunctionalAnnotation triples
        const isHugeScan =
          (/GROUP BY|SELECT DISTINCT/i.test(cand.sparql) &&
            /FunctionalAnnotation/i.test(cand.sparql) &&
            !/FILTER\s*\(/i.test(cand.sparql)) ||
          (/GROUP BY/i.test(cand.sparql) && /dcterms:title\s+\?category/i.test(cand.sparql));
        if (isHugeScan) {
          continue;
        }
        try {
          const tQ = Date.now();
          const rows = graph.query(cand.sparql);
          const ms = Date.now() - tQ;
          if (ms > 5000) {
            console.log(`    slow query [${tc.id}:${cand.strategy}] ${ms}ms (${rows?.length ?? 0} rows)`);
          }
          if (Array.isArray(rows) && rows.length > 0) {
            if (liveRows === null) {
              liveRows = rows.length;
              winningStrategy = cand.strategy;
            }
            const touchesTarget = Array.from(validTermsForQuery).some((t) =>
              cand.sparql.includes(t),
            );
            if (touchesTarget) {
              targetLiveRows = rows.length;
              liveRows = rows.length;
              winningStrategy = cand.strategy;
              queryBlankRows = rows.filter((r) =>
                Object.values(r).some(
                  (t) => t && (t.kind === "bnode" || t.value?.startsWith("_:")),
                ),
              ).length;
              blankNodeRowsTotal += queryBlankRows;
              break;
            }
          }
        } catch {
          // try next candidate
        }
      }
      if (liveRows && liveRows > 0) livePass += 1;
      if (targetLiveRows && targetLiveRows > 0) targetLivePass += 1;
      console.log(
        `  [live:${tc.id}] r1=${r1} r3=${r3} path=${pathHit} rows=${liveRows ?? 0} bn=${queryBlankRows} targetHit=${targetLiveRows ? 1 : 0} (${winningStrategy ?? "none"})`,
      );
    }

    details.push({
      id: tc.id,
      category: tc.category,
      r1,
      r3,
      pathHit,
      termHit,
      hasValidSparql: hasValidSparql ? 1 : 0,
      liveRows,
      targetLiveRows,
      winningStrategy,
      topEndgoal: predictedEndgoals.slice(0, 3),
      topPaths: (grounding.plannedPaths ?? []).slice(0, 2).map((p) => p.label),
    });
  }

  const n = cases.length;
  return {
    name,
    count: n,
    endgoalRecallAt1: +(recall1 / n).toFixed(3),
    endgoalRecallAt3: +(recall3 / n).toFixed(3),
    intermediaryPathAccuracy: interTotal > 0 ? +(interHit / interTotal).toFixed(3) : null,
    scopedTermHitRate: +(predVocabHit / n).toFixed(3),
    validSparqlRate: +(validSparql / n).toFixed(3),
    liveExecSuccessRate: liveTotal > 0 ? +(livePass / liveTotal).toFixed(3) : null,
    targetLiveSuccessRate: liveTotal > 0 ? +(targetLivePass / liveTotal).toFixed(3) : null,
    livePassed: livePass,
    targetLivePassed: targetLivePass,
    blankNodeRowsTotal,
    liveTotal,
    details,
  };
}

async function main() {
  const schemaPath = path.join(process.cwd(), "public", "schema-context.json");
  const emobonSchema = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));

  let embedFn = undefined;
  if (USE_DENSE) {
    console.log(`Loading dense encoder: ${MODEL_ID} ...`);
    embedFn = await createNodeEmbedFn(MODEL_ID);
  }

  let graph = null;
  if (!NO_LIVE) {
    try {
      console.log(`Opening remote .rete: ${RETE_URL}`);
      graph = await open(RETE_URL);
      console.log(`Opened remote .rete (${graph.info().quads.toLocaleString()} triples)`);
    } catch (err) {
      console.warn(`Warning: could not open remote .rete (${err.message}); skipping live execution.`);
    }
  }

  const emobonSummary = await evaluateSuite({
    name: "EMO-BON",
    cases: EMOBON_BENCHMARK,
    schema: emobonSchema,
    embedFn,
    graph,
  });

  const synthSummary = await evaluateSuite({
    name: "Synthetic-Academic",
    cases: SYNTHETIC_BENCHMARK,
    schema: SYNTHETIC_ACADEMIC_SCHEMA,
    embedFn,
    graph: null,
  });

  const report = {
    timestamp: new Date().toISOString(),
    mode: USE_DENSE ? `dense:${MODEL_ID}` : "lexical-only",
    emobon: emobonSummary,
    synthetic: synthSummary,
  };

  console.log("\n=== BENCHMARK SUMMARY ===");
  for (const s of [emobonSummary, synthSummary]) {
    console.log(
      `[${s.name}] n=${s.count} | R@1=${(s.endgoalRecallAt1 * 100).toFixed(1)}% | R@3=${(s.endgoalRecallAt3 * 100).toFixed(1)}% | PathAcc=${s.intermediaryPathAccuracy != null ? `${(s.intermediaryPathAccuracy * 100).toFixed(1)}%` : "n/a"} | TermHit=${(s.scopedTermHitRate * 100).toFixed(1)}% | ValidSQL=${(s.validSparqlRate * 100).toFixed(1)}%${s.liveExecSuccessRate != null ? ` | LiveExec=${s.livePassed}/${s.liveTotal} (${(s.liveExecSuccessRate * 100).toFixed(1)}%) | TargetExec=${s.targetLivePassed}/${s.liveTotal} (${(s.targetLiveSuccessRate * 100).toFixed(1)}%) | BlankNodeRows=${s.blankNodeRowsTotal}` : ""}`,
    );
  }

  console.log("\n=== FAILURES / MISSES ===");
  for (const s of [emobonSummary, synthSummary]) {
    for (const d of s.details) {
      if (!d.r3 || d.pathHit === 0 || (d.liveRows !== undefined && d.liveRows === null)) {
        console.log(
          `  [${s.name}:${d.id}] r1=${d.r1} r3=${d.r3} path=${d.pathHit} live=${d.liveRows} endgoals=${JSON.stringify(d.topEndgoal)}`,
        );
      }
    }
  }

  if (OUT_PATH) {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf-8");
    console.log(`\nSaved benchmark report to ${OUT_PATH}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
