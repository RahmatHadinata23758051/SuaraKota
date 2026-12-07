"""M4 unit tests for AI road segmentation fixture, VSI scoring, quality gates, and category router."""

from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image

os.environ.setdefault("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")

from app.main import app, get_registry, run_onnx_on_bytes  # noqa: E402
from app.registry import ModelRegistry  # noqa: E402
from app.vsi import compute_road_vsi  # noqa: E402
from fixtures.generate_road_seg_fixture import (  # noqa: E402
    DARK_PNG_PATH,
    INTACT_NEG_PNG_PATH,
    NO_ROI_PNG_PATH,
    VALID_POTHOLE_PNG_PATH,
    ensure_road_seg_fixture,
)

client = TestClient(app)


def test_vsi_bounds_monotonicity_and_missing_unknown_guard() -> None:
    # Missing ROI or zero objects MUST return None (never 0.0)
    assert compute_road_vsi(0, 100, 100, [{"class": "pothole"}]) == (None, None)
    assert compute_road_vsi(480000, 0, 0, []) == (None, None)

    # Known docs/04 baseline example approximation: roi=480k, union=72k, largest=48k, 1 pothole
    vsi_doc, comp_doc = compute_road_vsi(
        roi_pixels=480000,
        damage_union_pixels=72000,
        largest_damage_pixels=48000,
        objects=[{"class": "pothole"}],
    )
    assert vsi_doc == 62.5
    assert comp_doc is not None
    assert comp_doc["A"] == 60.0
    assert comp_doc["T"] == 90.0
    assert comp_doc["N"] == 10.0
    assert comp_doc["M"] == 66.67
    assert comp_doc["level"] == "moderate"

    # Monotonicity: larger area + higher class severity => higher score, bounded in [0, 100]
    vsi_small, _ = compute_road_vsi(480000, 12000, 12000, [{"class": "patching"}])
    vsi_large, _ = compute_road_vsi(
        480000,
        300000,
        200000,
        [{"class": "pothole"} for _ in range(15)],
    )
    assert vsi_small is not None and vsi_large is not None
    assert 0.0 <= vsi_small < vsi_large <= 100.0


def test_m4_road_fixture_inference_vsi_and_quality_gates() -> None:
    ensure_road_seg_fixture()
    get_registry().reload()

    # 1. Valid sharp road pothole image -> succeeded + VSI components + RLE mask
    res_ok = run_onnx_on_bytes(VALID_POTHOLE_PNG_PATH.read_bytes(), "road_damage", "road-seg-fixture-v1")
    assert res_ok["status"] == "succeeded"
    assert isinstance(res_ok["visual_score"], float)
    assert 0.0 <= res_ok["visual_score"] <= 100.0
    assert res_ok["vsi_components"]["scoring_version"] == "vsi_road_v1"
    assert res_ok["features"]["roi_pixels"] > 0
    assert any(obj["class"] == "pothole" for obj in res_ok["objects"])
    assert "mask_rle" in res_ok["objects"][0]

    # 2. Dark underexposed image -> unable_to_assess + visual_score None
    res_dark = run_onnx_on_bytes(DARK_PNG_PATH.read_bytes(), "road_damage", "road-seg-fixture-v1")
    assert res_dark["status"] == "unable_to_assess"
    assert res_dark["visual_score"] is None
    assert "too_dark_underexposed" in res_dark["quality_flags"]

    # 3. Saturated non-road image -> unable_to_assess (missing_road_roi) + None
    res_no_roi = run_onnx_on_bytes(NO_ROI_PNG_PATH.read_bytes(), "road_damage", "road-seg-fixture-v1")
    assert res_no_roi["status"] == "unable_to_assess"
    assert res_no_roi["visual_score"] is None
    assert "missing_road_roi" in res_no_roi["quality_flags"]

    # 4. Intact negative road image (zero detections) -> unable_to_assess + None (NOT 0.0)
    res_neg = run_onnx_on_bytes(INTACT_NEG_PNG_PATH.read_bytes(), "road_damage", "road-seg-fixture-v1")
    assert res_neg["status"] == "unable_to_assess"
    assert res_neg["visual_score"] is None
    assert "no_reliable_detections" in res_neg["quality_flags"]

    # 5. Resolution too low (< 128px) -> unable_to_assess + None
    tiny_buf = io.BytesIO()
    Image.new("RGB", (64, 64), (100, 100, 100)).save(tiny_buf, format="PNG")
    res_tiny = run_onnx_on_bytes(tiny_buf.getvalue(), "road_damage", "road-seg-fixture-v1")
    assert res_tiny["status"] == "unable_to_assess"
    assert res_tiny["visual_score"] is None
    assert "resolution_too_low" in res_tiny["quality_flags"]


def test_router_category_mismatch_unapproved_and_digest_tamper(tmp_path: Path) -> None:
    ensure_road_seg_fixture()
    get_registry().reload()

    # Non-AI category returns not_applicable without calling S3 failure
    raw = VALID_POTHOLE_PNG_PATH.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()

    class FakeBody:
        def read(self) -> bytes:
            return raw

    class FakeS3:
        def get_object(self, Bucket: str, Key: str):
            return {"Body": FakeBody()}

    headers = {"X-Internal-Service-Token": os.environ["INTERNAL_AI_SERVICE_TOKEN"]}

    # /internal/models requires auth
    assert client.get("/internal/models").status_code == 401
    m_resp = client.get("/internal/models", headers=headers)
    assert m_resp.status_code == 200
    versions = {m["model_version"] for m in m_resp.json()["models"]}
    assert {"synthetic-poc-1", "road-seg-fixture-v1"}.issubset(versions)

    with patch("app.main.get_s3_client", return_value=FakeS3()):
        # Category mismatch: road-seg-fixture-v1 requested for non-AI drainage -> not_applicable
        r_drain = client.post(
            "/internal/inference",
            headers=headers,
            json={
                "job_id": "j1",
                "report_id": "r1",
                "category": "drainage",
                "model_version": "road-seg-fixture-v1",
                "s3_key": "media/test.png",
                "sha256": digest,
            },
        )
        assert r_drain.status_code == 200
        assert r_drain.json()["status"] == "not_applicable"
        assert r_drain.json()["visual_score"] is None

        # Unapproved model version -> 422
        r_bad = client.post(
            "/internal/inference",
            headers=headers,
            json={
                "job_id": "j2",
                "report_id": "r2",
                "category": "road_damage",
                "model_version": "arbitrary-evil-model",
                "s3_key": "media/test.png",
                "sha256": digest,
            },
        )
        assert r_bad.status_code == 422

    # SHA-256 tamper detection inside ModelRegistry
    mod_dir = tmp_path / "models" / "road_damage" / "tampered-v1"
    mod_dir.mkdir(parents=True)
    onnx_copy = mod_dir / "model.onnx"
    onnx_copy.write_bytes(b"corrupted-model-bytes")
    (mod_dir / "metadata.json").write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "category": "road_damage",
                "model_version": "tampered-v1",
                "kind": "road_segmentation_onnx",
                "artifact_file": "model.onnx",
                "artifact_digest": "0" * 64,
                "input_size": [64, 64],
                "labels": ["background", "pothole"],
                "license_status": "commercial_approved",
            }
        ),
        encoding="utf-8",
    )
    reg = ModelRegistry(models_dir=tmp_path / "models")
    spec = reg.resolve("road_damage", "tampered-v1")
    try:
        spec.get_session()
        raise AssertionError("Expected ValueError on tampered digest")
    except ValueError as exc:
        assert "ARTIFACT_DIGEST_MISMATCH" in str(exc)
