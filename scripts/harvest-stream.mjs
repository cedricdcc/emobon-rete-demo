import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { open } from "rete-graph";

const ROOT = process.cwd();
const RETE_PATH = path.join(ROOT, "public", "emobon.rete");
const TTL_ROOT = path.join(ROOT, ".harvest", "ttl");
const OBS_DIR = path.join(TTL_ROOT, "obs");
const VOCAB_DIR = path.join(TTL_ROOT, "vocab");
const S3_DIR = path.join(TTL_ROOT, "s3");

fs.mkdirSync(OBS_DIR, { recursive: true });
fs.mkdirSync(VOCAB_DIR, { recursive: true });
fs.mkdirSync(S3_DIR, { recursive: true });

function sha1Short(text) {
  return crypto.createHash("sha1").update(text).digest("hex").slice(0, 12);
}

function formatMB(bytes) {
  return (bytes / 1e6).toFixed(2);
}

function looksLikeHtmlOrXml(sampleText) {
  const head = sampleText.trimStart().slice(0, 300).toLowerCase();
  return (
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<?xml") ||
    head.startsWith("<rdf:rdf") ||
    head.includes("<html")
  );
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 180_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal, redirect: "follow" });
  } finally {
    clearTimeout(timer);
  }
}

async function streamUrlToFile(url, destPath, { gzip = false, timeoutMs = 180_000 } = {}) {
  if (fs.existsSync(destPath)) {
    const st = fs.statSync(destPath);
    if (st.size > 100) {
      return { skipped: true, rawBytes: 0, diskBytes: st.size };
    }
  }

  const tmpPath = `${destPath}.tmp`;
  if (fs.existsSync(tmpPath)) {
    fs.unlinkSync(tmpPath);
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          headers: {
            Accept: "text/turtle, application/n-triples, text/plain;q=0.9, */*;q=0.5",
          },
        },
        timeoutMs,
      );
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }

      let rawBytes = 0;
      let checkedHeader = false;
      const validator = new Transform({
        transform(chunk, _enc, cb) {
          rawBytes += chunk.length;
          if (!checkedHeader) {
            checkedHeader = true;
            const head = chunk.subarray(0, 512).toString("utf8");
            if (looksLikeHtmlOrXml(head)) {
              cb(new Error("Received HTML/XML instead of Turtle"));
              return;
            }
          }
          cb(null, chunk);
        },
      });

      const nodeStream = Readable.fromWeb(res.body);
      const outStream = fs.createWriteStream(tmpPath);

      if (gzip) {
        await pipeline(nodeStream, validator, zlib.createGzip({ level: 1 }), outStream);
      } else {
        await pipeline(nodeStream, validator, outStream);
      }

      const finalStat = fs.statSync(tmpPath);
      if (rawBytes < 10) {
        throw new Error("Empty response body");
      }
      fs.renameSync(tmpPath, destPath);
      return { skipped: false, rawBytes, diskBytes: finalStat.size };
    } catch (err) {
      lastErr = err;
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }
  throw lastErr ?? new Error(`Failed downloading ${url}`);
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const results = new Array(items.length);
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function collectVocabIrisFromTurtle(filePath, outSet) {
  const text = fs.readFileSync(filePath, "utf8");
  const patterns = [
    /(?:marineRegion|observedProperty|qudt:unit|unit>)\s+<([^>\s]+)>/gi,
    /<(https?:\/\/(?:marineregions\.org|qudt\.org\/vocab\/unit|vocab\.nerc\.ac\.uk|data\.emobon\.embrc\.eu\/ns\/observableproperty_vocab|vocab\.lternet\.edu)[^>\s]*)>/gi,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const uri = m[1];
      if (uri && (uri.startsWith("http://") || uri.startsWith("https://"))) {
        outSet.add(uri);
      }
    }
  }
}

async function main() {
  if (!fs.existsSync(RETE_PATH)) {
    throw new Error(`Missing ${RETE_PATH} for URL discovery`);
  }

  console.log("[discover] Opening public/emobon.rete to discover observatory and S3 .ttl URLs...");
  const graph = await open(pathToFileURL(RETE_PATH).href);

  const obsRows = graph.query(
    "SELECT DISTINCT ?o WHERE { ?s ?p ?o . FILTER(isIRI(?o) && STRENDS(STR(?o), '.ttl') && !CONTAINS(STR(?o), 'analysis-results')) }",
  );
  const obsUrls = Array.from(
    new Set([
      ...obsRows.map((r) => r.o.value),
      "https://data.emobon.embrc.eu/observatory-bpns-crate/all-triples.ttl",
    ]),
  ).sort();

  const s3Rows = graph.query(
    "PREFIX schema: <https://schema.org/> SELECT DISTINCT ?oo ?o WHERE { ?s ?p ?oo . ?oo schema:downloadUrl ?o . FILTER(STRENDS(STR(?oo), '.ttl') && STRSTARTS(STR(?o), 'http')) }",
  );
  const s3Urls = Array.from(new Set(s3Rows.map((r) => r.o.value))).sort();

  console.log(`[discover] Found ${obsUrls.length} observatory .ttl URLs and ${s3Urls.length} S3 analysis .ttl URLs.`);

  // 1. Download Observatory all-triples.ttl files
  console.log("[obs] Downloading observatory measurement files...");
  const vocabIris = new Set();
  let obsRawBytes = 0;
  const obsFailed = [];

  await runPool(obsUrls, 6, async (url, idx) => {
    const slug = url.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9._-]+/g, "_");
    const dest = path.join(OBS_DIR, `${String(idx).padStart(2, "0")}-${slug}`);
    try {
      const res = await streamUrlToFile(url, dest, { gzip: false, timeoutMs: 60_000 });
      obsRawBytes += res.rawBytes || res.diskBytes;
      collectVocabIrisFromTurtle(dest, vocabIris);
      console.log(`  [obs] ${idx + 1}/${obsUrls.length} ${path.basename(dest)} (${formatMB(res.diskBytes)} MB${res.skipped ? ", cached" : ""})`);
    } catch (err) {
      obsFailed.push({ url, error: err instanceof Error ? err.message : String(err) });
      console.warn(`  [obs] FAILED ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // 2. Dereference Marine Regions, QUDT Units, and Observed Properties
  const vocabList = Array.from(vocabIris);
  console.log(`[vocab] Dereferencing ${vocabList.length} marineRegion / unit / observedProperty IRIs...`);
  let vocabOk = 0;
  let vocabSkipped = 0;
  await runPool(vocabList, 6, async (uri) => {
    const dest = path.join(VOCAB_DIR, `${sha1Short(uri)}.ttl`);
    try {
      await streamUrlToFile(uri, dest, { gzip: false, timeoutMs: 20_000 });
      vocabOk += 1;
    } catch {
      vocabSkipped += 1;
    }
  });
  console.log(`[vocab] Completed: ${vocabOk} saved as Turtle, ${vocabSkipped} skipped (HTML/RDFXML/unavailable).`);

  // 3. Stream all S3 .ttl files to gzipped .ttl.gz
  console.log(`[s3] Streaming ${s3Urls.length} S3 .ttl files directly to gzipped .ttl.gz (concurrency=6)...`);
  const tStart = Date.now();
  let doneCount = 0;
  let totalRawBytes = 0;
  let totalDiskBytes = 0;
  const s3Failed = [];

  await runPool(s3Urls, 6, async (url, idx) => {
    const dest = path.join(S3_DIR, `${String(idx).padStart(4, "0")}-${sha1Short(url)}.ttl.gz`);
    try {
      const res = await streamUrlToFile(url, dest, { gzip: true, timeoutMs: 180_000 });
      totalRawBytes += res.rawBytes;
      totalDiskBytes += res.diskBytes;
    } catch (err) {
      s3Failed.push({ url, error: err instanceof Error ? err.message : String(err) });
      console.warn(`  [s3] FAILED (${idx + 1}/${s3Urls.length}) ${url}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      doneCount += 1;
      if (doneCount % 25 === 0 || doneCount === s3Urls.length) {
        const elapsedSec = Math.max(1, (Date.now() - tStart) / 1000);
        const rateMBs = (totalRawBytes / 1e6 / elapsedSec).toFixed(1);
        console.log(
          `[s3] ${doneCount}/${s3Urls.length} done · ${formatMB(totalRawBytes)} MB streamed -> ${formatMB(totalDiskBytes)} MB .gz · ${rateMBs} MB/s · failures=${s3Failed.length}`,
        );
      }
    }
  });

  console.log("\n=== HARVEST STREAM SUMMARY ===");
  console.log(`Observatory TTLs: ${obsUrls.length - obsFailed.length}/${obsUrls.length} (${formatMB(obsRawBytes)} MB)`);
  console.log(`Vocab TTLs:       ${vocabOk}/${vocabList.length}`);
  console.log(`S3 .ttl.gz files: ${s3Urls.length - s3Failed.length}/${s3Urls.length} (${formatMB(totalRawBytes)} MB raw, ${formatMB(totalDiskBytes)} MB gz)`);
  if (obsFailed.length > 0 || s3Failed.length > 0) {
    console.log("Failed URLs:", JSON.stringify([...obsFailed, ...s3Failed], null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
