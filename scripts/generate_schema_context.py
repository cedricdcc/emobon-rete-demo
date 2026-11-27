#!/usr/bin/env python3
"""Generate a compact, LLM-ready schema-context.json from a .rete file."""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

KNOWN_PREFIXES: dict[str, str] = {
    "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "rdfs": "http://www.w3.org/2000/01/rdf-schema#",
    "owl": "http://www.w3.org/2002/07/owl#",
    "xsd": "http://www.w3.org/2001/XMLSchema#",
    "dcat": "http://www.w3.org/ns/dcat#",
    "dcterms": "http://purl.org/dc/terms/",
    "schema": "https://schema.org/",
    "foaf": "http://xmlns.com/foaf/0.1/",
    "skos": "http://www.w3.org/2004/02/skos/core#",
    "prov": "http://www.w3.org/ns/prov#",
    "sh": "http://www.w3.org/ns/shacl#",
    "void": "http://rdfs.org/ns/void#",
    "geo": "http://www.opengis.net/ont/geosparql#",
    "pcdm": "http://pcdm.org/models#",
    "edam": "http://edamontology.org/",
    "efo": "http://www.ebi.ac.uk/efo/",
    "obo": "http://purl.obolibrary.org/obo/",
    "sio": "http://semanticscience.org/resource/",
    "sosa": "http://www.w3.org/ns/sosa/",
    "ssn": "http://www.w3.org/ns/ssn/",
    "qudt": "http://qudt.org/schema/qudt/",
    "unit": "http://qudt.org/vocab/unit/",
    "emobon": "https://data.emobon.embrc.eu/ns/core#",
    "emobon_sampling": "https://data.emobon.embrc.eu/ns/sampling#",
    "emobon_product": "https://data.emobon.embrc.eu/ns/product#",
    "csvw": "http://www.w3.org/ns/csvw#",
    "dwc": "http://rs.tdwg.org/dwc/terms/",
    "org": "http://www.w3.org/ns/org#",
    "mi": "http://www.marineinfo.org/ns/ontology#",
    "mr": "http://marineregions.org/ns/ontology#",
    "mr_placetypes": "http://marineregions.org/ns/placetypes#",
    "travharv": "http://example.org/travharv/ns/",
}


def find_rete_runner(repo_root: Path) -> tuple[list[str], Path]:
    """Return command prefix to invoke rete-cli and path mapping base."""
    rete_bin = shutil.which("rete")
    if rete_bin:
        return [rete_bin], repo_root
    return [
        "docker",
        "run",
        "--rm",
        "-i",
        "-v",
        f"{repo_root}:/data",
        "-w",
        "/data",
        "ghcr.io/caviri/rete-cli:latest",
    ], repo_root


def container_path(path: Path, repo_root: Path, using_docker: bool) -> str:
    rel = path.resolve().relative_to(repo_root.resolve()).as_posix()
    return f"/data/{rel}" if using_docker else str(path)


def run_rete(
    runner: list[str],
    args: list[str],
    stdin_text: str | None = None,
) -> str:
    proc = subprocess.run(
        runner + args,
        input=stdin_text,
        text=True,
        capture_output=True,
        check=False,
        encoding="utf-8",
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Command failed ({proc.returncode}): {' '.join(runner + args)}\n"
            f"stderr: {proc.stderr.strip()}\nstdout: {proc.stdout[:500]}"
        )
    return proc.stdout


def run_sparql(
    runner: list[str], rete_arg: str, query: str
) -> list[dict[str, dict[str, str]]]:
    out = run_rete(
        runner,
        ["sparql", "--json", "--query-file", "-", rete_arg],
        stdin_text=query,
    )
    data = json.loads(out)
    return data.get("results", {}).get("bindings", [])


def extract_ttl_prefixes(ttl_path: Path | None) -> dict[str, str]:
    prefixes = dict(KNOWN_PREFIXES)
    if not ttl_path or not ttl_path.exists():
        return prefixes
    pattern = re.compile(r"^\s*@prefix\s+([A-Za-z0-9_-]*):\s*<([^>]+)>\s*\.")
    with ttl_path.open("r", encoding="utf-8", errors="replace") as fh:
        for idx, line in enumerate(fh):
            if idx > 200:
                break
            m = pattern.match(line)
            if m:
                pfx, iri = m.group(1), m.group(2)
                if pfx and not re.match(r"^ns\d+$", pfx) and iri not in prefixes.values():
                    prefixes[pfx] = iri
    return prefixes


def to_curie(iri: str, prefixes: dict[str, str]) -> str:
    best_pfx = ""
    best_ns = ""
    for pfx, ns in prefixes.items():
        if iri.startswith(ns) and len(ns) > len(best_ns):
            best_pfx = pfx
            best_ns = ns
    if best_pfx:
        local = iri[len(best_ns) :]
        if local and not any(ch in local for ch in (" ", "<", ">")):
            return f"{best_pfx}:{local}"
    return iri


def format_term(term: dict[str, str], prefixes: dict[str, str], max_len: int = 120) -> str:
    t_type = term.get("type", "")
    val = term.get("value", "")
    if t_type == "uri":
        return to_curie(val, prefixes)
    if t_type == "bnode":
        return f"_:{val[:12]}"
    if len(val) > max_len:
        return val[: max_len - 3] + "..."
    return val


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rete", default="public/emobon.rete")
    parser.add_argument("--ttl", default=".harvest/output/emobon-dcat-dump.ttl")
    parser.add_argument("--out", default="public/schema-context.json")
    args = parser.parse_args()

    repo_root = Path.cwd().resolve()
    rete_path = (repo_root / args.rete).resolve()
    ttl_path = (repo_root / args.ttl).resolve() if args.ttl else None
    out_path = (repo_root / args.out).resolve()

    runner, _ = find_rete_runner(repo_root)
    using_docker = runner[0] == "docker"
    rete_arg = container_path(rete_path, repo_root, using_docker)

    all_prefixes = extract_ttl_prefixes(ttl_path)

    card_raw: dict[str, Any] = {}
    try:
        card_out = run_rete(runner, ["card", "--json", rete_arg])
        card_raw = json.loads(card_out)
    except Exception:
        card_raw = {}

    count_rows = run_sparql(
        runner, rete_arg, "SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }"
    )
    triple_count = int(count_rows[0]["n"]["value"]) if count_rows else 0

    ng_rows = run_sparql(
        runner, rete_arg, "SELECT DISTINCT ?g WHERE { GRAPH ?g { ?s ?p ?o } } LIMIT 5"
    )
    has_named_graphs = len(ng_rows) > 0

    all_class_rows = run_sparql(
        runner,
        rete_arg,
        "SELECT ?type (COUNT(?s) AS ?n) WHERE { ?s a ?type } "
        "GROUP BY ?type ORDER BY DESC(?n) LIMIT 60",
    )
    class_rows = all_class_rows[:35]

    pred_rows = run_sparql(
        runner,
        rete_arg,
        "SELECT ?p (COUNT(*) AS ?n) WHERE { ?s ?p ?o } "
        "GROUP BY ?p ORDER BY DESC(?n) LIMIT 60",
    )

    used_iris: set[str] = set()
    for row in all_class_rows:
        used_iris.add(row["type"]["value"])
    for row in pred_rows:
        used_iris.add(row["p"]["value"])

    active_prefixes: dict[str, str] = {
        "rdf": all_prefixes["rdf"],
        "rdfs": all_prefixes["rdfs"],
        "xsd": all_prefixes["xsd"],
    }
    for always_pfx in ("emobon", "emobon_sampling", "sosa", "qudt", "dcat", "dcterms", "schema"):
        if always_pfx in all_prefixes:
            active_prefixes[always_pfx] = all_prefixes[always_pfx]
    for pfx, ns in all_prefixes.items():
        if any(iri.startswith(ns) for iri in used_iris):
            active_prefixes[pfx] = ns

    classes_out: list[dict[str, Any]] = []
    for row in class_rows:
        cls_iri = row["type"]["value"]
        cls_count = int(row["n"]["value"])

        cls_preds_rows = run_sparql(
            runner,
            rete_arg,
            f"SELECT ?p (COUNT(*) AS ?n) WHERE {{ ?s a <{cls_iri}> ; ?p ?o }} "
            f"GROUP BY ?p ORDER BY DESC(?n) LIMIT 8",
        )
        cls_preds = [
            {
                "iri": r["p"]["value"],
                "curie": to_curie(r["p"]["value"], active_prefixes),
                "count": int(r["n"]["value"]),
            }
            for r in cls_preds_rows
            if r["p"]["value"] != "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
        ]

        # Prefer IRI subjects with non-rdf:type predicates for richer examples
        sample_rows = run_sparql(
            runner,
            rete_arg,
            f"SELECT ?s ?p ?o WHERE {{ "
            f"?s a <{cls_iri}> ; ?p ?o . "
            f"FILTER(isIRI(?s) && ?p != <http://www.w3.org/1999/02/22-rdf-syntax-ns#type>) "
            f"}} LIMIT 2",
        )
        if not sample_rows:
            sample_rows = run_sparql(
                runner,
                rete_arg,
                f"SELECT ?s ?p ?o WHERE {{ "
                f"?s a <{cls_iri}> ; ?p ?o . "
                f"FILTER(?p != <http://www.w3.org/1999/02/22-rdf-syntax-ns#type>) "
                f"}} LIMIT 2",
            )

        samples = [
            {
                "s": format_term(r["s"], active_prefixes, max_len=100),
                "p": format_term(r["p"], active_prefixes, max_len=80),
                "o": format_term(r["o"], active_prefixes, max_len=120),
            }
            for r in sample_rows
        ]

        classes_out.append(
            {
                "iri": cls_iri,
                "curie": to_curie(cls_iri, active_prefixes),
                "count": cls_count,
                "predicates": cls_preds[:6],
                "sampleTriples": samples,
            }
        )

    predicates_out: list[dict[str, Any]] = []
    for row in pred_rows:
        p_iri = row["p"]["value"]
        p_count = int(row["n"]["value"])
        val_rows = run_sparql(
            runner,
            rete_arg,
            f"SELECT DISTINCT ?o WHERE {{ ?s <{p_iri}> ?o }} LIMIT 5",
        )
        sample_vals = [format_term(r["o"], active_prefixes, max_len=100) for r in val_rows]
        predicates_out.append(
            {
                "iri": p_iri,
                "curie": to_curie(p_iri, active_prefixes),
                "count": p_count,
                "sampleValues": sample_vals,
            }
        )

    card_summary = {
        "title": card_raw.get("title") or "EMO-BON Dataset Catalogue",
        "tripleCount": card_raw.get("triple_count", triple_count),
        "termCount": card_raw.get("term_count"),
        "checksum": card_raw.get("checksum") or card_raw.get("content_hash"),
        "vocabularies": card_raw.get("vocabularies", []),
    }

    def unwrap_iri(val: str) -> str:
        val = val.strip()
        return val[1:-1] if val.startswith("<") and val.endswith(">") else val

    class_links_raw = card_raw.get("class_links") or []
    class_links_out = []
    for item in class_links_raw[:200]:
        if isinstance(item, dict) and "s_class" in item and "predicate" in item:
            class_links_out.append(
                {
                    "subjectClass": unwrap_iri(str(item["s_class"])),
                    "predicate": unwrap_iri(str(item["predicate"])),
                    "objectClass": unwrap_iri(str(item.get("o_class", "(untyped)"))),
                    "count": int(item.get("count", 0)),
                }
            )
        elif isinstance(item, list) and len(item) >= 4:
            class_links_out.append(
                {
                    "subjectClass": unwrap_iri(str(item[0])),
                    "predicate": unwrap_iri(str(item[1])),
                    "objectClass": unwrap_iri(str(item[2])),
                    "count": int(item[3]),
                }
            )

    vocabulary_out: list[dict[str, str]] = []
    seen_vocab: set[str] = set()

    obs_prop_rows = run_sparql(
        runner,
        rete_arg,
        "SELECT DISTINCT ?p ?lbl WHERE { "
        "?obs <http://www.w3.org/ns/sosa/observedProperty> ?p . "
        "FILTER(isIRI(?p)) "
        "OPTIONAL { ?p <https://schema.org/name> ?lbl1 } "
        "OPTIONAL { ?p <http://www.w3.org/2004/02/skos/core#prefLabel> ?lbl2 } "
        "OPTIONAL { ?p <http://www.w3.org/2000/01/rdf-schema#label> ?lbl3 } "
        "OPTIONAL { ?p <http://purl.org/dc/terms/title> ?lbl4 } "
        "BIND(COALESCE(?lbl1, ?lbl2, ?lbl3, ?lbl4) AS ?lbl) "
        "} LIMIT 60",
    )
    for pr in obs_prop_rows:
        uri = pr["p"]["value"]
        key = f"sosa:observedProperty|{uri}"
        if any(v["uri"] == uri for v in vocabulary_out) or key in seen_vocab:
            continue
        seen_vocab.add(key)
        lbl = pr.get("lbl", {}).get("value", "").strip()
        vocabulary_out.append(
            {
                "uri": uri,
                "label": lbl or to_curie(uri, active_prefixes),
                "classIri": "http://www.w3.org/ns/sosa/ObservableProperty",
                "classCurie": "sosa:ObservableProperty",
            }
        )

    pv_rows = run_sparql(
        runner,
        rete_arg,
        "SELECT DISTINCT ?s ?lbl WHERE { "
        "?s a <https://schema.org/PropertyValue> . "
        "FILTER(isIRI(?s)) "
        "OPTIONAL { ?s <https://schema.org/name> ?lbl1 } "
        "OPTIONAL { ?s <http://www.w3.org/2000/01/rdf-schema#label> ?lbl2 } "
        "BIND(COALESCE(?lbl1, ?lbl2) AS ?lbl) "
        "} LIMIT 50",
    )
    for vr in pv_rows:
        uri = vr["s"]["value"]
        key = f"https://schema.org/PropertyValue|{uri}"
        if any(v["uri"] == uri for v in vocabulary_out) or key in seen_vocab:
            continue
        seen_vocab.add(key)
        lbl = vr.get("lbl", {}).get("value", "").strip()
        vocabulary_out.append(
            {
                "uri": uri,
                "label": lbl or to_curie(uri, active_prefixes),
                "classIri": "https://schema.org/PropertyValue",
                "classCurie": "schema:PropertyValue",
            }
        )

    for row in all_class_rows:
        if len(vocabulary_out) >= 220:
            break
        cls_iri = row["type"]["value"]
        cls_count = int(row["n"]["value"])
        if cls_count < 1 or cls_count > 80:
            continue
        cls_curie = to_curie(cls_iri, active_prefixes)
        v_rows = run_sparql(
            runner,
            rete_arg,
            f"SELECT DISTINCT ?s ?lbl WHERE {{ "
            f"?s a <{cls_iri}> . "
            f"FILTER(isIRI(?s)) "
            f"OPTIONAL {{ ?s <https://schema.org/name> ?lbl1 }} "
            f"OPTIONAL {{ ?s <http://purl.org/dc/terms/title> ?lbl2 }} "
            f"OPTIONAL {{ ?s <http://www.w3.org/2004/02/skos/core#prefLabel> ?lbl3 }} "
            f"OPTIONAL {{ ?s <http://www.w3.org/2000/01/rdf-schema#label> ?lbl4 }} "
            f"OPTIONAL {{ ?s <http://xmlns.com/foaf/0.1/name> ?lbl5 }} "
            f"BIND(COALESCE(?lbl1, ?lbl2, ?lbl3, ?lbl4, ?lbl5) AS ?lbl) "
            f"}} LIMIT 30",
        )
        for vr in v_rows:
            uri = vr["s"]["value"]
            key = f"{cls_iri}|{uri}"
            if key in seen_vocab:
                continue
            seen_vocab.add(key)
            lbl = vr.get("lbl", {}).get("value", "").strip()
            vocabulary_out.append(
                {
                    "uri": uri,
                    "label": lbl or to_curie(uri, active_prefixes),
                    "classIri": cls_iri,
                    "classCurie": cls_curie,
                }
            )
            if len(vocabulary_out) >= 220:
                break

    payload = {
        "title": card_summary["title"],
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "tripleCount": triple_count,
        "hasNamedGraphs": has_named_graphs,
        "prefixes": dict(sorted(active_prefixes.items())),
        "classes": classes_out,
        "predicates": predicates_out,
        "classLinks": class_links_out,
        "vocabulary": vocabulary_out,
        "card": card_summary,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    size_bytes = out_path.stat().st_size
    print(
        f"Wrote {out_path} ({size_bytes} bytes): "
        f"{len(classes_out)} classes, {len(predicates_out)} predicates, "
        f"{len(active_prefixes)} prefixes, {triple_count} triples"
    )


if __name__ == "__main__":
    main()
