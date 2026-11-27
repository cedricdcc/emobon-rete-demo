import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Loader2,
  SkipForward,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import type { AgentTraceStep } from "@/lib/assistant";
import { formatBytes } from "@/lib/utils";

interface AgentTracePanelProps {
  steps: AgentTraceStep[];
  isRunning: boolean;
}

function stepIcon(status: AgentTraceStep["status"]) {
  switch (status) {
    case "running":
      return <Loader2 className="h-4 w-4 animate-spin text-primary shrink-0" />;
    case "done":
      return <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />;
    case "warning":
      return <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />;
    case "error":
      return <XCircle className="h-4 w-4 text-destructive shrink-0" />;
    case "skipped":
      return <SkipForward className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    default:
      return <Clock className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />;
  }
}

function StreamBox({
  text,
  isStreaming,
}: {
  text: string;
  isStreaming: boolean;
}) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isStreaming && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [text, isStreaming]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="relative group">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void handleCopy()}
        className="absolute right-1.5 top-1.5 h-6 px-2 text-[10px] opacity-80 hover:opacity-100"
      >
        <Copy className="h-3 w-3" />
        {copied ? "Copied" : "Copy"}
      </Button>
      <pre
        ref={preRef}
        className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded border border-border/70 bg-muted/40 px-3 py-2 pr-16 font-mono text-[11px] leading-relaxed"
      >
        {text}
      </pre>
    </div>
  );
}

export function AgentTracePanel({ steps, isRunning }: AgentTracePanelProps) {
  const [expanded, setExpanded] = useState(isRunning);

  useEffect(() => {
    if (isRunning) setExpanded(true);
  }, [isRunning]);

  if (steps.length === 0) return null;

  const totalMs = steps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
  const lastGenMetrics = [...steps]
    .reverse()
    .find((s) => s.metrics?.tokensPerSec != null)?.metrics;
  const completedCount = steps.filter((s) => s.status === "done").length;

  return (
    <Card className="border-border/80 bg-card/90">
      <CardHeader
        className="cursor-pointer select-none py-3"
        onClick={() => setExpanded((e) => !e)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Agent Pipeline Trace
            </span>
            <Badge
              variant={isRunning ? "accent" : "secondary"}
              className="text-[11px]"
            >
              {isRunning
                ? "Running..."
                : `${completedCount}/${steps.length} steps`}
            </Badge>
            {totalMs > 0 && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {totalMs} ms total
              </Badge>
            )}
            {lastGenMetrics?.tokensPerSec != null && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {lastGenMetrics.tokensPerSec} tok/s
                {lastGenMetrics.ttftMs != null
                  ? ` · TTFT ${lastGenMetrics.ttftMs} ms`
                  : ""}
              </Badge>
            )}
          </div>
          <Button variant="ghost" size="sm" type="button" className="h-7 text-xs">
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                Hide trace
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                Show steps
              </>
            )}
          </Button>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="border-t border-border/70 pt-3 space-y-2.5">
          {steps.map((step) => (
            <div
              key={step.id}
              className="rounded-lg border border-border/60 bg-background/60 p-2.5 text-xs space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {stepIcon(step.status)}
                  <span className="font-medium">{step.label}</span>
                  {step.id.startsWith("tool-") && (
                    <Badge variant="outline" className="text-[10px] py-0 px-1.5">
                      tool
                    </Badge>
                  )}
                  {step.metrics?.truncated && (
                    <Badge
                      variant="destructive"
                      className="text-[10px] py-0 px-1.5"
                    >
                      Cut off (max tokens)
                    </Badge>
                  )}
                  {step.summary && (
                    <span className="text-muted-foreground truncate">
                      — {step.summary}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  {step.metrics?.tokenCount != null &&
                    step.metrics.tokenCount > 0 && (
                      <span>{step.metrics.tokenCount} tok</span>
                    )}
                  {step.metrics?.tokensPerSec != null && (
                    <span>({step.metrics.tokensPerSec} tok/s)</span>
                  )}
                  {step.metrics?.rangeReqs != null && (
                    <span>
                      +{step.metrics.rangeReqs} reqs (
                      {formatBytes(step.metrics.rangeBytes)})
                    </span>
                  )}
                  {step.durationMs != null && <span>{step.durationMs} ms</span>}
                </div>
              </div>

              {step.detail && (
                <pre className="whitespace-pre-wrap rounded bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {step.detail}
                </pre>
              )}

              {step.streamText && (
                <StreamBox
                  text={step.streamText}
                  isStreaming={step.status === "running"}
                />
              )}
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}
