"""Evaluate trained waste checkpoint on frozen test split, export ONNX, check parity, and emit metadata.json."""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import onnxruntime as ort
import torch
from torch.utils.data import DataLoader

if __package__:
    from .dataset import DwsdSegDataset, compute_confusion_matrix, metrics_from_confusion
    from .schema import DWSD_CLASSES, IMAGENET_MEAN, IMAGENET_STD
    from .train import build_model
else:
    from dataset import DwsdSegDataset, compute_confusion_matrix, metrics_from_confusion
    from schema import DWSD_CLASSES, IMAGENET_MEAN, IMAGENET_STD
    from train import build_model


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


@torch.no_grad()
def evaluate_test_split(
    model: torch.nn.Module,
    test_ds: DwsdSegDataset,
    batch_size: int,
    device: torch.device,
) -> dict[str, Any]:
    loader = DataLoader(test_ds, batch_size=batch_size, shuffle=False, num_workers=0)
    num_classes = len(DWSD_CLASSES)
    cm = np.zeros((num_classes, num_classes), dtype=np.int64)
    negative_total = 0
    negative_fp_pixels = 0
    negative_pixels_total = 0

    for imgs, masks, metas in loader:
        logits = model(imgs.to(device))
        preds = torch.argmax(logits, dim=1).cpu().numpy()
        cm += compute_confusion_matrix(preds, masks.numpy(), num_classes=num_classes)

        is_neg_flags = metas["is_negative"]
        for i in range(len(preds)):
            if bool(is_neg_flags[i]):
                negative_total += 1
                negative_fp_pixels += int((preds[i] > 0).sum())
                negative_pixels_total += int(preds[i].size)

    metrics = metrics_from_confusion(cm)
    metrics["test_images"] = len(test_ds)
    metrics["negative_samples_count"] = negative_total
    metrics["negative_false_positive_pixel_rate"] = (
        round(negative_fp_pixels / negative_pixels_total, 6) if negative_pixels_total > 0 else None
    )
    return metrics


@torch.no_grad()
def export_and_verify_parity(
    model_cpu: torch.nn.Module,
    test_ds: DwsdSegDataset,
    img_size: int,
    onnx_path: Path,
    parity_samples: int,
) -> dict[str, Any]:
    model_cpu.eval()
    dummy = torch.randn(1, 3, img_size, img_size, dtype=torch.float32)

    torch.onnx.export(
        model_cpu,
        dummy,
        str(onnx_path),
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["input"],
        output_names=["logits"],
        dynamo=False,
    )
    onnx_model = onnx.load(str(onnx_path))
    onnx.checker.check_model(onnx_model)

    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    max_abs = 0.0
    mean_diffs: list[float] = []
    agreements: list[float] = []

    sample_count = min(max(1, parity_samples), len(test_ds))
    for idx in range(sample_count):
        img_chw, _, _ = test_ds[idx]
        x = img_chw.unsqueeze(0)
        pt_logits = model_cpu(x).numpy()
        ort_logits = sess.run(["logits"], {"input": x.numpy()})[0]
        diff = np.abs(pt_logits - ort_logits)
        max_abs = max(max_abs, float(diff.max()))
        mean_diffs.append(float(diff.mean()))
        agreements.append(float((pt_logits.argmax(axis=1) == ort_logits.argmax(axis=1)).mean()))

    report = {
        "opset_version": 17,
        "provider": "CPUExecutionProvider",
        "samples_checked": sample_count,
        "max_abs_diff": float(max_abs),
        "mean_abs_diff": float(np.mean(mean_diffs)),
        "argmax_agreement_pct": round(float(np.mean(agreements) * 100.0), 4),
        "parity_passed": bool(max_abs < 1e-3),
    }
    if not report["parity_passed"]:
        raise RuntimeError(f"ONNX parity check failed: max_abs_diff={max_abs}")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate waste checkpoint on frozen test split and export ONNX.")
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--split-manifest", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--model-version", type=str, default="waste-dwsd-v1")
    parser.add_argument("--license-status", type=str, default="commercial_approved")
    parser.add_argument("--dataset-license", type=str, default="CC BY 4.0")
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--parity-samples", type=int, default=16)
    args = parser.parse_args()

    args.output_dir.mkdir(parents=True, exist_ok=True)
    ckpt = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    arch = str(ckpt.get("arch", "fpn"))
    encoder = str(ckpt.get("encoder", "mobilenet_v2"))
    img_size = int(ckpt.get("img_size", 512))
    classes = list(ckpt.get("classes", DWSD_CLASSES))

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = build_model(arch, encoder, num_classes=len(classes))
    model.load_state_dict(ckpt["model_state"])
    model.eval().to(device)

    test_ds = DwsdSegDataset(
        args.data_dir, args.split_manifest, "test", img_size=img_size, augment=False
    )
    eval_metrics = evaluate_test_split(model, test_ds, batch_size=args.batch_size, device=device)
    (args.output_dir / "eval_metrics.json").write_text(
        json.dumps(eval_metrics, indent=2), encoding="utf-8"
    )

    model_cpu = model.to("cpu").eval()
    onnx_path = args.output_dir / "model.onnx"
    parity_report = export_and_verify_parity(
        model_cpu, test_ds, img_size=img_size, onnx_path=onnx_path, parity_samples=args.parity_samples
    )
    (args.output_dir / "parity_report.json").write_text(
        json.dumps(parity_report, indent=2), encoding="utf-8"
    )

    digest = sha256_file(onnx_path)
    metadata = {
        "schema_version": "1.0",
        "category": "waste",
        "model_version": args.model_version,
        "kind": "waste_segmentation_onnx",
        "scoring_version": "vsi_waste_v1",
        "artifact_file": "model.onnx",
        "artifact_digest": digest,
        "artifact_size_bytes": onnx_path.stat().st_size,
        "arch": arch,
        "encoder": encoder,
        "input_name": "input",
        "output_name": "logits",
        "input_size": [img_size, img_size],
        "normalization": {
            "mean": list(IMAGENET_MEAN),
            "std": list(IMAGENET_STD),
        },
        "labels": classes,
        "confidence_threshold": 0.45,
        "min_component_pixels": 12,
        "license_status": args.license_status,
        "framework_licenses": {
            "torch": "BSD-3-Clause",
            "segmentation_models_pytorch": "MIT",
            "onnxruntime": "MIT",
        },
        "dataset_lineage": {
            "id": "dwsd_v1",
            "source_url": "https://data.mendeley.com/datasets/gr99ny6b8p/1",
            "dataset_license": args.dataset_license,
            "commercial_eligibility": args.license_status == "commercial_approved",
        },
        "training_metrics_summary": {
            "best_epoch": ckpt.get("epoch"),
            "test_foreground_miou": eval_metrics["foreground_miou"],
            "test_pixel_accuracy": eval_metrics["pixel_accuracy"],
            "per_class_iou": {k: v["iou"] for k, v in eval_metrics["per_class"].items()},
            "onnx_parity_max_abs_diff": parity_report["max_abs_diff"],
        },
        "exported_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    (args.output_dir / "metadata.json").write_text(
        json.dumps(metadata, indent=2), encoding="utf-8"
    )
    print(json.dumps({"eval_metrics": eval_metrics, "parity": parity_report, "digest": digest}, indent=2))


if __name__ == "__main__":
    main()
