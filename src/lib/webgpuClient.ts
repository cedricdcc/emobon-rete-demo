export type WebGPUDtype = "auto" | "q4f16" | "q4";

export type WebGPUStatus = "idle" | "checking" | "loading" | "ready" | "error";

export interface WebGPUProgress {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface WebGPUCapabilities {
  available: boolean;
  fp16: boolean;
  reason?: string;
}

export interface GenerationMetrics {
  tokenCount: number;
  elapsedMs: number;
  ttftMs: number | null;
  tokensPerSec: number | null;
  truncated?: boolean;
}

export interface TokenStreamEvent {
  chunk: string;
  accumulated: string;
  metrics: GenerationMetrics;
}

export interface WebGPUModelState {
  status: WebGPUStatus;
  modelId: string | null;
  dtype: "q4f16" | "q4" | null;
  capabilities: WebGPUCapabilities | null;
  progress: WebGPUProgress | null;
  error: string | null;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onToken?: (ev: TokenStreamEvent) => void;
  accumulated: string;
}

type StateListener = (state: WebGPUModelState) => void;

export class WebGPULLMClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private listeners = new Set<StateListener>();
  private loadPromise: Promise<{ modelId: string; dtype: "q4f16" | "q4" }> | null =
    null;
  private lastLoadRequest: {
    modelId: string;
    dtype: WebGPUDtype;
    device: "webgpu" | "wasm";
  } | null = null;

  private state: WebGPUModelState = {
    status: "idle",
    modelId: null,
    dtype: null,
    capabilities: null,
    progress: null,
    error: null,
  };

  getState(): WebGPUModelState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<WebGPUModelState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private resetPoisonedWorker(reason: string): void {
    try {
      this.worker?.terminate();
    } catch {
      // ignore termination failure
    }
    this.worker = null;
    for (const [, entry] of this.pending) {
      entry.reject(new Error(reason));
    }
    this.pending.clear();
    this.setState({
      status: "error",
      modelId: null,
      dtype: null,
      progress: null,
      error: reason,
    });
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL("../workers/webgpu-llm.worker.ts", import.meta.url),
        { type: "module" },
      );

      this.worker.onmessage = (
        event: MessageEvent<
          | { type: "progress"; payload: WebGPUProgress }
          | {
              type: "token";
              payload: {
                id: number;
                chunk: string;
                tokenCount: number;
                elapsedMs: number;
                ttftMs: number | null;
                tokensPerSec: number | null;
                truncated?: boolean;
              };
            }
          | { id: number; ok: true; result: unknown }
          | { id: number; ok: false; error: string; isWasmTrap?: boolean }
        >,
      ) => {
        const msg = event.data;
        if ("type" in msg && msg.type === "progress") {
          this.setState({ progress: msg.payload });
          return;
        }
        if ("type" in msg && msg.type === "token") {
          const entry = this.pending.get(msg.payload.id);
          if (entry) {
            entry.accumulated += msg.payload.chunk;
            entry.onToken?.({
              chunk: msg.payload.chunk,
              accumulated: entry.accumulated,
              metrics: {
                tokenCount: msg.payload.tokenCount,
                elapsedMs: msg.payload.elapsedMs,
                ttftMs: msg.payload.ttftMs,
                tokensPerSec: msg.payload.tokensPerSec,
                truncated: msg.payload.truncated,
              },
            });
          }
          return;
        }
        if ("id" in msg) {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            const isTrap =
              Boolean(msg.isWasmTrap) ||
              /table index is out of bounds|memory access out of bounds|unreachable|call_indirect/i.test(
                msg.error,
              );
            if (isTrap) {
              const resetMsg = `${msg.error} — WebGPU worker was reset; click Load/Ask to retry cleanly.`;
              entry.reject(new Error(resetMsg));
              this.resetPoisonedWorker(resetMsg);
            } else {
              entry.reject(new Error(msg.error));
            }
          }
        }
      };

      this.worker.onerror = (event) => {
        const errMsg = event.message || "WebGPU LLM Worker crashed";
        this.resetPoisonedWorker(errMsg);
      };
    }
    return this.worker;
  }

  private call<T>(
    type: string,
    payload?: unknown,
    onToken?: (ev: TokenStreamEvent) => void,
  ): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onToken,
        accumulated: "",
      });
      worker.postMessage({ id, type, payload });
    });
  }

  async checkWebGPU(): Promise<WebGPUCapabilities> {
    if (this.state.capabilities) return this.state.capabilities;
    this.setState({ status: "checking", error: null });
    try {
      const caps = await this.call<WebGPUCapabilities>("checkWebGPU");
      this.setState({
        status: this.state.modelId ? "ready" : "idle",
        capabilities: caps,
        error: caps.available ? null : (caps.reason ?? "WebGPU unavailable"),
      });
      return caps;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const caps = { available: false, fp16: false, reason: message };
      this.setState({ status: "error", capabilities: caps, error: message });
      return caps;
    }
  }

  async ensureLoaded(
    modelId: string,
    dtype: WebGPUDtype = "auto",
    device: "webgpu" | "wasm" = "webgpu",
  ): Promise<{ modelId: string; dtype: "q4f16" | "q4" }> {
    const matchesCurrent =
      this.state.status === "ready" &&
      this.state.modelId === modelId &&
      (this.lastLoadRequest?.device ?? "webgpu") === device &&
      (dtype === "auto" || this.state.dtype === dtype);
    if (matchesCurrent) {
      return { modelId: this.state.modelId!, dtype: this.state.dtype! };
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.lastLoadRequest = { modelId, dtype, device };
    this.setState({
      status: "loading",
      error: null,
      progress: { status: "initializing" },
    });

    this.loadPromise = this.call<{
      modelId: string;
      dtype: "q4f16" | "q4";
      device?: "webgpu" | "wasm";
    }>("load", { modelId, dtype, device })
      .then((res) => {
        this.setState({
          status: "ready",
          modelId: res.modelId,
          dtype: res.dtype,
          progress: null,
          error: null,
        });
        return res;
      })
      .catch((err) => {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const message = /bad_alloc|ERROR_CODE:\s*6|out of memory/i.test(rawMsg)
          ? `${rawMsg} — Insufficient GPU/WASM memory to load "${modelId}". Switch to "Local Vector Engine (23 MB MiniLM)", pick a smaller model (e.g. Gemma 3 270M), or use a Cloud API key.`
          : rawMsg;
        this.setState({
          status: "error",
          modelId: null,
          dtype: null,
          progress: null,
          error: message,
        });
        throw new Error(message);
      })
      .finally(() => {
        this.loadPromise = null;
      });

    return this.loadPromise;
  }

  private isTrapError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /table index is out of bounds|memory access out of bounds|unreachable|call_indirect/i.test(
      msg,
    );
  }

  async generate(
    messages: { role: string; content: string }[],
    opts: {
      maxNewTokens?: number;
      temperature?: number;
      onToken?: (ev: TokenStreamEvent) => void;
    } = {},
  ): Promise<{ text: string; metrics: GenerationMetrics }> {
    const payload = {
      messages,
      maxNewTokens: opts.maxNewTokens,
      temperature: opts.temperature,
    };
    try {
      return await this.call<{ text: string; metrics: GenerationMetrics }>(
        "generate",
        payload,
        opts.onToken,
      );
    } catch (err) {
      if (this.isTrapError(err) && this.lastLoadRequest?.device === "webgpu") {
        const modelId = this.lastLoadRequest.modelId;
        const isTinyModel = /270m|135m|360m/i.test(modelId);
        if (isTinyModel) {
          // Only tiny models (~<300 MB) fit safely inside 32-bit CPU WASM memory
          await this.ensureLoaded(modelId, "q4", "wasm");
          return await this.call<{ text: string; metrics: GenerationMetrics }>(
            "generate",
            payload,
            opts.onToken,
          );
        }
        throw new Error(
          `WebGPU shader/WASM trap while running ${modelId}. Switch to "Local Vector Engine (23 MB MiniLM)" (no GPU crash), pick a smaller model (e.g. Gemma 270M), or use a Cloud API key.`,
        );
      }
      throw err;
    }
  }

  async unload(): Promise<void> {
    if (!this.worker) return;
    await this.call("unload");
    this.setState({
      status: "idle",
      modelId: null,
      dtype: null,
      progress: null,
      error: null,
    });
  }

  terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.loadPromise = null;
    this.setState({
      status: "idle",
      modelId: null,
      dtype: null,
      progress: null,
      error: null,
    });
  }
}

let singletonClient: WebGPULLMClient | null = null;

export function getWebGPUClient(): WebGPULLMClient {
  if (!singletonClient) {
    singletonClient = new WebGPULLMClient();
  }
  return singletonClient;
}
