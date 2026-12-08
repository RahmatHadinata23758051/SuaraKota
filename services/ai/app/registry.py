"""Approved ONNX model registry & category router for SuaraKota AI service."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import onnxruntime as ort

AI_ROOT = Path(__file__).resolve().parents[1]
FIXTURES_DIR = AI_ROOT / "fixtures"
DEFAULT_MODELS_DIR = AI_ROOT / "models"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass
class ModelSpec:
    model_version: str
    category: str | None  # None allowed for cross-category M0 synthetic PoC fixture
    kind: str  # "m0_synthetic_poc" | "road_segmentation_onnx"
    scoring_version: str
    artifact_path: Path
    artifact_digest: str | None
    input_name: str
    output_name: str
    input_size: tuple[int, int]
    mean: tuple[float, float, float] | None
    std: tuple[float, float, float] | None
    labels: list[str]
    confidence_threshold: float
    min_component_pixels: int
    license_status: str
    output_names: list[str] | None = None
    session: ort.InferenceSession | None = None

    def get_session(self) -> ort.InferenceSession:
        if not self.artifact_path.exists():
            raise RuntimeError(f"Approved ONNX artifact missing for {self.model_version}")
        if self.artifact_digest:
            actual = sha256_file(self.artifact_path)
            if actual.lower() != self.artifact_digest.lower():
                raise ValueError(
                    f"ARTIFACT_DIGEST_MISMATCH for {self.model_version}: expected {self.artifact_digest}, got {actual}"
                )
        if self.session is None:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            self.session = ort.InferenceSession(
                str(self.artifact_path),
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
        return self.session

    def public_summary(self) -> dict[str, Any]:
        return {
            "model_version": self.model_version,
            "category": self.category,
            "kind": self.kind,
            "scoring_version": self.scoring_version,
            "artifact_digest": self.artifact_digest,
            "input_size": list(self.input_size),
            "labels": self.labels,
            "license_status": self.license_status,
            "artifact_present": self.artifact_path.exists(),
        }


class ModelRegistry:
    """Thread-safe registry loading M0 fixture, M4 segmentation fixture, and local models/."""

    def __init__(self, models_dir: Path | None = None) -> None:
        env_dir = os.environ.get("AI_MODELS_DIR", "").strip()
        self.models_dir = Path(env_dir) if env_dir else (models_dir or DEFAULT_MODELS_DIR)
        self._models: dict[str, ModelSpec] = {}
        self.reload()

    def reload(self) -> None:
        self._models = {}
        # 1. Always preserve M0 PoC synthetic fixture
        poc_path = FIXTURES_DIR / "synthetic_poc_v1.onnx"
        self._models["synthetic-poc-1"] = ModelSpec(
            model_version="synthetic-poc-1",
            category=None,
            kind="m0_synthetic_poc",
            scoring_version="synthetic_m0_v1",
            artifact_path=poc_path,
            artifact_digest=None,
            input_name="input",
            output_name="logits",
            input_size=(64, 64),
            mean=None,
            std=None,
            labels=["background", "pothole"],
            confidence_threshold=0.0,
            min_component_pixels=1,
            license_status="commercial_approved",
        )

        # 2. M4/M5 synthetic segmentation fixtures (auto-discovered when generated)
        for fixture_meta in ("road_seg_fixture_meta.json", "waste_seg_fixture_meta.json"):
            fixture_meta_path = FIXTURES_DIR / fixture_meta
            if fixture_meta_path.exists():
                self._register_from_metadata(fixture_meta_path)

        # 3. Real downloaded models under services/ai/models/<category>/<version>/metadata.json
        if self.models_dir.is_dir():
            for meta_path in sorted(self.models_dir.glob("*/*/metadata.json")):
                self._register_from_metadata(meta_path)

    def _register_from_metadata(self, meta_path: Path) -> None:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        version = str(data["model_version"])
        artifact_file = str(data.get("artifact_file", "model.onnx"))
        artifact_path = (meta_path.parent / artifact_file).resolve()
        if not str(artifact_path).startswith(str(meta_path.parent.resolve())):
            raise ValueError(f"Unsafe artifact_file path in {meta_path}")

        norm = data.get("normalization") or {}
        mean = tuple(float(v) for v in norm["mean"]) if norm.get("mean") else None
        std = tuple(float(v) for v in norm["std"]) if norm.get("std") else None
        in_sz = data.get("input_size", [512, 512])

        self._models[version] = ModelSpec(
            model_version=version,
            category=data.get("category"),
            kind=str(data.get("kind", "road_segmentation_onnx")),
            scoring_version=str(data.get("scoring_version", "vsi_road_v1")),
            artifact_path=artifact_path,
            artifact_digest=data.get("artifact_digest"),
            input_name=str(data.get("input_name", "input")),
            output_name=str(data.get("output_name", "logits")),
            output_names=[str(n) for n in data["output_names"]] if data.get("output_names") else None,
            input_size=(int(in_sz[0]), int(in_sz[1])),
            mean=mean,  # type: ignore[arg-type]
            std=std,  # type: ignore[arg-type]
            labels=[str(c) for c in data.get("labels", [])],
            confidence_threshold=float(data.get("confidence_threshold", 0.45)),
            min_component_pixels=int(data.get("min_component_pixels", 12)),
            license_status=str(data.get("license_status", "pending_audit")),
        )

    def get_optional(self, model_version: str) -> ModelSpec | None:
        return self._models.get(model_version)

    def resolve(self, category: str, model_version: str) -> ModelSpec:
        spec = self._models.get(model_version)
        if spec is None:
            # Retry reload once in case fixtures/models were placed after startup
            self.reload()
            spec = self._models.get(model_version)
        if spec is None:
            raise LookupError(f"Unapproved model version: {model_version}")
        if spec.category is not None and spec.category != category:
            raise PermissionError(
                f"Model {model_version} belongs to category '{spec.category}', not '{category}'"
            )
        return spec

    def list_specs(self) -> list[dict[str, Any]]:
        return [spec.public_summary() for spec in self._models.values()]
