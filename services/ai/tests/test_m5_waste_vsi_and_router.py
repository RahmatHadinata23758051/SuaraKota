"""M5 unit tests for VSI_waste, 4x4 grid dispersion, quality gates, and waste/road category isolation."""

from __future__ import annotations

import hashlib
import os
from unittest.mock import patch

from fastapi.testclient import TestClient
import numpy as np

os.environ.setdefault("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")

from app.main import app, get_registry, run_onnx_on_bytes  # noqa: E402
from app.vsi import compute_grid_dispersion, compute_waste_vsi  # noqa: E402
from fixtures.generate_road_seg_fixture import DARK_PNG_PATH, ensure_road_seg_fixture  # noqa: E402
from fixtures.generate_waste_seg_fixture import (  # noqa: E402
    CLEAN_NEG_WASTE_PNG_PATH,
    VALID_WASTE_PNG_PATH,
    ensure_waste_seg_fixture,
)

client = TestClient(app)


def test_vsi_waste_docs04_example_bounds_and_dispersion() -> None:
    # Missing ROI or zero detections MUST return None
    assert compute_waste_vsi(0, 100, 60.0, [{"class": "waste_pile"}]) == (None, None)
    assert compute_waste_vsi(400000, 0, 0.0, []) == (None, None)

    # docs/04 sec 6 exact worked example: A=70, T=50, D=60 -> 62.0
    # A=70 with a_ref=0.30 => union / roi = 0.21
    vsi_doc, comp_doc = compute_waste_vsi(
        roi_pixels=100000,
        waste_union_pixels=21000,
        dispersion_d=60.0,
        objects=[{"class": "waste_pile"}],
    )
    assert vsi_doc == 62.0
    assert comp_doc is not None
    assert comp_doc["A"] == 70.0
    assert comp_doc["T"] == 50.0
    assert comp_doc["D"] == 60.0
    assert comp_doc["level"] == "moderate"

    # Grid dispersion unit check: occupy 4 out of 16 cells (coverage >= 5%) -> D = 25.0
    roi = np.ones((64, 64), dtype=bool)
    union = np.zeros((64, 64), dtype=bool)
    union[0:16, 0:16] = True
    union[16:32, 16:32] = True
    union[32:48, 32:48] = True
    union[48:64, 48:64] = True
    disp, occ, active = compute_grid_dispersion(union, roi)
    assert active == 16
    assert occ == 4
    assert disp == 25.0


def test_m5_waste_fixture_inference_quality_gates_and_category_mismatch() -> None:
    ensure_road_seg_fixture()
    ensure_waste_seg_fixture()
    get_registry().reload()

    res_ok = run_onnx_on_bytes(VALID_WASTE_PNG_PATH.read_bytes(), "waste", "waste-seg-fixture-v1")
    assert res_ok["status"] == "succeeded"
    assert 0.0 < float(res_ok["visual_score"]) <= 100.0
    assert res_ok["vsi_components"]["scoring_version"] == "vsi_waste_v1"
    assert res_ok["vsi_components"]["occupied_cells"] >= 2
    assert res_ok["objects"][0]["class"] == "waste_pile"

    res_neg = run_onnx_on_bytes(CLEAN_NEG_WASTE_PNG_PATH.read_bytes(), "waste", "waste-seg-fixture-v1")
    assert res_neg["status"] == "unable_to_assess"
    assert res_neg["visual_score"] is None
    assert "no_reliable_detections" in res_neg["quality_flags"]

    res_dark = run_onnx_on_bytes(DARK_PNG_PATH.read_bytes(), "waste", "waste-seg-fixture-v1")
    assert res_dark["status"] == "unable_to_assess"
    assert res_dark["visual_score"] is None
    assert "too_dark_underexposed" in res_dark["quality_flags"]

    raw = VALID_WASTE_PNG_PATH.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()

    class FakeBody:
        def read(self) -> bytes:
            return raw

    class FakeS3:
        def get_object(self, Bucket: str, Key: str):
            return {"Body": FakeBody()}

    headers = {"X-Internal-Service-Token": os.environ["INTERNAL_AI_SERVICE_TOKEN"]}
    with patch("app.main.get_s3_client", return_value=FakeS3()):
        # Cross-category mismatch: waste model for road_damage MUST return 422
        r_cross = client.post(
            "/internal/inference",
            headers=headers,
            json={
                "job_id": "j-w1",
                "report_id": "r-w1",
                "category": "road_damage",
                "model_version": "waste-seg-fixture-v1",
                "s3_key": "media/waste.png",
                "sha256": digest,
            },
        )
        assert r_cross.status_code == 422
