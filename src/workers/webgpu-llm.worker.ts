import {
  env,
  InterruptableStoppingCriteria,
  pipeline,
  TextStreamer,
  type TextGenerationPipeline,
} from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const onnxBackend = (env.backends as Record<string, unknown> | undefined)
  ?.onnx as { wasm?: { numThreads?: number; proxy?: boolean } } | undefined;
if (onnxBackend?.wasm) {
  onnxBackend.wasm.numThreads = 1;
  onnxBackend.wasm.proxy = false;
}

export type WebGPUDtype = "auto" | "q4f16" | "q4";

interface GPUAdapterLike {
  features?: { has(name: string): boolean };
}

interface NavigatorWithGPU {
  gpu?: {
    requestAdapter(): Promise<GPUAdapterLike | null>;
  };
}

type WorkerRequest =
  | { id: number; type: "checkWebGPU" }
  | {
      id: number;
      type: "load";
      payload: {
        modelId: string;
        dtype: WebGPUDtype;
        device?: "webgpu" | "wasm";
      };
    }
  | {
      id: number;
      type: "generate";
      payload: {
        messages: { role: string; content: string }[];
        maxNewTokens?: number;
        temperature?: number;
      };
    }
  | { id: number; type: "unload" };

let generator: TextGenerationPipeline | null = null;
let loadedModelId: string | null = null;
let loadedDtype: "q4f16" | "q4" | null = null;
let loadedDevice: "webgpu" | "wasm" | null = null;

async function detectWebGPU(): Promise<{
  available: boolean;
  fp16: boolean;
  reason?: string;
}> {
  const nav = globalThis.navigator as unknown as NavigatorWithGPU | undefined;
  if (!nav || !nav.gpu) {
    return {
      available: false,
      fp16: false,
      reason:
        "WebGPU is not available in this browser. Try Chrome, Edge, or a WebGPU-enabled browser.",
    };
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return {
        available: false,
        fp16: false,
        reason: "No compatible WebGPU GPU adapter was found on this device.",
      };
    }
    const fp16 = Boolean(adapter.features?.has("shader-f16"));
    return { available: true, fp16 };
  } catch (err) {
    return {
      available: false,
      fp16: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

async function unloadModel(): Promise<void> {
  if (generator) {
    try {
      await generator.dispose();
    } catch {
      // ignore disposal errors
    }
  }
  generator = null;
  loadedModelId = null;
  loadedDtype = null;
  loadedDevice = null;
}

function capMessagesBudget(
  messages: { role: string; content: string }[],
  maxTotalChars = 3600,
): { role: string; content: string }[] {
  const total = messages.reduce((acc, m) => acc + m.content.length, 0);
  if (total <= maxTotalChars) return messages;

  let longestIdx = -1;
  let longestLen = 0;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].content.length > longestLen) {
      longestLen = messages[i].content.length;
      longestIdx = i;
    }
  }
  if (longestIdx < 0) return messages;

  const otherChars = total - longestLen;
  const budget = Math.max(800, maxTotalChars - otherChars);
  const content = messages[longestIdx].content;
  const qMarker = content.lastIndexOf("\nQUESTION:");
  const tail = qMarker >= 0 ? content.slice(qMarker) : "";
  const headBudget = Math.max(400, budget - tail.length - 32);
  const compact =
    tail && headBudget < content.length - tail.length
      ? `${content.slice(0, headBudget)}\n...(trimmed)...${tail}`
      : content.slice(0, budget);

  return messages.map((m, idx) =>
    idx === longestIdx ? { ...m, content: compact } : m,
  );
}

function isWasmTrapError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    (typeof WebAssembly !== "undefined" &&
      err instanceof WebAssembly.RuntimeError) ||
    /table index is out of bounds|memory access out of bounds|unreachable|call_indirect/i.test(
      msg,
    )
  );
}

async function handleMessage(msg: WorkerRequest): Promise<void> {
  try {
    switch (msg.type) {
      case "checkWebGPU": {
        const caps = await detectWebGPU();
        self.postMessage({ id: msg.id, ok: true, result: caps });
        break;
      }

      case "load": {
        const targetDevice: "webgpu" | "wasm" =
          msg.payload.device === "wasm" ? "wasm" : "webgpu";

        let resolvedDtype: "q4f16" | "q4" = "q4";
        if (targetDevice === "webgpu") {
          const caps = await detectWebGPU();
          if (!caps.available) {
            throw new Error(caps.reason || "WebGPU is unavailable.");
          }
          resolvedDtype = msg.payload.dtype === "q4f16" ? "q4f16" : "q4";
        } else {
          resolvedDtype = "q4";
        }

        if (
          generator &&
          loadedModelId === msg.payload.modelId &&
          loadedDtype === resolvedDtype &&
          loadedDevice === targetDevice
        ) {
          self.postMessage({
            id: msg.id,
            ok: true,
            result: { modelId: loadedModelId, dtype: loadedDtype, device: loadedDevice },
          });
          return;
        }

        await unloadModel();

        const createPipeline = pipeline as unknown as (
          task: string,
          model: string,
          options: Record<string, unknown>,
        ) => Promise<TextGenerationPipeline>;

        generator = await createPipeline(
          "text-generation",
          msg.payload.modelId,
          {
            device: targetDevice,
            dtype: resolvedDtype,
            progress_callback: (info: Record<string, unknown>) => {
              self.postMessage({
                type: "progress",
                payload: {
                  status: String(info.status ?? "loading"),
                  file: typeof info.file === "string" ? info.file : undefined,
                  progress:
                    typeof info.progress === "number" ? info.progress : undefined,
                  loaded:
                    typeof info.loaded === "number" ? info.loaded : undefined,
                  total:
                    typeof info.total === "number" ? info.total : undefined,
                },
              });
            },
          },
        );

        loadedModelId = msg.payload.modelId;
        loadedDtype = resolvedDtype;
        loadedDevice = targetDevice;

        self.postMessage({
          id: msg.id,
          ok: true,
          result: { modelId: loadedModelId, dtype: loadedDtype, device: loadedDevice },
        });
        break;
      }

      case "generate": {
        if (!generator) {
          throw new Error(
            "No WebGPU model is loaded yet. Load the model first.",
          );
        }
        const temp = msg.payload.temperature ?? 0;
        const doSample = temp > 0.1;
        const maxNewTokens = Math.min(msg.payload.maxNewTokens ?? 384, 512);

        // Gemma chat templates work best when system instructions are merged into the first user turn
        let inputMessages = capMessagesBudget(msg.payload.messages, 3600);
        if (loadedModelId?.toLowerCase().includes("gemma")) {
          const sysText = inputMessages
            .filter((m) => m.role === "system")
            .map((m) => m.content)
            .join("\n\n");
          const nonSys = inputMessages.filter((m) => m.role !== "system");
          if (sysText && nonSys.length > 0 && nonSys[0].role === "user") {
            inputMessages = [
              {
                role: "user",
                content: `Instructions:\n${sysText}\n\n${nonSys[0].content}`,
              },
              ...nonSys.slice(1),
            ];
          }
        }

        const t0 = performance.now();
        let firstTokenAt: number | null = null;
        let tokenCount = 0;
        let streamedText = "";
        let loopAborted = false;
        const lineCounts = new Map<string, number>();
        const stopping = new InterruptableStoppingCriteria();

        const tokenizer = (generator as unknown as { tokenizer?: unknown })
          .tokenizer;

        const streamer = tokenizer
          ? new TextStreamer(
              tokenizer as ConstructorParameters<typeof TextStreamer>[0],
              {
                skip_prompt: true,
                skip_special_tokens: true,
                token_callback_function: (tokens: bigint[]) => {
                  tokenCount += tokens.length;
                  if (firstTokenAt === null) {
                    firstTokenAt = performance.now();
                  }
                },
                callback_function: (chunk: string) => {
                  if (!chunk) return;
                  streamedText += chunk;

                  // Abort infinite repetition loops (e.g. quantized 1B models repeating a line)
                  if (chunk.includes("\n")) {
                    lineCounts.clear();
                    for (const rawLine of streamedText.split(/\r?\n/)) {
                      const norm = rawLine.trim();
                      if (norm.length >= 6 && norm !== "{" && norm !== "}") {
                        const next = (lineCounts.get(norm) ?? 0) + 1;
                        lineCounts.set(norm, next);
                        if (next >= 3) {
                          loopAborted = true;
                          stopping.interrupt();
                          break;
                        }
                      }
                    }
                  }

                  const now = performance.now();
                  const elapsedMs = Math.max(1, Math.round(now - t0));
                  const ttftMs =
                    firstTokenAt !== null
                      ? Math.round(firstTokenAt - t0)
                      : null;
                  const genSeconds =
                    firstTokenAt !== null
                      ? Math.max(0.05, (now - firstTokenAt) / 1000)
                      : elapsedMs / 1000;
                  const tokensPerSec =
                    tokenCount > 0
                      ? Math.round((tokenCount / genSeconds) * 10) / 10
                      : null;

                  self.postMessage({
                    type: "token",
                    payload: {
                      id: msg.id,
                      chunk,
                      tokenCount,
                      elapsedMs,
                      ttftMs,
                      tokensPerSec,
                      truncated: tokenCount >= maxNewTokens || loopAborted,
                    },
                  });
                },
              },
            )
          : undefined;

        const runPipe = generator as unknown as (
          input: { role: string; content: string }[],
          opts: Record<string, unknown>,
        ) => Promise<
          { generated_text: string | { role: string; content: string }[] }[]
        >;

        const output = await runPipe(inputMessages, {
          max_new_tokens: maxNewTokens,
          do_sample: doSample,
          repetition_penalty: 1.15,
          stopping_criteria: [stopping],
          ...(doSample ? { temperature: temp } : {}),
          ...(streamer ? { streamer } : {}),
        });

        const end = performance.now();
        const elapsedMs = Math.max(1, Math.round(end - t0));
        const ttftMs =
          firstTokenAt !== null ? Math.round(firstTokenAt - t0) : null;
        const genSeconds =
          firstTokenAt !== null
            ? Math.max(0.05, (end - firstTokenAt) / 1000)
            : elapsedMs / 1000;
        const tokensPerSec =
          tokenCount > 0
            ? Math.round((tokenCount / genSeconds) * 10) / 10
            : null;
        const truncated = tokenCount >= maxNewTokens || loopAborted;

        const first = output?.[0]?.generated_text;
        let fallbackText = "";
        if (Array.isArray(first)) {
          fallbackText = first[first.length - 1]?.content ?? "";
        } else if (typeof first === "string") {
          fallbackText = first;
        }

        // Prefer token-exact streamedText when available so SentencePiece
        // prompt-boundary slicing cannot clip leading characters (e.g. PREFIX).
        const text =
          streamedText.trim().length > 0 ? streamedText.trim() : fallbackText.trim();

        self.postMessage({
          id: msg.id,
          ok: true,
          result: {
            text,
            metrics: {
              tokenCount,
              elapsedMs,
              ttftMs,
              tokensPerSec,
              truncated,
            },
          },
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
    const isWasmTrap = isWasmTrapError(err);
    self.postMessage({
      id: msg.id,
      ok: false,
      error: `[WebGPU LLM ${msg.type}] ${message}`,
      isWasmTrap,
    });
  }
}

let workQueue: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  workQueue = workQueue.then(() => handleMessage(event.data));
};
