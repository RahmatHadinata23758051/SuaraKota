"""Shared schema, class mappings, and YOLO polygon rasterization for PDD2026 road damage."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

# 0 = background; 1..5 match PDD2026 YOLO class IDs (+1 offset)
PDD2026_CLASSES: list[str] = [
    "background",
    "depression",
    "rutting",
    "upheaval",
    "pothole",
    "patching",
]

RAW_CLASS_ID_TO_NAME: dict[int, str] = {
    0: "depression",
    1: "rutting",
    2: "upheaval",
    3: "pothole",
    4: "patching",
}

NAME_TO_MODEL_CLASS_ID: dict[str, int] = {
    name: idx for idx, name in enumerate(PDD2026_CLASSES)
}

IMAGENET_MEAN: tuple[float, float, float] = (0.485, 0.456, 0.406)
IMAGENET_STD: tuple[float, float, float] = (0.229, 0.224, 0.225)

# Provisional VSI type weights (ADR-M4-01 & docs/04 baseline)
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

IMAGE_EXTS: set[str] = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


@dataclass
class RasterizeStats:
    polygons_valid: int = 0
    polygons_malformed: int = 0
    unknown_class_ids: int = 0
    classes_present: set[str] | None = None


def rasterize_yolo_polygons(
    label_path: Path | None,
    width: int,
    height: int,
) -> tuple[np.ndarray, RasterizeStats]:
    """Rasterize a YOLO-seg polygon .txt file into a uint8 mask (0=bg, 1..5=classes).

    Missing or empty label files produce an all-zero mask (valid negative example).
    """
    mask_img = Image.new("L", (width, height), 0)
    stats = RasterizeStats(classes_present=set())

    if label_path is None or not label_path.exists():
        return np.asarray(mask_img, dtype=np.uint8), stats

    raw_text = label_path.read_text(encoding="utf-8", errors="replace").strip()
    if not raw_text:
        return np.asarray(mask_img, dtype=np.uint8), stats

    draw = ImageDraw.Draw(mask_img)
    for line in raw_text.splitlines():
        parts = line.strip().split()
        if not parts:
            continue
        if len(parts) < 7 or (len(parts) - 1) % 2 != 0:
            stats.polygons_malformed += 1
            continue
        try:
            raw_cls = int(float(parts[0]))
            coords = [float(v) for v in parts[1:]]
        except ValueError:
            stats.polygons_malformed += 1
            continue

        cls_name = RAW_CLASS_ID_TO_NAME.get(raw_cls)
        if cls_name is None:
            stats.unknown_class_ids += 1
            continue

        model_cls_id = NAME_TO_MODEL_CLASS_ID[cls_name]
        points: list[tuple[float, float]] = []
        for idx in range(0, len(coords), 2):
            x_norm = min(1.0, max(0.0, coords[idx]))
            y_norm = min(1.0, max(0.0, coords[idx + 1]))
            x_px = x_norm * max(1, width - 1)
            y_px = y_norm * max(1, height - 1)
            points.append((x_px, y_px))

        if len(points) < 3:
            stats.polygons_malformed += 1
            continue

        draw.polygon(points, fill=model_cls_id)
        stats.polygons_valid += 1
        assert stats.classes_present is not None
        stats.classes_present.add(cls_name)

    return np.asarray(mask_img, dtype=np.uint8), stats
