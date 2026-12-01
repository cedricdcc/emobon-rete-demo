import { shortenIri } from "@/lib/utils";
import type { QueryExecutionResult, SerializedTerm } from "@/types/rdf";
import type { A2UIComponentNode, A2UIMessage } from "./types";

function isNumericTerm(term: SerializedTerm | null | undefined): boolean {
  if (!term || term.kind !== "literal") return false;
  if (
    term.datatype &&
    /(integer|int|long|decimal|double|float|nonNegativeInteger|positiveInteger)$/i.test(
      term.datatype,
    )
  ) {
    return true;
  }
  return /^-?\d+(\.\d+)?$/.test(term.value.trim());
}

export interface SmartFollowUpOption {
  label: string;
  badge?: string;
  prompt?: string;
  sparql?: string;
}

export function buildSmartA2UISurface(params: {
  question: string;
  sparql: string;
  result: QueryExecutionResult;
  prefixes?: Record<string, string>;
  summaryText?: string;
  followUps?: SmartFollowUpOption[];
}): { messages: A2UIMessage[]; layoutLabel: string } {
  const { question, sparql, result, prefixes, summaryText, followUps } = params;
  const rowCount = result.rows.length;

  const isBlankTerm = (term: SerializedTerm | null | undefined): boolean =>
    Boolean(term && (term.kind === "bnode" || term.value.startsWith("_:")));

  const nonBlankVars = result.vars.filter((v) =>
    result.rows.some((r) => {
      const t = r[v];
      return t && !isBlankTerm(t) && t.value.trim().length > 0;
    }),
  );
  const displayVars = nonBlankVars.length > 0 ? nonBlankVars : result.vars;

  const plainRows = result.rows.map((row) => {
    const out: Record<string, string | number> = {};
    for (const v of displayVars) {
      const term = row[v];
      if (!term || isBlankTerm(term)) {
        out[v] = "";
      } else if (isNumericTerm(term)) {
        const num = Number(term.value);
        out[v] = Number.isFinite(num) ? num : term.value;
      } else {
        out[v] = term.value;
      }
    }
    return out;
  });

  const components: A2UIComponentNode[] = [];
  const rootChildren: string[] = [];

  const appendFollowUps = () => {
    if (!followUps || followUps.length === 0) return;
    rootChildren.push("smart-followups");
    components.push({
      id: "smart-followups",
      component: {
        ChoicePicker: {
          title: { literalString: "Suggested Follow-Ups" },
          mode: "single",
          options: followUps.slice(0, 4).map((f, idx) => ({
            id: `smart-fu-${idx}`,
            label: { literalString: f.label },
            ...(f.badge ? { badge: { literalString: f.badge } } : {}),
            action: f.sparql
              ? {
                  name: "run_sparql",
                  label: f.label,
                  prompt: f.prompt || f.label,
                  sparql: f.sparql,
                }
              : {
                  name: "ask_followup",
                  label: f.label,
                  prompt: f.prompt || f.label,
                },
          })),
        },
      },
    });
  };
  rootChildren.push("summary-card");
  components.push(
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
          children: [
            "badge-rows",
            "badge-time",
            ...(result.deltaStats ? ["badge-range"] : []),
          ],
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
  );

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

  // Case 1: Empty result
  if (rowCount === 0) {
    rootChildren.push("empty-alert");
    components.push({
      id: "empty-alert",
      component: {
        Alert: {
          title: { literalString: "No matching triples found" },
          description: {
            literalString:
              "Inspect the generated SPARQL in the workbench below, or try toggling 'All graphs' if querying a multi-graph file.",
          },
          variant: "warning",
        },
      },
    });
    appendFollowUps();
    components.unshift({
      id: "root",
      component: { Column: { children: rootChildren, gap: "md" } },
    });
    return {
      layoutLabel: "Empty Result Alert",
      messages: [
        { createSurface: { surfaceId: "smart", root: "root" } },
        { updateDataModel: { surfaceId: "smart", path: "/", value: { rows: [] } } },
        { updateComponents: { surfaceId: "smart", components } },
      ],
    };
  }

  // Case 2: Single KPI scalar (ASK or 1x1 aggregate)
  if (result.resultType === "ask" || (rowCount === 1 && displayVars.length === 1)) {
    const v = displayVars[0];
    const val =
      result.resultType === "ask"
        ? String(Boolean(result.booleanResult))
        : String(plainRows[0]?.[v] ?? "—");
    rootChildren.push("kpi-single");
    components.push({
      id: "kpi-single",
      component: {
        MetricCard: {
          label: { literalString: `?${v}` },
          value: { literalString: val },
          hint: { literalString: sparql.split("\n")[0]?.slice(0, 60) ?? "" },
        },
      },
    });
    appendFollowUps();
    components.unshift({
      id: "root",
      component: { Column: { children: rootChildren, gap: "md" } },
    });
    return {
      layoutLabel: "KPI Metric Card",
      messages: [
        { createSurface: { surfaceId: "smart", root: "root" } },
        { updateDataModel: { surfaceId: "smart", path: "/", value: { rows: plainRows } } },
        { updateComponents: { surfaceId: "smart", components } },
      ],
    };
  }

  // Inspect column shape
  const numericCols = displayVars.filter((v) =>
    result.rows.some((r) => isNumericTerm(r[v])),
  );
  const iriCols = displayVars.filter((v) =>
    result.rows.some((r) => r[v]?.kind === "iri"),
  );
  const labelCol =
    displayVars.find((v) =>
      /(title|label|name|fmt|format|type|var)/i.test(v),
    ) ??
    displayVars.find((v) => !numericCols.includes(v) && !iriCols.includes(v)) ??
    iriCols[0] ??
    displayVars[0];

  // Case 3: Aggregation / Breakdown -> MetricCards + BarChart + DataTable
  if (
    numericCols.length === 1 &&
    displayVars.length <= 3 &&
    rowCount >= 2 &&
    rowCount <= 25
  ) {
    const countCol = numericCols[0];
    const urlCol = iriCols.find((c) => c !== labelCol);
    const totalSum = plainRows.reduce(
      (acc, r) => acc + (Number(r[countCol]) || 0),
      0,
    );
    const topItem = plainRows[0];

    rootChildren.push("metrics-row", "chart", "results-table");
    components.push(
      {
        id: "metrics-row",
        component: {
          Grid: {
            columns: 3,
            gap: "sm",
            children: ["m-groups", "m-total", "m-top"],
          },
        },
      },
      {
        id: "m-groups",
        component: {
          MetricCard: {
            label: { literalString: "Groups" },
            value: { literalNumber: rowCount },
            hint: { literalString: `Grouped by ?${labelCol}` },
          },
        },
      },
      {
        id: "m-total",
        component: {
          MetricCard: {
            label: { literalString: `Total ?${countCol}` },
            value: { literalNumber: totalSum },
            hint: { literalString: "Sum across returned groups" },
          },
        },
      },
      {
        id: "m-top",
        component: {
          MetricCard: {
            label: { literalString: "Top Entry" },
            value: {
              literalString: shortenIri(
                String(topItem?.[labelCol] ?? "—"),
                prefixes,
              ).slice(0, 28),
            },
            hint: {
              literalString: `${Number(topItem?.[countCol] ?? 0).toLocaleString()}`,
            },
          },
        },
      },
      {
        id: "chart",
        component: {
          BarChart: {
            title: { literalString: `Breakdown by ?${labelCol}` },
            items: plainRows.map((r) => ({
              label: {
                literalString: shortenIri(String(r[labelCol] ?? ""), prefixes),
              },
              value: { literalNumber: Number(r[countCol]) || 0 },
              ...(urlCol && r[urlCol]
                ? { url: { literalString: String(r[urlCol]) } }
                : {}),
            })),
          },
        },
      },
      {
        id: "results-table",
        component: {
          DataTable: {
            title: { literalString: "Bindings" },
            columns: displayVars,
            rows: { path: "/rows" },
            maxRows: 30,
          },
        },
      },
    );

    appendFollowUps();
    components.unshift({
      id: "root",
      component: { Column: { children: rootChildren, gap: "md" } },
    });

    return {
      layoutLabel: "Metrics + BarChart + Table",
      messages: [
        { createSurface: { surfaceId: "smart", root: "root" } },
        { updateDataModel: { surfaceId: "smart", path: "/", value: { rows: plainRows } } },
        { updateComponents: { surfaceId: "smart", components } },
      ],
    };
  }

  // Case 4: Entity rows (has IRI column + descriptive fields) -> EntityCard Grid + Table Tabs
  if (iriCols.length >= 1 && displayVars.length >= 2) {
    const primaryUrlCol =
      displayVars.find((v) => /(download|url|repo|crate|homepage|s)/i.test(v) && iriCols.includes(v)) ??
      iriCols[0];
    const descCol = displayVars.find((v) => /(desc|description|comment|info)/i.test(v));
    const dateCol = displayVars.find((v) => /(date|time|published|modified)/i.test(v));
    const badgeCols = displayVars.filter(
      (v) =>
        v !== labelCol &&
        v !== primaryUrlCol &&
        v !== descCol &&
        /(format|fmt|type|version|date|bbox|country)/i.test(v),
    );
    const metaCols = displayVars.filter(
      (v) =>
        v !== labelCol &&
        v !== descCol &&
        !badgeCols.includes(v) &&
        v !== primaryUrlCol,
    );

    const cardIds: string[] = [];
    const cardNodes: A2UIComponentNode[] = result.rows
      .slice(0, 12)
      .map((row, idx) => {
        const id = `entity-${idx}`;
        cardIds.push(id);
        const titleStr = row[labelCol]?.value
          ? shortenIri(row[labelCol]!.value, prefixes)
          : shortenIri(row[primaryUrlCol]?.value ?? `Item ${idx + 1}`, prefixes);
        const urlStr = row[primaryUrlCol]?.value ?? "";
        const descStr = descCol ? row[descCol]?.value ?? "" : "";
        const badges = badgeCols
          .map((c) => row[c]?.value)
          .filter((v): v is string => Boolean(v))
          .slice(0, 3)
          .map((v) => ({ literalString: shortenIri(v, prefixes) }));

        if (dateCol && row[dateCol]?.value && !badgeCols.includes(dateCol)) {
          badges.push({ literalString: row[dateCol]!.value });
        }

        const metadata = metaCols
          .map((c) => {
            const term = row[c];
            if (!term || isBlankTerm(term)) return null;
            return {
              label: { literalString: c },
              value: {
                literalString: shortenIri(term.value, prefixes),
              },
            };
          })
          .filter((m): m is NonNullable<typeof m> => m !== null)
          .slice(0, 4);

        return {
          id,
          component: {
            EntityCard: {
              title: { literalString: titleStr },
              subtitle: { literalString: urlStr },
              ...(descStr ? { description: { literalString: descStr } } : {}),
              ...(urlStr ? { url: { literalString: urlStr } } : {}),
              ...(badges.length > 0 ? { badges } : {}),
              ...(metadata.length > 0 ? { metadata } : {}),
            },
          },
        };
      });

    rootChildren.push("metrics-row", "tabs");
    components.push(
      {
        id: "metrics-row",
        component: {
          Grid: {
            columns: 3,
            gap: "sm",
            children: ["m-rows", "m-cols", "m-first"],
          },
        },
      },
      {
        id: "m-rows",
        component: {
          MetricCard: {
            label: { literalString: "Returned Rows" },
            value: { literalNumber: rowCount },
            hint: { literalString: "Executed locally in WASM" },
          },
        },
      },
      {
        id: "m-cols",
        component: {
          MetricCard: {
            label: { literalString: "Columns" },
            value: { literalNumber: displayVars.length },
            hint: { literalString: displayVars.map((v) => `?${v}`).join(", ") },
          },
        },
      },
      {
        id: "m-first",
        component: {
          MetricCard: {
            label: { literalString: `First ?${labelCol}` },
            value: {
              literalString: shortenIri(
                String(plainRows[0]?.[labelCol] ?? "—"),
                prefixes,
              ).slice(0, 30),
            },
            hint: { literalString: "Showing up to 12 entity cards" },
          },
        },
      },
      {
        id: "tabs",
        component: {
          Tabs: {
            tabs: [
              { label: { literalString: "Entity Cards" }, child: "entity-grid" },
              { label: { literalString: "Table View" }, child: "results-table" },
            ],
          },
        },
      },
      {
        id: "entity-grid",
        component: {
          Grid: { columns: 3, gap: "sm", children: cardIds },
        },
      },
      {
        id: "results-table",
        component: {
          DataTable: {
            title: { literalString: "All Returned Bindings" },
            columns: displayVars,
            rows: { path: "/rows" },
            maxRows: 40,
          },
        },
      },
      ...cardNodes,
    );

    appendFollowUps();
    components.unshift({
      id: "root",
      component: { Column: { children: rootChildren, gap: "md" } },
    });

    return {
      layoutLabel: "Metrics + EntityCard Grid + Table",
      messages: [
        { createSurface: { surfaceId: "smart", root: "root" } },
        { updateDataModel: { surfaceId: "smart", path: "/", value: { rows: plainRows } } },
        { updateComponents: { surfaceId: "smart", components } },
      ],
    };
  }

  // Case 5: General table
  rootChildren.push("metrics-row", "results-table");
  components.push(
    {
      id: "metrics-row",
      component: {
        Grid: {
          columns: 2,
          gap: "sm",
          children: ["m-rows", "m-cols"],
        },
      },
    },
    {
      id: "m-rows",
      component: {
        MetricCard: {
          label: { literalString: "Returned Rows" },
          value: { literalNumber: rowCount },
          hint: { literalString: `${result.resultType.toUpperCase()} query` },
        },
      },
    },
    {
      id: "m-cols",
      component: {
        MetricCard: {
          label: { literalString: "Projected Columns" },
          value: { literalNumber: displayVars.length },
          hint: { literalString: displayVars.map((v) => `?${v}`).join(", ") },
        },
      },
    },
    {
      id: "results-table",
      component: {
        DataTable: {
          title: { literalString: "Bindings" },
          columns: displayVars,
          rows: { path: "/rows" },
          maxRows: 40,
        },
      },
    },
  );

  appendFollowUps();
  components.unshift({
    id: "root",
    component: { Column: { children: rootChildren, gap: "md" } },
  });

  return {
    layoutLabel: "Metrics + DataTable",
    messages: [
      { createSurface: { surfaceId: "smart", root: "root" } },
      { updateDataModel: { surfaceId: "smart", path: "/", value: { rows: plainRows } } },
      { updateComponents: { surfaceId: "smart", components } },
    ],
  };
}
