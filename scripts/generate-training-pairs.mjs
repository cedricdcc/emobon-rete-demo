import fs from "node:fs";
import path from "node:path";
import {
  humanizeIdentifier,
  sanitizeSchemaContext,
  splitStructuralTokens,
} from "../src/lib/schemaSanitizer.ts";
import { buildGraphVectorDocuments } from "../src/lib/vectorGrounding.ts";

const args = process.argv.slice(2);
const schemaIdx = args.indexOf("--schema");
const SCHEMA_PATH =
  schemaIdx >= 0 && args[schemaIdx + 1]
    ? args[schemaIdx + 1]
    : path.join(process.cwd(), "public", "schema-context.json");
const outIdx = args.indexOf("--out");
const OUT_PATH =
  outIdx >= 0 && args[outIdx + 1]
    ? args[outIdx + 1]
    : path.join(process.cwd(), ".cache", "training-pairs.jsonl");

function pickHardNegative(candidates, excludeIds, seedIdx) {
  const pool = candidates.filter((c) => !excludeIds.has(c.id));
  if (pool.length === 0) return null;
  return pool[seedIdx % pool.length];
}

function main() {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf-8"));
  const sanitized = sanitizeSchemaContext(schema);
  const docs = buildGraphVectorDocuments(schema);

  const classDocs = docs.filter((d) => d.kind === "class");
  const predDocs = docs.filter((d) => d.kind === "predicate");
  const vocabDocs = docs.filter((d) => d.kind === "vocab");
  const classDocMap = new Map(classDocs.map((d) => [d.curieOrUri, d]));

  // Identify generic high-frequency predicates as hard negatives
  const genericPredDocs = predDocs.filter((p) => {
    const toks = splitStructuralTokens(humanizeIdentifier(p.curieOrUri));
    const maxIdf = toks.reduce(
      (m, t) => Math.max(m, sanitized.idf.get(t) ?? 1.5),
      0,
    );
    return maxIdf < 1.15;
  });

  const pairs = [];
  let idx = 0;

  // 1. Endgoal Class pairs (NL templates + paraphrases vs. sibling/opaque hard negatives)
  for (const cp of sanitized.classes) {
    if (cp.isOpaque) continue;
    const posDoc = classDocMap.get(cp.curie);
    if (!posDoc) continue;

    const label = humanizeIdentifier(cp.curie);
    if (!label) continue;
    const topPredLabels = cp.predicates
      .slice(0, 3)
      .map((p) => humanizeIdentifier(p.curie))
      .filter(Boolean);
    const vocabSample = cp.attachedVocab.slice(0, 2).map((v) => v.label);

    const templates = [
      `Which ${label} entries exist in the catalogue?`,
      `List all ${label} records${topPredLabels[0] ? ` and their ${topPredLabels[0]}` : ""}.`,
      `Show ${label}${vocabSample.length > 0 ? ` related to ${vocabSample.join(" or ")}` : ""}.`,
    ];

    // Prefer connected neighbor or similar-prefix classes as hard negatives
    const neighborIds = new Set([
      posDoc.id,
      ...cp.outgoingLinks
        .filter((l) => !l.isLiteral)
        .map((l) => `class:${l.objectClass}`),
    ]);
    const neighborDocs = cp.outgoingLinks
      .filter((l) => !l.isLiteral && l.objectClass !== cp.curie)
      .map((l) => classDocMap.get(l.objectClass))
      .filter(Boolean);

    for (const q of templates) {
      const neg =
        neighborDocs[idx % Math.max(1, neighborDocs.length)] ??
        pickHardNegative(classDocs, neighborIds, idx);
      if (neg) {
        pairs.push({
          task: "endgoal_class",
          target: cp.curie,
          anchor: q,
          positive: posDoc.embedText,
          negative: neg.embedText,
        });
      }
      idx += 1;
    }
  }

  // 2. Multi-hop Intermediary Path pairs (2-hop & 3-hop bridge classes)
  const nonLitLinks = sanitized.canonicalLinks.filter((l) => !l.isLiteral);
  const outBySubj = new Map();
  for (const l of nonLitLinks) {
    const arr = outBySubj.get(l.subjectClass) ?? [];
    arr.push(l);
    outBySubj.set(l.subjectClass, arr);
  }

  const seenPath = new Set();
  for (const l1 of nonLitLinks) {
    const nexts = outBySubj.get(l1.objectClass) ?? [];
    for (const l2 of nexts) {
      if (l2.objectClass === l1.subjectClass) continue;
      const key = `${l1.subjectClass}|${l1.predicate}|${l1.objectClass}|${l2.predicate}|${l2.objectClass}`;
      if (seenPath.has(key)) continue;
      seenPath.add(key);

      const sLbl = humanizeIdentifier(l1.subjectClass);
      const mLbl = humanizeIdentifier(l1.objectClass);
      const eLbl = humanizeIdentifier(l2.objectClass);
      const p1Lbl = humanizeIdentifier(l1.predicate);
      const p2Lbl = humanizeIdentifier(l2.predicate);
      if (!sLbl || !mLbl || !eLbl) continue;

      const midDoc = classDocMap.get(l1.objectClass);
      const endDoc = classDocMap.get(l2.objectClass);
      if (!midDoc || !endDoc) continue;

      const exclude = new Set([
        `class:${l1.subjectClass}`,
        `class:${l1.objectClass}`,
        `class:${l2.objectClass}`,
      ]);
      const neg = pickHardNegative(classDocs, exclude, idx);
      if (!neg) continue;

      pairs.push({
        task: "intermediary_bridge",
        target: `${l1.subjectClass} -> ${l1.objectClass} -> ${l2.objectClass}`,
        anchor: `Which ${eLbl} are linked from ${sLbl} via ${p1Lbl} and ${p2Lbl}?`,
        positive: midDoc.embedText,
        negative: neg.embedText,
      });

      pairs.push({
        task: "multihop_endgoal",
        target: l2.objectClass,
        anchor: `Find ${eLbl} connected to ${sLbl} through ${mLbl}`,
        positive: endDoc.embedText,
        negative: neg.embedText,
      });

      idx += 1;
      if (seenPath.size >= 220) break;
    }
    if (seenPath.size >= 220) break;
  }

  // 3. Scoped Predicate & Vocabulary pairs (with generic predicates as hard negatives)
  for (const pp of sanitized.predicates) {
    const pDoc = predDocs.find((d) => d.curieOrUri === pp.curie);
    if (!pDoc) continue;
    const ownerLbl = pp.ownerClasses[0]
      ? humanizeIdentifier(pp.ownerClasses[0])
      : "entity";
    const pLbl = humanizeIdentifier(pp.curie);
    if (!pLbl) continue;

    const negPool =
      genericPredDocs.length > 0 ? genericPredDocs : predDocs;
    const neg = pickHardNegative(negPool, new Set([pDoc.id]), idx);
    if (!neg) continue;

    const sampleHint = pp.sampleValues[0] ? ` (e.g. ${pp.sampleValues[0]})` : "";
    pairs.push({
      task: "scoped_predicate",
      target: pp.curie,
      anchor: `What is the ${pLbl} of ${ownerLbl}${sampleHint}?`,
      positive: pDoc.embedText,
      negative: neg.embedText,
    });
    idx += 1;
  }

  for (const vDoc of vocabDocs.slice(0, 160)) {
    const clsLbl = vDoc.subjectClass
      ? humanizeIdentifier(vDoc.subjectClass)
      : "concept";
    const neg = pickHardNegative(vocabDocs, new Set([vDoc.id]), idx + 7);
    if (!neg) continue;

    pairs.push({
      task: "vocabulary_concept",
      target: vDoc.curieOrUri,
      anchor: `Filter ${clsLbl} measurements for ${vDoc.label}`,
      positive: vDoc.embedText,
      negative: neg.embedText,
    });
    idx += 1;
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(
    OUT_PATH,
    pairs.map((p) => JSON.stringify(p)).join("\n") + "\n",
    "utf-8",
  );

  const byTask = pairs.reduce((acc, p) => {
    acc[p.task] = (acc[p.task] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`Generated ${pairs.length} training triplets -> ${OUT_PATH}`);
  console.log("Breakdown:", byTask);
}

main();
