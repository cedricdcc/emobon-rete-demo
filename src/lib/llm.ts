import { DEFAULT_EMBED_MODEL } from "./embedClient";
import {
  getWebGPUClient,
  type GenerationMetrics,
  type TokenStreamEvent,
  type WebGPUDtype,
} from "./webgpuClient";

export type LLMProvider =
  | "vector"
  | "webgpu"
  | "openrouter"
  | "openai"
  | "anthropic"
  | "gemini"
  | "custom";

export type WebGPUQueryMode = "guided" | "graphrag" | "agent";

export interface LLMConfig {
  provider: LLMProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
  webgpuDtype: WebGPUDtype;
  webgpuQueryMode: WebGPUQueryMode;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ProviderPreset {
  id: LLMProvider;
  label: string;
  defaultModel: string;
  defaultBaseUrl: string;
  keyPlaceholder: string;
  note: string;
}

export interface WebGPUModelPreset {
  id: string;
  label: string;
  sizeHint: string;
  recommended?: boolean;
}

export const WEBGPU_MODEL_PRESETS: WebGPUModelPreset[] = [
  {
    id: "onnx-community/Qwen2.5-Coder-0.5B-Instruct",
    label: "Qwen 2.5 Coder 0.5B (Fast · Safe)",
    sizeHint: "~400 MB",
    recommended: true,
  },
  {
    id: "onnx-community/gemma-3-270m-it-ONNX",
    label: "Gemma 3 270M (Ultra-fast)",
    sizeHint: "~250 MB",
  },
  {
    id: "onnx-community/gemma-3-1b-it-ONNX",
    label: "Gemma 3 1B Instruct (Heavy)",
    sizeHint: "~700 MB – 1 GB",
  },
  {
    id: "onnx-community/Qwen2.5-Coder-1.5B-Instruct",
    label: "Qwen 2.5 Coder 1.5B (Heavy — may OOM in Chrome)",
    sizeHint: "~1.1 GB",
  },
];

export const PROVIDER_PRESETS: Record<LLMProvider, ProviderPreset> = {
  vector: {
    id: "vector",
    label: "Local Vector Engine (BGE-small)",
    defaultModel: DEFAULT_EMBED_MODEL,
    defaultBaseUrl: "",
    keyPlaceholder: "",
    note: "100% local ~33 MB ONNX semantic embedding engine (CPU WASM — no WebGPU crash, no API key). Builds dynamic class cards & multi-hop paths from any .rete schema and synthesizes verified SPARQL.",
  },
  webgpu: {
    id: "webgpu",
    label: "In-Browser (WebGPU)",
    defaultModel: "onnx-community/Qwen2.5-Coder-0.5B-Instruct",
    defaultBaseUrl: "",
    keyPlaceholder: "",
    note: "Runs entirely in your browser via WebGPU. Weights download once from Hugging Face Hub and are cached locally — nothing is sent to a server.",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    defaultModel: "openai/gpt-4o-mini",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
    note: "Supports browser CORS directly across OpenAI, Anthropic, Google & open models.",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-...",
    note: "Direct OpenAI Chat Completions API.",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-sonnet-4-20250514",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    keyPlaceholder: "sk-ant-...",
    note: "Uses anthropic-dangerous-direct-browser-access header for client-side calls.",
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyPlaceholder: "AIza...",
    note: "Sends key via x-goog-api-key header (never in URL).",
  },
  custom: {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    defaultModel: "llama-3.3-70b-versatile",
    defaultBaseUrl: "http://localhost:11434/v1",
    keyPlaceholder: "Optional for local servers",
    note: "Works with Ollama, LM Studio, vLLM, Groq, Together, etc.",
  },
};

export function createDefaultLLMConfig(): LLMConfig {
  const preset = PROVIDER_PRESETS.vector;
  return {
    provider: "vector",
    apiKey: "",
    model: preset.defaultModel,
    baseUrl: preset.defaultBaseUrl,
    webgpuDtype: "auto",
    webgpuQueryMode: "graphrag",
  };
}

export interface LLMCallResult {
  text: string;
  elapsedMs: number;
  metrics?: GenerationMetrics;
}

async function readApiError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (res.status === 401 || res.status === 403) {
    return `Authentication failed (${res.status}). Check your API key and provider selection.`;
  }
  if (res.status === 429) {
    return `Rate limit exceeded (429). Please wait a moment and retry.`;
  }
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string };
    if (typeof parsed.error === "string") return `${res.status}: ${parsed.error}`;
    if (parsed.error?.message) return `${res.status}: ${parsed.error.message}`;
  } catch {
    // ignore parse failure
  }
  return `LLM request failed (${res.status} ${res.statusText})${text ? `: ${text.slice(0, 220)}` : ""}`;
}

export async function callLLMWithMeta(
  config: LLMConfig,
  messages: ChatMessage[],
  opts: {
    temperature?: number;
    maxTokens?: number;
    onToken?: (ev: TokenStreamEvent) => void;
  } = {},
): Promise<LLMCallResult> {
  const t0 = performance.now();

  if (config.provider === "vector") {
    throw new Error(
      "Local Vector Engine synthesizes SPARQL directly without a generative LLM.",
    );
  }

  if (config.provider === "webgpu") {
    const client = getWebGPUClient();
    const modelId = config.model.trim() || PROVIDER_PRESETS.webgpu.defaultModel;
    await client.ensureLoaded(modelId, config.webgpuDtype);
    const res = await client.generate(messages, {
      maxNewTokens: opts.maxTokens ?? 512,
      temperature: opts.temperature ?? 0,
      onToken: opts.onToken,
    });
    return {
      text: res.text,
      elapsedMs: Math.round(performance.now() - t0),
      metrics: res.metrics,
    };
  }

  const key = config.apiKey.trim();
  if (!key && config.provider !== "custom") {
    throw new Error("Please enter an API key in the AI Model / Key menu first.");
  }

  const temperature = opts.temperature ?? 0.1;
  const maxTokens = opts.maxTokens ?? 2200;

  if (config.provider === "anthropic") {
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const nonSystem = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const base = (
      config.baseUrl || PROVIDER_PRESETS.anthropic.defaultBaseUrl
    ).replace(/\/+$/, "");
    const res = await fetch(`${base}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: config.model || PROVIDER_PRESETS.anthropic.defaultModel,
        max_tokens: maxTokens,
        temperature,
        ...(systemText ? { system: systemText } : {}),
        messages: nonSystem,
      }),
    });
    if (!res.ok) throw new Error(await readApiError(res));
    const data = (await res.json()) as {
      content?: { type: string; text?: string }[];
    };
    const text = (data.content ?? [])
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text)
      .join("\n");
    if (!text) throw new Error("Anthropic returned an empty response.");
    return { text, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (config.provider === "gemini") {
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));
    const base = (
      config.baseUrl || PROVIDER_PRESETS.gemini.defaultBaseUrl
    ).replace(/\/+$/, "");
    const model = encodeURIComponent(
      config.model || PROVIDER_PRESETS.gemini.defaultModel,
    );
    const res = await fetch(`${base}/models/${model}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        ...(systemText
          ? { systemInstruction: { parts: [{ text: systemText }] } }
          : {}),
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
        },
      }),
    });
    if (!res.ok) throw new Error(await readApiError(res));
    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("\n")
      .trim();
    if (!text) throw new Error("Gemini returned an empty response.");
    return { text, elapsedMs: Math.round(performance.now() - t0) };
  }

  // OpenAI-compatible (OpenRouter, OpenAI, Custom)
  const base = (
    config.baseUrl || PROVIDER_PRESETS[config.provider].defaultBaseUrl
  ).replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (key) {
    headers["Authorization"] = `Bearer ${key}`;
  }
  if (config.provider === "openrouter") {
    headers["HTTP-Referer"] = window.location.origin;
    headers["X-Title"] = "EMO-BON Rete Explorer";
  }

  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model || PROVIDER_PRESETS[config.provider].defaultModel,
      temperature,
      max_tokens: maxTokens,
      messages,
    }),
  });
  if (!res.ok) throw new Error(await readApiError(res));
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("LLM returned an empty response.");
  return { text, elapsedMs: Math.round(performance.now() - t0) };
}

export async function callLLM(
  config: LLMConfig,
  messages: ChatMessage[],
  opts: {
    temperature?: number;
    maxTokens?: number;
    onToken?: (ev: TokenStreamEvent) => void;
  } = {},
): Promise<string> {
  const res = await callLLMWithMeta(config, messages, opts);
  return res.text;
}
