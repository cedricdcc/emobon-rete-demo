import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatBytes, shortenIri } from "@/lib/utils";
import type { GraphMetadata, SchemaContext } from "@/types/rdf";

interface DatasetCardSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metadata: GraphMetadata | null;
  schema: SchemaContext | null;
}

export function DatasetCardSheet({
  open,
  onOpenChange,
  metadata,
  schema,
}: DatasetCardSheetProps) {
  if (!metadata) return null;
  const card = metadata.card ?? {};
  const title =
    (typeof card.title === "string" && card.title) ||
    schema?.title ||
    metadata.sourceName;
  const vocabularies = Array.isArray(card.vocabularies)
    ? (card.vocabularies as string[])
    : [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            Embedded `.rete` Dataset Card & active LLM schema grounding summary
          </SheetDescription>
        </SheetHeader>

        <div className="mt-5 space-y-5 text-sm">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-border p-3">
              <div className="text-xs text-muted-foreground">Triples / Quads</div>
              <div className="mt-0.5 text-lg font-bold">
                {metadata.info.quads.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <div className="text-xs text-muted-foreground">Dictionary Terms</div>
              <div className="mt-0.5 text-lg font-bold">
                {metadata.info.terms.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <div className="text-xs text-muted-foreground">Named Graphs</div>
              <div className="mt-0.5 text-lg font-bold">
                {metadata.info.namedGraphs}
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <div className="text-xs text-muted-foreground">File Size</div>
              <div className="mt-0.5 text-lg font-bold">
                {metadata.stats ? formatBytes(metadata.stats.fileLength) : "In-Memory"}
              </div>
            </div>
          </div>

          {metadata.contentHash && (
            <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs">
              <span className="text-muted-foreground">BLAKE3 Content Hash: </span>
              <code className="font-mono">{metadata.contentHash}</code>
            </div>
          )}

          {vocabularies.length > 0 && (
            <>
              <Separator />
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Vocabularies ({vocabularies.length})
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {vocabularies.map((v) => (
                    <Badge key={v} variant="secondary" className="font-mono text-[11px]">
                      {v}
                    </Badge>
                  ))}
                </div>
              </div>
            </>
          )}

          {schema && (
            <>
              <Separator />
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Top Classes ({schema.classes.length})
                </h4>
                <div className="space-y-1.5">
                  {schema.classes.slice(0, 15).map((cls) => (
                    <div
                      key={cls.iri}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-mono truncate" title={cls.iri}>
                        {cls.curie || shortenIri(cls.iri, schema.prefixes)}
                      </span>
                      <Badge variant="outline" className="font-mono">
                        {cls.count.toLocaleString()}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>

              <Separator />
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Top Predicates ({schema.predicates.length})
                </h4>
                <div className="space-y-1.5">
                  {schema.predicates.slice(0, 15).map((p) => (
                    <div
                      key={p.iri}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-mono truncate" title={p.iri}>
                        {p.curie || shortenIri(p.iri, schema.prefixes)}
                      </span>
                      <Badge variant="outline" className="font-mono">
                        {p.count.toLocaleString()}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
