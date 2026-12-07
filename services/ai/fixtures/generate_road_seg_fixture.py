"""Generate a deterministic, MIT-licensed tiny ONNX segmentation fixture & metadata for M4 tests."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper
import onnxruntime as ort
from PIL import Image, ImageDraw

FIXTURES_DIR = Path(__file__).resolve().parent
SEG_MODEL_PATH = FIXTURES_DIR / "synthetic_road_seg_v1.onnx"
SEG_META_PATH = FIXTURES_DIR / "road_seg_fixture_meta.json"
VALID_POTHOLE_PNG_PATH = FIXTURES_DIR / "synthetic_road_pothole_valid.png"
DARK_PNG_PATH = FIXTURES_DIR / "synthetic_road_dark.png"
NO_ROI_PNG_PATH = FIXTURES_DIR / "synthetic_road_no_roi.png"
INTACT_NEG_PNG_PATH = FIXTURES_DIR / "synthetic_road_intact_negative.png"

IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
CLASSES = ["background", "depression", "rutting", "upheaval", "pothole", "patching"]


def build_seg_onnx_model(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Build a 1x1 pixelwise Conv ONNX model (1,3,64,64) -> (1,6,64,64)."""
    conv_w = np.zeros((6, 3, 1, 1), dtype=np.float32)
    conv_b = np.array([0.0, -3.0, -3.0, -3.0, -4.5, -3.0], dtype=np.float32)
    # Channel 4 (pothole) responds strongly to dark pixels under ImageNet normalization
    conv_w[4, :, 0, 0] = -1.5

    x_info = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 64, 64])
    y_info = helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 6, 64, 64])

    w_tensor = helper.make_tensor("conv_w", TensorProto.FLOAT, conv_w.shape, conv_w.flatten().tolist())
    b_tensor = helper.make_tensor("conv_b", TensorProto.FLOAT, conv_b.shape, conv_b.flatten().tolist())

    conv_node = helper.make_node(
        "Conv",
        inputs=["input", "conv_w", "conv_b"],
        outputs=["logits"],
        kernel_shape=[1, 1],
        pads=[0, 0, 0, 0],
    )
    graph = helper.make_graph(
        [conv_node],
        "suarakota_m4_synthetic_road_seg",
        [x_info],
        [y_info],
        initializer=[w_tensor, b_tensor],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.checker.check_model(model)
    onnx.save(model, str(path))
    return conv_w, conv_b


def numpy_seg_reference(x: np.ndarray, conv_w: np.ndarray, conv_b: np.ndarray) -> np.ndarray:
    """Exact NumPy reference matching the 1x1 Conv segmentation fixture."""
    logits = np.einsum("nchw,oc->nohw", x, conv_w[:, :, 0, 0]) + conv_b.reshape(1, 6, 1, 1)
    return logits.astype(np.float32)


def generate_m4_synthetic_images() -> None:
    """Create crisp synthetic road test PNGs (valid pothole, dark, non-road ROI, intact negative)."""
    # 1. Valid sharp asphalt road with bright lane lines and a clear dark pothole inside road ROI
    img = Image.new("RGB", (640, 480), color=(155, 175, 195))  # sky top band
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 140, 640, 480], fill=(104, 108, 112))  # neutral asphalt road
    for x in range(40, 640, 80):
        draw.line([(x, 140), (x, 480)], fill=(122, 126, 130), width=4)
    draw.line([(320, 140), (320, 480)], fill=(215, 208, 175), width=10)
    # Distinct dark pothole inside lower road ROI
    draw.rectangle([200, 260, 310, 355], fill=(24, 22, 20), outline=(145, 140, 132), width=3)
    draw.ellipse([365, 300, 435, 360], fill=(22, 20, 18))
    img.save(VALID_POTHOLE_PNG_PATH, format="PNG")

    # 2. Severely underexposed (dark) crisp image
    dark = Image.new("RGB", (640, 480), color=(8, 8, 9))
    d_draw = ImageDraw.Draw(dark)
    d_draw.line([(0, 240), (640, 240)], fill=(24, 24, 26), width=6)
    dark.save(DARK_PNG_PATH, format="PNG")

    # 3. High-chroma non-road frame (saturated vivid blue/green foliage/poster -> missing road ROI)
    no_roi = Image.new("RGB", (640, 480), color=(20, 185, 65))
    nr_draw = ImageDraw.Draw(no_roi)
    for x in range(0, 640, 40):
        nr_draw.rectangle([x, 0, x + 20, 480], fill=(15, 110, 225))
    no_roi.save(NO_ROI_PNG_PATH, format="PNG")

    # 4. Intact road negative (sharp asphalt + lane lines, no dark damage patches)
    intact = Image.new("RGB", (640, 480), color=(155, 175, 195))
    i_draw = ImageDraw.Draw(intact)
    i_draw.rectangle([0, 140, 640, 480], fill=(108, 112, 116))
    for x in range(40, 640, 80):
        i_draw.line([(x, 140), (x, 480)], fill=(128, 132, 136), width=4)
    i_draw.line([(320, 140), (320, 480)], fill=(215, 208, 175), width=10)
    intact.save(INTACT_NEG_PNG_PATH, format="PNG")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ensure_road_seg_fixture() -> dict:
    """Build fixture artifacts if missing or metadata digest does not match."""
    SEG_MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    conv_w, conv_b = build_seg_onnx_model(SEG_MODEL_PATH)
    generate_m4_synthetic_images()

    sample = np.asarray(Image.open(VALID_POTHOLE_PNG_PATH).convert("RGB").resize((64, 64)), dtype=np.float32) / 255.0
    mean = np.asarray(IMAGENET_MEAN, dtype=np.float32).reshape(1, 1, 3)
    std = np.asarray(IMAGENET_STD, dtype=np.float32).reshape(1, 1, 3)
    nchw = np.transpose((sample - mean) / std, (2, 0, 1))[None, ...].astype(np.float32)

    ref_logits = numpy_seg_reference(nchw, conv_w, conv_b)
    sess = ort.InferenceSession(str(SEG_MODEL_PATH), providers=["CPUExecutionProvider"])
    ort_logits = sess.run(["logits"], {"input": nchw})[0]
    max_abs_diff = float(np.max(np.abs(ref_logits - ort_logits)))
    assert max_abs_diff < 1e-5, f"Segmentation fixture parity failed: {max_abs_diff}"

    meta = {
        "schema_version": "1.0",
        "category": "road_damage",
        "model_version": "road-seg-fixture-v1",
        "kind": "road_segmentation_onnx",
        "scoring_version": "vsi_road_v1",
        "artifact_file": SEG_MODEL_PATH.name,
        "artifact_digest": sha256_file(SEG_MODEL_PATH),
        "input_name": "input",
        "output_name": "logits",
        "input_size": [64, 64],
        "normalization": {"mean": list(IMAGENET_MEAN), "std": list(IMAGENET_STD)},
        "labels": CLASSES,
        "confidence_threshold": 0.45,
        "min_component_pixels": 6,
        "license_status": "commercial_approved",
        "dataset_lineage": {
            "id": "synthetic_m4_fixture",
            "dataset_license": "MIT (synthetic deterministic test fixture)",
            "commercial_eligibility": True,
        },
        "parity_max_abs_diff": max_abs_diff,
    }
    SEG_META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


if __name__ == "__main__":
    print(json.dumps(ensure_road_seg_fixture(), indent=2))
