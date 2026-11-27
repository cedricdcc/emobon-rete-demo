import { shortenIri } from "@/lib/utils";
import type { QueryExecutionResult } from "@/types/rdf";
import type { A2UIComponentNode, A2UIMessage } from "./types";

export const A2UI_CATALOG_SYSTEM_PROMPT = `You are a generative UI assistant speaking the A2UI v0.9 JSON protocol.
Given a user's question, the SPARQL query that ran, and the query's result rows, return ONLY a JSON array of A2UI v0.9 messages that renders the clearest, richest shadcn/ui card layout for those results.

PROTOCOL FORMAT (JSON array of messages):
[
  { "createSurface": { "surfaceId": "answer", "root": "root" } },
  { "updateDataModel": { "surfaceId": "answer", "path": "/", "value": { ...optional data... } } },
  { "updateComponents": { "surfaceId": "answer", "components": [ { "id": "root", "component": { ... } }, ... ] } }
]

APPROVED COMPONENT CATALOG (use ONLY these component names and prop shapes):
- Column: { "children": ["id1", "id2"], "gap": "sm"|"md"|"lg" }
- Row: { "children": ["id1", "id2"], "gap": "sm"|"md"|"lg", "wrap": true, "align": "start"|"center"|"between" }
- Grid: { "children": ["id1", "id2", ...], "columns": 1|2|3|4, "gap": "sm"|"md"|"lg" }
- Card: { "title": {"literalString":"..."}, "subtitle": {"literalString":"..."}, "child": "id" }
- Tabs: { "tabs": [ { "label": {"literalString":"..."}, "child": "id" } ] }
- Divider: {}
- Text: { "text": {"literalString":"..."}, "usageHint": "h1"|"h2"|"h3"|"body"|"caption"|"code" }
- Badge: { "label": {"literalString":"..."}, "variant": "default"|"secondary"|"outline"|"accent"|"destructive" }
- Alert: { "title": {"literalString":"..."}, "description": {"literalString":"..."}, "variant": "info"|"warning"|"destructive" }
- MetricCard: { "label": {"literalString":"..."}, "value": {"literalNumber": 12} | {"literalString":"..."}, "hint": {"literalString":"..."} }
- EntityCard: { "title": {"literalString":"..."}, "subtitle": {"literalString":"..."}, "description": {"literalString":"..."}, "url": {"literalString":"https://..."}, "badges": [{"literalString":"..."}], "metadata": [{"label":{"literalString":"..."}, "value":{"literalString":"..."}}], "action": { "name": "ask_followup"|"run_sparql", "label": "...", "prompt": "...", "sparql": "..." } }
- KeyValueList: { "items": [ { "label": {"literalString":"..."}, "value": {"literalString":"..."} } ] }
- BarChart: { "title": {"literalString":"..."}, "subtitle": {"literalString":"..."}, "items": [ { "label": {"literalString":"..."}, "value": {"literalNumber": 42}, "url": {"literalString":"optional"} } ] }
- DataTable: { "title": {"literalString":"..."}, "columns": ["col1", "col2"], "rows": { "path": "/rows" }, "maxRows": 25 }
- Button: { "label": {"literalString":"..."}, "variant": "outline"|"secondary"|"default", "action": { "name": "ask_followup"|"run_sparql", "label": "...", "prompt": "...", "sparql": "..." } }
- ChoicePicker: { "title": {"literalString":"..."}, "subtitle": {"literalString":"..."}, "mode": "single"|"multi", "defaultSelected": ["id1"], "options": [ { "id": "id1", "label": {"literalString":"..."}, "description": {"literalString":"..."}, "badge": {"literalString":"..."}, "uri": "https://...", "action": { "name": "ask_followup"|"run_sparql", "label": "...", "prompt": "...", "sparql": "..." } } ], "submitLabel": {"literalString":"..."}, "submitAction": { "name": "run_multi_concept_sparql"|"ask_followup", "label": "..." } }
- FollowUpForm: { "title": {"literalString":"..."}, "description": {"literalString":"..."}, "placeholder": {"literalString":"..."}, "submitLabel": {"literalString":"..."}, "baseQuestion": "...", "action": { "name": "ask_followup" } }

GUIDELINES:
1. Ground every single number, entity name, coordinate, count, and URL strictly in the provided SPARQL rows—never invent data.
2. Pick the visual representation that best fits the data:
   - Counts / GROUP BY breakdowns -> MetricCard summary row + BarChart + DataTable (in Tabs or stacked).
   - Entities (observatories, datasets, crates, people, variables) -> MetricCard summary + Grid of EntityCards (up to 9–12 cards) with clickable URLs and metadata, plus a DataTable tab if more rows exist.
   - Single value / ASK -> MetricCard + Alert / Text summary.
   - Empty results -> Alert ("warning") explaining 0 rows matched + 2 suggested follow-up Buttons.
3. Always include 2–3 helpful follow-up Buttons in a Row at the bottom with action.name = "ask_followup" and a concrete "prompt".
4. Keep JSON valid, concise, with unique component IDs and root id = "root". Output ONLY raw JSON (no markdown prose).`;

export function buildFallbackA2UISurface(
  question: string,
  sparql: string,
  result: QueryExecutionResult,
  prefixes?: Record<string, string>,
  summaryText?: string,
): A2UIMessage[] {
  const rowCount = result.rows.length;
  const plainRows = result.rows.map((row) => {
    const out: Record<string, string> = {};
    for (const v of result.vars) {
      const term = row[v];
      if (!term) {
        out[v] = "";
      } else if (term.kind === "iri") {
        out[v] = term.value;
      } else {
        out[v] = term.value;
      }
    }
    return out;
  });

  const components: A2UIComponentNode[] = [
    {
      id: "root",
      component: {
        Column: {
          children:
            rowCount === 0
              ? ["summary-card", "empty-alert"]
              : ["summary-card", "metrics-row", "results-table"],
          gap: "md",
        },
      },
    },
    {
      id: "summary-card",
      component: {
        Card: {
          title: { literalString: question || "SPARQL Query Results" },
          subtitle: {
            literalString:
              summaryText ||
              `Executed locally in ${result.elapsedMs} ms against the .rete graph.`,
          },
          child: "summary-meta",
        },
      },
    },
    {
      id: "summary-meta",
      component: {
        Row: {
          children: ["badge-rows", "badge-time", ...(result.deltaStats ? ["badge-range"] : [])],
          gap: "sm",
        },
      },
    },
    {
      id: "badge-rows",
      component: {
        Badge: {
          label: {
            literalString:
              result.resultType === "ask"
                ? `ASK: ${result.booleanResult ? "true" : "false"}`
                : `${rowCount} ${rowCount === 1 ? "row" : "rows"}`,
          },
          variant: "accent",
        },
      },
    },
    {
      id: "badge-time",
      component: {
        Badge: {
          label: { literalString: `${result.elapsedMs} ms` },
          variant: "secondary",
        },
      },
    },
  ];

  if (result.deltaStats) {
    components.push({
      id: "badge-range",
      component: {
        Badge: {
          label: {
            literalString: `+${result.deltaStats.requests} HTTP Range reqs (${Math.round(result.deltaStats.bytes / 1024)} KiB)`,
          },
          variant: "outline",
        },
      },
    });
  }

  if (rowCount === 0) {
    components.push({
      id: "empty-alert",
      component: {
        Alert: {
          title: { literalString: "No matching triples found" },
          description: {
            literalString:
              "Try toggling 'All graphs' if querying a custom multi-graph file, or refine the SPARQL query in the workbench below.",
          },
          variant: "warning",
        },
      },
    });
  } else {
    components.push({
      id: "metrics-row",
      component: {
        Grid: {
          columns: 3,
          gap: "sm",
          children: ["metric-rows", "metric-cols", "metric-first"],
        },
      },
    });

    const firstVal =
      result.vars.length > 0 && plainRows[0]?.[result.vars[0]]
        ? shortenIri(plainRows[0][result.vars[0]], prefixes)
        : "—";

    components.push(
      {
        id: "metric-rows",
        component: {
          MetricCard: {
            label: { literalString: "Returned Rows" },
            value: { literalNumber: rowCount },
            hint: { literalString: `${result.resultType.toUpperCase()} query` },
          },
        },
      },
      {
        id: "metric-cols",
        component: {
          MetricCard: {
            label: { literalString: "Projected Columns" },
            value: { literalNumber: result.vars.length },
            hint: { literalString: result.vars.map((v) => `?${v}`).join(", ") },
          },
        },
      },
      {
        id: "metric-first",
        component: {
          MetricCard: {
            label: { literalString: `Sample ?${result.vars[0] ?? "value"}` },
            value: { literalString: firstVal.slice(0, 32) },
            hint: { literalString: sparql.split("\n")[0]?.slice(0, 48) ?? "" },
          },
        },
      },
      {
        id: "results-table",
        component: {
          DataTable: {
            title: { literalString: "Bindings" },
            columns: result.vars,
            rows: { path: "/rows" },
            maxRows: 30,
          },
        },
      },
    );
  }

  return [
    { createSurface: { surfaceId: "fallback", root: "root" } },
    {
      updateDataModel: {
        surfaceId: "fallback",
        path: "/",
        value: { rows: plainRows },
      },
    },
    { updateComponents: { surfaceId: "fallback", components } },
  ];
}
