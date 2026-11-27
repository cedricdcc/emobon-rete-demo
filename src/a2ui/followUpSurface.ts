import { buildTemplateSparql } from "../data/queryTemplates.ts";
import type { VocabularySearchHit } from "../lib/schemaTools.ts";
import type { QueryExecutionResult, SchemaContext } from "../types/rdf.ts";
import type { A2UIComponentNode, A2UIMessage } from "./types.ts";

export interface BuildFollowUpSurfaceParams {
  question: string;
  reason: string;
  followUpQuestion?: string;
  modelOptions?: string[];
  vocabHits?: VocabularySearchHit[];
  relatedResult?: QueryExecutionResult;
  relatedSparql?: string;
  schema?: SchemaContext;
}

export function buildFollowUpA2UISurface(
  params: BuildFollowUpSurfaceParams,
): A2UIMessage[] {
  const {
    question,
    reason,
    followUpQuestion,
    modelOptions = [],
    vocabHits = [],
    relatedResult,
    relatedSparql,
    schema,
  } = params;

  const plainRows = (relatedResult?.rows ?? []).map((row) => {
    const out: Record<string, string> = {};
    for (const v of relatedResult?.vars ?? []) {
      out[v] = row[v]?.value ?? "";
    }
    return out;
  });

  const isEmobon = Boolean(schema?.prefixes.dcat && schema?.prefixes.schema);
  const rootChildren: string[] = ["scope-alert"];
  const components: A2UIComponentNode[] = [];

  const alertDescription =
    plainRows.length > 0
      ? `${reason} The closest matching graph records (${plainRows.length} row${plainRows.length === 1 ? "" : "s"}) were automatically queried and are shown below.`
      : reason;

  components.push({
    id: "scope-alert",
    component: {
      Alert: {
        title: {
          literalString: followUpQuestion || `Follow-up needed for: "${question}"`,
        },
        description: { literalString: alertDescription },
        variant: "warning",
      },
    },
  });

  if (plainRows.length > 0 && relatedResult) {
    rootChildren.push("related-table");
    components.push({
      id: "related-table",
      component: {
        DataTable: {
          title: {
            literalString: `Closest Matching Graph Records (${plainRows.length} rows)`,
          },
          columns: relatedResult.vars,
          rows: { path: "/rows" },
          maxRows: 20,
        },
      },
    });
  }

  if (vocabHits.length > 0 && schema) {
    const defaultSelected = vocabHits
      .slice(0, Math.min(3, vocabHits.length))
      .map((_, i) => `concept-${i}`);

    rootChildren.push("concept-picker");
    components.push({
      id: "concept-picker",
      component: {
        ChoicePicker: {
          title: {
            literalString:
              "Select matched graph concepts to query (instant SPARQL)",
          },
          subtitle: {
            literalString:
              "Toggle concepts and run directly against local WASM without waiting for the LLM.",
          },
          mode: "multi",
          defaultSelected,
          options: vocabHits.slice(0, 6).map((hit, i) => ({
            id: `concept-${i}`,
            label: { literalString: hit.entry.label },
            description: { literalString: hit.entry.uri },
            badge: { literalString: hit.entry.classCurie },
            uri: hit.entry.uri,
          })),
          submitLabel: { literalString: "Query linked observatories & datasets" },
          submitAction: {
            name: "run_multi_concept_sparql",
            label: "Query selected concepts",
          },
        },
      },
    });
  }

  const nextStepOptions: Record<string, unknown>[] = [];
  const seenLabels = new Set<string>();

  for (const [i, opt] of modelOptions.slice(0, 4).entries()) {
    const trimmed = opt.trim();
    if (!trimmed || seenLabels.has(trimmed.toLowerCase())) continue;
    seenLabels.add(trimmed.toLowerCase());
    nextStepOptions.push({
      id: `model-opt-${i}`,
      label: { literalString: trimmed },
      badge: { literalString: "Ask AI" },
      action: {
        name: "ask_followup",
        label: trimmed,
        prompt: trimmed,
      },
    });
  }

  if (isEmobon) {
    const emobonQuickSteps = [
      {
        id: "quick-measurements",
        label: "Browse numeric sensor measurements",
        prompt: "Show top temperature and sensor measurements across observatories",
        sparql: buildTemplateSparql("measurements", { filter: "temp", limit: 25 }),
      },
      {
        id: "quick-vars",
        label: "Show all measured variables",
        prompt: "Which environmental variables are measured in EMO-BON?",
        sparql: buildTemplateSparql("env_variables", { limit: 25 }),
      },
      {
        id: "quick-obs",
        label: "List marine observatories & locations",
        prompt: "List EMO-BON marine observatories and coordinates",
        sparql: buildTemplateSparql("observatories", { limit: 25 }),
      },
    ];
    for (const q of emobonQuickSteps) {
      if (seenLabels.has(q.label.toLowerCase())) continue;
      seenLabels.add(q.label.toLowerCase());
      nextStepOptions.push({
        id: q.id,
        label: { literalString: q.label },
        badge: { literalString: "Instant SPARQL" },
        action: {
          name: "run_sparql",
          label: q.label,
          prompt: q.prompt,
          sparql: q.sparql,
        },
      });
    }
  } else {
    nextStepOptions.push({
      id: "quick-classes",
      label: { literalString: "Inspect classes in graph" },
      badge: { literalString: "Instant SPARQL" },
      action: {
        name: "run_sparql",
        label: "Graph classes",
        prompt: "List RDF classes and instance counts in this graph",
        sparql:
          "SELECT ?type (COUNT(?s) AS ?instances) WHERE { ?s a ?type } GROUP BY ?type ORDER BY DESC(?instances) LIMIT 25",
      },
    });
  }

  if (nextStepOptions.length > 0) {
    rootChildren.push("followup-picker");
    components.push({
      id: "followup-picker",
      component: {
        ChoicePicker: {
          title: {
            literalString: followUpQuestion
              ? "Choose a follow-up direction"
              : "Quick next steps",
          },
          mode: "single",
          options: nextStepOptions,
        },
      },
    });
  }

  rootChildren.push("followup-form");
  components.push({
    id: "followup-form",
    component: {
      FollowUpForm: {
        title: { literalString: "Or refine your question" },
        description: relatedSparql
          ? {
              literalString:
                "Ask a more specific metadata question (e.g. which observatory links to sea_surf_temp or which logsheet CSV files exist).",
            }
          : undefined,
        placeholder: {
          literalString:
            "e.g. Which observatory measures sea_surf_temp and where are its logsheets?",
        },
        submitLabel: { literalString: "Ask Follow-Up" },
        action: { name: "ask_followup" },
      },
    },
  });

  components.unshift({
    id: "root",
    component: {
      Column: {
        children: rootChildren,
        gap: "md",
      },
    },
  });

  return [
    { createSurface: { surfaceId: "followup-copilot", root: "root" } },
    {
      updateDataModel: {
        surfaceId: "followup-copilot",
        path: "/",
        value: { rows: plainRows },
      },
    },
    { updateComponents: { surfaceId: "followup-copilot", components } },
  ];
}
