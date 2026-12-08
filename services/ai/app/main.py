"""SuaraKota Python FastAPI + ONNX Runtime CPU internal inference service (M0 + M4 AI Road)."""

from __future__ import annotations

import hashlib
import hmac
import io
import logging
import os
import re
from pathlib import Path
from typing import Any

import boto3
from botocore.client import Config as BotoConfig
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps
from pydantic import BaseModel, Field

from app.annotate import render_annotated_image
from app.registry import ModelRegistry, ModelSpec
from app.vsi import (
    assess_image_quality_and_roi,
    assess_waste_ground_quality_and_roi,
    compute_grid_dispersion,
    compute_road_vsi,
    compute_waste_vsi,
    extract_detection_objects,
    extract_mask_objects,
    extract_mask_objects_with_union,
    laplacian_sharpness,
)

ROOT_DIR = Path(__file__).resolve().parents[3]
load_dotenv(ROOT_DIR / "infra" / ".env")

INTERNAL_AI_TOKEN = os.environ.get("INTERNAL_AI_SERVICE_TOKEN", "")
S3_ENDPOINT = os.environ.get("S3_ENDPOINT", "http://127.0.0.1:9000")
S3_BUCKET = os.environ.get("S3_BUCKET", "suarakota-private")
S3_ACCESS_KEY = os.environ.get("S3_ACCESS_KEY", "suarakota_s3_dev")
S3_SECRET_KEY = os.environ.get("S3_SECRET_KEY", "sk_dev_s3_secret_change_me")
S3_REGION = os.environ.get("S3_REGION", "us-east-1")
MODEL_PATH = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic_poc_v1.onnx"

KEY_PATTERN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9/_\-.]{2,200}$")
SUPPORTED_CATEGORIES = {"road_damage", "waste"}

app = FastAPI(title="SuaraKota AI Inference (M4 Road)", version="0.4.0")
_registry: ModelRegistry | None = None


def get_registry() -> ModelRegistry:
    global _registry
    if _registry is None:
        _registry = ModelRegistry()
    return _registry


def get_ort_session() -> ort.InferenceSession:
    """Backwards-compatible readiness helper for M0 fixture."""
    spec = get_registry().resolve("road_damage", "synthetic-poc-1")
    return spec.get_session()


def get_s3_client():
    return boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=S3_ACCESS_KEY,
        aws_secret_access_key=S3_SECRET_KEY,
        region_name=S3_REGION,
        config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


class InferenceRequest(BaseModel):
    schema_version: str = Field(default="1.0")
    job_id: str
    report_id: str
    category: str
    model_version: str = Field(default="synthetic-poc-1")
    s3_key: str
    sha256: str


def verify_internal_token(provided: str | None) -> None:
    if not INTERNAL_AI_TOKEN or not provided:
        raise HTTPException(status_code=401, detail="Unauthorized internal caller")
    if not hmac.compare_digest(provided.encode("utf-8"), INTERNAL_AI_TOKEN.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Unauthorized internal caller")


def validate_s3_key(s3_key: str) -> None:
    lowered = s3_key.lower()
    if "://" in lowered or lowered.startswith("/") or ".." in s3_key or not KEY_PATTERN.match(s3_key):
        raise HTTPException(status_code=422, detail="Invalid or disallowed media key (SSRF guard)")


def _run_m0_synthetic_poc(raw_bytes: bytes, category: str, spec: ModelSpec) -> dict[str, Any]:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            width, height = rgb.size
            if width < 64 or height < 64:
                return {
                    "schema_version": "1.0",
                    "category": category,
                    "model_version": spec.model_version,
                    "status": "unable_to_assess",
                    "image": {"width": width, "height": height},
                    "objects": [],
                    "features": None,
                    "visual_score": None,
                    "quality_flags": ["resolution_too_low"],
                    "explanation": "Resolusi foto terlalu rendah untuk dianalisis.",
                }
            gray = np.asarray(rgb.convert("L"), dtype=np.float32)
            sharpness = laplacian_sharpness(gray)
            if sharpness < 15.0:
                return {
                    "schema_version": "1.0",
                    "category": category,
                    "model_version": spec.model_version,
                    "status": "unable_to_assess",
                    "image": {"width": width, "height": height},
                    "objects": [],
                    "features": None,
                    "visual_score": None,
                    "quality_flags": ["blurry_or_low_detail"],
                    "explanation": f"Foto terlalu buram atau minim detail (sharpness={sharpness:.2f}).",
                }
            resized = rgb.resize((64, 64), Image.Resampling.BILINEAR)
            arr = np.asarray(resized, dtype=np.float32) / 255.0
            nchw = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32)
    except Exception as exc:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "status": "unable_to_assess",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "quality_flags": ["invalid_image"],
            "explanation": f"Gambar tidak dapat didekode: {type(exc).__name__}",
        }

    sess = spec.get_session()
    logits = sess.run([spec.output_name], {spec.input_name: nchw})[0][0]
    exp_logits = np.exp(logits - np.max(logits))
    probs = exp_logits / np.sum(exp_logits)
    confidence = float(probs[0])

    roi_pixels = int(width * height * 0.65)
    damage_pixels = int(roi_pixels * min(0.25, max(0.05, confidence * 0.2)))
    vsi = round(min(100.0, max(0.0, 20.0 + confidence * 60.0)), 2)

    label = "pothole" if category == "road_damage" else "waste_pile"
    return {
        "schema_version": "1.0",
        "category": category,
        "model_version": spec.model_version,
        "scoring_version": spec.scoring_version,
        "license_status": spec.license_status,
        "status": "succeeded",
        "image": {"width": width, "height": height},
        "objects": [
            {
                "class": label,
                "confidence": round(confidence, 4),
                "bbox_xyxy": [int(width * 0.25), int(height * 0.4), int(width * 0.55), int(height * 0.72)],
                "mask_ref": "synthetic-mask-1",
            }
        ],
        "features": {
            "roi_pixels": roi_pixels,
            "damage_union_pixels": damage_pixels,
            "largest_damage_pixels": damage_pixels,
            "object_count": 1,
            "sharpness": round(sharpness, 2),
        },
        "visual_score": vsi,
        "vsi_components": None,
        "quality_flags": [],
        "explanation": "Hasil inferensi fixture sintetis M0 (advisory; keputusan tetap di operator).",
    }


def _run_road_segmentation(raw_bytes: bytes, category: str, spec: ModelSpec) -> dict[str, Any]:
    mod_h, mod_w = spec.input_size
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            orig_w, orig_h = rgb.size
    except Exception as exc:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["invalid_image"],
            "explanation": f"Gambar tidak dapat didekode: {type(exc).__name__}",
        }

    qa = assess_image_quality_and_roi(rgb, model_h=mod_h, model_w=mod_w, min_dim=128)
    if not qa.passed:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": {"width": orig_w, "height": orig_h},
            "objects": [],
            "features": {
                "roi_pixels": qa.roi_pixels_orig,
                "roi_method": "heuristic_road_band_v1",
                "road_roi_ratio": qa.road_roi_ratio,
                "sharpness": round(qa.sharpness, 2),
                "mean_luma": round(qa.mean_luma, 2),
            },
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": qa.flags,
            "explanation": qa.explanation or "Kualitas gambar tidak memenuhi syarat penilaian AI.",
        }

    resized = rgb.resize((mod_w, mod_h), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    if spec.mean and spec.std:
        mean = np.asarray(spec.mean, dtype=np.float32).reshape(1, 1, 3)
        std = np.asarray(spec.std, dtype=np.float32).reshape(1, 1, 3)
        arr = (arr - mean) / std
    nchw = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32)

    sess = spec.get_session()
    logits_chw = sess.run([spec.output_name], {spec.input_name: nchw})[0][0]

    det_mask = qa.detection_mask_model if qa.detection_mask_model is not None else qa.roi_mask_model
    objects, union_orig, largest_orig = extract_mask_objects(
        logits_chw=logits_chw,
        roi_mask=det_mask,
        labels=spec.labels,
        orig_w=orig_w,
        orig_h=orig_h,
        conf_threshold=spec.confidence_threshold,
        min_component_pixels=spec.min_component_pixels,
    )
    return _road_assessment_payload(category, spec, orig_w, orig_h, qa, objects, union_orig, largest_orig)

def _road_assessment_payload(
    category: str,
    spec: ModelSpec,
    orig_w: int,
    orig_h: int,
    qa: Any,
    objects: list[dict[str, Any]],
    union_orig: int,
    largest_orig: int,
) -> dict[str, Any]:
    if not objects or union_orig <= 0:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": {"width": orig_w, "height": orig_h},
            "objects": [],
            "features": {
                "roi_pixels": qa.roi_pixels_orig,
                "roi_method": "heuristic_road_band_v1",
                "road_roi_ratio": qa.road_roi_ratio,
                "damage_union_pixels": 0,
                "largest_damage_pixels": 0,
                "object_count": 0,
                "sharpness": qa.sharpness,
                "mean_luma": qa.mean_luma,
            },
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["no_reliable_detections"],
            "explanation": "Tidak ada kerusakan jalan terdeteksi meyakinkan; bukan bukti kondisi utuh, perlu tinjauan manual operator.",
        }

    vsi, components = compute_road_vsi(
        roi_pixels=qa.roi_pixels_orig,
        damage_union_pixels=union_orig,
        largest_damage_pixels=largest_orig,
        objects=objects,
    )
    dominant = max(objects, key=lambda o: float(o["area_pixels"]))
    return {
        "schema_version": "1.0",
        "category": category,
        "model_version": spec.model_version,
        "scoring_version": spec.scoring_version,
        "license_status": spec.license_status,
        "status": "succeeded",
        "image": {"width": orig_w, "height": orig_h},
        "objects": objects,
        "features": {
            "roi_pixels": qa.roi_pixels_orig,
            "roi_method": "heuristic_road_band_v1",
            "road_roi_ratio": qa.road_roi_ratio,
            "damage_union_pixels": union_orig,
            "largest_damage_pixels": largest_orig,
            "object_count": len(objects),
            "sharpness": qa.sharpness,
            "mean_luma": qa.mean_luma,
        },
        "visual_score": vsi,
        "vsi_components": components,
        "quality_flags": [],
        "explanation": (
            f"Terdeteksi {len(objects)} area indikatif kerusakan jalan (dominan: {dominant['class']}, "
            f"VSI {vsi}/100 - indikatif, keputusan akhir di operator)."
        ),
    }


def _run_road_detection(raw_bytes: bytes, category: str, spec: ModelSpec) -> dict[str, Any]:
    mod_h, mod_w = spec.input_size
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            orig_w, orig_h = rgb.size
    except Exception as exc:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["invalid_image"],
            "explanation": f"Gambar tidak dapat didekode: {type(exc).__name__}",
        }

    qa = assess_image_quality_and_roi(rgb, model_h=mod_h, model_w=mod_w, min_dim=128)
    if not qa.passed:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": {"width": orig_w, "height": orig_h},
            "objects": [],
            "features": {
                "roi_pixels": qa.roi_pixels_orig,
                "roi_method": "heuristic_road_band_v1",
                "road_roi_ratio": qa.road_roi_ratio,
                "sharpness": round(qa.sharpness, 2),
                "mean_luma": round(qa.mean_luma, 2),
            },
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": qa.flags,
            "explanation": qa.explanation or "Kualitas gambar tidak memenuhi syarat penilaian AI.",
        }

    resized = rgb.resize((mod_w, mod_h), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    if spec.mean and spec.std:
        mean = np.asarray(spec.mean, dtype=np.float32).reshape(1, 1, 3)
        std = np.asarray(spec.std, dtype=np.float32).reshape(1, 1, 3)
        arr = (arr - mean) / std
    nchw = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32)

    out_names = spec.output_names or [spec.output_name, "pred_boxes"]
    sess = spec.get_session()
    outputs = sess.run(out_names, {spec.input_name: nchw})
    logits_qc = np.asarray(outputs[0])[0]
    boxes_q4 = np.asarray(outputs[1])[0]

    det_mask = qa.detection_mask_model if qa.detection_mask_model is not None else qa.roi_mask_model
    objects, union_orig, largest_orig = extract_detection_objects(
        logits_qc=logits_qc,
        boxes_q4=boxes_q4,
        roi_mask=det_mask,
        labels=spec.labels,
        orig_w=orig_w,
        orig_h=orig_h,
        conf_threshold=spec.confidence_threshold,
    )
    return _road_assessment_payload(category, spec, orig_w, orig_h, qa, objects, union_orig, largest_orig)


def _run_waste_segmentation(raw_bytes: bytes, category: str, spec: ModelSpec) -> dict[str, Any]:
    mod_h, mod_w = spec.input_size
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            orig_w, orig_h = rgb.size
    except Exception as exc:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["invalid_image"],
            "explanation": f"Gambar tidak dapat didekode: {type(exc).__name__}",
        }

    qa = assess_waste_ground_quality_and_roi(rgb, model_h=mod_h, model_w=mod_w, min_dim=128)
    if not qa.passed:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": {"width": orig_w, "height": orig_h},
            "objects": [],
            "features": {
                "roi_pixels": qa.roi_pixels_orig,
                "roi_method": "heuristic_ground_band_v1",
                "ground_roi_ratio": qa.road_roi_ratio,
                "sharpness": round(qa.sharpness, 2),
                "mean_luma": round(qa.mean_luma, 2),
            },
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": qa.flags,
            "explanation": qa.explanation or "Kualitas gambar tidak memenuhi syarat penilaian AI sampah.",
        }

    resized = rgb.resize((mod_w, mod_h), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    if spec.mean and spec.std:
        mean = np.asarray(spec.mean, dtype=np.float32).reshape(1, 1, 3)
        std = np.asarray(spec.std, dtype=np.float32).reshape(1, 1, 3)
        arr = (arr - mean) / std
    nchw = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32)

    sess = spec.get_session()
    logits_chw = sess.run([spec.output_name], {spec.input_name: nchw})[0][0]

    objects, union_orig, largest_orig, union_mask_model = extract_mask_objects_with_union(
        logits_chw=logits_chw,
        roi_mask=qa.roi_mask_model,
        labels=spec.labels,
        orig_w=orig_w,
        orig_h=orig_h,
        conf_threshold=spec.confidence_threshold,
        min_component_pixels=spec.min_component_pixels,
    )

    if not objects or union_orig <= 0:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": spec.model_version,
            "scoring_version": spec.scoring_version,
            "license_status": spec.license_status,
            "status": "unable_to_assess",
            "image": {"width": orig_w, "height": orig_h},
            "objects": [],
            "features": {
                "roi_pixels": qa.roi_pixels_orig,
                "roi_method": "heuristic_ground_band_v1",
                "ground_roi_ratio": qa.road_roi_ratio,
                "damage_union_pixels": 0,
                "largest_damage_pixels": 0,
                "object_count": 0,
                "sharpness": qa.sharpness,
                "mean_luma": qa.mean_luma,
            },
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["no_reliable_detections"],
            "explanation": "Tidak ada tumpukan sampah terdeteksi meyakinkan; perlu tinjauan manual operator.",
        }

    disp_d, occ_cells, total_cells = compute_grid_dispersion(union_mask_model, qa.roi_mask_model)
    vsi, components = compute_waste_vsi(
        roi_pixels=qa.roi_pixels_orig,
        waste_union_pixels=union_orig,
        dispersion_d=disp_d,
        objects=objects,
    )
    if components is not None:
        components["occupied_cells"] = occ_cells
        components["active_roi_cells"] = total_cells

    return {
        "schema_version": "1.0",
        "category": category,
        "model_version": spec.model_version,
        "scoring_version": spec.scoring_version,
        "license_status": spec.license_status,
        "status": "succeeded",
        "image": {"width": orig_w, "height": orig_h},
        "objects": objects,
        "features": {
            "roi_pixels": qa.roi_pixels_orig,
            "roi_method": "heuristic_ground_band_v1",
            "ground_roi_ratio": qa.road_roi_ratio,
            "damage_union_pixels": union_orig,
            "largest_damage_pixels": largest_orig,
            "object_count": len(objects),
            "occupied_grid_cells": occ_cells,
            "active_roi_grid_cells": total_cells,
            "sharpness": qa.sharpness,
            "mean_luma": qa.mean_luma,
        },
        "visual_score": vsi,
        "vsi_components": components,
        "quality_flags": [],
        "explanation": (
            f"Terdeteksi {len(objects)} klaster indikatif tumpukan sampah "
            f"(sebaran {occ_cells}/{total_cells} sel grid, VSI {vsi}/100 - indikatif, keputusan akhir di operator)."
        ),
    }


def run_onnx_on_bytes(raw_bytes: bytes, category: str, model_version: str) -> dict[str, Any]:
    if category not in SUPPORTED_CATEGORIES:
        return {
            "schema_version": "1.0",
            "category": category,
            "model_version": model_version,
            "status": "not_applicable",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "vsi_components": None,
            "quality_flags": ["manual_only_category"],
            "explanation": "Kategori ini menggunakan penilaian manual operator.",
        }

    spec = get_registry().resolve(category, model_version)
    if spec.kind == "m0_synthetic_poc":
        return _run_m0_synthetic_poc(raw_bytes, category, spec)
    if spec.kind == "waste_segmentation_onnx":
        return _run_waste_segmentation(raw_bytes, category, spec)
    if spec.kind == "road_detection_onnx":
        return _run_road_detection(raw_bytes, category, spec)
    return _run_road_segmentation(raw_bytes, category, spec)


@app.get("/health/live")
def health_live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
def health_ready() -> dict[str, Any]:
    get_ort_session()
    return {"status": "ready", "registered_models": len(get_registry().list_specs())}


@app.get("/internal/models")
def internal_models(
    x_internal_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    verify_internal_token(x_internal_service_token)
    reg = get_registry()
    reg.reload()
    return {"models": reg.list_specs()}


@app.post("/internal/inference")
def internal_inference(
    req: InferenceRequest,
    x_internal_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    verify_internal_token(x_internal_service_token)
    validate_s3_key(req.s3_key)

    if req.category in SUPPORTED_CATEGORIES:
        try:
            spec = get_registry().resolve(req.category, req.model_version)
            spec.get_session()
        except LookupError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    s3 = get_s3_client()
    try:
        obj = s3.get_object(Bucket=S3_BUCKET, Key=req.s3_key)
        raw_bytes = obj["Body"].read()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Private media fetch failed: {type(exc).__name__}") from exc

    digest = hashlib.sha256(raw_bytes).hexdigest()
    if digest.lower() != req.sha256.lower():
        raise HTTPException(status_code=422, detail="Media SHA-256 mismatch")

    result = run_onnx_on_bytes(raw_bytes, req.category, req.model_version)
    result["annotated_image"] = None

    if result.get("status") == "succeeded" and result.get("objects"):
        try:
            ann_bytes, ann_w, ann_h = render_annotated_image(
                raw_bytes=raw_bytes,
                objects=result["objects"],
            )
            ann_sha256 = hashlib.sha256(ann_bytes).hexdigest()
            ann_key = f"annotated/{req.report_id}/{req.job_id}.jpg"
            s3.put_object(
                Bucket=S3_BUCKET,
                Key=ann_key,
                Body=ann_bytes,
                ContentType="image/jpeg",
            )
            result["annotated_image"] = {
                "s3_key": ann_key,
                "sha256": ann_sha256,
                "mime": "image/jpeg",
                "bytes": len(ann_bytes),
                "width": ann_w,
                "height": ann_h,
            }
        except Exception as exc:
            logging.getLogger(__name__).warning(
                "Failed to render or upload annotated AI image for job=%s: %s",
                req.job_id,
                exc,
            )

    return result
