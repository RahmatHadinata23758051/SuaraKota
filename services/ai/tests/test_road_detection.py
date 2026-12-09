"""Unit tests for RDD2022 bounding-box object detection inference & NMS/ROI logic."""

from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
from unittest.mock import patch

import numpy as np
import onnx
from onnx import TensorProto, helper
from PIL import Image, ImageDraw

os.environ.setdefault("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")

from app.annotate import render_annotated_image  # noqa: E402
from app.main import run_onnx_on_bytes  # noqa: E402
from app.registry import ModelRegistry, sha256_file  # noqa: E402
from app.vsi import extract_detection_objects  # noqa: E402


def _build_dummy_detection_onnx(path: Path) -> None:
    inp = helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, [1, 3, 128, 128])
    out_logits = helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 3, 4])
    out_boxes = helper.make_tensor_value_info("pred_boxes", TensorProto.FLOAT, [1, 3, 4])

    # Query 0: strong pothole at bottom center [0.5, 0.7, 0.25, 0.2]
    # Query 1: overlapping lower-conf duplicate (should be suppressed by NMS)
    # Query 2: false positive in top sky [0.5, 0.1, 0.2, 0.15] (should be filtered by ROI)
    logits_const = np.array(
        [
            [
                [-5.0, -5.0, -5.0, 3.0],
                [-5.0, -5.0, -5.0, 1.5],
                [-5.0, -5.0, -5.0, 4.0],
            ]
        ],
        dtype=np.float32,
    )
    boxes_const = np.array(
        [
            [
                [0.50, 0.70, 0.25, 0.20],
                [0.51, 0.71, 0.24, 0.20],
                [0.50, 0.10, 0.20, 0.15],
            ]
        ],
        dtype=np.float32,
    )

    n_reduce = helper.make_node("ReduceSum", ["pixel_values"], ["sum_all"], keepdims=0)
    n_zero = helper.make_node(
        "Mul",
        ["sum_all", helper.make_tensor("zero_s", TensorProto.FLOAT, [], [0.0]).name],
        ["zero_scalar"],
    )
    # Use Identity/Constant plus zero_scalar so input tensor stays connected cleanly
    c_logits = helper.make_node(
        "Constant",
        [],
        ["c_logits"],
        value=helper.make_tensor("t_logits", TensorProto.FLOAT, [1, 3, 4], logits_const.flatten().tolist()),
    )
    c_boxes = helper.make_node(
        "Constant",
        [],
        ["c_boxes"],
        value=helper.make_tensor("t_boxes", TensorProto.FLOAT, [1, 3, 4], boxes_const.flatten().tolist()),
    )
    c_zero = helper.make_node(
        "Constant",
        [],
        ["zero_s"],
        value=helper.make_tensor("t_zero", TensorProto.FLOAT, [1], [0.0]),
    )
    n_logits = helper.make_node("Add", ["c_logits", "zero_scalar"], ["logits"])
    n_boxes = helper.make_node("Add", ["c_boxes", "zero_scalar"], ["pred_boxes"])

    # Rebuild zero node referencing Constant c_zero cleanly
    n_zero = helper.make_node("Mul", ["sum_all", "zero_s"], ["zero_scalar"])

    graph = helper.make_graph(
        [n_reduce, c_zero, n_zero, c_logits, c_boxes, n_logits, n_boxes],
        "dummy_rtdetr",
        [inp],
        [out_logits, out_boxes],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    path.write_bytes(model.SerializeToString())


def test_extract_detection_objects_nms_and_roi_filter() -> None:
    roi = np.zeros((128, 128), dtype=bool)
    roi[40:, :] = True
    labels = ["longitudinal_crack", "transverse_crack", "alligator_crack", "pothole"]
    logits = np.array(
        [
            [-4.0, -4.0, -4.0, 2.5],  # valid pothole
            [-4.0, -4.0, -4.0, 1.2],  # overlaps query 0 (IoU > 0.5 -> suppressed)
            [-4.0, -4.0, -4.0, 3.0],  # top band sky y=0.1 -> ROI overlap < 0.2 -> filtered
            [1.8, -4.0, -4.0, -4.0],  # separate crack at lower-left
        ],
        dtype=np.float32,
    )
    boxes = np.array(
        [
            [0.60, 0.70, 0.24, 0.20],
            [0.61, 0.70, 0.24, 0.20],
            [0.50, 0.10, 0.20, 0.14],
            [0.22, 0.75, 0.16, 0.18],
        ],
        dtype=np.float32,
    )
    objects, union_orig, largest_orig = extract_detection_objects(
        logits_qc=logits,
        boxes_q4=boxes,
        roi_mask=roi,
        labels=labels,
        orig_w=640,
        orig_h=480,
        conf_threshold=0.35,
    )
    assert len(objects) == 2
    assert objects[0]["class"] == "pothole"
    assert objects[1]["class"] == "longitudinal_crack"
    assert union_orig > 0 and largest_orig > 0


def test_road_detection_onnx_e2e_and_annotate(tmp_path: Path) -> None:
    model_dir = tmp_path / "road_damage" / "road-rdd2022-test-v1"
    model_dir.mkdir(parents=True)
    onnx_path = model_dir / "model.onnx"
    _build_dummy_detection_onnx(onnx_path)
    meta = {
        "schema_version": "1.0",
        "category": "road_damage",
        "model_version": "road-rdd2022-test-v1",
        "kind": "road_detection_onnx",
        "scoring_version": "vsi_road_v1",
        "artifact_file": "model.onnx",
        "artifact_digest": sha256_file(onnx_path),
        "input_name": "pixel_values",
        "output_name": "logits",
        "output_names": ["logits", "pred_boxes"],
        "input_size": [128, 128],
        "labels": ["longitudinal_crack", "transverse_crack", "alligator_crack", "pothole"],
        "confidence_threshold": 0.35,
        "min_component_pixels": 12,
        "license_status": "commercial_approved",
    }
    (model_dir / "metadata.json").write_text(json.dumps(meta), encoding="utf-8")

    # Sharp asphalt road photo (lower 70% textured grey road band)
    rng = np.random.default_rng(7)
    arr = rng.integers(85, 130, size=(360, 480, 3), dtype=np.uint8)
    img = Image.fromarray(arr, mode="RGB")
    draw = ImageDraw.Draw(img)
    draw.ellipse([180, 220, 300, 290], fill=(45, 45, 48))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    raw_bytes = buf.getvalue()

    reg = ModelRegistry(models_dir=tmp_path)
    with patch("app.main.get_registry", return_value=reg):
        res = run_onnx_on_bytes(raw_bytes, "road_damage", "road-rdd2022-test-v1")

    assert res["status"] == "succeeded"
    assert isinstance(res["visual_score"], float) and 0.0 < res["visual_score"] <= 100.0
    assert len(res["objects"]) == 1
    assert res["objects"][0]["class"] == "pothole"
    assert res["objects"][0]["confidence"] > 0.9

    ann_bytes, out_w, out_h = render_annotated_image(raw_bytes, res["objects"])
    assert ann_bytes.startswith(b"\xff\xd8")
    assert (out_w, out_h) == (480, 360)


def test_extract_detection_objects_suppresses_moderate_overlap_and_nested_boxes() -> None:
    roi = np.ones((128, 128), dtype=bool)
    labels = ["longitudinal_crack", "transverse_crack", "alligator_crack", "pothole"]
    logits = np.array(
        [
            [-4.0, -4.0, -4.0, 2.2],  # highest conf pothole [0.25..0.55, 0.45..0.75]
            [-4.0, -4.0, -4.0, 1.8],  # shifted overlapping duplicate (IoU ~0.44 -> suppressed at 0.38)
            [-4.0, -4.0, -4.0, 1.4],  # small nested box inside query 0 (containment=1.0 -> suppressed)
            [-4.0, -4.0, -4.0, 1.1],  # separate distant pothole on right [0.75..0.95, 0.55..0.75] -> kept
        ],
        dtype=np.float32,
    )
    boxes = np.array(
        [
            [0.40, 0.60, 0.30, 0.30],
            [0.50, 0.60, 0.30, 0.30],
            [0.40, 0.60, 0.14, 0.14],
            [0.85, 0.65, 0.18, 0.20],
        ],
        dtype=np.float32,
    )
    objects, _, _ = extract_detection_objects(
        logits_qc=logits,
        boxes_q4=boxes,
        roi_mask=roi,
        labels=labels,
        orig_w=640,
        orig_h=480,
        conf_threshold=0.35,
    )
    assert len(objects) == 2
    assert objects[0]["confidence"] > objects[1]["confidence"]
    assert objects[1]["bbox_xyxy"][0] >= 480
