"""Generate a deterministic, MIT-licensed tiny ONNX waste segmentation fixture & metadata for M5 tests."""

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
WASTE_MODEL_PATH = FIXTURES_DIR / "synthetic_waste_seg_v1.onnx"
WASTE_META_PATH = FIXTURES_DIR / "waste_seg_fixture_meta.json"
VALID_WASTE_PNG_PATH = FIXTURES_DIR / "synthetic_waste_pile_valid.png"
CLEAN_NEG_WASTE_PNG_PATH = FIXTURES_DIR / "synthetic_waste_clean_negative.png"

IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
CLASSES = ["background", "waste_pile"]


def build_waste_seg_onnx_model(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Build a 1x1 pixelwise Conv ONNX model (1,3,64,64) -> (1,2,64,64).

    Channel 1 (waste_pile) responds strongly to orange/yellow/warm bright bag tones.
    """
    conv_w = np.zeros((2, 3, 1, 1), dtype=np.float32)
    conv_b = np.array([0.0, -3.5], dtype=np.float32)
    # Positive on Red+Green, negative on Blue -> strongly activates warm orange/yellow litter piles
    conv_w[1, 0, 0, 0] = 2.0
    conv_w[1, 1, 0, 0] = 1.2
    conv_w[1, 2, 0, 0] = -2.2

    x_info = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 64, 64])
    y_info = helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 2, 64, 64])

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
        "suarakota_m5_synthetic_waste_seg",
        [x_info],
        [y_info],
        initializer=[w_tensor, b_tensor],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.checker.check_model(model)
    onnx.save(model, str(path))
    return conv_w, conv_b


def numpy_waste_seg_reference(x: np.ndarray, conv_w: np.ndarray, conv_b: np.ndarray) -> np.ndarray:
    logits = np.einsum("nchw,oc->nohw", x, conv_w[:, :, 0, 0]) + conv_b.reshape(1, 2, 1, 1)
    return logits.astype(np.float32)


def generate_m5_synthetic_images() -> None:
    """Create crisp synthetic urban ground images with waste piles vs clean street negative."""
    img = Image.new("RGB", (640, 480), color=(145, 165, 185))
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 120, 640, 480], fill=(108, 112, 118))  # concrete ground
    for x in range(40, 640, 90):
        draw.line([(x, 120), (x, 480)], fill=(122, 126, 130), width=4)
    # Warm-colored scattered waste pile clusters across multiple 4x4 grid cells
    draw.rectangle([90, 220, 230, 340], fill=(230, 165, 40), outline=(190, 120, 25), width=3)
    draw.ellipse([260, 270, 390, 385], fill=(235, 145, 35))
    draw.rectangle([420, 320, 560, 440], fill=(225, 175, 45))
    img.save(VALID_WASTE_PNG_PATH, format="PNG")

    # Clean street negative (no warm waste clusters)
    clean = Image.new("RGB", (640, 480), color=(145, 165, 185))
    c_draw = ImageDraw.Draw(clean)
    c_draw.rectangle([0, 120, 640, 480], fill=(108, 112, 118))
    for x in range(40, 640, 90):
        c_draw.line([(x, 120), (x, 480)], fill=(130, 134, 138), width=4)
    clean.save(CLEAN_NEG_WASTE_PNG_PATH, format="PNG")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ensure_waste_seg_fixture() -> dict:
    WASTE_MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    conv_w, conv_b = build_waste_seg_onnx_model(WASTE_MODEL_PATH)
    generate_m5_synthetic_images()

    sample = np.asarray(Image.open(VALID_WASTE_PNG_PATH).convert("RGB").resize((64, 64)), dtype=np.float32) / 255.0
    mean = np.asarray(IMAGENET_MEAN, dtype=np.float32).reshape(1, 1, 3)
    std = np.asarray(IMAGENET_STD, dtype=np.float32).reshape(1, 1, 3)
    nchw = np.transpose((sample - mean) / std, (2, 0, 1))[None, ...].astype(np.float32)

    ref_logits = numpy_waste_seg_reference(nchw, conv_w, conv_b)
    sess = ort.InferenceSession(str(WASTE_MODEL_PATH), providers=["CPUExecutionProvider"])
    ort_logits = sess.run(["logits"], {"input": nchw})[0]
    max_abs_diff = float(np.max(np.abs(ref_logits - ort_logits)))
    assert max_abs_diff < 1e-5, f"Waste fixture parity failed: {max_abs_diff}"

    meta = {
        "schema_version": "1.0",
        "category": "waste",
        "model_version": "waste-seg-fixture-v1",
        "kind": "waste_segmentation_onnx",
        "scoring_version": "vsi_waste_v1",
        "artifact_file": WASTE_MODEL_PATH.name,
        "artifact_digest": sha256_file(WASTE_MODEL_PATH),
        "input_name": "input",
        "output_name": "logits",
        "input_size": [64, 64],
        "normalization": {"mean": list(IMAGENET_MEAN), "std": list(IMAGENET_STD)},
        "labels": CLASSES,
        "confidence_threshold": 0.45,
        "min_component_pixels": 6,
        "license_status": "commercial_approved",
        "dataset_lineage": {
            "id": "synthetic_m5_fixture",
            "dataset_license": "MIT (synthetic deterministic test fixture)",
            "commercial_eligibility": True,
        },
        "parity_max_abs_diff": max_abs_diff,
    }
    WASTE_META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


if __name__ == "__main__":
    print(json.dumps(ensure_waste_seg_fixture(), indent=2))
