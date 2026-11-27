import type { A2UIComponentNode, A2UIMessage } from "@/a2ui/types";
import type { QueryExecutionResult } from "@/types/rdf";

export interface StarterQuery {
  id: string;
  label: string;
  question: string;
  description: string;
  sparql: string;
  buildA2UI: (result: QueryExecutionResult) => A2UIMessage[];
}

function rowVal(
  row: Record<string, { value: string } | null> | undefined,
  key: string,
): string {
  return row?.[key]?.value ?? "";
}

export const EMOBON_STARTERS: StarterQuery[] = [
  {
    id: "observatories",
    label: "Marine Observatories",
    question: "Which marine observatories are catalogued in EMO-BON and where are they located?",
    description: "Lists EMO-BON observatory RO-Crates with WKT coordinates and GitHub repositories.",
    sparql: `PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX schema: <https://schema.org/>
SELECT ?s ?title ?bbox ?repo WHERE {
  ?s dcterms:spatial ?loc .
  ?loc dcat:bbox ?bbox .
  OPTIONAL { ?s dcterms:title ?title }
  OPTIONAL { ?s schema:item ?repo }
} ORDER BY ?title LIMIT 25`,
    buildA2UI: (result) => {
      const rows = result.rows.map((r) => ({
        title: rowVal(r, "title") || rowVal(r, "s"),
        bbox: rowVal(r, "bbox"),
        repo: rowVal(r, "repo"),
        s: rowVal(r, "s"),
      }));

      const cardIds: string[] = [];
      const cardNodes: A2UIComponentNode[] = rows.slice(0, 12).map((item, idx) => {
        const id = `obs-${idx}`;
        cardIds.push(id);
        const coords = item.bbox
          .replace(/^POINT\(/i, "")
          .replace(/\)$/, "")
          .split(/\s+/);
        const coordLabel =
          coords.length === 2 ? `${coords[1]}°N, ${coords[0]}°E` : item.bbox;
        const stationCode = item.title.split(" ")[0];
        return {
          id,
          component: {
            EntityCard: {
              title: { literalString: item.title },
              subtitle: { literalString: item.s },
              url: { literalString: item.repo || item.s },
              badges: [{ literalString: "Observatory" }, { literalString: coordLabel }],
              metadata: [
                {
                  label: { literalString: "WKT Location" },
                  value: { literalString: item.bbox },
                },
                ...(item.repo
                  ? [
                      {
                        label: { literalString: "Repository" },
                        value: { literalString: item.repo },
                      },
                    ]
                  : []),
              ],
              action: {
                name: "run_sparql",
                label: `Inspect ${stationCode} crates`,
                prompt: `Show analysis crates matching ${stationCode}`,
                sparql: `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX schema: <https://schema.org/>
SELECT ?crate ?title ?date WHERE {
  ?crate a dcat:Dataset ; schema:datePublished ?date .
  OPTIONAL { ?crate dcterms:title ?title }
  OPTIONAL { ?crate schema:name ?title }
  FILTER(CONTAINS(LCASE(STR(?crate)), LCASE("${stationCode.replace(/[^A-Za-z0-9_-]/g, "")}")))
} ORDER BY DESC(?date) LIMIT 15`,
              },
            },
          },
        };
      });

      const components: A2UIComponentNode[] = [
        {
          id: "root",
          component: {
            Column: {
              children: ["metrics", "tabs"],
              gap: "md",
            },
          },
        },
        {
          id: "metrics",
          component: {
            Grid: {
              columns: 3,
              gap: "sm",
              children: ["m-count", "m-coords", "m-perf"],
            },
          },
        },
        {
          id: "m-count",
          component: {
            MetricCard: {
              label: { literalString: "Observatories" },
              value: { literalNumber: rows.length },
              hint: { literalString: "With spatial coordinates" },
            },
          },
        },
        {
          id: "m-coords",
          component: {
            MetricCard: {
              label: { literalString: "Spatial Format" },
              value: { literalString: "GeoSPARQL WKT" },
              hint: { literalString: "dcterms:spatial -> dcat:bbox" },
            },
          },
        },
        {
          id: "m-perf",
          component: {
            MetricCard: {
              label: { literalString: "Query Time" },
              value: { literalString: `${result.elapsedMs} ms` },
              hint: {
                literalString: result.deltaStats
                  ? `+${result.deltaStats.requests} HTTP Range reqs`
                  : "In-memory WASM",
              },
            },
          },
        },
        {
          id: "tabs",
          component: {
            Tabs: {
              tabs: [
                { label: { literalString: "Observatory Cards" }, child: "obs-grid" },
                { label: { literalString: "Table View" }, child: "obs-table" },
              ],
            },
          },
        },
        {
          id: "obs-grid",
          component: {
            Grid: { columns: 3, gap: "sm", children: cardIds },
          },
        },
        {
          id: "obs-table",
          component: {
            DataTable: {
              title: { literalString: "EMO-BON Observatories" },
              columns: ["title", "bbox", "repo", "s"],
              rows: { path: "/rows" },
              maxRows: 30,
            },
          },
        },
        ...cardNodes,
      ];

      return [
        { createSurface: { surfaceId: "observatories", root: "root" } },
        { updateDataModel: { surfaceId: "observatories", path: "/", value: { rows } } },
        { updateComponents: { surfaceId: "observatories", components } },
      ];
    },
  },
  {
    id: "formats",
    label: "File Formats Breakdown",
    question: "What file formats and counts exist across EMO-BON MediaObjects?",
    description: "Aggregates all 11,769 MediaObjects by schema:encodingFormat.",
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?fmt (COUNT(?f) AS ?files) WHERE {
  ?f a schema:MediaObject ; schema:encodingFormat ?fmt .
} GROUP BY ?fmt ORDER BY DESC(?files) LIMIT 15`,
    buildA2UI: (result) => {
      const rows = result.rows.map((r) => ({
        fmt: rowVal(r, "fmt"),
        files: Number(rowVal(r, "files") || 0),
      }));
      const totalFiles = rows.reduce((acc, r) => acc + r.files, 0);
      const topFmt = rows[0];

      return [
        { createSurface: { surfaceId: "formats", root: "root" } },
        { updateDataModel: { surfaceId: "formats", path: "/", value: { rows } } },
        {
          updateComponents: {
            surfaceId: "formats",
            components: [
              {
                id: "root",
                component: {
                  Column: {
                    children: ["metrics", "chart", "table"],
                    gap: "md",
                  },
                },
              },
              {
                id: "metrics",
                component: {
                  Grid: {
                    columns: 3,
                    gap: "sm",
                    children: ["m1", "m2", "m3"],
                  },
                },
              },
              {
                id: "m1",
                component: {
                  MetricCard: {
                    label: { literalString: "Total Indexed Files" },
                    value: { literalNumber: totalFiles },
                    hint: { literalString: "Across top encoding formats" },
                  },
                },
              },
              {
                id: "m2",
                component: {
                  MetricCard: {
                    label: { literalString: "Distinct Formats" },
                    value: { literalNumber: rows.length },
                    hint: { literalString: "schema:encodingFormat" },
                  },
                },
              },
              {
                id: "m3",
                component: {
                  MetricCard: {
                    label: { literalString: "Top Format" },
                    value: { literalString: topFmt?.fmt || "—" },
                    hint: {
                      literalString: topFmt
                        ? `${topFmt.files.toLocaleString()} files`
                        : "",
                    },
                  },
                },
              },
              {
                id: "chart",
                component: {
                  BarChart: {
                    title: { literalString: "MediaObjects by MIME / Encoding Format" },
                    subtitle: {
                      literalString: "Grouped directly via SPARQL in the browser WASM engine",
                    },
                    items: rows.map((r) => ({
                      label: { literalString: r.fmt },
                      value: { literalNumber: r.files },
                    })),
                  },
                },
              },
              {
                id: "table",
                component: {
                  DataTable: {
                    title: { literalString: "Format Counts" },
                    columns: ["fmt", "files"],
                    rows: { path: "/rows" },
                  },
                },
              },
            ],
          },
        },
      ];
    },
  },
  {
    id: "variables",
    label: "Environmental Variables",
    question: "Which environmental and oceanographic variables are measured in EMO-BON?",
    description: "Fetches schema:PropertyValue entries mapped to NERC P01/P02/S27 vocabularies.",
    sparql: `PREFIX schema: <https://schema.org/>
SELECT ?var ?name ?id WHERE {
  ?var a schema:PropertyValue .
  OPTIONAL { ?var schema:name ?name }
  OPTIONAL { ?var schema:propertyID ?id }
} ORDER BY ?name LIMIT 25`,
    buildA2UI: (result) => {
      const rows = result.rows.map((r) => ({
        name: rowVal(r, "name") || "Unnamed variable",
        id: rowVal(r, "id") || rowVal(r, "var"),
        var: rowVal(r, "var"),
      }));

      const cardIds: string[] = [];
      const cards: A2UIComponentNode[] = rows.map((item, idx) => {
        const id = `var-${idx}`;
        cardIds.push(id);
        const vocabMatch = item.var.match(/collection\/([^/]+)\//);
        return {
          id,
          component: {
            EntityCard: {
              title: { literalString: item.name },
              subtitle: { literalString: item.var },
              url: { literalString: item.id || item.var },
              badges: [
                { literalString: "PropertyValue" },
                ...(vocabMatch
                  ? [{ literalString: `NERC ${vocabMatch[1]}` }]
                  : []),
              ],
            },
          },
        };
      });

      return [
        { createSurface: { surfaceId: "variables", root: "root" } },
        { updateDataModel: { surfaceId: "variables", path: "/", value: { rows } } },
        {
          updateComponents: {
            surfaceId: "variables",
            components: [
              {
                id: "root",
                component: { Column: { children: ["summary", "grid"], gap: "md" } },
              },
              {
                id: "summary",
                component: {
                  Alert: {
                    title: { literalString: `${rows.length} Measured Environmental Variables` },
                    description: {
                      literalString:
                        "Standardized with NERC Vocabulary Server (P01, P02, S27) URIs via schema:PropertyValue.",
                    },
                    variant: "info",
                  },
                },
              },
              {
                id: "grid",
                component: { Grid: { columns: 3, gap: "sm", children: cardIds } },
              },
              ...cards,
            ],
          },
        },
      ];
    },
  },
  {
    id: "crates",
    label: "Latest Analysis Crates",
    question: "Show the latest EMO-BON MetaGOflow RO-Crate analysis datasets.",
    description: "Queries dcat:Dataset crates ordered by schema:datePublished with drill-down file actions.",
    sparql: `PREFIX schema: <https://schema.org/>
PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?crate ?title ?date ?desc WHERE {
  ?crate a dcat:Dataset ; schema:datePublished ?date .
  OPTIONAL { ?crate dcterms:title ?title }
  OPTIONAL { ?crate schema:name ?title }
  OPTIONAL { ?crate dcterms:description ?desc }
} ORDER BY DESC(?date) LIMIT 12`,
    buildA2UI: (result) => {
      const rows = result.rows.map((r) => ({
        title: rowVal(r, "title") || rowVal(r, "crate"),
        date: rowVal(r, "date"),
        desc: rowVal(r, "desc"),
        crate: rowVal(r, "crate"),
      }));

      const cardIds: string[] = [];
      const cards: A2UIComponentNode[] = rows.map((item, idx) => {
        const id = `crate-${idx}`;
        cardIds.push(id);
        return {
          id,
          component: {
            EntityCard: {
              title: { literalString: item.title },
              subtitle: { literalString: item.crate },
              description: { literalString: item.desc },
              url: { literalString: item.crate },
              badges: [
                { literalString: "dcat:Dataset" },
                ...(item.date ? [{ literalString: item.date }] : []),
              ],
              action: {
                name: "run_sparql",
                label: "List files in crate",
                prompt: `List MediaObject files inside ${item.title}`,
                sparql: `PREFIX schema: <https://schema.org/>
SELECT ?file ?name ?format ?size ?downloadUrl WHERE {
  <${item.crate}> schema:hasPart ?file .
  ?file a schema:MediaObject .
  OPTIONAL { ?file schema:name ?name }
  OPTIONAL { ?file schema:encodingFormat ?format }
  OPTIONAL { ?file schema:contentSize ?size }
  OPTIONAL { ?file schema:downloadUrl ?downloadUrl }
} LIMIT 25`,
              },
            },
          },
        };
      });

      return [
        { createSurface: { surfaceId: "crates", root: "root" } },
        { updateDataModel: { surfaceId: "crates", path: "/", value: { rows } } },
        {
          updateComponents: {
            surfaceId: "crates",
            components: [
              {
                id: "root",
                component: {
                  Column: { children: ["header-row", "grid"], gap: "md" },
                },
              },
              {
                id: "header-row",
                component: {
                  Grid: { columns: 2, gap: "sm", children: ["m-crates", "m-latest"] },
                },
              },
              {
                id: "m-crates",
                component: {
                  MetricCard: {
                    label: { literalString: "Displayed Crates" },
                    value: { literalNumber: rows.length },
                    hint: { literalString: "Ordered by datePublished DESC" },
                  },
                },
              },
              {
                id: "m-latest",
                component: {
                  MetricCard: {
                    label: { literalString: "Most Recent Date" },
                    value: { literalString: rows[0]?.date || "—" },
                    hint: { literalString: rows[0]?.title || "" },
                  },
                },
              },
              {
                id: "grid",
                component: { Grid: { columns: 3, gap: "sm", children: cardIds } },
              },
              ...cards,
            ],
          },
        },
      ];
    },
  },
  {
    id: "themes",
    label: "Research Themes",
    question: "Which research themes (dcat:theme) are associated with EMO-BON datasets?",
    description: "Counts datasets per SKOS concept theme (ASFA, ExO, SIO).",
    sparql: `PREFIX dcat: <http://www.w3.org/ns/dcat#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?label ?theme (COUNT(?d) AS ?datasets) WHERE {
  ?d dcat:theme ?theme .
  OPTIONAL { ?theme skos:prefLabel ?label }
} GROUP BY ?label ?theme ORDER BY DESC(?datasets) LIMIT 15`,
    buildA2UI: (result) => {
      const rows = result.rows.map((r) => ({
        label: rowVal(r, "label") || rowVal(r, "theme"),
        theme: rowVal(r, "theme"),
        datasets: Number(rowVal(r, "datasets") || 0),
      }));

      return [
        { createSurface: { surfaceId: "themes", root: "root" } },
        { updateDataModel: { surfaceId: "themes", path: "/", value: { rows } } },
        {
          updateComponents: {
            surfaceId: "themes",
            components: [
              {
                id: "root",
                component: { Column: { children: ["chart", "table"], gap: "md" } },
              },
              {
                id: "chart",
                component: {
                  BarChart: {
                    title: { literalString: "Datasets by SKOS Theme" },
                    subtitle: {
                      literalString: "ASFA & OBO/SIO concepts linked via dcat:theme",
                    },
                    items: rows.map((r) => ({
                      label: { literalString: r.label },
                      value: { literalNumber: r.datasets },
                      url: { literalString: r.theme },
                    })),
                  },
                },
              },
              {
                id: "table",
                component: {
                  DataTable: {
                    title: { literalString: "Theme Concepts" },
                    columns: ["label", "datasets", "theme"],
                    rows: { path: "/rows" },
                  },
                },
              },
            ],
          },
        },
      ];
    },
  },
];
