import type { ReteWorkerClient } from "@/lib/reteClient";
import { shortenIri } from "@/lib/utils";
import type {
  EntityInspection,
  EntityMatch,
  QueryExecutionResult,
  SchemaContext,
  TextSearchHit,
} from "@/types/rdf";
import {
  expandQueryTokens,
  findPropertyPaths,
  lintSparqlAgainstSchema,
  searchSchema,
  searchVocabulary,
  type PropertyPathMatch,
  type SchemaLintIssue,
  type SchemaSearchResult,
  type VocabularySearchHit,
} from "./schemaTools";

export {
  expandQueryTokens,
  findPropertyPaths,
  lintSparqlAgainstSchema,
  searchSchema,
  searchVocabulary,
  type PropertyPathMatch,
  type SchemaLintIssue,
  type SchemaSearchResult,
  type VocabularySearchHit,
};

export interface GraphToolContext {
  schema: SchemaContext;
  reteClient: ReteWorkerClient;
  unionDefault: boolean;
  reason: boolean;
  ensurePrefixes: (sparql: string) => string;
}

export const TOOL_DECLARATIONS_PROMPT = `You have read-only tools to explore this RDF graph BEFORE writing the final SPARQL query.
Do NOT guess predicate names or property paths — discover them with tools first.

AVAILABLE TOOLS (respond with ONLY ONE JSON object per turn):
1. {"tool": "search_schema", "args": {"query": "keywords"}}
   Search classes, predicates, sample values, and triple paths matching keywords (e.g. "environmental variables", "location", "download format").
2. {"tool": "find_paths", "args": {"from": "class or concept", "to": "target class or predicate", "maxHops": 3}}
   Compute verified multi-hop property paths between two concepts using the graph's schema relations.
3. {"tool": "search_entities", "args": {"query": "words"}}
   Full-text & label-index search for real entities in the graph (returns IRIs, labels, types).
4. {"tool": "inspect_entity", "args": {"uri": "https://..."}}
   Inspect one real entity's actual outgoing predicates and values.
5. {"tool": "test_sparql", "args": {"sparql": "PREFIX ... SELECT ..."}}
   Dry-run a SPARQL query against the local WASM engine; returns rowCount, sampleRows, warnings, and schema lint issues.

WHEN READY TO FINISH, respond with ONLY ONE JSON object:
- {"final_sparql": "PREFIX ... SELECT ..."} (verified query that returns the answer)
- OR {"clarify": {"reason": "brief explanation of what is missing or ambiguous", "question": "concise follow-up question", "options": ["concrete option 1", "concrete option 2", "concrete option 3"]}}
- OR {"unanswerable": "short explanation"} (ONLY if after exploring the schema you verified the requested data is absent, e.g. numeric sensor measurements in a metadata-only catalogue).`;

export async function executeGraphTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: GraphToolContext,
): Promise<{ summary: string; output: unknown }> {
  switch (toolName) {
    case "search_schema": {
      const query = String(args.query ?? "");
      const res = searchSchema(ctx.schema, query, 8);
      return {
        summary: `Found ${res.classes.length} classes, ${res.predicates.length} predicates, ${res.links.length} paths`,
        output: res,
      };
    }

    case "find_paths": {
      const from = String(args.from ?? "");
      const to = String(args.to ?? "");
      const maxHops = Number(args.maxHops ?? 3);
      const paths = findPropertyPaths(
        ctx.schema,
        from,
        to,
        Number.isFinite(maxHops) ? Math.min(4, Math.max(1, maxHops)) : 3,
      );
      return {
        summary: `Found ${paths.length} verified path(s) from "${from}" to "${to}"`,
        output: paths,
      };
    }

    case "search_entities": {
      const query = String(args.query ?? "");
      const limit = Number(args.limit ?? 6);
      const vocabHits = searchVocabulary(ctx.schema, query, limit);
      const words = query
        .split(/[^A-Za-z0-9_-]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2)
        .slice(0, 5);
      let prefixHits: EntityMatch[] = [];
      let textHits: TextSearchHit[] = [];
      try {
        prefixHits = await ctx.reteClient.prefixSearch(words, limit);
      } catch {
        prefixHits = [];
      }
      try {
        textHits = await ctx.reteClient.textSearch(words, limit);
      } catch {
        textHits = [];
      }
      return {
        summary: `${vocabHits.length} vocab match(es), ${prefixHits.length} label hit(s), ${textHits.length} text-index hit(s)`,
        output: {
          vocabularyMatches: vocabHits.map((v) => v.entry),
          labelHits: prefixHits,
          textHits,
        },
      };
    }

    case "inspect_entity": {
      const uri = String(args.uri ?? "").trim();
      if (!uri) {
        return {
          summary: "Missing uri argument",
          output: { error: "uri is required" },
        };
      }
      const inspection: EntityInspection = await ctx.reteClient.inspectEntity(
        uri,
        25,
      );
      const compactOutgoing = inspection.outgoing.slice(0, 20).map((o) => ({
        p: shortenIri(o.p, ctx.schema.prefixes),
        o:
          o.oKind === "iri"
            ? shortenIri(o.o, ctx.schema.prefixes)
            : o.o.slice(0, 120),
      }));
      return {
        summary: `${inspection.types.length} type(s), ${inspection.outgoing.length} outgoing, ${inspection.incoming.length} incoming`,
        output: {
          uri: inspection.uri,
          types: inspection.types.map((t) => shortenIri(t, ctx.schema.prefixes)),
          outgoing: compactOutgoing,
          incoming: inspection.incoming.slice(0, 8).map((i) => ({
            s: shortenIri(i.s, ctx.schema.prefixes),
            p: shortenIri(i.p, ctx.schema.prefixes),
          })),
        },
      };
    }

    case "test_sparql": {
      const rawSparql = String(args.sparql ?? "");
      const prepared = ctx.ensurePrefixes(rawSparql);
      const lintIssues = lintSparqlAgainstSchema(prepared, ctx.schema);
      try {
        const res: QueryExecutionResult = await ctx.reteClient.query(prepared, {
          unionDefault: ctx.unionDefault,
          reason: ctx.reason,
        });
        const sampleRows = res.rows.slice(0, 5).map((row) => {
          const obj: Record<string, string> = {};
          for (const v of res.vars) {
            obj[v] = row[v]?.value.slice(0, 120) ?? "";
          }
          return obj;
        });
        return {
          summary: `${res.rows.length} row(s) in ${res.elapsedMs} ms${
            lintIssues.length ? `, ${lintIssues.length} lint warning(s)` : ""
          }`,
          output: {
            rowCount: res.rows.length,
            vars: res.vars,
            sampleRows,
            warnings: res.warnings.map((w) => w.message),
            lintIssues,
          },
        };
      } catch (err) {
        return {
          summary: `Query error${
            lintIssues.length ? ` (${lintIssues.length} unknown term(s))` : ""
          }`,
          output: {
            error: err instanceof Error ? err.message : String(err),
            lintIssues,
          },
        };
      }
    }

    default:
      return {
        summary: `Unknown tool "${toolName}"`,
        output: { error: `Tool "${toolName}" does not exist.` },
      };
  }
}
