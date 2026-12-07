"""Generate a deterministic, MIT-licensed tiny ONNX test fixture and synthetic PNGs for M0 PoC."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper
import onnxruntime as ort
from PIL import Image, ImageDraw, ImageFilter

FIXTURES_DIR = Path(__file__).resolve().parent
MODEL_PATH = FIXTURES_DIR / "synthetic_poc_v1.onnx"
VALID_PNG_PATH = FIXTURES_DIR / "synthetic_road_valid.png"
BLURRY_PNG_PATH = FIXTURES_DIR / "synthetic_road_blurry.png"
META_PATH = FIXTURES_DIR / "fixture_meta.json"


def build_tiny_onnx_model(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Create a deterministic 1-layer Conv + GlobalAveragePool + Flatten + Gemm ONNX model."""
    rng = np.random.default_rng(seed=20261207)
    conv_w = rng.normal(0.0, 0.25, size=(4, 3, 3, 3)).astype(np.float32)
    conv_b = np.array([0.05, -0.02, 0.03, 0.01], dtype=np.float32)
    gemm_w = rng.normal(0.0, 0.4, size=(2, 4)).astype(np.float32)
    gemm_b = np.array([0.1, -0.1], dtype=np.float32)

    x_info = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 64, 64])
    y_info = helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 2])

    w1 = helper.make_tensor("conv_w", TensorProto.FLOAT, conv_w.shape, conv_w.flatten().tolist())
    b1 = helper.make_tensor("conv_b", TensorProto.FLOAT, conv_b.shape, conv_b.flatten().tolist())
    w2 = helper.make_tensor("gemm_w", TensorProto.FLOAT, gemm_w.shape, gemm_w.flatten().tolist())
    b2 = helper.make_tensor("gemm_b", TensorProto.FLOAT, gemm_b.shape, gemm_b.flatten().tolist())

    conv_node = helper.make_node(
        "Conv",
        inputs=["input", "conv_w", "conv_b"],
        outputs=["conv_out"],
        kernel_shape=[3, 3],
        pads=[1, 1, 1, 1],
    )
    relu_node = helper.make_node("Relu", inputs=["conv_out"], outputs=["relu_out"])
    gap_node = helper.make_node("GlobalAveragePool", inputs=["relu_out"], outputs=["gap_out"])
    flatten_node = helper.make_node("Flatten", inputs=["gap_out"], outputs=["flat_out"], axis=1)
    gemm_node = helper.make_node(
        "Gemm",
        inputs=["flat_out", "gemm_w", "gemm_b"],
        outputs=["logits"],
        transB=1,
    )

    graph = helper.make_graph(
        [conv_node, relu_node, gap_node, flatten_node, gemm_node],
        "suarakota_m0_synthetic_poc",
        [x_info],
        [y_info],
        initializer=[w1, b1, w2, b2],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.checker.check_model(model)
    onnx.save(model, str(path))
    return conv_w, conv_b, gemm_w, gemm_b


def numpy_reference(
    x: np.ndarray,
    conv_w: np.ndarray,
    conv_b: np.ndarray,
    gemm_w: np.ndarray,
    gemm_b: np.ndarray,
) -> np.ndarray:
    """Pure NumPy reference implementation matching the ONNX graph."""
    _, _, h, w = x.shape
    padded = np.pad(x, ((0, 0), (0, 0), (1, 1), (1, 1)), mode="constant")
    conv_out = np.zeros((1, conv_w.shape[0], h, w), dtype=np.float32)
    for oc in range(conv_w.shape[0]):
        acc = np.full((h, w), conv_b[oc], dtype=np.float32)
        for ic in range(3):
            for ky in range(3):
                for kx in range(3):
                    acc += padded[0, ic, ky : ky + h, kx : kx + w] * conv_w[oc, ic, ky, kx]
        conv_out[0, oc] = acc
    relu_out = np.maximum(conv_out, 0.0)
    gap_out = relu_out.mean(axis=(2, 3))
    logits = gap_out @ gemm_w.T + gemm_b
    return logits.astype(np.float32)


def generate_synthetic_images() -> None:
    """Create deterministic sharp and blurry synthetic road-like PNG images (no real citizen data)."""
    img = Image.new("RGB", (640, 480), color=(92, 95, 98))
    draw = ImageDraw.Draw(img)
    # Draw crisp road surface markings and synthetic pothole polygon
    draw.rectangle([0, 120, 640, 480], fill=(70, 72, 76))
    draw.line([(320, 120), (320, 480)], fill=(220, 210, 120), width=8)
    draw.polygon([(190, 240), (310, 225), (345, 315), (210, 340)], fill=(28, 25, 24), outline=(140, 130, 115))
    draw.rectangle([225, 255, 285, 305], fill=(15, 14, 14))
    img.save(VALID_PNG_PATH, format="PNG")

    blurry = img.filter(ImageFilter.GaussianBlur(radius=18))
    blurry.save(BLURRY_PNG_PATH, format="PNG")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    weights = build_tiny_onnx_model(MODEL_PATH)
    generate_synthetic_images()

    sample = np.asarray(Image.open(VALID_PNG_PATH).convert("RGB").resize((64, 64)), dtype=np.float32) / 255.0
    nchw = np.transpose(sample, (2, 0, 1))[None, ...].astype(np.float32)

    ref_logits = numpy_reference(nchw, *weights)
    sess = ort.InferenceSession(str(MODEL_PATH), providers=["CPUExecutionProvider"])
    ort_logits = sess.run(["logits"], {"input": nchw})[0]
    max_abs_diff = float(np.max(np.abs(ref_logits - ort_logits)))
    assert max_abs_diff < 1e-5, f"Parity check failed: {max_abs_diff}"

    meta = {
        "model_version": "synthetic-poc-1",
        "license": "MIT (synthetic M0 PoC fixture)",
        "onnx_sha256": sha256_file(MODEL_PATH),
        "valid_png_sha256": sha256_file(VALID_PNG_PATH),
        "blurry_png_sha256": sha256_file(BLURRY_PNG_PATH),
        "parity_max_abs_diff": max_abs_diff,
    }
    META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
