import type {
  EntityInspection,
  EntityMatch,
  GraphMetadata,
  QueryExecutionResult,
  SchemaContext,
  TextSearchHit,
} from "@/types/rdf";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

type ReteTaggedError = Error & { isWasmTrap?: boolean; isCancelled?: boolean };

export class ReteWorkerClient {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private lastOpenUrl: { url: string; sourceName: string } | null = null;
  private lastOpenBytes: { bytes: Uint8Array; sourceName: string } | null = null;
  private recoverPromise: Promise<void> | null = null;

  constructor() {
    this.spawnWorker();
  }

  private isWasmTrapMessage(msg: string): boolean {
    return /table index is out of bounds|memory access out of bounds|unreachable|call_indirect/i.test(
      msg,
    );
  }

  private isTrapError(err: unknown): boolean {
    if (err && typeof err === "object" && "isWasmTrap" in err) {
      if ((err as { isWasmTrap?: boolean }).isWasmTrap) return true;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return this.isWasmTrapMessage(msg);
  }

  private spawnWorker(): void {
    this.worker = new Worker(
      new URL("../workers/rete.worker.ts", import.meta.url),
      { type: "module" },
    );

    this.worker.onmessage = (
      event: MessageEvent<
        | { id: number; ok: true; result: unknown }
        | { id: number; ok: false; error: string; isWasmTrap?: boolean }
      >,
    ) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        const err: ReteTaggedError = new Error(msg.error);
        err.isWasmTrap = Boolean(
          msg.isWasmTrap || this.isWasmTrapMessage(msg.error),
        );
        entry.reject(err);
      }
    };

    this.worker.onerror = (event) => {
      const msg = event.message || "Rete Web Worker error";
      const err: ReteTaggedError = new Error(msg);
      err.isWasmTrap = this.isWasmTrapMessage(msg);
      for (const [, entry] of this.pending) {
        entry.reject(err);
      }
      this.pending.clear();
    };
  }

  private async recoverWorker(
    cancelReason = "Rete worker reset after WASM trap.",
    isCancelled = false,
  ): Promise<void> {
    if (this.recoverPromise) {
      return this.recoverPromise;
    }
    this.recoverPromise = (async () => {
      try {
        this.worker.terminate();
      } catch {
        // ignore termination error
      }
      for (const [, entry] of this.pending) {
        const err: ReteTaggedError = new Error(cancelReason);
        err.isCancelled = isCancelled;
        entry.reject(err);
      }
      this.pending.clear();
      this.spawnWorker();

      if (this.lastOpenUrl) {
        const busted = new URL(this.lastOpenUrl.url);
        busted.searchParams.set("r", String(Date.now()));
        await this.call<GraphMetadata>("openUrl", {
          url: busted.href,
          sourceName: this.lastOpenUrl.sourceName,
        });
      } else if (this.lastOpenBytes) {
        const copy = this.lastOpenBytes.bytes.slice().buffer;
        await this.call<GraphMetadata>(
          "openBytes",
          { buffer: copy, sourceName: this.lastOpenBytes.sourceName },
          [copy],
        );
      }
    })().finally(() => {
      this.recoverPromise = null;
    });
    return this.recoverPromise;
  }

  public cancelAndReset(reasonMsg = "SPARQL query cancelled."): Promise<void> {
    return this.recoverWorker(reasonMsg, true);
  }

  private call<T>(
    type: string,
    payload: unknown,
    transfer?: Transferable[],
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      if (transfer && transfer.length > 0) {
        this.worker.postMessage({ id, type, payload }, transfer);
      } else {
        this.worker.postMessage({ id, type, payload });
      }
    });
  }

  async openUrl(url: string, sourceName = "emobon.rete"): Promise<GraphMetadata> {
    this.lastOpenUrl = { url, sourceName };
    this.lastOpenBytes = null;
    try {
      return await this.call<GraphMetadata>("openUrl", { url, sourceName });
    } catch (err) {
      if (!this.isTrapError(err)) throw err;
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.pending.clear();
      this.spawnWorker();
      const busted = new URL(url);
      busted.searchParams.set("r", String(Date.now()));
      return await this.call<GraphMetadata>("openUrl", {
        url: busted.href,
        sourceName,
      });
    }
  }

  openBytes(buffer: ArrayBuffer, sourceName: string): Promise<GraphMetadata> {
    this.lastOpenUrl = null;
    this.lastOpenBytes =
      buffer.byteLength <= 256 * 1024 * 1024
        ? { bytes: new Uint8Array(buffer.slice(0)), sourceName }
        : null;
    return this.call<GraphMetadata>(
      "openBytes",
      { buffer, sourceName },
      [buffer],
    );
  }

  async query(
    sparql: string,
    opts: { unionDefault?: boolean; reason?: boolean } = {},
  ): Promise<QueryExecutionResult> {
    const payload = {
      sparql,
      unionDefault: Boolean(opts.unionDefault),
      reason: Boolean(opts.reason),
    };
    try {
      return await this.call<QueryExecutionResult>("query", payload);
    } catch (err) {
      if (!this.isTrapError(err)) throw err;
      await this.recoverWorker();
      try {
        return await this.call<QueryExecutionResult>("query", payload);
      } catch (retryErr) {
        if (this.isTrapError(retryErr)) {
          await this.recoverWorker();
          throw new Error(
            "SPARQL query exceeded local WASM memory/table limits on the 81.5M-triple graph (worker was automatically reset). Try adding a more specific filter or LIMIT.",
          );
        }
        throw retryErr;
      }
    }
  }

  introspectSchema(title?: string): Promise<SchemaContext> {
    return this.call<SchemaContext>("introspectSchema", { title });
  }

  async prefixSearch(terms: string[], limit = 8): Promise<EntityMatch[]> {
    try {
      return await this.call<EntityMatch[]>("prefixSearch", { terms, limit });
    } catch (err) {
      if (this.isTrapError(err)) {
        await this.recoverWorker();
        return [];
      }
      throw err;
    }
  }

  async textSearch(words: string[], limit = 8): Promise<TextSearchHit[]> {
    try {
      return await this.call<TextSearchHit[]>("textSearch", { words, limit });
    } catch (err) {
      if (this.isTrapError(err)) {
        await this.recoverWorker();
        return [];
      }
      throw err;
    }
  }

  async inspectEntity(uri: string, limit = 25): Promise<EntityInspection> {
    try {
      return await this.call<EntityInspection>("inspectEntity", { uri, limit });
    } catch (err) {
      if (!this.isTrapError(err)) throw err;
      await this.recoverWorker();
      return await this.call<EntityInspection>("inspectEntity", { uri, limit });
    }
  }

  terminate(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}
