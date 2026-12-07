"""M0 PoC tests for Python FastAPI + ONNX Runtime CPU service."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

os.environ.setdefault("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")

from app.main import app, run_onnx_on_bytes  # noqa: E402
from fixtures.generate_fixture import (  # noqa: E402
    BLURRY_PNG_PATH,
    MODEL_PATH,
    VALID_PNG_PATH,
    build_tiny_onnx_model,
    generate_synthetic_images,
    numpy_reference,
)
import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402
from PIL import Image  # noqa: E402

client = TestClient(app)


def ensure_fixtures() -> None:
    if not MODEL_PATH.exists() or not VALID_PNG_PATH.exists() or not BLURRY_PNG_PATH.exists():
        build_tiny_onnx_model(MODEL_PATH)
        generate_synthetic_images()


def test_onnx_parity_against_numpy_reference() -> None:
    weights = build_tiny_onnx_model(MODEL_PATH)
    generate_synthetic_images()
    sample = np.asarray(Image.open(VALID_PNG_PATH).convert("RGB").resize((64, 64)), dtype=np.float32) / 255.0
    nchw = np.transpose(sample, (2, 0, 1))[None, ...].astype(np.float32)
    ref_logits = numpy_reference(nchw, *weights)
    sess = ort.InferenceSession(str(MODEL_PATH), providers=["CPUExecutionProvider"])
    ort_logits = sess.run(["logits"], {"input": nchw})[0]
    max_diff = float(np.max(np.abs(ref_logits - ort_logits)))
    assert max_diff < 1e-5


def test_blurry_image_returns_unable_and_null_score() -> None:
    ensure_fixtures()
    res = run_onnx_on_bytes(BLURRY_PNG_PATH.read_bytes(), "road_damage", "synthetic-poc-1")
    assert res["status"] == "unable_to_assess"
    assert res["visual_score"] is None
    assert "blurry_or_low_detail" in res["quality_flags"]


def test_valid_image_returns_succeeded_and_score() -> None:
    ensure_fixtures()
    res = run_onnx_on_bytes(VALID_PNG_PATH.read_bytes(), "road_damage", "synthetic-poc-1")
    assert res["status"] == "succeeded"
    assert isinstance(res["visual_score"], float)
    assert 0.0 <= res["visual_score"] <= 100.0
    assert res["objects"][0]["class"] == "pothole"


def test_internal_auth_and_ssrf_guard() -> None:
    ensure_fixtures()
    # Missing token -> 401
    r1 = client.post(
        "/internal/inference",
        json={
            "schema_version": "1.0",
            "job_id": "j1",
            "report_id": "r1",
            "category": "road_damage",
            "model_version": "synthetic-poc-1",
            "s3_key": "media/test.png",
            "sha256": "0" * 64,
        },
    )
    assert r1.status_code == 401

    # External URL SSRF attempt -> 422
    r2 = client.post(
        "/internal/inference",
        headers={"X-Internal-Service-Token": os.environ["INTERNAL_AI_SERVICE_TOKEN"]},
        json={
            "schema_version": "1.0",
            "job_id": "j1",
            "report_id": "r1",
            "category": "road_damage",
            "model_version": "synthetic-poc-1",
            "s3_key": "http://169.254.169.254/latest/meta-data/",
            "sha256": "0" * 64,
        },
    )
    assert r2.status_code == 422


def test_internal_inference_with_sha256_check() -> None:
    ensure_fixtures()
    raw = VALID_PNG_PATH.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()

    class FakeBody:
        def read(self) -> bytes:
            return raw

    class FakeS3:
        def get_object(self, Bucket: str, Key: str):
            return {"Body": FakeBody()}

    with patch("app.main.get_s3_client", return_value=FakeS3()):
        resp = client.post(
            "/internal/inference",
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_AI_SERVICE_TOKEN"]},
            json={
                "schema_version": "1.0",
                "job_id": "j2",
                "report_id": "r2",
                "category": "road_damage",
                "model_version": "synthetic-poc-1",
                "s3_key": "media/valid.png",
                "sha256": digest,
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "succeeded"
    assert body["visual_score"] is not None
