import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * rete-graph/dist/index.js is a dual Node+Browser ESM module with top-level
 * `node:worker_threads` and lazy `node:crypto`/`node:fs/promises` imports that
 * only execute under Node.js. Provide browser-safe stubs so Rollup bundles the
 * Web Worker cleanly without failing on missing named exports.
 */
function reteNodeBuiltinsShim(): Plugin {
  const stubs: Record<string, string> = {
    "node:worker_threads":
      "export const MessageChannel = undefined; export const Worker = undefined; export const receiveMessageOnPort = undefined; export default {};",
    "node:crypto": "export const webcrypto = undefined; export default {};",
    "node:fs/promises": "export const readFile = undefined; export default {};",
  };
  return {
    name: "rete-node-builtins-shim",
    enforce: "pre",
    resolveId(id) {
      if (id in stubs) return `\0virtual:${id}`;
      return null;
    },
    load(id) {
      if (id.startsWith("\0virtual:")) {
        const key = id.slice("\0virtual:".length);
        return stubs[key] ?? null;
      }
      return null;
    },
  };
}

export default defineConfig({
  base: "/emobon-rete-demo/",
  plugins: [reteNodeBuiltinsShim(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  optimizeDeps: {
    exclude: ["rete-graph", "@huggingface/transformers"],
  },
  worker: {
    format: "es",
    plugins: () => [reteNodeBuiltinsShim()],
  },
});
