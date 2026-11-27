# EMO-BON Rete Explorer

A 100% static, serverless RDF knowledge-graph explorer for the **EMO-BON Dataset Catalogue** (`data.emobon.embrc.eu`), powered by [`rete-graph`](https://github.com/caviri/rete) WebAssembly HTTP Range queries, **shadcn/ui**, and **A2UI v0.9** generative cards.

## Architecture

1. **Harvest & Package (Phases 1–3)**:
   - Harvests live EMO-BON RO-Crate, DCAT, observatory `sosa:Observation` measurement data, and S3 analysis `.ttl` dumps.
   - Compiles the harvested Turtle dumps into a single immutable, range-queryable [`public/emobon.rete`](public/emobon.rete) file (`81,497,114` triples, `~562 MB`) with an embedded Dataset Card, label index, and full-text index. (Note: the full S3-inclusive `.rete` exceeds GitHub's 100 MB single-file limit for git push; GitHub Pages builds use the live workflow or a lighter subset.)
   - Generates [`public/schema-context.json`](public/schema-context.json) via [`scripts/generate_schema_context.py`](scripts/generate_schema_context.py) for compact LLM schema grounding.
2. **Client-Side Web App (Phases 4–5)**:
   - **Web Worker WASM Engine** (`src/workers/rete.worker.ts`): Opens hosted `emobon.rete` lazily via HTTP Range requests (`open(url)`), or opens dropped local `.rete` files completely in memory (`open(bytes)` + automatic SPARQL schema introspection).
   - **A2UI v0.9 + shadcn/ui Renderer** (`src/a2ui/`): Renders structured JSON UI cards (`MetricCard`, `EntityCard`, `BarChart`, `DataTable`, `Tabs`, `Alert`, and follow-up `Button` actions) backed strictly by local shadcn/ui components.
   - **Zero-Key Starters, In-Browser WebGPU LLM, & Transient API Keys**:
     - Includes 5 curated EMO-BON starter queries that work immediately without any model or API key.
     - **In-Browser WebGPU Mode**: Runs `onnx-community/gemma-3-1b-it-ONNX` (or Qwen 2.5 1.5B / Gemma 3 270M) directly in a dedicated lazy Web Worker via `@huggingface/transformers` + WebGPU. Weights download once from Hugging Face Hub (~700 MB–1 GB) and are cached in the browser — nothing is sent to a server.
     - **Transient API Key Mode**: Optional browser-direct calls to OpenRouter, OpenAI, Anthropic, Gemini, and custom OpenAI-compatible endpoints using a transient key stored strictly in React memory (never persisted to `localStorage`, `sessionStorage`, cookies, or URLs).

## Local Development

```bash
npm install
npm run dev
```

Verify types, smoke tests, and production build:

```bash
npm run typecheck
npm run test:smoke
npm run build
```

## Refreshing EMO-BON Data Locally

With Docker running:

```bash
mkdir -p .harvest/output
docker run --rm --volume "$PWD/harvest/harvest-emobon-dcat.yml:/ddcat/config/harvest-emobon-dcat.yml:ro" --volume "$PWD/.harvest/output:/resultsroot" ghcr.io/emo-bon/emobon_ddcat:latest
docker run --rm -v "$PWD:/data" -w /data ghcr.io/caviri/rete-cli:latest build /data/.harvest/output/emobon-dcat-dump.ttl -o /data/public/emobon.rete --pyramid-algo types --card --title "EMO-BON Dataset Catalogue" --label-index --text-index
docker run --rm -v "$PWD:/data" -w /data ghcr.io/caviri/rete-cli:latest verify /data/public/emobon.rete
python3 scripts/generate_schema_context.py
```

## GitHub Pages Deployment

The workflow in [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) deploys `dist/` to GitHub Pages on push to `main`, and can re-harvest + rebuild `emobon.rete` weekly or via manual `workflow_dispatch`. In your GitHub repository settings, enable **Settings → Pages → Source: GitHub Actions**.
