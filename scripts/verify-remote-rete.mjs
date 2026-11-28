import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { open } from "rete-graph";
import {
  groundAndRewriteQuestion,
  shortenWithPrefixes,
  synthesizeSparqlCandidates,
} from "../src/lib/vectorGrounding.ts";

const targetUrl =
  process.argv[2] ||
  "https://github.com/cedricdcc/emobon-rete-demo/releases/download/data-latest/emobon.rete";

console.log(`Verifying remote .rete over HTTP Byte-Range: ${targetUrl}`);

// 1. Verify HTTP 206 Partial Content support (following redirects cleanly)
const rangeRes = await fetch(targetUrl, {
  headers: { Range: "bytes=0-63" },
  redirect: "follow",
});
assert.equal(
  rangeRes.status,
  206,
  `Expected HTTP 206 Partial Content for Range bytes=0-63, got ${rangeRes.status} (final URL: ${rangeRes.url})`,
);
const contentRange = rangeRes.headers.get("content-range") || "";
const sizeMatch = contentRange.match(/\/(\d+)$/);
const totalBytes = sizeMatch ? Number(sizeMatch[1]) : 0;
assert.ok(totalBytes > 100_000_000, `Expected >100 MB remote .rete file, Content-Range="${contentRange}"`);
console.log(`  ✓ HTTP 206 Partial Content verified (${contentRange}, resolved: ${rangeRes.url})`);

// 2. Open remote .rete in rete-graph (lazy Range reads)
const graph = await open(targetUrl);
const info = graph.info();
const card = graph.card();
assert.ok(info.quads > 100_000, `Expected >100k quads, got ${info.quads}`);
assert.equal(card?.title, "EMO-BON Dataset Catalogue");
console.log(`  ✓ Remote rete-graph loaded: ${info.quads.toLocaleString()} triples, card="${card.title}"`);

// 3. Query 1: Observatories with coordinates
const obsRows = graph.query(`
  PREFIX dcterms: <http://purl.org/dc/terms/>
  PREFIX dcat: <http://www.w3.org/ns/dcat#>
  SELECT ?s ?title ?bbox WHERE {
    ?s dcterms:spatial ?loc .
    ?loc dcat:bbox ?bbox .
    OPTIONAL { ?s dcterms:title ?title }
  } LIMIT 10
`);
assert.ok(obsRows.length > 0, "Expected observatory bbox query to return >0 rows");
console.log(`  ✓ Remote SPARQL (observatories): ${obsRows.length} rows`);

// 4. Query 2: Numeric SOSA observation count
const sosaRows = graph.query(
  "PREFIX sosa: <http://www.w3.org/ns/sosa/> PREFIX qudt: <http://qudt.org/schema/qudt/> SELECT (COUNT(?obs) AS ?n) WHERE { ?obs a sosa:Observation ; sosa:hasResult ?r . ?r qudt:numericValue ?v }",
);
const obsCount = Number(sosaRows[0]?.n?.value ?? 0);
assert.ok(obsCount > 1000, `Expected >1000 SOSA numeric observations, got ${obsCount}`);
console.log(`  ✓ Remote SPARQL (numeric observations): ${obsCount}`);

// 5. Query 3: Dynamic vector grounding + question rewrite + SPARQL synthesis
const schemaPath = path.join(process.cwd(), "public", "schema-context.json");
const schema = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));

const samplingRows = graph.query(
  "PREFIX sosa: <http://www.w3.org/ns/sosa/> SELECT ?s WHERE { ?s a sosa:Sampling } LIMIT 1",
);
const liveBridges = [];
if (samplingRows[0]?.s?.value) {
  const midUri = samplingRows[0].s.value;
  const outRows = graph.query(
    `SELECT DISTINCT ?p ?o WHERE { <${midUri}> ?p ?o . FILTER(isIRI(?o)) } LIMIT 20`,
  );
  for (const row of outRows) {
    const pIri = row.p?.value;
    const objUri = row.o?.value;
    if (!pIri || !objUri) continue;
    const predCurie = shortenWithPrefixes(pIri, schema.prefixes);
    if (/rdf:type|usedProcedure|wasAssociatedWith/i.test(predCurie)) continue;
    const typeRows = graph.query(`SELECT ?t WHERE { <${objUri}> a ?t } LIMIT 5`);
    const objTypeIri = typeRows[0]?.t?.value;
    if (!objTypeIri) continue;
    const objClassCurie = shortenWithPrefixes(objTypeIri, schema.prefixes);
    if (objClassCurie === "sosa:Sampling") continue;
    const litRows = graph.query(
      `SELECT DISTINCT ?p WHERE { <${objUri}> ?p ?v . FILTER(isLiteral(?v)) } LIMIT 15`,
    );
    const litPreds = litRows
      .map((r) => shortenWithPrefixes(r.p?.value ?? "", schema.prefixes))
      .filter(Boolean);
    liveBridges.push({
      subjectClass: "sosa:Sampling",
      predicateCurie: predCurie,
      predicateIri: pIri,
      objectClass: objClassCurie,
      objectLabelPreds: litPreds.slice(0, 4),
    });
  }
}

const grounding = await groundAndRewriteQuestion({
  question: "Which marine observatories have the highest sea surface temperature?",
  schema,
});
const cands = synthesizeSparqlCandidates(grounding, schema, liveBridges);
let tempRows = [];
for (const c of cands) {
  const rows = graph.query(c.sparql);
  if (rows.length > 0) {
    tempRows = rows;
    break;
  }
}
assert.ok(
  tempRows.length > 0 && tempRows[0]?.maxValue?.value != null,
  "Expected remote vector-synthesized temperature query to return >0 rows",
);
console.log(
  `  ✓ Remote Vector Grounding & SPARQL Synthesis: ${tempRows.length} rows (top=${tempRows[0]?.site?.value ?? "n/a"} ${tempRows[0]?.maxValue?.value})`,
);

const stats = graph.stats();
assert.ok(stats && stats.requests > 0 && stats.bytes > 0, "Expected non-zero HTTP Range stats");
console.log(
  `  ✓ Remote lazy Range stats: ${stats.requests} reqs, ${stats.bytes.toLocaleString()} / ${stats.fileLength.toLocaleString()} bytes (${((stats.bytes / stats.fileLength) * 100).toFixed(2)}% fetched)`,
);
console.log("Remote .rete verification passed.");
