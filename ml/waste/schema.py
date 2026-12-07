"""Shared schema and binary pile mask loader for DWSD v1 waste segmentation."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

# Binary pile segmentation matching docs/04 section 2 without inventing unverified raw IDs
DWSD_CLASSES: list[str] = [
    "background",
    "waste_pile",
]

IMAGENET_MEAN: tuple[float, float, float] = (0.485, 0.456, 0.406)
IMAGENET_STD: tuple[float, float, float] = (0.229, 0.224, 0.225)

# Conservative provisional VSI weights for waste_pile & optional detectable subtypes (no hazardous claim)
VSI_WASTE_CLASS_WEIGHTS: dict[str, float] = {
    "waste_pile": 50.0,
    "plastic": 45.0,
    "organic": 50.0,
    "mixed_litter": 45.0,
    "bulky_waste": 65.0,
}

IMAGE_EXTS: set[str] = {".png", ".jpg", ".jpeg", ".webp"}


def load_dwsd_binary_mask(mask_path: Path | None, width: int, height: int) -> np.ndarray:
    """Load grayscale DWSD PNG mask and collapse all foreground IDs (> 0) into class 1 (waste_pile)."""
    if mask_path is None or not mask_path.exists():
        return np.zeros((height, width), dtype=np.uint8)

    with Image.open(mask_path) as mk:
        gray = mk.convert("L")
        if gray.size != (width, height):
            gray = gray.resize((width, height), Image.Resampling.NEAREST)
        arr = np.asarray(gray, dtype=np.uint8)
    return (arr > 0).astype(np.uint8)
