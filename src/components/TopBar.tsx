import React, { useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Info,
  KeyRound,
  Loader2,
  Moon,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  PROVIDER_PRESETS,
  WEBGPU_MODEL_PRESETS,
  type LLMConfig,
  type LLMProvider,
  type WebGPUQueryMode,
} from "@/lib/llm";
import {
  EMBED_MODEL_PRESETS,
  getEmbedModelPreset,
  type EmbedModelState,
} from "@/lib/embedClient";
import type { WebGPUDtype, WebGPUModelState } from "@/lib/webgpuClient";
import { formatBytes } from "@/lib/utils";
import type { GraphMetadata, RangeStats } from "@/types/rdf";

interface TopBarProps {
  metadata: GraphMetadata | null;
  liveStats: RangeStats | null;
  lastDelta: { requests: number; bytes: number } | null;
  isLoadingGraph: boolean;
  unionDefault: boolean;
  onUnionDefaultChange: (val: boolean) => void;
  reason: boolean;
  onReasonChange: (val: boolean) => void;
  onOpenCard: () => void;
  onLoadLocalFile: (file: File) => void;
  onResetToEmobon: () => void;
  llmConfig: LLMConfig;
  onLLMConfigChange: (next: LLMConfig) => void;
  embedState: EmbedModelState;
  onLoadEmbed: () => void;
  onUnloadEmbed: () => void;
  webgpuState: WebGPUModelState;
  onLoadWebGPU: () => void;
  onUnloadWebGPU: () => void;
  onCheckWebGPU: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export function TopBar({
  metadata,
  liveStats,
  lastDelta,
  isLoadingGraph,
  unionDefault,
  onUnionDefaultChange,
  reason,
  onReasonChange,
  onOpenCard,
  onLoadLocalFile,
  onResetToEmobon,
  llmConfig,
  onLLMConfigChange,
  embedState,
  onLoadEmbed,
  onUnloadEmbed,
  webgpuState,
  onLoadWebGPU,
  onUnloadWebGPU,
  onCheckWebGPU,
  darkMode,
  onToggleDarkMode,
}: TopBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showKey, setShowKey] = useState(false);

  const isVector = llmConfig.provider === "vector";
  const isWebGPU = llmConfig.provider === "webgpu";
  const hasKey = llmConfig.apiKey.trim().length > 0;
  const isModelReady = isWebGPU && webgpuState.status === "ready";
  const isModelLoading = isWebGPU && webgpuState.status === "loading";
  const isEmbedReady = isVector && embedState.status === "ready";
  const isEmbedLoading = isVector && embedState.status === "loading";
  const isConfigured = isVector ? true : isWebGPU ? isModelReady : hasKey;

  const stats = liveStats ?? metadata?.stats ?? null;
  const preset = PROVIDER_PRESETS[llmConfig.provider];

  const handleProviderChange = (provider: LLMProvider) => {
    const nextPreset = PROVIDER_PRESETS[provider];
    onLLMConfigChange({
      ...llmConfig,
      provider,
      model: nextPreset.defaultModel,
      baseUrl: nextPreset.defaultBaseUrl,
    });
    if (provider === "webgpu") {
      onCheckWebGPU();
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onLoadLocalFile(file);
    }
    e.target.value = "";
  };

  const pct =
    webgpuState.progress?.progress != null
      ? Math.round(webgpuState.progress.progress)
      : null;

  const embedPct =
    embedState.progress?.progress != null
      ? Math.round(embedState.progress.progress)
      : null;

  const triggerLabel = isVector
    ? isEmbedLoading
      ? embedPct != null
        ? `Loading Vector ${embedPct}%`
        : "Loading Vector..."
      : isEmbedReady
        ? "Vector Ready"
        : "Vector Engine"
    : isWebGPU
      ? isModelLoading
        ? pct != null
          ? `Loading ${pct}%`
          : "Loading WebGPU..."
        : isModelReady
          ? "WebGPU Ready"
          : "In-Browser AI"
      : hasKey
        ? preset.label
        : "AI Model / Key";

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs">
            <Database className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight truncate sm:text-base">
                EMO-BON Rete Explorer
              </h1>
              {metadata && (
                <Badge
                  variant={metadata.mode === "remote" ? "accent" : "secondary"}
                  className="hidden sm:inline-flex text-[11px]"
                >
                  {metadata.sourceName} ·{" "}
                  {metadata.mode === "remote" ? "HTTP Range" : "In-Memory"}
                </Badge>
              )}
              {metadata?.mode === "memory" && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={onResetToEmobon}
                      aria-label="Reset to hosted emobon.rete"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Reload hosted emobon.rete</TooltipContent>
                </Tooltip>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground truncate">
              {isLoadingGraph
                ? "Initializing WebAssembly .rete engine..."
                : metadata
                  ? `${metadata.info.quads.toLocaleString()} triples · ${metadata.info.terms.toLocaleString()} terms · client-side SPARQL + A2UI`
                  : "Serverless RDF Explorer"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stats && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="hidden md:flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs">
                  <Activity className="h-3.5 w-3.5 text-primary" />
                  <span className="font-mono font-medium">
                    {stats.requests} reqs
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <span className="font-mono text-muted-foreground">
                    {formatBytes(stats.bytes)} / {formatBytes(stats.fileLength)}
                  </span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                Cumulative HTTP Range reads fetched on demand by rete-graph
                {lastDelta
                  ? ` (last query: +${lastDelta.requests} reqs, +${formatBytes(lastDelta.bytes)})`
                  : ""}
                .
              </TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <label className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs cursor-pointer">
                <Switch
                  checked={unionDefault}
                  onCheckedChange={onUnionDefaultChange}
                />
                <span>All graphs</span>
              </label>
            </TooltipTrigger>
            <TooltipContent>
              Union default graph mode: query patterns outside GRAPH match both
              the default graph and all named graphs.
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <label className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs cursor-pointer">
                <Switch checked={reason} onCheckedChange={onReasonChange} />
                <span>Reason</span>
              </label>
            </TooltipTrigger>
            <TooltipContent>
              Enable OWL 2 QL query-rewriting entailment (rdfs:subClassOf).
            </TooltipContent>
          </Tooltip>

          <Button
            variant="outline"
            size="sm"
            onClick={onOpenCard}
            disabled={!metadata}
          >
            <Info className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Dataset Card</span>
          </Button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".rete"
            className="hidden"
            onChange={handleFileChange}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUp className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Load .rete</span>
          </Button>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant={isConfigured ? "secondary" : "default"}
                size="sm"
                className="gap-1.5"
              >
                {isVector ? (
                  isEmbedLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )
                ) : isWebGPU ? (
                  isModelLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Cpu className="h-3.5 w-3.5" />
                  )
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                <span>{triggerLabel}</span>
                {isConfigured && (
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-96 space-y-3" align="end">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold">
                    {isVector
                      ? "Local Vector Semantic Engine"
                      : isWebGPU
                        ? "In-Browser WebGPU LLM"
                        : "AI Provider & Key"}
                  </h4>
                  <Badge variant="accent" className="text-[10px]">
                    <ShieldCheck className="h-3 w-3" />
                    {isVector
                      ? "100% Local · ~23 MB WASM"
                      : isWebGPU
                        ? "100% Local · WebGPU"
                        : "RAM only"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {isVector
                    ? "Runs ~23 MB MiniLM embeddings directly in CPU WebAssembly — zero WebGPU crashes, zero OOM, and zero API keys."
                    : isWebGPU
                      ? "Runs ONNX models directly in your browser via WebGPU. Weights download once from Hugging Face Hub and are cached — nothing is sent to a server."
                      : "Keys stay strictly in React memory state—never saved to localStorage, sessionStorage, cookies, or URLs."}
                </p>
              </div>

              <Separator />

              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Mode / Provider</label>
                  <Select
                    value={llmConfig.provider}
                    onValueChange={(v) =>
                      handleProviderChange(v as LLMProvider)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.values(PROVIDER_PRESETS).map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    {preset.note}
                  </p>
                </div>

                {isVector ? (
                  <>
                    {(() => {
                      const activeEmbedPreset = getEmbedModelPreset(llmConfig.model);
                      return (
                        <>
                          <div className="space-y-1">
                            <label className="text-xs font-medium">
                              Embedding Model
                            </label>
                            <Select
                              value={activeEmbedPreset.id}
                              onValueChange={(v) =>
                                onLLMConfigChange({
                                  ...llmConfig,
                                  model: v,
                                })
                              }
                            >
                              <SelectTrigger className="text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {EMBED_MODEL_PRESETS.map((m) => (
                                  <SelectItem key={m.id} value={m.id}>
                                    {m.label} ({m.sizeHint})
                                    {m.recommended ? " · Recommended" : ""}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-xs space-y-1">
                            <div className="font-medium">
                              How Dynamic Class-First Grounding works:
                            </div>
                            <ol className="list-decimal pl-4 space-y-0.5 text-[11px] text-muted-foreground">
                              <li>
                                Builds dynamic class cards, aliases &amp; multi-hop paths
                                from the active <code>.rete</code> schema.
                              </li>
                              <li>
                                Grounds endgoal &amp; intermediary classes, then scopes
                                predicates &amp; vocabulary via cosine similarity.
                              </li>
                              <li>
                                Synthesizes &amp; executes verified SPARQL on{" "}
                                <code>rete-graph</code> (100% in-browser, zero key).
                              </li>
                            </ol>
                          </div>

                          {isEmbedLoading && (
                            <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-2.5">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="truncate font-mono text-muted-foreground">
                                  {embedState.progress?.file ||
                                    embedState.progress?.status ||
                                    `Loading ${activeEmbedPreset.label}...`}
                                </span>
                                <span className="shrink-0 font-mono font-medium">
                                  {embedPct != null ? `${embedPct}%` : "..."}
                                </span>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                                <div
                                  className="h-full rounded-full bg-primary transition-all duration-200"
                                  style={{ width: `${embedPct ?? 20}%` }}
                                />
                              </div>
                            </div>
                          )}

                          {isEmbedReady && (
                            <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
                              <span className="truncate font-medium">
                                Ready: {embedState.modelId} ({embedState.dims ?? 384}d
                                {embedState.indexedDocs > 0
                                  ? ` · ${embedState.indexedDocs} graph vectors`
                                  : ""}
                                )
                              </span>
                            </div>
                          )}

                          {embedState.status === "fallback" && (
                            <Alert variant="warning">
                              <AlertTriangle className="h-4 w-4" />
                              <AlertDescription>
                                Running instant IDF lexical/subword cosine vectors
                                {embedState.error ? ` (${embedState.error})` : ""}.
                              </AlertDescription>
                            </Alert>
                          )}

                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              className="flex-1"
                              disabled={isEmbedLoading}
                              onClick={onLoadEmbed}
                            >
                              {isEmbedLoading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                              {isEmbedReady && embedState.modelId === activeEmbedPreset.id
                                ? `${activeEmbedPreset.label} Ready`
                                : isEmbedLoading
                                  ? `Downloading ${activeEmbedPreset.label} (${activeEmbedPreset.sizeHint})...`
                                  : `Preload ${activeEmbedPreset.label} (${activeEmbedPreset.sizeHint})`}
                            </Button>

                            {isEmbedReady && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={onUnloadEmbed}
                                title="Unload embedding model from memory"
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            )}
                          </div>
                        </>
                      );
                    })()}
                  </>
                ) : isWebGPU ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">
                        Quick-Pick ONNX Model
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {WEBGPU_MODEL_PRESETS.map((m) => (
                          <Button
                            key={m.id}
                            type="button"
                            size="sm"
                            variant={
                              llmConfig.model === m.id ? "default" : "outline"
                            }
                            className="h-7 text-[11px]"
                            onClick={() =>
                              onLLMConfigChange({ ...llmConfig, model: m.id })
                            }
                          >
                            {m.label} ({m.sizeHint})
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2 space-y-1">
                        <label className="text-xs font-medium">
                          Hugging Face Model ID
                        </label>
                        <Input
                          value={llmConfig.model}
                          onChange={(e) =>
                            onLLMConfigChange({
                              ...llmConfig,
                              model: e.target.value,
                            })
                          }
                          placeholder={preset.defaultModel}
                          className="text-xs font-mono"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Dtype</label>
                        <Select
                          value={llmConfig.webgpuDtype}
                          onValueChange={(v) =>
                            onLLMConfigChange({
                              ...llmConfig,
                              webgpuDtype: v as WebGPUDtype,
                            })
                          }
                        >
                          <SelectTrigger className="text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="auto">Auto</SelectItem>
                            <SelectItem value="q4f16">q4f16</SelectItem>
                            <SelectItem value="q4">q4</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">
                        SPARQL Strategy
                      </label>
                      <Select
                        value={llmConfig.webgpuQueryMode}
                        onValueChange={(v) =>
                          onLLMConfigChange({
                            ...llmConfig,
                            webgpuQueryMode: v as WebGPUQueryMode,
                          })
                        }
                      >
                        <SelectTrigger className="text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="graphrag">
                            GraphRAG Tool Discovery (Generic — any .rete)
                          </SelectItem>
                          <SelectItem value="guided">
                            Guided EMO-BON Templates (Fastest on 1B–1.5B)
                          </SelectItem>
                          <SelectItem value="agent">
                            Agentic ReAct Tool Loop (Experimental on 1.5B)
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {webgpuState.capabilities &&
                      !webgpuState.capabilities.available && (
                        <Alert variant="warning">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>
                            {webgpuState.capabilities.reason}
                          </AlertDescription>
                        </Alert>
                      )}

                    {webgpuState.error &&
                      webgpuState.capabilities?.available !== false && (
                        <Alert variant="destructive">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>{webgpuState.error}</AlertDescription>
                        </Alert>
                      )}

                    {isModelLoading && (
                      <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-2.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="truncate font-mono text-muted-foreground">
                            {webgpuState.progress?.file ||
                              webgpuState.progress?.status ||
                              "Loading weights..."}
                          </span>
                          <span className="shrink-0 font-mono font-medium">
                            {pct != null ? `${pct}%` : "..."}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                          <div
                            className="h-full rounded-full bg-primary transition-all duration-200"
                            style={{ width: `${pct ?? 15}%` }}
                          />
                        </div>
                        {webgpuState.progress?.loaded != null &&
                          webgpuState.progress?.total != null && (
                            <div className="text-[10px] text-muted-foreground text-right font-mono">
                              {formatBytes(webgpuState.progress.loaded)} /{" "}
                              {formatBytes(webgpuState.progress.total)}
                            </div>
                          )}
                      </div>
                    )}

                    {isModelReady && (
                      <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
                        <span className="truncate font-medium">
                          Loaded: {webgpuState.modelId} ({webgpuState.dtype})
                        </span>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="flex-1"
                        disabled={
                          isModelLoading ||
                          webgpuState.capabilities?.available === false
                        }
                        onClick={onLoadWebGPU}
                      >
                        {isModelLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {isModelReady
                          ? webgpuState.modelId === llmConfig.model
                            ? "Model Loaded in Memory"
                            : "Switch Model"
                          : isModelLoading
                            ? "Downloading & Compiling..."
                            : "Load Model into Memory"}
                      </Button>

                      {isModelReady && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={onUnloadWebGPU}
                          title="Unload model from GPU/RAM"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Model</label>
                      <Input
                        value={llmConfig.model}
                        onChange={(e) =>
                          onLLMConfigChange({
                            ...llmConfig,
                            model: e.target.value,
                          })
                        }
                        placeholder={preset.defaultModel}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>

                    {llmConfig.provider === "custom" && (
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          OpenAI-Compatible Base URL
                        </label>
                        <Input
                          value={llmConfig.baseUrl}
                          onChange={(e) =>
                            onLLMConfigChange({
                              ...llmConfig,
                              baseUrl: e.target.value,
                            })
                          }
                          placeholder="http://localhost:11434/v1"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                    )}

                    <div className="space-y-1">
                      <label className="text-xs font-medium">API Key</label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type={showKey ? "text" : "password"}
                          name="transient-llm-key"
                          value={llmConfig.apiKey}
                          onChange={(e) =>
                            onLLMConfigChange({
                              ...llmConfig,
                              apiKey: e.target.value,
                            })
                          }
                          placeholder={preset.keyPlaceholder}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          onClick={() => setShowKey((s) => !s)}
                          aria-label={showKey ? "Hide API key" : "Show API key"}
                        >
                          {showKey ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </Button>
                      </div>
                    </div>

                    {hasKey && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="w-full text-destructive hover:text-destructive"
                        onClick={() =>
                          onLLMConfigChange({ ...llmConfig, apiKey: "" })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Clear key from memory
                      </Button>
                    )}
                  </>
                )}
              </div>
            </PopoverContent>
          </Popover>

          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleDarkMode}
            aria-label="Toggle color theme"
          >
            {darkMode ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>
    </header>
  );
}
