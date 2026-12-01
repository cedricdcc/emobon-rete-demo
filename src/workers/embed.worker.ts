import {
  env,
  pipeline,
  type FeatureExtractionPipeline,
} from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const onnxBackend = (env.backends as Record<string, unknown> | undefined)
  ?.onnx as { wasm?: { numThreads?: number; proxy?: boolean } } | undefined;
if (onnxBackend?.wasm) {
  onnxBackend.wasm.numThreads = 1;
  onnxBackend.wasm.proxy = false;
}

const DEFAULT_EMBED_MODEL = "Xenova/bge-small-en-v1.5";

type WorkerRequest =
  | { id: number; type: "load"; payload?: { modelId?: string } }
  | {
      id: number;
      type: "embed";
      payload: { texts: string[]; modelId?: string };
    }
  | { id: number; type: "unload" };

let extractor: FeatureExtractionPipeline | null = null;
let loadedModelId: string | null = null;
let loadedDims = 384;

async function unloadModel(): Promise<void> {
  if (extractor) {
    try {
      await extractor.dispose();
    } catch {
      // ignore disposal errors
    }
  }
  extractor = null;
  loadedModelId = null;
}

async function ensureExtractor(modelId: string): Promise<FeatureExtractionPipeline> {
  if (extractor && loadedModelId === modelId) {
    return extractor;
  }
  await unloadModel();

  const createPipeline = pipeline as unknown as (
    task: string,
    model: string,
    options: Record<string, unknown>,
  ) => Promise<FeatureExtractionPipeline>;

  extractor = await createPipeline("feature-extraction", modelId, {
    device: "wasm",
    dtype: "q8",
    progress_callback: (info: Record<string, unknown>) => {
      self.postMessage({
        type: "progress",
        payload: {
          status: String(info.status ?? "loading"),
          file: typeof info.file === "string" ? info.file : undefined,
          progress:
            typeof info.progress === "number" ? info.progress : undefined,
          loaded: typeof info.loaded === "number" ? info.loaded : undefined,
          total: typeof info.total === "number" ? info.total : undefined,
        },
      });
    },
  });

  loadedModelId = modelId;
  return extractor;
}

async function runEmbedBatch(
  pipe: FeatureExtractionPipeline,
  texts: string[],
): Promise<{ vectors: number[][]; dims: number }> {
  const vectors: number[][] = [];
  let dims = loadedDims;
  const chunkSize = 24;

  const callPipe = pipe as unknown as (
    inputs: string[],
    opts: { pooling: "mean"; normalize: boolean },
  ) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

  for (let i = 0; i < texts.length; i += chunkSize) {
    const chunk = texts.slice(i, i + chunkSize);
    if (chunk.length === 0) continue;
    const out = await callPipe(chunk, { pooling: "mean", normalize: true });
    dims = out.dims[out.dims.length - 1] || loadedDims;
    loadedDims = dims;
    const flat = out.data;
    for (let row = 0; row < chunk.length; row++) {
      const start = row * dims;
      const vec: number[] = new Array(dims);
      for (let d = 0; d < dims; d++) {
        vec[d] = Number(flat[start + d] ?? 0);
      }
      vectors.push(vec);
    }
  }

  return { vectors, dims };
}

async function handleMessage(msg: WorkerRequest): Promise<void> {
  try {
    switch (msg.type) {
      case "load": {
        const modelId = msg.payload?.modelId?.trim() || DEFAULT_EMBED_MODEL;
        const pipe = await ensureExtractor(modelId);
        // Quick warmup check for dimensionality
        const warmup = await runEmbedBatch(pipe, ["rdf graph schema"]);
        self.postMessage({
          id: msg.id,
          ok: true,
          result: { modelId, dims: warmup.dims },
        });
        break;
      }

      case "embed": {
        const modelId = msg.payload.modelId?.trim() || DEFAULT_EMBED_MODEL;
        const pipe = await ensureExtractor(modelId);
        const res = await runEmbedBatch(pipe, msg.payload.texts);
        self.postMessage({
          id: msg.id,
          ok: true,
          result: res,
        });
        break;
      }

      case "unload": {
        await unloadModel();
        self.postMessage({ id: msg.id, ok: true, result: true });
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({
      id: msg.id,
      ok: false,
      error: `[MiniLM Embed ${msg.type}] ${message}`,
    });
  }
}

let workQueue: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  workQueue = workQueue.then(() => handleMessage(event.data));
};
