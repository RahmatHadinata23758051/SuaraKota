"""Evaluate RDD2022 RT-DETR checkpoint on test split, export ONNX + parity check, and emit metadata.json."""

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

from rdd2022_dataset import (
    RDD2022_CLASSES,
    Rdd2022DetectionDataset,
    collate_rtdetr,
    discover_rdd2022_samples,
)
from train_rdd2022 import build_rtdetr_model, evaluate_map50


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


class RtDetrOnnxWrapper(torch.nn.Module):
    """Export-safe wrapper returning `(logits, pred_boxes)` directly."""

    def __init__(self, inner: torch.nn.Module) -> None:
        super().__init__()
        self.inner = inner

    def forward(self, pixel_values: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.inner(pixel_values=pixel_values)
        return out.logits, out.pred_boxes


@torch.no_grad()
def export_and_verify_parity(
    model_cpu: torch.nn.Module,
    test_ds: Rdd2022DetectionDataset,
    img_size: int,
    onnx_path: Path,
    parity_samples: int,
) -> dict[str, Any]:
    wrapper = RtDetrOnnxWrapper(model_cpu).eval()
    dummy = torch.randn(1, 3, img_size, img_size, dtype=torch.float32)

    torch.onnx.export(
        wrapper,
        dummy,
        str(onnx_path),
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["pixel_values"],
        output_names=["logits", "pred_boxes"],
        dynamo=False,
    )
    onnx_model = onnx.load(str(onnx_path))
    onnx.checker.check_model(onnx_model)

    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    max_logit_diff = 0.0
    max_box_diff = 0.0

    sample_count = min(max(1, parity_samples), len(test_ds))
    for idx in range(sample_count):
        pixel_values, _ = test_ds[idx]
        x = pixel_values.unsqueeze(0)
        pt_logits, pt_boxes = wrapper(x)
        ort_logits, ort_boxes = sess.run(["logits", "pred_boxes"], {"pixel_values": x.numpy()})
        max_logit_diff = max(max_logit_diff, float(np.abs(pt_logits.numpy() - ort_logits).max()))
        max_box_diff = max(max_box_diff, float(np.abs(pt_boxes.numpy() - ort_boxes).max()))

    report = {
        "opset_version": 17,
        "provider": "CPUExecutionProvider",
        "samples_checked": sample_count,
        "max_logits_abs_diff": round(float(max_logit_diff), 6),
        "max_boxes_abs_diff": round(float(max_box_diff), 6),
        "parity_passed": bool(max_logit_diff < 5e-2 and max_box_diff < 5e-3),
    }
    if not report["parity_passed"]:
        raise RuntimeError(f"ONNX parity check failed: {report}")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate RDD2022 RT-DETR & export ONNX")
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--model-version", type=str, default="road-rdd2022-v1")
    parser.add_argument("--countries", nargs="*", default=None)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--conf-threshold", type=float, default=0.35)
    parser.add_argument("--parity-samples", type=int, default=8)
    args = parser.parse_args()

    args.output_dir.mkdir(parents=True, exist_ok=True)
    ckpt = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    pretrained_id = str(ckpt.get("pretrained_id", "PekingU/rtdetr_r18vd"))
    img_size = int(ckpt.get("img_size", 640))
    countries = args.countries if args.countries is not None else ckpt.get("countries")

    splits, _ = discover_rdd2022_samples(args.data_dir, countries=countries)
    test_ds = Rdd2022DetectionDataset(splits["test"], img_size=img_size, augment=False)
    test_loader = DataLoader(
        test_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=0,
        collate_fn=collate_rtdetr,
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = build_rtdetr_model(pretrained_id)
    model.load_state_dict(ckpt["model_state"])
    model.to(device)
    test_metrics = evaluate_map50(model, test_loader, device=device, conf_thr=args.conf_threshold)

    model_cpu = model.cpu().eval()
    onnx_path = args.output_dir / "model.onnx"
    parity_report = export_and_verify_parity(
        model_cpu=model_cpu,
        test_ds=test_ds,
        img_size=img_size,
        onnx_path=onnx_path,
        parity_samples=args.parity_samples,
    )

    digest = sha256_file(onnx_path)
    metadata = {
        "schema_version": "1.0",
        "category": "road_damage",
        "model_version": args.model_version,
        "kind": "road_detection_onnx",
        "scoring_version": "vsi_road_v1",
        "artifact_file": "model.onnx",
        "artifact_digest": digest,
        "artifact_size_bytes": onnx_path.stat().st_size,
        "arch": "rtdetr_r18vd",
        "pretrained_id": pretrained_id,
        "input_name": "pixel_values",
        "output_name": "logits",
        "output_names": ["logits", "pred_boxes"],
        "input_size": [img_size, img_size],
        "normalization": None,
        "labels": RDD2022_CLASSES,
        "confidence_threshold": args.conf_threshold,
        "min_component_pixels": 12,
        "license_status": "commercial_approved",
        "framework_licenses": {
            "torch": "BSD-3-Clause",
            "transformers": "Apache-2.0",
            "onnxruntime": "MIT",
        },
        "dataset_lineage": {
            "id": "rdd2022_v1",
            "source_url": "https://www.kaggle.com/api/v1/datasets/download/aliabdelmenam/rdd-2022",
            "countries": countries or "ALL",
            "dataset_license": "CC BY 4.0",
            "commercial_eligibility": True,
        },
        "training_metrics_summary": {
            "best_epoch": int(ckpt.get("epoch", 0)),
            "test_map50": test_metrics["map50"],
            "per_class_ap50": test_metrics["per_class_ap50"],
            "onnx_parity_max_logits_diff": parity_report["max_logits_abs_diff"],
            "onnx_parity_max_boxes_diff": parity_report["max_boxes_abs_diff"],
        },
        "exported_at_utc": datetime.now(timezone.utc).isoformat(),
    }

    (args.output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    (args.output_dir / "eval_metrics.json").write_text(json.dumps(test_metrics, indent=2), encoding="utf-8")
    (args.output_dir / "parity_report.json").write_text(json.dumps(parity_report, indent=2), encoding="utf-8")
    print(json.dumps({"metadata": metadata, "eval_metrics": test_metrics, "parity": parity_report}, indent=2))


if __name__ == "__main__":
    main()
