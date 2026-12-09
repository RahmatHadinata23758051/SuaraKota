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
    discover_extra_pothole_samples,
    discover_rdd2022_samples,
)
from parity_utils import (
    compute_detection_parity,
    cxcywh_to_xyxy,
    decode_rtdetr_outputs,
    evaluate_map50_from_arrays,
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
    conf_threshold: float = 0.35,
    map_subset_size: int = 64,
    parity_report_path: Path | None = None,
) -> dict[str, Any]:
    wrapper = RtDetrOnnxWrapper(model_cpu).eval()
    dummy = torch.randn(1, 3, img_size, img_size, dtype=torch.float32)

    def _run_export(exporter_mode: str) -> int:
        if exporter_mode == "legacy_opset17":
            opset = 17
            torch.onnx.export(
                wrapper,
                dummy,
                str(onnx_path),
                export_params=True,
                opset_version=opset,
                do_constant_folding=True,
                input_names=["pixel_values"],
                output_names=["logits", "pred_boxes"],
                dynamo=False,
            )
            return opset

        opset = 18
        try:
            torch.onnx.export(
                wrapper,
                dummy,
                str(onnx_path),
                export_params=True,
                opset_version=opset,
                do_constant_folding=True,
                input_names=["pixel_values"],
                output_names=["logits", "pred_boxes"],
                dynamo=True,
                external_data=False,
            )
        except TypeError:
            torch.onnx.export(
                wrapper,
                dummy,
                str(onnx_path),
                export_params=True,
                opset_version=opset,
                input_names=["pixel_values"],
                output_names=["logits", "pred_boxes"],
                dynamo=True,
            )
        # Ensure ONNX weights are self-contained inside model.onnx
        loaded = onnx.load(str(onnx_path), load_external_data=True)
        onnx.save_model(loaded, str(onnx_path), save_as_external_data=False)
        return opset

    def _verify_onnx(exporter_mode: str, opset_version: int) -> dict[str, Any]:
        onnx_model = onnx.load(str(onnx_path))
        onnx.checker.check_model(onnx_model)

        sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
        sample_count = min(max(16, parity_samples), len(test_ds))
        subset_count = min(max(sample_count, map_subset_size), len(test_ds))

        pt_pairs: list[tuple[np.ndarray, np.ndarray]] = []
        ort_pairs: list[tuple[np.ndarray, np.ndarray]] = []
        pt_preds_map: dict[int, list[tuple[int, float, np.ndarray]]] = {}
        ort_preds_map: dict[int, list[tuple[int, float, np.ndarray]]] = {}
        gts_by_img: dict[int, list[tuple[int, np.ndarray]]] = {}

        for idx in range(subset_count):
            pixel_values, tgt = test_ds[idx]
            x = pixel_values.unsqueeze(0)
            pt_logits, pt_boxes = wrapper(x)
            ort_logits, ort_boxes = sess.run(["logits", "pred_boxes"], {"pixel_values": x.numpy()})

            pt_l = pt_logits[0].numpy()
            pt_b = pt_boxes[0].numpy()
            ort_l = ort_logits[0]
            ort_b = ort_boxes[0]

            if idx < sample_count:
                pt_pairs.append((pt_l, pt_b))
                ort_pairs.append((ort_l, ort_b))

            pt_preds_map[idx] = decode_rtdetr_outputs(pt_l, pt_b, conf_thr=0.25, iou_thr=0.50)
            ort_preds_map[idx] = decode_rtdetr_outputs(ort_l, ort_b, conf_thr=0.25, iou_thr=0.50)

            gt_cls = tgt["class_labels"].numpy().tolist()
            gt_xyxy = cxcywh_to_xyxy(tgt["boxes"].numpy())
            gts_by_img[idx] = [(int(c), box) for c, box in zip(gt_cls, gt_xyxy)]

        det_parity = compute_detection_parity(
            pt_pairs=pt_pairs,
            ort_pairs=ort_pairs,
            conf_thr=conf_threshold,
            iou_match_thr=0.50,
        )
        pt_subset_map50 = evaluate_map50_from_arrays(pt_preds_map, gts_by_img, num_classes=len(RDD2022_CLASSES))
        ort_subset_map50 = evaluate_map50_from_arrays(ort_preds_map, gts_by_img, num_classes=len(RDD2022_CLASSES))
        map50_abs_diff = round(abs(pt_subset_map50 - ort_subset_map50), 6)

        raw_parity_ok = bool(
            det_parity["raw_max_logits_abs_diff"] < 5e-2
            and det_parity["raw_max_boxes_abs_diff"] < 5e-3
        )
        detection_parity_ok = bool(
            det_parity["detection_f1"] >= 0.95
            and det_parity["mean_matched_iou"] >= 0.97
            and det_parity["max_matched_score_diff"] <= 0.03
            and map50_abs_diff <= 0.015
        )
        parity_passed = bool(raw_parity_ok or detection_parity_ok)

        return {
            "exporter_mode": exporter_mode,
            "opset_version": opset_version,
            "provider": "CPUExecutionProvider",
            "samples_checked": sample_count,
            "map_subset_samples_checked": subset_count,
            "max_logits_abs_diff": det_parity["raw_max_logits_abs_diff"],
            "max_boxes_abs_diff": det_parity["raw_max_boxes_abs_diff"],
            **det_parity,
            "pt_subset_map50": pt_subset_map50,
            "ort_subset_map50": ort_subset_map50,
            "map50_abs_diff": map50_abs_diff,
            "raw_parity_ok": raw_parity_ok,
            "detection_parity_ok": detection_parity_ok,
            "parity_passed": parity_passed,
        }

    report: dict[str, Any] = {}
    errors: list[str] = []
    for mode in ("legacy_opset17", "dynamo_opset18"):
        try:
            opset_ver = _run_export(mode)
            report = _verify_onnx(mode, opset_ver)
            if report["parity_passed"]:
                break
        except Exception as exc:
            errors.append(f"{mode}: {exc}")

    if parity_report_path is not None and report:
        parity_report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    if not report or not report.get("parity_passed", False):
        raise RuntimeError(f"ONNX parity check failed: report={report or errors}")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate RDD2022 RT-DETR & export ONNX")
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--model-version", type=str, default="road-rdd2022-v1")
    parser.add_argument("--dataset-id", type=str, default="rdd2022_v1")
    parser.add_argument("--extra-pothole-dirs", nargs="*", type=Path, default=None)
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

    extra_test_samples = []
    extra_sources_meta: list[str] = []
    if args.extra_pothole_dirs:
        for edir in args.extra_pothole_dirs:
            esp, eaud = discover_extra_pothole_samples(edir)
            extra_test_samples.extend(esp["test"])
            extra_sources_meta.append(str(eaud["source"]))

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = build_rtdetr_model(pretrained_id, attn_implementation="eager")
    model.load_state_dict(ckpt["model_state"])
    model.to(device)
    test_metrics = evaluate_map50(model, test_loader, device=device, conf_thr=args.conf_threshold)

    extra_test_metrics: dict[str, Any] | None = None
    if extra_test_samples:
        extra_test_ds = Rdd2022DetectionDataset(extra_test_samples, img_size=img_size, augment=False)
        extra_test_loader = DataLoader(
            extra_test_ds,
            batch_size=args.batch_size,
            shuffle=False,
            num_workers=0,
            collate_fn=collate_rtdetr,
        )
        extra_test_metrics = evaluate_map50(
            model,
            extra_test_loader,
            device=device,
            conf_thr=args.conf_threshold,
        )
        parity_ds = Rdd2022DetectionDataset(
            splits["test"][:32] + extra_test_samples[:32],
            img_size=img_size,
            augment=False,
        )
    else:
        parity_ds = test_ds

    eval_payload: dict[str, Any] = dict(test_metrics)
    if extra_test_metrics is not None:
        eval_payload["closeup_pothole_test"] = extra_test_metrics
    (args.output_dir / "eval_metrics.json").write_text(json.dumps(eval_payload, indent=2), encoding="utf-8")

    model_cpu = model.cpu().eval()
    onnx_path = args.output_dir / "model.onnx"
    parity_report_path = args.output_dir / "parity_report.json"
    parity_report = export_and_verify_parity(
        model_cpu=model_cpu,
        test_ds=parity_ds,
        img_size=img_size,
        onnx_path=onnx_path,
        parity_samples=args.parity_samples,
        conf_threshold=args.conf_threshold,
        parity_report_path=parity_report_path,
    )

    digest = sha256_file(onnx_path)
    lineage: dict[str, Any] = {
        "id": args.dataset_id,
        "source_url": "https://www.kaggle.com/api/v1/datasets/download/aliabdelmenam/rdd-2022",
        "countries": countries or "ALL",
        "dataset_license": "CC BY 4.0",
        "commercial_eligibility": True,
    }
    if extra_sources_meta:
        lineage["extra_sources"] = [
            {"name": s, "license": "DbCL v1.0 / MIT"} for s in extra_sources_meta
        ]

    training_summary: dict[str, Any] = {
        "best_epoch": int(ckpt.get("epoch", 0)),
        "test_map50": test_metrics["map50"],
        "per_class_ap50": test_metrics["per_class_ap50"],
        "onnx_parity_max_logits_diff": parity_report["max_logits_abs_diff"],
        "onnx_parity_max_boxes_diff": parity_report["max_boxes_abs_diff"],
    }
    if extra_test_metrics is not None:
        training_summary["rdd_test_map50"] = test_metrics["map50"]
        training_summary["closeup_pothole_test_ap50"] = extra_test_metrics["per_class_ap50"].get(
            "pothole", extra_test_metrics["map50"]
        )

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
        "dataset_lineage": lineage,
        "training_metrics_summary": training_summary,
        "exported_at_utc": datetime.now(timezone.utc).isoformat(),
    }

    (args.output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    (args.output_dir / "eval_metrics.json").write_text(json.dumps(eval_payload, indent=2), encoding="utf-8")
    (args.output_dir / "parity_report.json").write_text(json.dumps(parity_report, indent=2), encoding="utf-8")
    print(json.dumps({"metadata": metadata, "eval_metrics": eval_payload, "parity": parity_report}, indent=2))


if __name__ == "__main__":
    main()
