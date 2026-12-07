"""Measure 20 sequential ONNX CPU inference requests against live services/ai."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import statistics
import time

import boto3
from botocore.client import Config as BotoConfig
import httpx

ROOT_DIR = Path(__file__).resolve().parents[1]
VALID_PNG = ROOT_DIR / "services" / "ai" / "fixtures" / "synthetic_road_valid.png"


def main() -> None:
    raw = VALID_PNG.read_bytes()
    sha256 = hashlib.sha256(raw).hexdigest()
    key = "bench/synthetic_road_valid.png"

    s3 = boto3.client(
        "s3",
        endpoint_url=os.environ.get("S3_ENDPOINT", "http://127.0.0.1:9000"),
        aws_access_key_id=os.environ.get("S3_ACCESS_KEY", "suarakota_s3_dev"),
        aws_secret_access_key=os.environ.get("S3_SECRET_KEY", "sk_dev_s3_secret_change_me"),
        region_name=os.environ.get("S3_REGION", "us-east-1"),
        config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}),
    )
    s3.put_object(Bucket="suarakota-private", Key=key, Body=raw, ContentType="image/png")

    token = os.environ.get("INTERNAL_AI_SERVICE_TOKEN", "dev_only_internal_ai_token_change_me")
    latencies_ms: list[float] = []
    client = httpx.Client(timeout=10.0)

    # 1 warmup request
    w = client.post(
        "http://127.0.0.1:8000/internal/inference",
        headers={"x-internal-service-token": token},
        json={
            "schema_version": "1.0",
            "job_id": "bench-warmup",
            "report_id": "bench-report",
            "category": "road_damage",
            "model_version": "synthetic-poc-1",
            "s3_key": key,
            "sha256": sha256,
        },
    )
    w.raise_for_status()

    for i in range(20):
        t0 = time.perf_counter()
        r = client.post(
            "http://127.0.0.1:8000/internal/inference",
            headers={"x-internal-service-token": token},
            json={
                "schema_version": "1.0",
                "job_id": f"bench-{i}",
                "report_id": "bench-report",
                "category": "road_damage",
                "model_version": "synthetic-poc-1",
                "s3_key": key,
                "sha256": sha256,
            },
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        r.raise_for_status()
        assert r.json()["status"] == "succeeded"
        latencies_ms.append(elapsed_ms)

    latencies_ms.sort()
    p50 = statistics.median(latencies_ms)
    p95 = latencies_ms[int(len(latencies_ms) * 0.95) - 1]
    print(
        f"ONNX CPU sequential (n=20): min={min(latencies_ms):.2f}ms "
        f"p50={p50:.2f}ms p95={p95:.2f}ms max={max(latencies_ms):.2f}ms "
        f"mean={statistics.mean(latencies_ms):.2f}ms"
    )


if __name__ == "__main__":
    main()
