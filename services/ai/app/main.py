"""SuaraKota M0 Python FastAPI + ONNX Runtime CPU internal inference service."""

from __future__ import annotations

import hashlib
import hmac
import io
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

app = FastAPI(title="SuaraKota AI Inference (M0 PoC)", version="0.1.0")
_session: ort.InferenceSession | None = None


def get_ort_session() -> ort.InferenceSession:
    global _session
    if _session is None:
        if not MODEL_PATH.exists():
            raise RuntimeError(f"ONNX fixture missing at {MODEL_PATH}")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        _session = ort.InferenceSession(
            str(MODEL_PATH),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
    return _session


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


def laplacian_sharpness(gray: np.ndarray) -> float:
    center = gray[1:-1, 1:-1]
    lap = (
        gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
        - 4.0 * center
    )
    return float(np.var(lap))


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
            "quality_flags": ["manual_only_category"],
            "explanation": "Kategori ini menggunakan penilaian manual operator.",
        }

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            width, height = rgb.size
            if width < 64 or height < 64:
                return {
                    "schema_version": "1.0",
                    "category": category,
                    "model_version": model_version,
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
                    "model_version": model_version,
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
            "model_version": model_version,
            "status": "unable_to_assess",
            "image": None,
            "objects": [],
            "features": None,
            "visual_score": None,
            "quality_flags": ["invalid_image"],
            "explanation": f"Gambar tidak dapat didekode: {type(exc).__name__}",
        }

    sess = get_ort_session()
    logits = sess.run(["logits"], {"input": nchw})[0][0]
    exp_logits = np.exp(logits - np.max(logits))
    probs = exp_logits / np.sum(exp_logits)
    confidence = float(probs[0])

    # M0 synthetic fixture deterministic output (advisory only)
    roi_pixels = int(width * height * 0.65)
    damage_pixels = int(roi_pixels * min(0.25, max(0.05, confidence * 0.2)))
    vsi = round(min(100.0, max(0.0, 20.0 + confidence * 60.0)), 2)

    label = "pothole" if category == "road_damage" else "waste_pile"
    return {
        "schema_version": "1.0",
        "category": category,
        "model_version": model_version,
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
        "quality_flags": [],
        "explanation": "Hasil inferensi fixture sintetis M0 (advisory; keputusan tetap di operator).",
    }


@app.get("/health/live")
def health_live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
def health_ready() -> dict[str, str]:
    get_ort_session()
    return {"status": "ready"}


@app.post("/internal/inference")
def internal_inference(
    req: InferenceRequest,
    x_internal_service_token: str | None = Header(default=None),
) -> dict[str, Any]:
    verify_internal_token(x_internal_service_token)
    validate_s3_key(req.s3_key)

    if req.model_version != "synthetic-poc-1":
        raise HTTPException(status_code=422, detail="Unapproved model version")

    s3 = get_s3_client()
    try:
        obj = s3.get_object(Bucket=S3_BUCKET, Key=req.s3_key)
        raw_bytes = obj["Body"].read()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Private media fetch failed: {type(exc).__name__}") from exc

    digest = hashlib.sha256(raw_bytes).hexdigest()
    if digest.lower() != req.sha256.lower():
        raise HTTPException(status_code=422, detail="Media SHA-256 mismatch")

    return run_onnx_on_bytes(raw_bytes, req.category, req.model_version)
