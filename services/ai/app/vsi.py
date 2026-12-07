"""Deterministic image quality gates, heuristic road ROI, mask extraction, and VSI Road baseline."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any

import numpy as np
from PIL import Image

# Shared VSI class weights per ADR-M4-01 & docs/04 baseline (0-100 scale)
VSI_CLASS_WEIGHTS: dict[str, float] = {
    "pothole": 90.0,
    "upheaval": 70.0,
    "rutting": 65.0,
    "alligator_crack": 65.0,
    "depression": 50.0,
    "patching": 30.0,
    "longitudinal_crack": 30.0,
    "transverse_crack": 30.0,
}

A_REF_DEFAULT = 0.25
M_REF_DEFAULT = 0.15
N_REF_DEFAULT = 10.0


@dataclass
class QualityAssessment:
    passed: bool
    flags: list[str]
    explanation: str | None
    sharpness: float
    mean_luma: float
    road_roi_ratio: float
    roi_mask_model: np.ndarray
    roi_pixels_orig: int


def laplacian_sharpness(gray: np.ndarray) -> float:
    if gray.shape[0] < 3 or gray.shape[1] < 3:
        return 0.0
    center = gray[1:-1, 1:-1]
    lap = (
        gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
        - 4.0 * center
    )
    return float(np.var(lap))


def assess_image_quality_and_roi(
    rgb: Image.Image,
    model_h: int,
    model_w: int,
    min_dim: int = 128,
) -> QualityAssessment:
    """Check resolution, sharpness, exposure, and estimate heuristic lower-band road ROI."""
    orig_w, orig_h = rgb.size
    empty_mask = np.zeros((model_h, model_w), dtype=bool)

    if orig_w < min_dim or orig_h < min_dim:
        return QualityAssessment(
            passed=False,
            flags=["resolution_too_low"],
            explanation=f"Resolusi foto terlalu rendah ({orig_w}x{orig_h}, minimal {min_dim}px).",
            sharpness=0.0,
            mean_luma=0.0,
            road_roi_ratio=0.0,
            roi_mask_model=empty_mask,
            roi_pixels_orig=0,
        )

    gray = np.asarray(rgb.convert("L"), dtype=np.float32)
    mean_luma = float(np.mean(gray))
    sharpness = laplacian_sharpness(gray)

    if mean_luma < 25.0:
        return QualityAssessment(
            passed=False,
            flags=["too_dark_underexposed"],
            explanation=f"Foto terlalu gelap (luma={mean_luma:.1f}); silakan tinjau manual.",
            sharpness=sharpness,
            mean_luma=mean_luma,
            road_roi_ratio=0.0,
            roi_mask_model=empty_mask,
            roi_pixels_orig=0,
        )
    if mean_luma > 235.0:
        return QualityAssessment(
            passed=False,
            flags=["overexposed_glare"],
            explanation=f"Foto terlalu terang/silau (luma={mean_luma:.1f}); silakan tinjau manual.",
            sharpness=sharpness,
            mean_luma=mean_luma,
            road_roi_ratio=0.0,
            roi_mask_model=empty_mask,
            roi_pixels_orig=0,
        )
    if sharpness < 15.0:
        return QualityAssessment(
            passed=False,
            flags=["blurry_or_low_detail"],
            explanation=f"Foto terlalu buram atau minim detail (sharpness={sharpness:.2f}).",
            sharpness=sharpness,
            mean_luma=mean_luma,
            road_roi_ratio=0.0,
            roi_mask_model=empty_mask,
            roi_pixels_orig=0,
        )

    # Estimate heuristic road ROI at model resolution (lower 70% frame, low-chroma asphalt/surface band)
    resized = np.asarray(rgb.resize((model_w, model_h), Image.Resampling.BILINEAR), dtype=np.float32)
    band_start = int(model_h * 0.30)
    band_mask = np.zeros((model_h, model_w), dtype=bool)
    band_mask[band_start:, :] = True

    chroma = np.max(resized, axis=2) - np.min(resized, axis=2)
    luma_m = 0.299 * resized[:, :, 0] + 0.587 * resized[:, :, 1] + 0.114 * resized[:, :, 2]
    surface_like = (chroma <= 58.0) & (luma_m >= 12.0) & (luma_m <= 232.0)
    roi_mask_model = band_mask & surface_like

    band_area = max(1, int(band_mask.sum()))
    road_roi_ratio = float(roi_mask_model.sum()) / float(band_area)
    scale_area = float(orig_w * orig_h) / float(model_h * model_w)
    roi_pixels_orig = int(round(float(roi_mask_model.sum()) * scale_area))

    if road_roi_ratio < 0.15 or roi_pixels_orig <= 0:
        return QualityAssessment(
            passed=False,
            flags=["missing_road_roi"],
            explanation="Permukaan jalan (ROI) tidak terdeteksi secara memadai pada foto.",
            sharpness=sharpness,
            mean_luma=mean_luma,
            road_roi_ratio=round(road_roi_ratio, 4),
            roi_mask_model=roi_mask_model,
            roi_pixels_orig=0,
        )

    return QualityAssessment(
        passed=True,
        flags=[],
        explanation=None,
        sharpness=round(sharpness, 2),
        mean_luma=round(mean_luma, 2),
        road_roi_ratio=round(road_roi_ratio, 4),
        roi_mask_model=roi_mask_model,
        roi_pixels_orig=roi_pixels_orig,
    )


def encode_mask_rle(binary_mask: np.ndarray) -> dict[str, Any]:
    """Encode a 2D boolean mask in compact COCO-style row-major RLE counts."""
    h, w = binary_mask.shape
    flat = binary_mask.astype(np.uint8).ravel()
    if flat.size == 0:
        return {"encoding": "coco_row_major_rle_v1", "size": [h, w], "counts": []}

    changes = np.flatnonzero(flat[1:] != flat[:-1]) + 1
    starts = np.concatenate(([0], changes))
    ends = np.concatenate((changes, [flat.size]))
    lengths = (ends - starts).tolist()
    if flat[0] == 1:
        lengths = [0] + lengths
    return {"encoding": "coco_row_major_rle_v1", "size": [h, w], "counts": lengths}


def _connected_components_4(mask: np.ndarray) -> list[list[tuple[int, int]]]:
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    components: list[list[tuple[int, int]]] = []
    ys, xs = np.nonzero(mask)
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if visited[sy, sx]:
            continue
        q: deque[tuple[int, int]] = deque([(sy, sx)])
        visited[sy, sx] = True
        pixels: list[tuple[int, int]] = []
        while q:
            cy, cx = q.popleft()
            pixels.append((cy, cx))
            for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
        components.append(pixels)
    return components


def extract_mask_objects(
    logits_chw: np.ndarray,
    roi_mask: np.ndarray,
    labels: list[str],
    orig_w: int,
    orig_h: int,
    conf_threshold: float = 0.45,
    min_component_pixels: int = 12,
) -> tuple[list[dict[str, Any]], int, int]:
    """Convert raw CHW logits into ROI-intersected damage objects + union/largest pixel counts."""
    shifted = logits_chw - np.max(logits_chw, axis=0, keepdims=True)
    exp_l = np.exp(shifted)
    probs = exp_l / np.sum(exp_l, axis=0, keepdims=True)

    pred_cls = np.argmax(probs, axis=0)
    pred_conf = np.max(probs, axis=0)

    _, mod_h, mod_w = logits_chw.shape
    sx = float(orig_w) / float(mod_w)
    sy = float(orig_h) / float(mod_h)
    area_scale = sx * sy

    valid_fg = (pred_cls >= 1) & (pred_conf >= conf_threshold) & roi_mask
    union_pixels_model = np.zeros((mod_h, mod_w), dtype=bool)
    objects: list[dict[str, Any]] = []
    largest_orig = 0

    for cid in range(1, len(labels)):
        cls_mask = valid_fg & (pred_cls == cid)
        if int(cls_mask.sum()) < min_component_pixels:
            continue
        for comp_pixels in _connected_components_4(cls_mask):
            if len(comp_pixels) < min_component_pixels:
                continue
            ys = [p[0] for p in comp_pixels]
            xs = [p[1] for p in comp_pixels]
            comp_mask = np.zeros((mod_h, mod_w), dtype=bool)
            comp_mask[ys, xs] = True
            union_pixels_model |= comp_mask

            mean_conf = float(np.mean(probs[cid, ys, xs]))
            x1 = int(round(min(xs) * sx))
            y1 = int(round(min(ys) * sy))
            x2 = int(round((max(xs) + 1) * sx))
            y2 = int(round((max(ys) + 1) * sy))
            area_orig = int(round(len(comp_pixels) * area_scale))
            largest_orig = max(largest_orig, area_orig)

            obj_idx = len(objects) + 1
            objects.append(
                {
                    "class": labels[cid],
                    "confidence": round(mean_conf, 4),
                    "bbox_xyxy": [x1, y1, x2, y2],
                    "area_pixels": area_orig,
                    "mask_ref": f"mask-{obj_idx}",
                    "mask_rle": encode_mask_rle(comp_mask),
                }
            )

    union_orig = int(round(float(union_pixels_model.sum()) * area_scale))
    return objects, union_orig, largest_orig


def compute_road_vsi(
    roi_pixels: int,
    damage_union_pixels: int,
    largest_damage_pixels: int,
    objects: list[dict[str, Any]],
    a_ref: float = A_REF_DEFAULT,
    m_ref: float = M_REF_DEFAULT,
    n_ref: float = N_REF_DEFAULT,
) -> tuple[float | None, dict[str, Any] | None]:
    """Deterministic Visual Severity Index (0-100) per docs/04 section 6 & ADR-M4-01.

    Returns (None, None) when ROI is missing or zero valid detections exist so
    unknown/unverified inputs never masquerade as 0.0 severity.
    """
    if roi_pixels <= 0 or not objects:
        return None, None

    def clip100(val: float) -> float:
        return min(100.0, max(0.0, val))

    area_frac = float(damage_union_pixels) / float(roi_pixels)
    max_frac = float(largest_damage_pixels) / float(roi_pixels)

    comp_a = clip100(100.0 * area_frac / a_ref)
    comp_m = clip100(100.0 * max_frac / m_ref)
    comp_n = clip100(100.0 * float(len(objects)) / n_ref)
    comp_t = clip100(
        max(VSI_CLASS_WEIGHTS.get(str(obj.get("class", "")).lower(), 30.0) for obj in objects)
    )

    vsi = round(clip100(0.40 * comp_a + 0.30 * comp_t + 0.15 * comp_n + 0.15 * comp_m), 2)
    level = "low" if vsi < 40.0 else ("moderate" if vsi < 75.0 else "high")
    components = {
        "scoring_version": "vsi_road_v1",
        "A": round(comp_a, 2),
        "T": round(comp_t, 2),
        "N": round(comp_n, 2),
        "M": round(comp_m, 2),
        "level": level,
        "refs": {"a_ref": a_ref, "m_ref": m_ref, "n_ref": n_ref},
    }
    return vsi, components
