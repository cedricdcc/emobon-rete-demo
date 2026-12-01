#!/usr/bin/env python3
"""
Fine-tune a compact sentence-transformer encoder on schema-generated triplets
from scripts/generate-training-pairs.mjs and export a quantized ONNX (q8) model
compatible with @huggingface/transformers in src/workers/embed.worker.ts.

Usage:
  node scripts/generate-training-pairs.mjs --out .cache/training-pairs.jsonl
  python3 scripts/finetune_embedder.py \
      --pairs .cache/training-pairs.jsonl \
      --base-model BAAI/bge-small-en-v1.5 \
      --out-dir .cache/finetuned-rdf-embedder
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pairs", default=".cache/training-pairs.jsonl")
    parser.add_argument("--base-model", default="BAAI/bge-small-en-v1.5")
    parser.add_argument("--out-dir", default=".cache/finetuned-rdf-embedder")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=2e-5)
    parser.add_argument("--skip-onnx", action="store_true")
    args = parser.parse_args()

    from datasets import Dataset
    from sentence_transformers import (
        SentenceTransformer,
        SentenceTransformerTrainer,
        SentenceTransformerTrainingArguments,
    )
    from sentence_transformers.losses import MultipleNegativesRankingLoss

    pairs_path = Path(args.pairs)
    rows = [
        json.loads(line)
        for line in pairs_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    if not rows:
        raise RuntimeError(f"No training pairs found in {pairs_path}")

    dataset = Dataset.from_dict(
        {
            "anchor": [r["anchor"] for r in rows],
            "positive": [r["positive"] for r in rows],
            "negative": [r["negative"] for r in rows],
        }
    )

    out_dir = Path(args.out_dir)
    hf_dir = out_dir / "hf"
    hf_dir.mkdir(parents=True, exist_ok=True)

    model = SentenceTransformer(args.base_model)
    loss = MultipleNegativesRankingLoss(model)

    training_args = SentenceTransformerTrainingArguments(
        output_dir=str(out_dir / "checkpoints"),
        num_train_epochs=args.epochs,
        per_device_train_batch_size=args.batch_size,
        learning_rate=args.lr,
        warmup_ratio=0.1,
        fp16=False,
        save_strategy="no",
        logging_steps=25,
    )

    trainer = SentenceTransformerTrainer(
        model=model,
        args=training_args,
        train_dataset=dataset,
        loss=loss,
    )
    trainer.train()
    model.save_pretrained(str(hf_dir))
    print(f"Saved fine-tuned HF model to {hf_dir}")

    if not args.skip_onnx:
        onnx_dir = out_dir / "onnx"
        subprocess.run(
            [
                "optimum-cli",
                "export",
                "onnx",
                "--model",
                str(hf_dir),
                "--task",
                "feature-extraction",
                str(onnx_dir),
            ],
            check=True,
        )
        subprocess.run(
            [
                "optimum-cli",
                "onnxruntime",
                "quantize",
                "--onnx_model",
                str(onnx_dir),
                "--avx512",
                "-o",
                str(out_dir / "onnx-q8"),
            ],
            check=True,
        )
        print(f"Exported quantized ONNX model to {out_dir / 'onnx-q8'}")


if __name__ == "__main__":
    main()
