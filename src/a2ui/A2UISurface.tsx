import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  Info,
  Send,
  Sparkles,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, isHttpUrl, shortenIri } from "@/lib/utils";
import {
  reduceA2UIMessages,
  resolveBoundData,
  resolveBoundText,
  resolveBoundValue,
} from "./protocol";
import type {
  A2UIAction,
  A2UIComponentNode,
  A2UIMessage,
  A2UISurfaceState,
} from "./types";

interface A2UISurfaceProps {
  messages: A2UIMessage[];
  prefixes?: Record<string, string>;
  onAction?: (action: A2UIAction) => void;
  className?: string;
}

interface RenderContext {
  surface: A2UISurfaceState;
  prefixes?: Record<string, string>;
  onAction?: (action: A2UIAction) => void;
  visited: Set<string>;
}

function gapClass(gap?: unknown): string {
  if (gap === "sm") return "gap-2";
  if (gap === "lg") return "gap-5";
  return "gap-3.5";
}

function renderCellText(
  raw: unknown,
  prefixes?: Record<string, string>,
): React.ReactNode {
  if (raw == null) {
    return <span className="text-muted-foreground italic">—</span>;
  }
  const str = String(raw);
  if (isHttpUrl(str)) {
    return (
      <a
        href={str}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-primary hover:underline break-all"
      >
        <span>{shortenIri(str, prefixes)}</span>
        <ArrowUpRight className="h-3 w-3 shrink-0 opacity-75" />
      </a>
    );
  }
  return <span className="break-words">{str}</span>;
}

function NodeRenderer({
  id,
  ctx,
}: {
  id: string;
  ctx: RenderContext;
}): React.ReactNode {
  if (!id || ctx.visited.has(id)) return null;
  const node: A2UIComponentNode | undefined = ctx.surface.components.get(id);
  if (!node) return null;

  const entries = Object.entries(node.component);
  if (entries.length === 0) return null;
  const [type, props] = entries[0];
  const dm = ctx.surface.dataModel;

  const nextVisited = new Set(ctx.visited);
  nextVisited.add(id);
  const childCtx: RenderContext = { ...ctx, visited: nextVisited };

  switch (type) {
    case "Column": {
      const children = Array.isArray(props.children)
        ? (props.children as string[])
        : [];
      return (
        <div className={cn("flex flex-col", gapClass(props.gap))}>
          {children.map((cid) => (
            <NodeRenderer key={cid} id={cid} ctx={childCtx} />
          ))}
        </div>
      );
    }

    case "Row": {
      const children = Array.isArray(props.children)
        ? (props.children as string[])
        : [];
      const align =
        props.align === "between"
          ? "justify-between items-center"
          : props.align === "center"
            ? "items-center"
            : "items-stretch";
      return (
        <div
          className={cn(
            "flex flex-row",
            props.wrap !== false && "flex-wrap",
            align,
            gapClass(props.gap),
          )}
        >
          {children.map((cid) => (
            <NodeRenderer key={cid} id={cid} ctx={childCtx} />
          ))}
        </div>
      );
    }

    case "Grid": {
      const children = Array.isArray(props.children)
        ? (props.children as string[])
        : [];
      const cols = Number(props.columns ?? 3);
      const gridCols =
        cols === 1
          ? "grid-cols-1"
          : cols === 2
            ? "grid-cols-1 md:grid-cols-2"
            : cols === 4
              ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
              : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3";
      return (
        <div className={cn("grid", gridCols, gapClass(props.gap))}>
          {children.map((cid) => (
            <NodeRenderer key={cid} id={cid} ctx={childCtx} />
          ))}
        </div>
      );
    }

    case "Card": {
      const title = resolveBoundText(props.title, dm);
      const subtitle = resolveBoundText(props.subtitle, dm);
      const childId = typeof props.child === "string" ? props.child : null;
      const childrenIds = Array.isArray(props.children)
        ? (props.children as string[])
        : [];
      const footerId = typeof props.footer === "string" ? props.footer : null;
      return (
        <Card>
          {(title || subtitle) && (
            <CardHeader className="pb-3">
              {title && <CardTitle className="text-base">{title}</CardTitle>}
              {subtitle && <CardDescription>{subtitle}</CardDescription>}
            </CardHeader>
          )}
          <CardContent className={cn(!(title || subtitle) && "pt-5")}>
            {childId && <NodeRenderer id={childId} ctx={childCtx} />}
            {childrenIds.length > 0 && (
              <div className="flex flex-col gap-3">
                {childrenIds.map((cid) => (
                  <NodeRenderer key={cid} id={cid} ctx={childCtx} />
                ))}
              </div>
            )}
          </CardContent>
          {footerId && (
            <CardFooter className="border-t border-border/60 pt-3">
              <NodeRenderer id={footerId} ctx={childCtx} />
            </CardFooter>
          )}
        </Card>
      );
    }

    case "Tabs": {
      const tabs = Array.isArray(props.tabs)
        ? (props.tabs as { label?: unknown; child?: string }[])
        : [];
      const validTabs = tabs.filter((t) => typeof t?.child === "string");
      if (validTabs.length === 0) return null;
      const defaultVal = validTabs[0].child!;
      return (
        <Tabs defaultValue={defaultVal} className="w-full">
          <TabsList className="flex-wrap h-auto">
            {validTabs.map((t, i) => (
              <TabsTrigger key={`${t.child}-${i}`} value={t.child!}>
                {resolveBoundText(t.label, dm) || `Tab ${i + 1}`}
              </TabsTrigger>
            ))}
          </TabsList>
          {validTabs.map((t, i) => (
            <TabsContent key={`${t.child}-content-${i}`} value={t.child!}>
              <NodeRenderer id={t.child!} ctx={childCtx} />
            </TabsContent>
          ))}
        </Tabs>
      );
    }

    case "Divider":
      return <Separator className="my-1" />;

    case "Text": {
      const text = resolveBoundText(props.text, dm);
      if (!text) return null;
      const hint = String(props.usageHint ?? "body");
      if (hint === "h1") {
        return <h2 className="text-xl font-semibold tracking-tight">{text}</h2>;
      }
      if (hint === "h2") {
        return <h3 className="text-base font-semibold tracking-tight">{text}</h3>;
      }
      if (hint === "h3") {
        return <h4 className="text-sm font-semibold">{text}</h4>;
      }
      if (hint === "caption") {
        return <p className="text-xs text-muted-foreground">{text}</p>;
      }
      if (hint === "code") {
        return (
          <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs font-mono">
            {text}
          </pre>
        );
      }
      return <p className="text-sm leading-relaxed text-foreground/90">{text}</p>;
    }

    case "Badge": {
      const label = resolveBoundText(props.label ?? props.text, dm);
      if (!label) return null;
      const variant = (props.variant as
        | "default"
        | "secondary"
        | "outline"
        | "accent"
        | "destructive"
        | undefined) ?? "accent";
      return <Badge variant={variant}>{label}</Badge>;
    }

    case "Alert": {
      const title = resolveBoundText(props.title, dm);
      const description = resolveBoundText(props.description ?? props.text, dm);
      const variant = (props.variant as
        | "default"
        | "info"
        | "warning"
        | "destructive"
        | undefined) ?? "info";
      const Icon =
        variant === "destructive"
          ? AlertCircle
          : variant === "warning"
            ? AlertTriangle
            : Info;
      return (
        <Alert variant={variant}>
          <Icon className="h-4 w-4" />
          {title && <AlertTitle>{title}</AlertTitle>}
          {description && <AlertDescription>{description}</AlertDescription>}
        </Alert>
      );
    }

    case "MetricCard": {
      const label = resolveBoundText(props.label, dm);
      const rawVal = resolveBoundValue(props.value, dm);
      const value =
        typeof rawVal === "number"
          ? rawVal.toLocaleString()
          : String(rawVal ?? "—");
      const hint = resolveBoundText(props.hint, dm);
      const trend = resolveBoundText(props.trend, dm);
      return (
        <Card className="bg-card/90">
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {label}
              </span>
              {trend && (
                <Badge variant="accent" className="text-[11px]">
                  {trend}
                </Badge>
              )}
            </div>
            <div className="mt-1.5 text-2xl font-bold tracking-tight">
              {value}
            </div>
            {hint && (
              <p className="mt-1 text-xs text-muted-foreground truncate">
                {hint}
              </p>
            )}
          </CardContent>
        </Card>
      );
    }

    case "EntityCard": {
      const title = resolveBoundText(props.title, dm);
      const subtitle = resolveBoundText(props.subtitle, dm);
      const description = resolveBoundText(props.description, dm);
      const url = resolveBoundText(props.url, dm);
      const badges = resolveBoundData<unknown[]>(props.badges, dm) ?? [];
      const metadata =
        resolveBoundData<{ label?: unknown; value?: unknown }[]>(
          props.metadata,
          dm,
        ) ?? [];
      const action = props.action as A2UIAction | undefined;

      return (
        <Card className="flex flex-col justify-between transition-shadow hover:shadow-sm">
          <CardHeader className="pb-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="text-sm font-semibold leading-snug break-words">
                  {title || "Entity"}
                </CardTitle>
                {subtitle && (
                  <CardDescription className="mt-0.5 text-xs break-all">
                    {subtitle}
                  </CardDescription>
                )}
              </div>
              {url && isHttpUrl(url) && (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  title={url}
                  className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <ArrowUpRight className="h-4 w-4" />
                </a>
              )}
            </div>
            {Array.isArray(badges) && badges.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {badges.slice(0, 6).map((b, idx) => {
                  const text = resolveBoundText(b, dm);
                  if (!text) return null;
                  return (
                    <Badge key={idx} variant="secondary" className="text-[11px]">
                      {text}
                    </Badge>
                  );
                })}
              </div>
            )}
          </CardHeader>
          <CardContent className="space-y-2.5 pb-3">
            {description && (
              <p className="text-xs leading-relaxed text-muted-foreground line-clamp-3">
                {description}
              </p>
            )}
            {Array.isArray(metadata) && metadata.length > 0 && (
              <dl className="grid grid-cols-1 gap-1.5 text-xs border-t border-border/60 pt-2.5">
                {metadata.map((item, idx) => {
                  const k = resolveBoundText(item?.label, dm);
                  const v = resolveBoundText(item?.value, dm);
                  if (!k && !v) return null;
                  return (
                    <div
                      key={idx}
                      className="flex items-baseline justify-between gap-3"
                    >
                      <dt className="shrink-0 text-muted-foreground">{k}</dt>
                      <dd className="min-w-0 truncate text-right font-medium">
                        {isHttpUrl(v) ? (
                          <a
                            href={v}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary hover:underline"
                          >
                            {shortenIri(v, ctx.prefixes)}
                          </a>
                        ) : (
                          v
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </CardContent>
          {action && (
            <CardFooter className="border-t border-border/60 pt-3">
              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs"
                onClick={() => ctx.onAction?.(action)}
              >
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                {action.label || "Explore"}
              </Button>
            </CardFooter>
          )}
        </Card>
      );
    }

    case "KeyValueList": {
      const items =
        resolveBoundData<{ label?: unknown; value?: unknown }[]>(
          props.items,
          dm,
        ) ?? [];
      if (!Array.isArray(items) || items.length === 0) return null;
      return (
        <dl className="divide-y divide-border/60 rounded-lg border border-border bg-card px-4">
          {items.map((item, idx) => (
            <div
              key={idx}
              className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <dt className="text-xs font-medium text-muted-foreground">
                {resolveBoundText(item?.label, dm)}
              </dt>
              <dd className="text-sm font-medium break-all">
                {renderCellText(
                  resolveBoundValue(item?.value, dm),
                  ctx.prefixes,
                )}
              </dd>
            </div>
          ))}
        </dl>
      );
    }

    case "BarChart": {
      const title = resolveBoundText(props.title, dm);
      const subtitle = resolveBoundText(props.subtitle, dm);
      const rawItems =
        resolveBoundData<{ label?: unknown; value?: unknown; url?: unknown }[]>(
          props.items,
          dm,
        ) ?? [];
      const items = Array.isArray(rawItems)
        ? rawItems
            .map((it) => ({
              label: resolveBoundText(it?.label, dm),
              value: Number(resolveBoundValue(it?.value, dm) ?? 0),
              url: resolveBoundText(it?.url, dm),
            }))
            .filter((it) => it.label && Number.isFinite(it.value))
        : [];
      if (items.length === 0) return null;
      const maxVal = Math.max(...items.map((i) => i.value), 1);

      return (
        <Card>
          {(title || subtitle) && (
            <CardHeader className="pb-3">
              {title && <CardTitle className="text-base">{title}</CardTitle>}
              {subtitle && <CardDescription>{subtitle}</CardDescription>}
            </CardHeader>
          )}
          <CardContent className={cn("space-y-3", !(title || subtitle) && "pt-5")}>
            {items.map((item, idx) => {
              const pct = Math.max(3, Math.round((item.value / maxVal) * 100));
              return (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium truncate">
                      {item.url && isHttpUrl(item.url) ? (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline"
                        >
                          {item.label}
                        </a>
                      ) : (
                        item.label
                      )}
                    </span>
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {item.value.toLocaleString()}
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      );
    }

    case "DataTable": {
      const title = resolveBoundText(props.title, dm);
      const rawCols = resolveBoundData<string[]>(props.columns, dm);
      const rawRows =
        resolveBoundData<Record<string, unknown>[]>(props.rows, dm) ?? [];
      const maxRows = Number(props.maxRows ?? 50);
      if (!Array.isArray(rawRows) || rawRows.length === 0) {
        return (
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertTitle>{title || "Results"}</AlertTitle>
            <AlertDescription>No rows returned for this query.</AlertDescription>
          </Alert>
        );
      }
      const columns =
        Array.isArray(rawCols) && rawCols.length > 0
          ? rawCols
          : Object.keys(rawRows[0]);
      const visibleRows = rawRows.slice(0, maxRows);

      return (
        <Card>
          {title && (
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">{title}</CardTitle>
                <Badge variant="secondary">
                  {rawRows.length} {rawRows.length === 1 ? "row" : "rows"}
                </Badge>
              </div>
            </CardHeader>
          )}
          <CardContent className={cn(!title && "pt-5")}>
            <Table>
              <TableHeader>
                <TableRow>
                  {columns.map((col) => (
                    <TableHead key={col}>?{col}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row, rIdx) => (
                  <TableRow key={rIdx}>
                    {columns.map((col) => (
                      <TableCell key={col} className="max-w-xs text-xs">
                        {renderCellText(row[col], ctx.prefixes)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rawRows.length > maxRows && (
              <p className="mt-2 text-xs text-muted-foreground">
                Showing first {maxRows} of {rawRows.length} rows. Open Raw Table below to inspect or export all rows.
              </p>
            )}
          </CardContent>
        </Card>
      );
    }

    case "Button": {
      const action = props.action as A2UIAction | undefined;
      const label =
        resolveBoundText(props.label, dm) ||
        action?.label ||
        "Run action";
      const childId = typeof props.child === "string" ? props.child : null;
      const variant = (props.variant as
        | "default"
        | "outline"
        | "secondary"
        | "ghost"
        | undefined) ?? "outline";
      return (
        <Button
          variant={variant}
          size="sm"
          onClick={() => {
            if (action) ctx.onAction?.(action);
          }}
        >
          {childId ? <NodeRenderer id={childId} ctx={childCtx} /> : label}
        </Button>
      );
    }

    case "ChoicePicker":
      return (
        <ChoicePickerNode
          props={props}
          dm={dm}
          onAction={ctx.onAction}
        />
      );

    case "FollowUpForm":
      return (
        <FollowUpFormNode
          props={props}
          dm={dm}
          onAction={ctx.onAction}
        />
      );

    default:
      return null;
  }
}

interface ChoiceOption {
  id?: string;
  label?: unknown;
  description?: unknown;
  badge?: unknown;
  uri?: string;
  action?: A2UIAction;
}

function ChoicePickerNode({
  props,
  dm,
  onAction,
}: {
  props: Record<string, unknown>;
  dm: Record<string, unknown>;
  onAction?: (action: A2UIAction) => void;
}) {
  const title = resolveBoundText(props.title, dm);
  const subtitle = resolveBoundText(props.subtitle, dm);
  const mode = props.mode === "multi" ? "multi" : "single";
  const rawOptions = resolveBoundData<ChoiceOption[]>(props.options, dm) ?? [];
  const defaultSelected = Array.isArray(props.defaultSelected)
    ? (props.defaultSelected as string[])
    : [];
  const submitLabel =
    resolveBoundText(props.submitLabel, dm) || "Run Query for Selected";
  const submitAction = props.submitAction as A2UIAction | undefined;

  const [selectedIds, setSelectedIds] = useState<string[]>(defaultSelected);

  if (!Array.isArray(rawOptions) || rawOptions.length === 0) return null;

  const toggleId = (optId: string) => {
    setSelectedIds((prev) =>
      prev.includes(optId) ? prev.filter((id) => id !== optId) : [...prev, optId],
    );
  };

  const handleMultiSubmit = () => {
    const chosen = rawOptions.filter((opt, idx) =>
      selectedIds.includes(opt.id ?? `opt-${idx}`),
    );
    if (chosen.length === 0) return;
    const selectedUris = chosen
      .map((c) => c.uri)
      .filter((u): u is string => Boolean(u));
    const selectedLabels = chosen
      .map((c, idx) => resolveBoundText(c.label, dm) || c.id || `Option ${idx + 1}`)
      .filter(Boolean);

    onAction?.({
      ...(submitAction ?? { name: "run_multi_concept_sparql" }),
      context: {
        ...(submitAction?.context ?? {}),
        selectedIds,
        selectedUris,
        selectedLabels,
      },
    });
  };

  return (
    <Card>
      {(title || subtitle) && (
        <CardHeader className="pb-2.5">
          {title && <CardTitle className="text-sm font-semibold">{title}</CardTitle>}
          {subtitle && <CardDescription className="text-xs">{subtitle}</CardDescription>}
        </CardHeader>
      )}
      <CardContent className={cn("space-y-2.5", !(title || subtitle) && "pt-4")}>
        <div className="flex flex-wrap gap-2">
          {rawOptions.map((opt, idx) => {
            const optId = opt.id ?? `opt-${idx}`;
            const labelText = resolveBoundText(opt.label, dm) || optId;
            const descText = resolveBoundText(opt.description, dm);
            const badgeText = resolveBoundText(opt.badge, dm);
            const isSelected = mode === "multi" && selectedIds.includes(optId);

            return (
              <button
                key={optId}
                type="button"
                title={descText || labelText}
                onClick={() => {
                  if (mode === "multi") {
                    toggleId(optId);
                  } else {
                    onAction?.(
                      opt.action ?? {
                        name: "ask_followup",
                        label: labelText,
                        prompt: labelText,
                      },
                    );
                  }
                }}
                className={cn(
                  "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-xs transition-colors",
                  isSelected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background hover:bg-secondary/70 text-foreground/90",
                )}
              >
                {mode === "multi" && (
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40 bg-background",
                    )}
                  >
                    {isSelected && <Check className="h-3 w-3" />}
                  </span>
                )}
                <span className="font-medium">{labelText}</span>
                {badgeText && (
                  <Badge variant="secondary" className="text-[10px] py-0 px-1.5">
                    {badgeText}
                  </Badge>
                )}
              </button>
            );
          })}
        </div>
      </CardContent>
      {mode === "multi" && (
        <CardFooter className="border-t border-border/60 pt-3 flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {selectedIds.length} concept{selectedIds.length === 1 ? "" : "s"} selected
          </span>
          <Button
            type="button"
            size="sm"
            disabled={selectedIds.length === 0}
            onClick={handleMultiSubmit}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {submitLabel}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function FollowUpFormNode({
  props,
  dm,
  onAction,
}: {
  props: Record<string, unknown>;
  dm: Record<string, unknown>;
  onAction?: (action: A2UIAction) => void;
}) {
  const title = resolveBoundText(props.title, dm);
  const description = resolveBoundText(props.description, dm);
  const placeholder =
    resolveBoundText(props.placeholder, dm) || "Ask a follow-up question...";
  const defaultValue = resolveBoundText(props.defaultValue, dm);
  const submitLabel = resolveBoundText(props.submitLabel, dm) || "Ask Follow-Up";
  const baseQuestion = resolveBoundText(props.baseQuestion, dm);
  const action = props.action as A2UIAction | undefined;

  const [value, setValue] = useState(defaultValue);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onAction?.({
      ...(action ?? { name: "ask_followup" }),
      prompt: baseQuestion ? `${baseQuestion} — ${trimmed}` : trimmed,
      context: {
        ...(action?.context ?? {}),
        inputValue: trimmed,
        baseQuestion,
      },
    });
  };

  return (
    <Card>
      {(title || description) && (
        <CardHeader className="pb-2.5">
          {title && <CardTitle className="text-sm font-semibold">{title}</CardTitle>}
          {description && (
            <CardDescription className="text-xs">{description}</CardDescription>
          )}
        </CardHeader>
      )}
      <CardContent className={cn(!(title || description) && "pt-4")}>
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={placeholder}
            className="h-9 text-xs flex-1"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!value.trim()}
            className="h-9 px-3.5 text-xs shrink-0"
          >
            <Send className="h-3.5 w-3.5" />
            {submitLabel}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function A2UISurface({
  messages,
  prefixes,
  onAction,
  className,
}: A2UISurfaceProps) {
  const surface = useMemo(() => reduceA2UIMessages(messages), [messages]);

  if (!surface || !surface.rootId) {
    return null;
  }

  return (
    <div
      className={cn("space-y-4", className)}
      data-a2ui-surface={surface.surfaceId}
    >
      <NodeRenderer
        id={surface.rootId}
        ctx={{
          surface,
          prefixes,
          onAction,
          visited: new Set<string>(),
        }}
      />
    </div>
  );
}
