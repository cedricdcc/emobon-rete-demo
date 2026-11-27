import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { open } from "rete-graph";

const root = process.cwd();
const retePath = path.join(root, "public", "emobon.rete");
const schemaPath = path.join(root, "public", "schema-context.json");
const startersPath = path.join(root, "src", "data", "starters.ts");
const fewShotPath = path.join(root, "src", "data", "fewShotExamples.ts");

assert.ok(fs.existsSync(retePath), "Missing public/emobon.rete");
assert.ok(fs.existsSync(schemaPath), "Missing public/schema-context.json");

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));
assert.ok(schema.tripleCount > 100000, `Unexpected tripleCount: ${schema.tripleCount}`);
assert.ok(Object.keys(schema.prefixes).length >= 10, "Expected >=10 prefixes");
assert.ok(schema.classes.length >= 15, "Expected >=15 classes");
assert.ok(schema.predicates.length >= 20, "Expected >=20 predicates");
assert.ok(
  Array.isArray(schema.vocabulary) && schema.vocabulary.length >= 30,
  `Expected >=30 controlled-vocabulary entries, got ${schema.vocabulary?.length ?? 0}`,
);
console.log(`  ✓ schema.vocabulary entries: ${schema.vocabulary.length}`);

const startersSource = fs.readFileSync(startersPath, "utf-8");
const starterMatches = [
  ...startersSource.matchAll(/^\s{4}id:\s*"([^"]+)"[\s\S]*?^\s{4}sparql:\s*`([\s\S]*?)`/gm),
];
assert.equal(starterMatches.length, 5, "Expected 5 curated starters in src/data/starters.ts");

const fewShotSource = fs.readFileSync(fewShotPath, "utf-8");
const fewShotMatches = [
  ...fewShotSource.matchAll(/^\s{4}id:\s*"([^"]+)"[\s\S]*?^\s{4}sparql:\s*`([\s\S]*?)`/gm),
];
assert.equal(fewShotMatches.length, 12, "Expected 12 few-shot examples in src/data/fewShotExamples.ts");

const graph = await open(pathToFileURL(retePath).href);
const info = graph.info();
const card = graph.card();
assert.ok(info.quads > 100000, `Expected >100k quads, got ${info.quads}`);
assert.equal(card?.title, "EMO-BON Dataset Catalogue");

const schemaRelations = graph.schema().relations;
assert.ok(schemaRelations.length > 20, `Expected >20 schema relations, got ${schemaRelations.length}`);
console.log(`  ✓ schema relations (classLinks): ${schemaRelations.length}`);

const aaotHits = graph.prefixSearch("AAOT", 5);
assert.ok(aaotHits.length > 0, "Expected prefixSearch('AAOT') to match");
console.log(`  ✓ prefixSearch('AAOT'): ${aaotHits.length} hit(s)`);

const chloroHits = graph.textSearch("chlorophyll", { limit: 5 });
assert.ok(chloroHits.length > 0, "Expected textSearch('chlorophyll') to match");
console.log(`  ✓ textSearch('chlorophyll'): ${chloroHits.length} hit(s)`);

const mgfHits = graph.textSearch("MetaGOflow", { limit: 5 });
assert.ok(mgfHits.length > 0, "Expected textSearch('MetaGOflow') to match");
console.log(`  ✓ textSearch('MetaGOflow'): ${mgfHits.length} hit(s)`);

// Verify generic RDF exploration toolbelt (schema search, BFS property paths, linter)
const schemaTools = await import("../src/lib/schemaTools.ts");
const envSearch = schemaTools.searchSchema(
  schema,
  "environmental variables chlorophyll",
  6,
);
assert.ok(
  envSearch.classes.some((c) =>
    [
      "schema:PropertyValue",
      "sosa:Observation",
      "sosa:ObservableProperty",
      "qudt:QuantityValue",
    ].includes(c.curie),
  ) ||
    envSearch.predicates.some((p) =>
      ["schema:variableMeasured", "sosa:observedProperty", "qudt:numericValue"].includes(
        p.curie,
      ),
    ),
  "Expected searchSchema to discover SOSA/QUDT/PropertyValue measurement terms",
);
console.log(
  `  ✓ searchSchema('environmental variables chlorophyll'): ${envSearch.classes[0]?.curie}`,
);

const numValPaths = schemaTools.findPropertyPaths(
  schema,
  "sosa:Observation",
  "qudt:numericValue",
  3,
);
assert.ok(
  numValPaths.some((p) => p.arrowPath.includes("qudt:numericValue")),
  `Expected BFS path containing qudt:numericValue, got: ${JSON.stringify(numValPaths)}`,
);
console.log(`  ✓ findPropertyPaths(Observation -> numericValue): ${numValPaths[0].arrowPath}`);

const obsPropPaths = schemaTools.findPropertyPaths(
  schema,
  "sosa:Observation",
  "sosa:ObservableProperty",
  3,
);
assert.ok(
  obsPropPaths.some((p) => p.arrowPath.includes("sosa:observedProperty")),
  `Expected BFS path containing sosa:observedProperty, got: ${JSON.stringify(obsPropPaths)}`,
);
console.log(`  ✓ findPropertyPaths(Observation -> ObservableProperty): ${obsPropPaths[0].arrowPath}`);

const lintIssues = schemaTools.lintSparqlAgainstSchema(
  "PREFIX schema: <https://schema.org/> PREFIX dcat: <http://www.w3.org/ns/dcat#> SELECT ?s WHERE { ?s dcat:hasPart ?v ; schema:temperature ?t }",
  schema,
);
assert.ok(
  lintIssues.some((i) => i.term === "schema:temperature") &&
    lintIssues.some((i) => i.term === "dcat:hasPart"),
  "Expected linter to catch unknown schema:temperature and dcat:hasPart",
);
console.log(`  ✓ lintSparqlAgainstSchema caught ${lintIssues.length} unknown term(s)`);

const seaVocabHits = schemaTools.searchVocabulary(
  schema,
  "Which observatories have the highest sea surface measurements?",
  6,
);
assert.ok(
  seaVocabHits.some((h) => h.entry.label === "sea_surf_temp") &&
    seaVocabHits.some((h) => h.entry.label === "sea_surf_salinity"),
  `Expected sea_surf_temp and sea_surf_salinity in vocab hits, got: ${JSON.stringify(seaVocabHits)}`,
);
console.log(
  `  ✓ searchVocabulary('sea surface measurements'): ${seaVocabHits
    .slice(0, 3)
    .map((h) => h.entry.label)
    .join(", ")}`,
);

const tempVocabHits = schemaTools.searchVocabulary(
  schema,
  "Which marine observatories have the highest temperature?",
  6,
);
assert.ok(
  tempVocabHits.some(
    (h) =>
      h.entry.label === "sea_surf_temp" ||
      h.entry.label === "sea_subsurf_temp" ||
      h.entry.label.toLowerCase().includes("temperature"),
  ),
  `Expected temperature variable/concept in vocab hits, got: ${JSON.stringify(tempVocabHits)}`,
);
assert.ok(
  !tempVocabHits.some(
    (h) =>
      h.entry.uri.includes("urn:temporal:coverage") ||
      h.entry.uri.includes("urn:spatial:BPNS:geometry"),
  ),
  `Did not expect temporal/geometry false positives, got: ${JSON.stringify(tempVocabHits)}`,
);
console.log(
  `  ✓ searchVocabulary('highest temperature'): ${tempVocabHits
    .map((h) => h.entry.label)
    .join(", ")}`,
);

const tempSurfaceSparql = schemaTools.buildEntityConnectionSparql(
  "https://data.emobon.embrc.eu/ns/observableproperty_vocab#tempSurface",
  schema.prefixes,
);
const tempSurfaceRows = graph.query(tempSurfaceSparql);
assert.ok(
  tempSurfaceRows.some((r) =>
    r.related?.value.includes("observatory-bpns-crate"),
  ),
  "Expected tempSurface connection query to return observatory-bpns-crate",
);
console.log(
  `  ✓ buildEntityConnectionSparql(sea_surf_temp): ${tempSurfaceRows.length} linked resource(s)`,
);

const multiConceptSparql = schemaTools.buildMultiEntityConnectionSparql(
  [
    "https://data.emobon.embrc.eu/ns/observableproperty_vocab#tempSurface",
    "https://data.emobon.embrc.eu/ns/observableproperty_vocab#tempSampledepth",
  ],
  schema.prefixes,
);
const multiConceptRows = graph.query(multiConceptSparql);
assert.ok(
  multiConceptRows.some((r) =>
    r.related?.value.includes("observatory-bpns-crate"),
  ) &&
    multiConceptRows.every((r) => r.related?.value !== r.concept?.value),
  `Expected non-self-referential multi-concept results including observatory-bpns-crate, got: ${multiConceptRows.length}`,
);
console.log(
  `  ✓ buildMultiEntityConnectionSparql(tempSurface, tempSampledepth): ${multiConceptRows.length} linked record(s)`,
);

const followUpMod = await import("../src/a2ui/followUpSurface.ts");
const protocolMod = await import("../src/a2ui/protocol.ts");
const followUpMsgs = followUpMod.buildFollowUpA2UISurface({
  question: "Which marine observatories have the highest temperature?",
  reason:
    "The EMO-BON DCAT catalogue indexes observatory metadata and variable definitions, not numeric Celsius readings.",
  followUpQuestion: "Which temperature variable or metadata view do you want?",
  modelOptions: ["List observatories measuring sea_surf_temp"],
  vocabHits: tempVocabHits,
  relatedResult: {
    resultType: "select",
    vars: ["related", "title", "predicate", "concept", "conceptLabel"],
    rows: multiConceptRows,
    warnings: [],
    elapsedMs: 1,
    stats: null,
    deltaStats: null,
  },
  relatedSparql: multiConceptSparql,
  schema,
});
const reducedFollowUp = protocolMod.reduceA2UIMessages(followUpMsgs);
const followUpTypes = Array.from(reducedFollowUp?.components.values() ?? []).map(
  (c) => Object.keys(c.component)[0],
);
assert.ok(
  reducedFollowUp?.rootId === "root" &&
    followUpTypes.includes("ChoicePicker") &&
    followUpTypes.includes("FollowUpForm") &&
    followUpTypes.includes("DataTable"),
  `Expected ChoicePicker, FollowUpForm, and DataTable in A2UI followUp surface, got: ${followUpTypes.join(", ")}`,
);
console.log(
  `  ✓ buildFollowUpA2UISurface: ${reducedFollowUp.components.size} components (${Array.from(new Set(followUpTypes)).join(", ")})`,
);

const relaxed = schemaTools.buildRelaxedSparql(
  'PREFIX schema: <https://schema.org/> SELECT ?s WHERE { ?s schema:name ?n . FILTER(CONTAINS(?n, "nonexistent")) }',
);
assert.ok(
  relaxed && !relaxed.includes("FILTER") && relaxed.includes("LIMIT"),
  `Expected relaxed SPARQL without FILTER, got: ${relaxed}`,
);
console.log("  ✓ buildRelaxedSparql stripped strict FILTER cleanly");

for (const [, id, sparql] of starterMatches) {
  const rows = graph.query(sparql);
  assert.ok(Array.isArray(rows) && rows.length > 0, `Starter "${id}" returned 0 rows`);
  console.log(`  ✓ starter "${id}": ${rows.length} rows`);
}

for (const [, id, sparql] of fewShotMatches) {
  const rows = graph.query(sparql);
  assert.ok(Array.isArray(rows) && rows.length > 0, `Few-shot "${id}" returned 0 rows`);
  console.log(`  ✓ few-shot "${id}": ${rows.length} rows`);
}

// Verify parameterized queryTemplates (Node 22+/26 native TS strip-types)
const templatesMod = await import("../src/data/queryTemplates.ts");
for (const intent of templatesMod.ALLOWED_INTENTS) {
  const sparql = templatesMod.buildTemplateSparql(intent, { limit: 15 });
  const rows = graph.query(sparql);
  assert.ok(Array.isArray(rows) && rows.length > 0, `Template "${intent}" returned 0 rows`);
  console.log(`  ✓ template "${intent}": ${rows.length} rows`);
}
const aaotFiltered = templatesMod.buildTemplateSparql("station_crates", { filter: "aaot", limit: 10 });
const aaotRows = graph.query(aaotFiltered);
assert.ok(aaotRows.length > 0, 'Filtered template station_crates("aaot") returned 0 rows');
console.log(`  ✓ template station_crates(filter="aaot"): ${aaotRows.length} rows`);

const zipFiltered = templatesMod.buildTemplateSparql("format_counts", { filter: "zip", limit: 10 });
const zipRows = graph.query(zipFiltered);
assert.ok(zipRows.length > 0, 'Filtered template format_counts("zip") returned 0 rows');
console.log(`  ✓ template format_counts(filter="zip"): ${zipRows.length} rows`);

const tempMeasurements = templatesMod.buildTemplateSparql("measurements", { filter: "temp", limit: 10 });
const tempMeasRows = graph.query(tempMeasurements);
assert.ok(
  tempMeasRows.length > 0 && tempMeasRows.every((r) => r.value?.value != null),
  "Expected filtered template measurements('temp') to return numeric rows",
);
console.log(`  ✓ template measurements(filter="temp"): ${tempMeasRows.length} rows (top=${tempMeasRows[0]?.obsId?.value ?? "n/a"} ${tempMeasRows[0]?.value?.value})`);

const sosaObsCountRows = graph.query(
  "PREFIX sosa: <http://www.w3.org/ns/sosa/> PREFIX qudt: <http://qudt.org/schema/qudt/> SELECT (COUNT(?obs) AS ?n) WHERE { ?obs a sosa:Observation ; sosa:hasResult ?r . ?r qudt:numericValue ?v }",
);
const sosaObsCount = Number(sosaObsCountRows[0]?.n?.value ?? 0);
assert.ok(sosaObsCount > 1000, `Expected >1000 sosa:Observation numeric measurements, got ${sosaObsCount}`);
console.log(`  ✓ sosa:Observation numeric measurements in .rete: ${sosaObsCount}`);

// Verify dynamic vector semantic grounding, question rewriting & SPARQL synthesis
const vectorMod = await import("../src/lib/vectorGrounding.ts");
const vectorDocs = vectorMod.buildGraphVectorDocuments(schema);
assert.ok(
  vectorDocs.length > 50 &&
    vectorDocs.some((d) => d.kind === "path") &&
    vectorDocs.some((d) => d.kind === "vocab") &&
    vectorDocs.some((d) => d.kind === "class") &&
    vectorDocs.some((d) => d.kind === "predicate"),
  `Expected dynamic vector docs covering paths/vocab/classes/predicates, got ${vectorDocs.length}`,
);
console.log(`  ✓ vectorGrounding.buildGraphVectorDocuments: ${vectorDocs.length} graph vector docs`);

const samplingSampleRows = graph.query(
  "PREFIX sosa: <http://www.w3.org/ns/sosa/> SELECT ?s WHERE { ?s a sosa:Sampling } LIMIT 1",
);
const liveBridges = [];
if (samplingSampleRows[0]?.s?.value) {
  const midUri = samplingSampleRows[0].s.value;
  const outRows = graph.query(
    `SELECT DISTINCT ?p ?o WHERE { <${midUri}> ?p ?o . FILTER(isIRI(?o)) } LIMIT 20`,
  );
  for (const row of outRows) {
    const pIri = row.p?.value;
    const objUri = row.o?.value;
    if (!pIri || !objUri) continue;
    const predCurie = vectorMod.shortenWithPrefixes(pIri, schema.prefixes);
    if (/rdf:type|usedProcedure|wasAssociatedWith/i.test(predCurie)) continue;
    const typeRows = graph.query(`SELECT ?t WHERE { <${objUri}> a ?t } LIMIT 5`);
    const objTypeIri = typeRows[0]?.t?.value;
    if (!objTypeIri) continue;
    const objClassCurie = vectorMod.shortenWithPrefixes(objTypeIri, schema.prefixes);
    if (objClassCurie === "sosa:Sampling") continue;
    const litRows = graph.query(
      `SELECT DISTINCT ?p WHERE { <${objUri}> ?p ?v . FILTER(isLiteral(?v)) } LIMIT 15`,
    );
    const litPreds = litRows
      .map((r) => vectorMod.shortenWithPrefixes(r.p?.value ?? "", schema.prefixes))
      .filter(Boolean);
    litPreds.sort((a, b) => {
      const s = (p) => (/id$|name$|title$|label$/i.test(p) ? 3 : /country|region/i.test(p) ? 2 : 0);
      return s(b) - s(a);
    });
    liveBridges.push({
      subjectClass: "sosa:Sampling",
      predicateCurie: predCurie,
      predicateIri: pIri,
      objectClass: objClassCurie,
      objectLabelPreds: litPreds.slice(0, 4),
    });
  }
}

const vecQ1 = "Which marine observatories have the highest sea surface temperature?";
const vecGrounding1 = await vectorMod.groundAndRewriteQuestion({
  question: vecQ1,
  schema,
});
assert.ok(
  vecGrounding1.allocations.length >= 2 &&
    vecGrounding1.rewrittenQuestion !== vecQ1 &&
    vecGrounding1.aggregation === "max",
  `Expected >=2 vector phrase allocations and rewritten max question, got: ${JSON.stringify(vecGrounding1)}`,
);
console.log(`  ✓ vector rewrite (Q1): "${vecGrounding1.rewrittenQuestion}"`);

const vecCands1 = vectorMod.synthesizeSparqlCandidates(
  vecGrounding1,
  schema,
  liveBridges,
);
let vecRows1 = [];
let vecWin1 = "";
for (const c of vecCands1) {
  const rows = graph.query(c.sparql);
  if (rows.length > 0) {
    vecRows1 = rows;
    vecWin1 = c.strategy;
    break;
  }
}
assert.ok(
  vecRows1.length > 0 && vecRows1[0]?.maxValue?.value != null,
  `Expected synthesized vector SPARQL to return numeric maxValue rows, tried ${vecCands1.length} candidate(s)`,
);
console.log(
  `  ✓ vector synthesis [${vecWin1}]: ${vecRows1.length} rows (top=${vecRows1[0]?.site?.value ?? "n/a"} ${vecRows1[0]?.maxValue?.value})`,
);

const vecQ2 = "How many files exist per encoding format?";
const vecGrounding2 = await vectorMod.groundAndRewriteQuestion({
  question: vecQ2,
  schema,
});
assert.equal(vecGrounding2.aggregation, "count", "Expected count aggregation cue on Q2");
const vecCands2 = vectorMod.synthesizeSparqlCandidates(vecGrounding2, schema, liveBridges);
let vecRows2 = [];
for (const c of vecCands2) {
  const rows = graph.query(c.sparql);
  if (rows.length > 0) {
    vecRows2 = rows;
    break;
  }
}
assert.ok(vecRows2.length > 0, `Expected synthesized vector count query on Q2 to return >0 rows`);
console.log(`  ✓ vector count synthesis (Q2): ${vecRows2.length} rows`);

const stats = graph.stats();
assert.ok(stats && stats.requests > 0 && stats.bytes > 0, "Expected non-zero lazy range stats");
console.log(
  `  ✓ lazy Range stats: ${stats.requests} reqs, ${stats.bytes} / ${stats.fileLength} bytes`,
);

// Security check: ensure no browser storage APIs are used anywhere in src/
const walk = (dir) => {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
};

for (const file of walk(path.join(root, "src"))) {
  const content = fs.readFileSync(file, "utf-8");
  for (const [label, pattern] of [
    ["localStorage", /\blocalStorage\s*\./],
    ["sessionStorage", /\bsessionStorage\s*\./],
    ["document.cookie", /\bdocument\.cookie\b/],
    ["indexedDB", /\bindexedDB\s*\./],
  ]) {
    assert.ok(
      !pattern.test(content),
      `Forbidden storage API "${label}" call found in ${path.relative(root, file)}`,
    );
  }
}
console.log("  ✓ zero persistent storage APIs in src/");
console.log("All smoke checks passed.");
