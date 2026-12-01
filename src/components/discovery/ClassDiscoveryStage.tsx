import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  GitBranch,
  Layers,
  Pin,
  Search,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchCombobox } from "@/components/ui/ui-sdk-primitives";
import {
  formatHumanClassLabel,
  type SuggestedClassItem,
  type SuggestedEntityItem,
} from "@/lib/queryGraph";
import type { SanitizedSchema } from "@/lib/schemaSanitizer";
import type { PlannedGraphPath } from "@/lib/vectorGrounding";
import { cn } from "@/lib/utils";

interface ClassDiscoveryStageProps {
  sanitized: SanitizedSchema;
  selectedClasses: string[];
  suggestedClasses: SuggestedClassItem[];
  suggestedEntities: SuggestedEntityItem[];
  pinnedEntityUris: string[];
  bridgedVia: string[];
  alternativePaths: PlannedGraphPath[];
  complexityReason?: string | null;
  onToggleClass: (classCurie: string) => void;
  onSelectAlternativePath: (path: PlannedGraphPath) => void;
  onToggleEntityPin: (entity: SuggestedEntityItem) => void;
  onContinueToRelations: () => void;
}

export function ClassDiscoveryStage({
  sanitized,
  selectedClasses,
  suggestedClasses,
  suggestedEntities,
  pinnedEntityUris,
  bridgedVia,
  alternativePaths,
  complexityReason,
  onToggleClass,
  onSelectAlternativePath,
  onToggleEntityPin,
  onContinueToRelations,
}: ClassDiscoveryStageProps) {
  const [filterText, setFilterText] = useState("");
  const [tabFilter, setTabFilter] = useState<"recommended" | "all">(
    suggestedClasses.length > 0 ? "recommended" : "all",
  );

  const suggestionMap = useMemo(
    () => new Map(suggestedClasses.map((s) => [s.classCurie, s])),
    [suggestedClasses],
  );

  const selectedSet = useMemo(() => new Set(selectedClasses), [selectedClasses]);
  const pinnedSet = useMemo(() => new Set(pinnedEntityUris), [pinnedEntityUris]);

  const sortedClasses = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = sanitized.classes.filter((cp) => {
      if (cp.isOpaque && !selectedSet.has(cp.curie) && !suggestionMap.has(cp.curie)) {
        return false;
      }
      if (tabFilter === "recommended" && suggestedClasses.length > 0 && !q) {
        if (!suggestionMap.has(cp.curie) && !selectedSet.has(cp.curie)) {
          return false;
        }
      }
      if (!q) return true;
      const human = formatHumanClassLabel(cp.curie).toLowerCase();
      const samples = cp.sampleTriples.map((t) => t.o.toLowerCase()).join(" ");
      return (
        human.includes(q) ||
        cp.curie.toLowerCase().includes(q) ||
        samples.includes(q)
      );
    });

    return [...list].sort((a, b) => {
      const aSel = selectedSet.has(a.curie) ? 1 : 0;
      const bSel = selectedSet.has(b.curie) ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      const aSug = suggestionMap.get(a.curie)?.score ?? 0;
      const bSug = suggestionMap.get(b.curie)?.score ?? 0;
      if (Math.abs(bSug - aSug) > 0.01) return bSug - aSug;
      return b.outgoingLinks.length + b.incomingLinks.length - (a.outgoingLinks.length + a.incomingLinks.length) || b.count - a.count;
    });
  }, [
    sanitized.classes,
    filterText,
    tabFilter,
    selectedSet,
    suggestionMap,
    suggestedClasses.length,
  ]);

  const comboboxOptions = useMemo(
    () =>
      sanitized.classes
        .filter((c) => !c.isOpaque)
        .map((c) => ({
          value: c.curie,
          label: formatHumanClassLabel(c.curie),
          detail: c.curie,
          badge: `${c.count.toLocaleString()}`,
        })),
    [sanitized.classes],
  );

  return (
    <div className="space-y-4">
      {complexityReason && (
        <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-accent/35 px-3 py-2 text-xs text-accent-foreground">
          <Sparkles className="h-3.5 w-3.5 shrink-0 mt-0.5 text-primary" />
          <span>{complexityReason}</span>
        </div>
      )}

      {/* Search & Quick Jump Controls */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter classes or sample values..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="w-56">
            <SearchCombobox
              options={comboboxOptions}
              clearOnSelect
              placeholder="Quick add any class..."
              emptyText="No class matches"
              onSelect={(curie) => onToggleClass(curie)}
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {suggestedClasses.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={tabFilter === "recommended" ? "default" : "outline"}
              className="h-7 text-xs"
              onClick={() => setTabFilter("recommended")}
            >
              Matched ({suggestedClasses.length})
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={tabFilter === "all" || suggestedClasses.length === 0 ? "default" : "outline"}
            className="h-7 text-xs"
            onClick={() => setTabFilter("all")}
          >
            All Classes ({sanitized.classes.filter((c) => !c.isOpaque).length})
          </Button>
        </div>
      </div>

      {/* Matched Vocabulary / Named Entity Quick-Pins */}
      {suggestedEntities.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1 font-medium text-muted-foreground mr-1">
            <Pin className="h-3 w-3 text-primary" />
            Matched entities (click to filter):
          </span>
          {suggestedEntities.map((ent) => {
            const pinned = pinnedSet.has(ent.uri);
            return (
              <button
                key={ent.uri}
                type="button"
                onClick={() => onToggleEntityPin(ent)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                  pinned
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background hover:border-primary/50 text-foreground",
                )}
              >
                <span>{ent.label}</span>
                {ent.classCurie && (
                  <span
                    className={cn(
                      "text-[10px]",
                      pinned ? "text-primary-foreground/80" : "text-muted-foreground",
                    )}
                  >
                    · {formatHumanClassLabel(ent.classCurie)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Multi-Select Class Cards Grid */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {sortedClasses.slice(0, 18).map((cp) => {
          const isSelected = selectedSet.has(cp.curie);
          const sug = suggestionMap.get(cp.curie);
          const samples = cp.sampleTriples
            .map((t) => t.o)
            .filter((v, idx, arr) => v && !v.startsWith("_:") && arr.indexOf(v) === idx)
            .slice(0, 3);
          const relCount = cp.outgoingLinks.length + cp.incomingLinks.length;

          return (
            <button
              key={cp.curie}
              type="button"
              onClick={() => onToggleClass(cp.curie)}
              className={cn(
                "group relative flex flex-col justify-between rounded-xl border p-3 text-left transition-all cursor-pointer",
                isSelected
                  ? "border-primary bg-primary/5 ring-1 ring-primary/30 shadow-xs"
                  : "border-border bg-card hover:border-primary/40 hover:bg-accent/20",
              )}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px]",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-muted-foreground/40 bg-background",
                        )}
                      >
                        {isSelected && <Check className="h-3 w-3" />}
                      </span>
                      <span className="font-semibold text-sm truncate">
                        {formatHumanClassLabel(cp.curie)}
                      </span>
                    </div>
                    <div className="mt-0.5 pl-5.5 font-mono text-[10px] text-muted-foreground truncate">
                      {cp.curie}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                      {cp.count.toLocaleString()}
                    </Badge>
                    {sug && (
                      <Badge variant="accent" className="text-[10px] px-1.5 py-0">
                        {Math.round(sug.score * 100)}% {sug.role}
                      </Badge>
                    )}
                  </div>
                </div>

                {samples.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1 pl-5.5">
                    {samples.map((s, idx) => (
                      <span
                        key={idx}
                        className="max-w-[160px] truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        title={s}
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-2.5 flex items-center justify-between border-t border-border/50 pt-1.5 pl-5.5 text-[10px] text-muted-foreground">
                <span>{relCount} connection{relCount === 1 ? "" : "s"}</span>
                <span>{cp.predicates.length} attribute{cp.predicates.length === 1 ? "" : "s"}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Auto-Bridge Status Banner for Multi-Class Selection */}
      {selectedClasses.length >= 2 && (
        <div className="rounded-lg border border-primary/25 bg-muted/40 p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <GitBranch className="h-3.5 w-3.5 text-primary" />
              <span>
                {bridgedVia.length > 0
                  ? `Auto-bridged via: ${bridgedVia.map(formatHumanClassLabel).join(" → ")}`
                  : "Selected classes are directly connected."}
              </span>
            </div>
            <Badge variant="outline" className="text-[10px]">
              <Layers className="h-3 w-3 mr-1" />
              {selectedClasses.length} classes selected
            </Badge>
          </div>

          {alternativePaths.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-muted-foreground">
                Alternative bridge paths:
              </span>
              {alternativePaths.slice(0, 3).map((path) => (
                <button
                  key={path.id}
                  type="button"
                  onClick={() => onSelectAlternativePath(path)}
                  className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] hover:border-primary hover:bg-accent cursor-pointer"
                >
                  {path.steps
                    .map(
                      (s) =>
                        `${formatHumanClassLabel(s.fromClass)} → ${formatHumanClassLabel(s.toClass)}`,
                    )
                    .join(" · ")}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Footer CTA */}
      <div className="flex items-center justify-between border-t border-border/60 pt-3">
        <span className="text-xs text-muted-foreground">
          {selectedClasses.length === 0
            ? "Select one or more classes above to map relations and gather data."
            : `Selected: ${selectedClasses.map(formatHumanClassLabel).join(", ")}`}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={selectedClasses.length === 0}
          onClick={onContinueToRelations}
          className="gap-1.5"
        >
          <span>Map Relations & Gather Data</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
