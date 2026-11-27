import { useMemo } from "react";
import { Compass, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { searchSchema, searchVocabulary } from "@/lib/schemaTools";
import type { SchemaContext, VocabularyEntry } from "@/types/rdf";

interface DiscoveryStripProps {
  question: string;
  schema: SchemaContext | null;
  disabled?: boolean;
  onExploreEntity: (entry: VocabularyEntry) => void;
  onExplorePredicate: (curie: string, iri: string) => void;
}

export function DiscoveryStrip({
  question,
  schema,
  disabled,
  onExploreEntity,
  onExplorePredicate,
}: DiscoveryStripProps) {
  const { vocabHits, predHits } = useMemo(() => {
    if (!schema || question.trim().length < 3) {
      return { vocabHits: [], predHits: [] };
    }
    const vHits = searchVocabulary(schema, question, 6);
    const sHits = searchSchema(schema, question, 3);
    return {
      vocabHits: vHits.map((h) => h.entry),
      predHits: sHits.predicates.filter((p) => p.score >= 2).slice(0, 3),
    };
  }, [question, schema]);

  if (vocabHits.length === 0 && predHits.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-primary/20 bg-accent/35 px-3 py-2 text-xs">
      <span className="inline-flex items-center gap-1 font-medium text-accent-foreground mr-1">
        <Compass className="h-3.5 w-3.5 text-primary" />
        Found in graph (click to query):
      </span>

      {vocabHits.map((entry) => (
        <button
          key={`${entry.classIri}-${entry.uri}`}
          type="button"
          disabled={disabled}
          onClick={() => onExploreEntity(entry)}
          title={`Query triples connected to <${entry.uri}>`}
          className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-background px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary hover:bg-accent disabled:opacity-50 cursor-pointer"
        >
          <Sparkles className="h-2.5 w-2.5 text-primary" />
          <span>{entry.label}</span>
          <span className="text-muted-foreground">
            · {entry.classCurie.split(":")[1] || entry.classCurie}
          </span>
        </button>
      ))}

      {predHits.map((pred) => (
        <button
          key={pred.iri}
          type="button"
          disabled={disabled}
          onClick={() => onExplorePredicate(pred.curie, pred.iri)}
          title={`Preview triples using ${pred.curie}`}
          className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/80 px-2.5 py-0.5 text-[11px] font-mono text-secondary-foreground transition-colors hover:border-primary hover:bg-accent disabled:opacity-50 cursor-pointer"
        >
          <span>{pred.curie}</span>
          <Badge variant="outline" className="px-1 py-0 text-[9px] font-sans">
            {pred.count}
          </Badge>
        </button>
      ))}
    </div>
  );
}
