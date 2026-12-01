import fs from "node:fs";
import path from "node:path";
import { open } from "rete-graph";

const RETE_URL =
  process.argv[2] ||
  process.env.VITE_RETE_URL?.trim() ||
  "https://github.com/cedricdcc/emobon-rete-demo/releases/download/data-latest/emobon.rete";

const OUT_PATH = path.join(process.cwd(), "public", "schema-context.json");

const KNOWN_PREFIXES = {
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
  obo: "http://purl.obolibrary.org/obo/",
  sio: "http://semanticscience.org/resource/",
  sosa: "http://www.w3.org/ns/sosa/",
  ssn: "http://www.w3.org/ns/ssn/",
  qudt: "http://qudt.org/schema/qudt/",
  unit: "http://qudt.org/vocab/unit/",
  emobon: "https://data.emobon.embrc.eu/ns/core#",
  emobon_sampling: "https://data.emobon.embrc.eu/ns/sampling#",
  emobon_product: "https://data.emobon.embrc.eu/ns/product#",
  emobon_legacy: "http://www.embrc.eu/emobon/EmoBonOntology#",
  csvw: "http://www.w3.org/ns/csvw#",
  dwc: "http://rs.tdwg.org/dwc/terms/",
  org: "http://www.w3.org/ns/org#",
  mi: "http://www.marineinfo.org/ns/ontology#",
  mr: "http://marineregions.org/ns/ontology#",
  mr_placetypes: "http://marineregions.org/ns/placetypes#",
};

const META_VOCAB_CLASSES = new Set([
  "http://www.w3.org/2002/07/owl#ObjectProperty",
  "http://www.w3.org/2002/07/owl#DatatypeProperty",
  "http://www.w3.org/2002/07/owl#AnnotationProperty",
  "http://www.w3.org/2002/07/owl#Class",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#Property",
  "http://www.w3.org/2000/01/rdf-schema#Class",
]);

function toCurie(iri, prefixes) {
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
    if (local && !/[ <>]/.test(local)) {
      return `${bestPfx}:${local}`;
    }
  }
  return iri;
}

function formatTerm(term, prefixes, maxLen = 120) {
  if (!term) return "";
  if (term.kind === "iri") return toCurie(term.value, prefixes);
  if (term.kind === "bnode") return `_:${term.value.slice(0, 12)}`;
  const val = term.value ?? "";
  return val.length > maxLen ? `${val.slice(0, maxLen - 3)}...` : val;
}

function cleanVocabLabel(rawLbl, uri, prefixes) {
  const lbl = (rawLbl ?? "").trim();
  if (lbl && !/^(file|https?):\/\//i.test(lbl)) {
    return lbl;
  }
  const curie = toCurie(uri, prefixes);
  if (curie !== uri && curie.includes(":")) {
    return curie.split(":").slice(1).join(":").replace(/[_-]+/g, " ");
  }
  const parts = uri
    .split(/[/#&?]+/)
    .filter((seg) => seg && !seg.startsWith("index.php"));
  return (parts[parts.length - 1] ?? uri).replace(/[_-]+/g, " ");
}

async function main() {
  console.log(`Opening ${RETE_URL}...`);
  const g = await open(RETE_URL);
  const info = g.info();
  const card = g.card() ?? {};
  const hasNamedGraphs = info.namedGraphs > 0 || g.graphNames().length > 0;
  const opts = { unionDefault: hasNamedGraphs };

  const countRows = g.query("SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }", opts);
  const tripleCount =
    countRows.length > 0 && countRows[0].n
      ? Number(countRows[0].n.value)
      : info.quads;

  const allClassRows = g.query(
    "SELECT ?type (COUNT(?s) AS ?n) WHERE { ?s a ?type } GROUP BY ?type ORDER BY DESC(?n) LIMIT 120",
    opts,
  );
  const predRows = g.query(
    "SELECT ?p (COUNT(*) AS ?n) WHERE { ?s ?p ?o } GROUP BY ?p ORDER BY DESC(?n) LIMIT 100",
    opts,
  );

  const usedIris = new Set();
  for (const r of allClassRows) if (r.type?.value) usedIris.add(r.type.value);
  for (const r of predRows) if (r.p?.value) usedIris.add(r.p.value);

  const activePrefixes = {
    rdf: KNOWN_PREFIXES.rdf,
    rdfs: KNOWN_PREFIXES.rdfs,
    xsd: KNOWN_PREFIXES.xsd,
  };
  for (const alwaysPfx of [
    "emobon",
    "emobon_sampling",
    "emobon_product",
    "sosa",
    "qudt",
    "dcat",
    "dcterms",
    "schema",
  ]) {
    if (KNOWN_PREFIXES[alwaysPfx]) {
      activePrefixes[alwaysPfx] = KNOWN_PREFIXES[alwaysPfx];
    }
  }
  for (const [pfx, ns] of Object.entries(KNOWN_PREFIXES)) {
    for (const iri of usedIris) {
      if (iri.startsWith(ns)) {
        activePrefixes[pfx] = ns;
        break;
      }
    }
  }

  console.log(`Discovered ${allClassRows.length} classes and ${predRows.length} predicates; extracting details...`);

  const classesOut = [];
  for (const row of allClassRows) {
    const clsIri = row.type?.value;
    if (!clsIri) continue;
    const clsCount = Number(row.n?.value ?? 0);

    const clsPredRows = g.query(
      `SELECT ?p (COUNT(*) AS ?n) WHERE { ?s a <${clsIri}> ; ?p ?o } GROUP BY ?p ORDER BY DESC(?n) LIMIT 14`,
      opts,
    );
    const clsPreds = clsPredRows
      .filter((r) => r.p?.value && r.p.value !== `${KNOWN_PREFIXES.rdf}type`)
      .slice(0, 12)
      .map((r) => ({
        iri: r.p.value,
        curie: toCurie(r.p.value, activePrefixes),
        count: Number(r.n?.value ?? 0),
      }));

    let sampleRows = g.query(
      `SELECT ?s ?p ?o WHERE { ?s a <${clsIri}> ; ?p ?o . FILTER(isIRI(?s) && ?p != <${KNOWN_PREFIXES.rdf}type>) } LIMIT 2`,
      opts,
    );
    if (sampleRows.length === 0) {
      sampleRows = g.query(
        `SELECT ?s ?p ?o WHERE { ?s a <${clsIri}> ; ?p ?o . FILTER(?p != <${KNOWN_PREFIXES.rdf}type>) } LIMIT 2`,
        opts,
      );
    }

    const samples = sampleRows.map((r) => ({
      s: formatTerm(r.s, activePrefixes, 100),
      p: formatTerm(r.p, activePrefixes, 80),
      o: formatTerm(r.o, activePrefixes, 120),
    }));

    classesOut.push({
      iri: clsIri,
      curie: toCurie(clsIri, activePrefixes),
      count: clsCount,
      predicates: clsPreds,
      sampleTriples: samples,
    });
  }

  const predicatesOut = [];
  for (const row of predRows) {
    const pIri = row.p?.value;
    if (!pIri) continue;
    const pCount = Number(row.n?.value ?? 0);
    const valRows = g.query(
      `SELECT DISTINCT ?o WHERE { ?s <${pIri}> ?o } LIMIT 5`,
      opts,
    );
    predicatesOut.push({
      iri: pIri,
      curie: toCurie(pIri, activePrefixes),
      count: pCount,
      sampleValues: valRows.map((r) => formatTerm(r.o, activePrefixes, 100)),
    });
  }

  // ClassLinks from graph.schema().relations + low-count bridge probes
  const classLinksOut = [];
  const seenLinks = new Set();
  const addLink = (subjectClass, predicate, objectClass, count) => {
    const key = `${subjectClass}|${predicate}|${objectClass}`;
    if (seenLinks.has(key)) return;
    seenLinks.add(key);
    classLinksOut.push({ subjectClass, predicate, objectClass, count });
  };

  try {
    const schemaInfo = g.schema();
    const sortedRels = [...(schemaInfo.relations ?? [])].sort((a, b) => b[3] - a[3]);
    for (const [s, p, o, c] of sortedRels.slice(0, 250)) {
      addLink(s, p, o, c);
    }
  } catch {
    // ignore
  }

  const linkedSubjects = new Set(classLinksOut.map((l) => l.subjectClass));
  for (const cls of classesOut) {
    if (classLinksOut.length >= 400) break;
    if (cls.count > 1000 && linkedSubjects.has(cls.iri)) continue;
    try {
      const bridgeRows = g.query(
        `SELECT ?p ?oType (COUNT(*) AS ?n) WHERE {
          ?s a <${cls.iri}> ; ?p ?o .
          FILTER(?p != <${KNOWN_PREFIXES.rdf}type> && isIRI(?o))
          ?o a ?oType .
        } GROUP BY ?p ?oType ORDER BY DESC(?n) LIMIT 15`,
        opts,
      );
      for (const br of bridgeRows) {
        if (br.p?.value && br.oType?.value) {
          addLink(cls.iri, br.p.value, br.oType.value, Number(br.n?.value ?? 1));
        }
      }
    } catch {
      // ignore probe failure
    }
  }

  // Also probe literal/datatype links for low-count hub classes missing from classLinks
  for (const cls of classesOut) {
    if (classLinksOut.length >= 450) break;
    if (cls.count > 500) continue;
    for (const p of cls.predicates) {
      const hasEdge = classLinksOut.some(
        (l) => l.subjectClass === cls.iri && l.predicate === p.iri,
      );
      if (!hasEdge) {
        addLink(cls.iri, p.iri, "(literal)", p.count);
      }
    }
  }

  // Vocabulary extraction (sanitized)
  const vocabularyOut = [];
  const seenVocab = new Set();

  const obsPropRows = g.query(
    `SELECT DISTINCT ?p ?lbl WHERE {
      ?obs <http://www.w3.org/ns/sosa/observedProperty> ?p .
      FILTER(isIRI(?p))
      OPTIONAL { ?p <https://schema.org/name> ?lbl1 }
      OPTIONAL { ?p <http://www.w3.org/2004/02/skos/core#prefLabel> ?lbl2 }
      OPTIONAL { ?p <http://www.w3.org/2000/01/rdf-schema#label> ?lbl3 }
      OPTIONAL { ?p <http://purl.org/dc/terms/title> ?lbl4 }
      BIND(COALESCE(?lbl1, ?lbl2, ?lbl3, ?lbl4) AS ?lbl)
    } LIMIT 60`,
    opts,
  );
  for (const pr of obsPropRows) {
    const uri = pr.p?.value;
    if (!uri || uri.startsWith("file://") || uri.startsWith("_:")) continue;
    const key = `sosa:observedProperty|${uri}`;
    if (vocabularyOut.some((v) => v.uri === uri) || seenVocab.has(key)) continue;
    seenVocab.add(key);
    vocabularyOut.push({
      uri,
      label: cleanVocabLabel(pr.lbl?.value, uri, activePrefixes),
      classIri: "http://www.w3.org/ns/sosa/ObservableProperty",
      classCurie: "sosa:ObservableProperty",
    });
  }

  const pvRows = g.query(
    `SELECT DISTINCT ?s ?lbl WHERE {
      ?s a <https://schema.org/PropertyValue> .
      FILTER(isIRI(?s))
      OPTIONAL { ?s <https://schema.org/name> ?lbl1 }
      OPTIONAL { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?lbl2 }
      BIND(COALESCE(?lbl1, ?lbl2) AS ?lbl)
    } LIMIT 50`,
    opts,
  );
  for (const vr of pvRows) {
    const uri = vr.s?.value;
    if (!uri || uri.startsWith("file://") || uri.startsWith("_:")) continue;
    const key = `https://schema.org/PropertyValue|${uri}`;
    if (vocabularyOut.some((v) => v.uri === uri) || seenVocab.has(key)) continue;
    seenVocab.add(key);
    vocabularyOut.push({
      uri,
      label: cleanVocabLabel(vr.lbl?.value, uri, activePrefixes),
      classIri: "https://schema.org/PropertyValue",
      classCurie: "schema:PropertyValue",
    });
  }

  for (const cls of classesOut) {
    if (vocabularyOut.length >= 260) break;
    if (META_VOCAB_CLASSES.has(cls.iri)) continue;
    if (cls.count < 1 || cls.count > 80) continue;
    const vRows = g.query(
      `SELECT DISTINCT ?s ?lbl WHERE {
        ?s a <${cls.iri}> .
        FILTER(isIRI(?s))
        OPTIONAL { ?s <https://schema.org/name> ?lbl1 }
        OPTIONAL { ?s <http://purl.org/dc/terms/title> ?lbl2 }
        OPTIONAL { ?s <http://www.w3.org/2004/02/skos/core#prefLabel> ?lbl3 }
        OPTIONAL { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?lbl4 }
        OPTIONAL { ?s <http://xmlns.com/foaf/0.1/name> ?lbl5 }
        BIND(COALESCE(?lbl1, ?lbl2, ?lbl3, ?lbl4, ?lbl5) AS ?lbl)
      } LIMIT 30`,
      opts,
    );
    for (const vr of vRows) {
      const uri = vr.s?.value;
      if (!uri || uri.startsWith("file://") || uri.startsWith("_:")) continue;
      const key = `${cls.iri}|${uri}`;
      if (seenVocab.has(key)) continue;
      seenVocab.add(key);
      vocabularyOut.push({
        uri,
        label: cleanVocabLabel(vr.lbl?.value, uri, activePrefixes),
        classIri: cls.iri,
        classCurie: cls.curie,
      });
      if (vocabularyOut.length >= 260) break;
    }
  }

  const cardSummary = {
    title: card.title || "EMO-BON Dataset Catalogue",
    tripleCount: card.triple_count ?? tripleCount,
    termCount: card.term_count ?? null,
    checksum: card.checksum ?? card.content_hash ?? null,
    vocabularies: card.vocabularies ?? [],
  };

  const sortedPrefixes = Object.fromEntries(
    Object.entries(activePrefixes).sort(([a], [b]) => a.localeCompare(b)),
  );

  const payload = {
    title: cardSummary.title,
    generatedAt: new Date().toISOString(),
    tripleCount,
    hasNamedGraphs,
    prefixes: sortedPrefixes,
    classes: classesOut,
    predicates: predicatesOut,
    classLinks: classLinksOut,
    vocabulary: vocabularyOut,
    card: cardSummary,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  console.log(
    `Wrote ${OUT_PATH}: ${classesOut.length} classes, ${predicatesOut.length} predicates, ${classLinksOut.length} classLinks, ${vocabularyOut.length} vocab entries`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
