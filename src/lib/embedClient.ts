export const DEFAULT_EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";

export type EmbedStatus = "idle" | "loading" | "ready" | "fallback" | "error";

export interface EmbedProgress {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface EmbedModelState {
  status: EmbedStatus;
  modelId: string;
  dims: number | null;
  indexedDocs: number;
  progress: EmbedProgress | null;
  error: string | null;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

type StateListener = (state: EmbedModelState) => void;

export class EmbedWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private listeners = new Set<StateListener>();
  private loadPromise: Promise<boolean> | null = null;
  private vectorCache = new Map<string, Float32Array>();

  private state: EmbedModelState = {
    status: "idle",
    modelId: DEFAULT_EMBED_MODEL,
    dims: null,
    indexedDocs: 0,
    progress: null,
    error: null,
  };

  getState(): EmbedModelState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<EmbedModelState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setIndexedDocs(count: number): void {
    if (this.state.indexedDocs !== count) {
      this.setState({ indexedDocs: count });
    }
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL("../workers/embed.worker.ts", import.meta.url),
        { type: "module" },
      );

      this.worker.onmessage = (
        event: MessageEvent<
          | { type: "progress"; payload: EmbedProgress }
          | { id: number; ok: true; result: unknown }
          | { id: number; ok: false; error: string }
        >,
      ) => {
        const msg = event.data;
        if ("type" in msg && msg.type === "progress") {
          this.setState({ progress: msg.payload });
          return;
        }
        if ("id" in msg) {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            entry.reject(new Error(msg.error));
          }
        }
      };

      this.worker.onerror = (event) => {
        const msg = event.message || "Embedding worker crashed";
        for (const [, entry] of this.pending) {
          entry.reject(new Error(msg));
        }
        this.pending.clear();
        this.worker = null;
        this.setState({
          status: "fallback",
          progress: null,
          error: msg,
        });
      };
    }
    return this.worker;
  }

  private call<T>(type: string, payload?: unknown): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      worker.postMessage({ id, type, payload });
    });
  }

  async ensureLoaded(modelId: string = DEFAULT_EMBED_MODEL): Promise<boolean> {
    if (typeof Worker === "undefined") {
      this.setState({ status: "fallback", error: null });
      return false;
    }
    if (this.state.status === "ready" && this.state.modelId === modelId) {
      return true;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    if (this.state.modelId !== modelId) {
      this.vectorCache.clear();
    }

    this.setState({
      status: "loading",
      modelId,
      error: null,
      progress: { status: "Loading 23 MB MiniLM encoder..." },
    });

    this.loadPromise = this.call<{ modelId: string; dims: number }>("load", {
      modelId,
    })
      .then((res) => {
        this.setState({
          status: "ready",
          modelId: res.modelId,
          dims: res.dims,
          progress: null,
          error: null,
        });
        return true;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.setState({
          status: "fallback",
          progress: null,
          error: msg,
        });
        return false;
      })
      .finally(() => {
        this.loadPromise = null;
      });

    return this.loadPromise;
  }

  async embedTexts(
    texts: string[],
    modelId: string = DEFAULT_EMBED_MODEL,
  ): Promise<Float32Array[] | null> {
    if (texts.length === 0) return [];
    const ok = await this.ensureLoaded(modelId);
    if (!ok) return null;

    const missing: { idx: number; text: string }[] = [];
    const result: (Float32Array | null)[] = texts.map((text, idx) => {
      const cached = this.vectorCache.get(text);
      if (cached) return cached;
      missing.push({ idx, text });
      return null;
    });

    if (missing.length > 0) {
      try {
        const res = await this.call<{ vectors: number[][]; dims: number }>(
          "embed",
          {
            texts: missing.map((m) => m.text),
            modelId,
          },
        );
        if (this.vectorCache.size > 2000) {
          this.vectorCache.clear();
        }
        missing.forEach((m, i) => {
          const vec = new Float32Array(res.vectors[i] ?? []);
          this.vectorCache.set(m.text, vec);
          result[m.idx] = vec;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.setState({ status: "fallback", error: msg });
        return null;
      }
    }

    return result.map((v) => v ?? new Float32Array(this.state.dims ?? 384));
  }

  async unload(): Promise<void> {
    this.vectorCache.clear();
    if (!this.worker) return;
    try {
      await this.call("unload");
    } catch {
      // ignore unload failure
    }
    this.setState({
      status: "idle",
      dims: null,
      progress: null,
      error: null,
    });
  }

  terminate(): void {
    this.vectorCache.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.loadPromise = null;
    this.setState({
      status: "idle",
      dims: null,
      progress: null,
      error: null,
    });
  }
}

let singletonClient: EmbedWorkerClient | null = null;

export function getEmbedClient(): EmbedWorkerClient {
  if (!singletonClient) {
    singletonClient = new EmbedWorkerClient();
  }
  return singletonClient;
}
